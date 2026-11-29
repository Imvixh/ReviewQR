import { NextResponse } from 'next/server';
import { getSuperAdminAuthContext } from '@/lib/auth/super-admin';

export async function GET(): Promise<NextResponse> {
  const auth = await getSuperAdminAuthContext();

  if (!auth.ok) {
    return NextResponse.json({
      ok: false,
      reason: auth.reason,
      ...(auth.reason === 'MFA_CHALLENGE_REQUIRED' ? { factorId: auth.factorId } : {}),
    });
  }

  return NextResponse.json({
    ok: true,
    reason: 'AUTHORIZED',
    aal: auth.aal,
    user: { id: auth.user.id },
  });
}
