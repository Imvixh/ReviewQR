import type { SupabaseClient } from '@supabase/supabase-js';
import { safeHttpsUrlSchema, type QrDesignInput } from './validation';
import {
  BusinessRecord,
  mapQrRecord,
  QrRecord,
} from './qr-mapper';
import type { QRCode } from './types';

const businessFields = 'id, name, city, google_review_url, category, subcategory, logo_path, thumbnail_path';

export type CreateQrWithQuotaResult =
  | { ok: true; qr: QRCode; business: BusinessRecord }
  | {
      ok: false;
      code: 'BUSINESS_NOT_FOUND' | 'INVALID_STORED_DESTINATION' | 'QR_QUOTA_EXCEEDED' | 'QR_DESTINATION_MODE_MIGRATION_REQUIRED' | 'QR_CREATE_FAILED';
      status: number;
      message?: string;
    };

/**
 * Creates a QR code through the subscription-quota RPC. The RPC locks the
 * active subscription row and atomically checks + consumes one creation
 * slot, so concurrent creations cannot both pass the plan limit
 * (monthly 1 / annual 3). Used by POST /api/qr and by the export
 * authorisation route, which creates the QR on a design's first export.
 */
export async function createQrCodeWithQuota(
  supabase: SupabaseClient,
  userId: string,
  design: QrDesignInput
): Promise<CreateQrWithQuotaResult> {
  let business: BusinessRecord | null = null;
  if (design.businessId) {
    const { data: specificBusiness } = await supabase
      .from('businesses')
      .select(businessFields)
      .eq('id', design.businessId)
      .eq('owner_id', userId)
      .maybeSingle();
    if (specificBusiness) {
      business = specificBusiness as BusinessRecord;
    }
  }

  if (!business) {
    const { data: latestBusiness, error: businessError } = await supabase
      .from('businesses')
      .select(businessFields)
      .eq('owner_id', userId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (businessError) {
      console.error('Failed to resolve the QR owner business:', businessError);
      return { ok: false, code: 'QR_CREATE_FAILED', status: 500 };
    }
    business = latestBusiness as BusinessRecord | null;
  }

  if (!business) {
    return { ok: false, code: 'BUSINESS_NOT_FOUND', status: 404 };
  }
  if (!safeHttpsUrlSchema.safeParse(business.google_review_url).success) {
    return { ok: false, code: 'INVALID_STORED_DESTINATION', status: 409 };
  }

  const token = crypto.randomUUID();
  const insertPayload = {
    p_business_id: business.id,
    p_token: token,
    p_placement_name: design.placementName,
    p_headline: design.headline,
    p_tagline: design.tagline,
    p_supporting_text: design.supportingText,
    p_accent_color: design.accentColor,
    p_template: design.preset,
    p_preset: design.preset,
    p_geometry: design.geometry,
    p_center_emblem: design.centerEmblem,
    p_destination_mode: design.destinationMode,
  };
  const insertResult = await supabase.rpc(
    'create_qr_code_with_subscription_quota',
    insertPayload
  );

  const savedRow = insertResult.data as QrRecord | null;
  const insertError = insertResult.error;
  if (insertError?.message?.includes('QR_QUOTA_EXCEEDED')) {
    return {
      ok: false,
      code: 'QR_QUOTA_EXCEEDED',
      status: 409,
      message: 'Your QR creation allowance for this subscription period has been used.',
    };
  }
  if (insertError?.message?.includes('BUSINESS_NOT_OWNED')) {
    return { ok: false, code: 'BUSINESS_NOT_FOUND', status: 404 };
  }
  if (insertError?.message?.includes('QR_DESTINATION_MODE_MIGRATION_REQUIRED')) {
    return {
      ok: false,
      code: 'QR_DESTINATION_MODE_MIGRATION_REQUIRED',
      status: 503,
      message: 'Apply the QR destination-mode migration before saving direct QR designs to your account.',
    };
  }
  if (insertError || !savedRow) {
    console.error('Failed to create a QR design for the authenticated business:', insertError);
    return { ok: false, code: 'QR_CREATE_FAILED', status: 500 };
  }

  return { ok: true, qr: mapQrRecord(savedRow, business), business };
}
