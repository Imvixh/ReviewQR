import { NextResponse } from 'next/server';
import { getAuthenticatedClient } from '@/lib/supabase/authenticated-client';
import { qrDesignSchema } from '@/lib/validation';
import { createQrCodeWithQuota } from '@/lib/qr-create-server';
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

  const created = await createQrCodeWithQuota(auth.supabase, auth.user.id, parsed.data);
  if (!created.ok) {
    if (created.code === 'QR_QUOTA_EXCEEDED') {
      return NextResponse.json(
        { code: created.code, message: created.message },
        { status: created.status }
      );
    }
    if (created.code === 'QR_DESTINATION_MODE_MIGRATION_REQUIRED') {
      return NextResponse.json(
        { code: created.code, message: created.message },
        { status: created.status }
      );
    }
    if (created.code === 'BUSINESS_NOT_FOUND' || created.code === 'INVALID_STORED_DESTINATION') {
      return NextResponse.json({ code: created.code }, { status: created.status });
    }
    return NextResponse.json({ code: 'QR_CREATE_FAILED' }, { status: 500 });
  }

  return NextResponse.json({ qr: created.qr }, { status: 201 });
}
