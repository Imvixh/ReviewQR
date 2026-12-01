import type { SubscriptionEntitlement } from './entitlements';

export type QrExportQuotaDecision =
  | { allowed: true; consumesCreation: boolean }
  | {
      allowed: false;
      consumesCreation: false;
      code: 'SUBSCRIPTION_REQUIRED' | 'ENTITLEMENT_UNAVAILABLE' | 'QR_QUOTA_EXCEEDED';
      status: number;
    };

/**
 * Pure quota decision for a poster export (PNG download or Print/PDF).
 *
 * - An export of an already-created QR (linked qrCodeId/token) is always
 *   free once the subscription is active — it never consumes a creation.
 * - An export of a NEW design consumes exactly one creation, and only when
 *   the active plan still has creations remaining. Everything else fails
 *   closed.
 */
export function decideQrExportQuota(
  entitlement: SubscriptionEntitlement,
  hasLinkedQr: boolean
): QrExportQuotaDecision {
  if (entitlement.status === 'unavailable') {
    return { allowed: false, consumesCreation: false, code: 'ENTITLEMENT_UNAVAILABLE', status: 503 };
  }
  if (entitlement.status !== 'active') {
    return { allowed: false, consumesCreation: false, code: 'SUBSCRIPTION_REQUIRED', status: 403 };
  }
  if (hasLinkedQr) {
    return { allowed: true, consumesCreation: false };
  }
  if (entitlement.qrCreationsRemaining <= 0) {
    return { allowed: false, consumesCreation: false, code: 'QR_QUOTA_EXCEEDED', status: 409 };
  }
  return { allowed: true, consumesCreation: true };
}
