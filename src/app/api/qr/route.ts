import { NextResponse } from 'next/server';
import { getAuthenticatedClient } from '@/lib/supabase/authenticated-client';
import { qrDesignSchema, safeHttpsUrlSchema } from '@/lib/validation';
import {
  BusinessRecord,
  isDestinationModeColumnMissing,
  mapQrRecord,
  qrDatabaseFields,
  qrDatabaseFieldsLegacy,
  QrRecord,
} from '@/lib/qr-mapper';

const businessFields = 'id, name, city, google_review_url, category, subcategory, logo_path, thumbnail_path';

export async function GET(): Promise<NextResponse> {
  const auth = await getAuthenticatedClient();
  if (!auth.ok) return auth.response;

  const { data: businesses, error: businessError } = await auth.supabase
    .from('businesses')
    .select(businessFields)
    .eq('owner_id', auth.user.id);

  if (businessError) {
    console.error('Failed to load authenticated businesses for QR listing:', businessError);
    return NextResponse.json({ code: 'QR_LIST_FAILED' }, { status: 500 });
  }
  if (!businesses || businesses.length === 0) return NextResponse.json({ qrs: [] });

  const qrResult = await auth.supabase
    .from('qr_codes')
    .select(qrDatabaseFields)
    .eq('owner_id', auth.user.id)
    .order('created_at', { ascending: false });

  let rows = qrResult.data as QrRecord[] | null;
  let queryError: unknown = qrResult.error;
  if (isDestinationModeColumnMissing(qrResult.error)) {
    const legacyResult = await auth.supabase
      .from('qr_codes')
      .select(qrDatabaseFieldsLegacy)
      .eq('owner_id', auth.user.id)
      .order('created_at', { ascending: false });
    rows = legacyResult.data as QrRecord[] | null;
    queryError = legacyResult.error;
  }

  if (queryError) {
    console.error('Failed to load QR designs for the authenticated owner:', queryError);
    return NextResponse.json({ code: 'QR_LIST_FAILED' }, { status: 500 });
  }

  const businessMap = new Map<string, BusinessRecord>(
    (businesses as BusinessRecord[]).map((b) => [b.id, b])
  );
  const fallbackBusiness = businesses[0] as BusinessRecord;

  return NextResponse.json({
    qrs: (rows || []).map((row) =>
      mapQrRecord(row, businessMap.get(row.business_id) || fallbackBusiness)
    ),
  });
}

export async function POST(request: Request): Promise<NextResponse> {
  const auth = await getAuthenticatedClient();
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ code: 'INVALID_JSON' }, { status: 400 });
  }

  const parsed = qrDesignSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { code: 'VALIDATION_ERROR', errors: parsed.error.flatten() },
      { status: 400 }
    );
  }

  let business: BusinessRecord | null = null;
  if (parsed.data.businessId) {
    const { data: specificBusiness } = await auth.supabase
      .from('businesses')
      .select(businessFields)
      .eq('id', parsed.data.businessId)
      .eq('owner_id', auth.user.id)
      .maybeSingle();
    if (specificBusiness) {
      business = specificBusiness as BusinessRecord;
    }
  }

  if (!business) {
    const { data: latestBusiness, error: businessError } = await auth.supabase
      .from('businesses')
      .select(businessFields)
      .eq('owner_id', auth.user.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (businessError) {
      console.error('Failed to resolve the QR owner business:', businessError);
      return NextResponse.json({ code: 'QR_CREATE_FAILED' }, { status: 500 });
    }
    business = latestBusiness as BusinessRecord | null;
  }

  if (!business) {
    return NextResponse.json({ code: 'BUSINESS_NOT_FOUND' }, { status: 404 });
  }
  if (!safeHttpsUrlSchema.safeParse(business.google_review_url).success) {
    return NextResponse.json({ code: 'INVALID_STORED_DESTINATION' }, { status: 409 });
  }

  const token = crypto.randomUUID();
  const insertPayload = {
    p_business_id: business.id,
    p_token: token,
    p_placement_name: parsed.data.placementName,
    p_headline: parsed.data.headline,
    p_tagline: parsed.data.tagline,
    p_supporting_text: parsed.data.supportingText,
    p_accent_color: parsed.data.accentColor,
    p_template: parsed.data.preset,
    p_preset: parsed.data.preset,
    p_geometry: parsed.data.geometry,
    p_center_emblem: parsed.data.centerEmblem,
    p_destination_mode: parsed.data.destinationMode,
  };
  const insertResult = await auth.supabase.rpc(
    'create_qr_code_with_subscription_quota',
    insertPayload
  );

  const savedRow = insertResult.data as QrRecord | null;
  const insertError = insertResult.error;
  if (insertError?.message?.includes('QR_QUOTA_EXCEEDED')) {
    return NextResponse.json(
      { code: 'QR_QUOTA_EXCEEDED', message: 'Your QR creation allowance for this subscription period has been used.' },
      { status: 409 }
    );
  }
  if (insertError?.message?.includes('BUSINESS_NOT_OWNED')) {
    return NextResponse.json({ code: 'BUSINESS_NOT_FOUND' }, { status: 404 });
  }
  if (insertError?.message?.includes('QR_DESTINATION_MODE_MIGRATION_REQUIRED')) {
    return NextResponse.json(
      {
        code: 'QR_DESTINATION_MODE_MIGRATION_REQUIRED',
        message: 'Apply the QR destination-mode migration before saving direct QR designs to your account.',
      },
      { status: 503 }
    );
  }
  if (insertError || !savedRow) {
    console.error('Failed to create a QR design for the authenticated business:', insertError);
    return NextResponse.json({ code: 'QR_CREATE_FAILED' }, { status: 500 });
  }

  return NextResponse.json(
    { qr: mapQrRecord(savedRow, business as BusinessRecord) },
    { status: 201 }
  );
}
