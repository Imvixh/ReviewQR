import 'server-only';

import { createHash, timingSafeEqual } from 'node:crypto';

export const ADMIN_TEST_COUPON_AMOUNT_PAISE = 100;

export function validateAdminTestCouponCode(submitted: string): { valid: boolean; codeHash?: string; configured: boolean } {
  const configured = process.env.CASHFREE_ADMIN_TEST_COUPON_CODE?.trim();
  if (!configured) return { valid: false, configured: false };

  const normalizedSubmitted = submitted.trim().toUpperCase();
  const normalizedConfigured = configured.toUpperCase();
  const submittedBytes = Buffer.from(normalizedSubmitted);
  const configuredBytes = Buffer.from(normalizedConfigured);
  const valid = submittedBytes.length === configuredBytes.length && timingSafeEqual(submittedBytes, configuredBytes);
  return {
    valid,
    configured: true,
    ...(valid ? { codeHash: createHash('sha256').update(normalizedConfigured).digest('hex') } : {}),
  };
}
