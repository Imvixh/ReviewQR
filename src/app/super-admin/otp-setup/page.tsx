import { redirect } from 'next/navigation';
import { getSuperAdminAuthContext } from '@/lib/auth/super-admin';
import OtpSetupForm from './otp-setup-form';

export const dynamic = 'force-dynamic';

export default async function OtpSetupPage() {
  const auth = await getSuperAdminAuthContext();
  if (!auth.ok && auth.reason === 'MFA_ENROLLMENT_REQUIRED') return <OtpSetupForm />;
  if (!auth.ok && auth.reason === 'UNAUTHENTICATED') redirect('/super-admin');
  if (!auth.ok && auth.reason === 'FORBIDDEN') redirect('/super-admin');
  if (!auth.ok && auth.reason === 'UNCONFIGURED') redirect('/super-admin');
  redirect('/super-admin');
}
