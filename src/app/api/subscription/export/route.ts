import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthenticatedClient } from '@/lib/supabase/authenticated-client';
import { resolveSubscriptionEntitlement } from '@/lib/subscriptions/entitlements';
import { decideQrExportQuota } from '@/lib/subscriptions/export-quota';
import { createQrCodeWithQuota } from '@/lib/qr-create-server';
import { qrDesignSchema } from '@/lib/validation';

const exportRequestSchema = qrDesignSchema.extend({
  qrCodeId: z.string().uuid().optional(),
  qrToken: z.string().min(1).max(128).optional(),
});

/**
 * Authorises one poster export (PNG download or Print/PDF) and enforces
 * the plan's QR creation quota server-side:
 *
 * - Exporting an already-created QR (valid qrCodeId + qrToken owned by the
 *   caller) is free and never consumes a creation.
 * - Exporting a NEW design creates its QR record here, through the same
 *   atomic quota RPC as POST /api/qr, consuming exactly one creation.
 *   When the plan quota is used up the export is blocked with
 *   QR_QUOTA_EXCEEDED; when no business is saved yet it fails closed with
 *   QR_CREATION_BUSINESS_REQUIRED instead of silently bypassing quota.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const auth = await getAuthenticatedClient(request.headers.get('x-supabase-authorization'));
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ code: 'INVALID_JSON' }, { status: 400 });
  }

  const parsed = exportRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { code: 'VALIDATION_ERROR', errors: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const entitlement = await resolveSubscriptionEntitlement(auth.supabase, auth.user.id);
  const hasLinkedReference = Boolean(parsed.data.qrCodeId || parsed.data.qrToken);
  const decision = decideQrExportQuota(entitlement, hasLinkedReference);
  if (!decision.allowed) {
    return NextResponse.json(
      {
        code: decision.code,
        ...(entitlement.status === 'active'
          ? {
              qrCreationLimit: entitlement.qrCreationLimit,
              qrCreationsUsed: entitlement.qrCreationsUsed,
              qrCreationsRemaining: entitlement.qrCreationsRemaining,
            }
          : {}),
      },
      { status: decision.status }
    );
  }

  if (hasLinkedReference) {
    if (!parsed.data.qrCodeId || !parsed.data.qrToken) {
      return NextResponse.json({ code: 'INVALID_QR_REFERENCE' }, { status: 400 });
    }
    const { data: linkedQr, error: linkedQrError } = await auth.supabase
      .from('qr_codes')
      .select('id, token, owner_id')
      .eq('id', parsed.data.qrCodeId)
      .eq('token', parsed.data.qrToken)
      .maybeSingle();
    if (linkedQrError) {
      return NextResponse.json({ code: 'ENTITLEMENT_UNAVAILABLE' }, { status: 503 });
    }
    if (!linkedQr || linkedQr.owner_id !== auth.user.id) {
      return NextResponse.json({ code: 'INVALID_QR_REFERENCE' }, { status: 400 });
    }
    return NextResponse.json({
      ok: true,
      consumedCreation: false,
      qrCodeId: linkedQr.id,
      qrToken: linkedQr.token,
    });
  }

  const created = await createQrCodeWithQuota(auth.supabase, auth.user.id, parsed.data);
  if (!created.ok) {
    if (created.code === 'BUSINESS_NOT_FOUND') {
      return NextResponse.json(
        {
          code: 'QR_CREATION_BUSINESS_REQUIRED',
          message: 'Save your business and review destination in Step 1 before exporting this QR poster.',
        },
        { status: 409 }
      );
    }
    return NextResponse.json(
      { code: created.code, ...(created.message ? { message: created.message } : {}) },
      { status: created.status }
    );
  }

  return NextResponse.json(
    { ok: true, consumedCreation: true, qr: created.qr },
    { status: 201 }
  );
}
