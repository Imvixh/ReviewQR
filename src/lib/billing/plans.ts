export type BillingPlanId = 'monthly' | 'yearly';

export interface BillingPlan {
  id: BillingPlanId;
  label: string;
  amountPaise: number;
  amountInr: number;
  periodLabel: string;
  periodMonths: number;
}

/** Single source of truth for Revily pricing (confirmed by the owner). */
export const BILLING_PLANS: Record<BillingPlanId, BillingPlan> = {
  monthly: {
    id: 'monthly',
    label: 'Monthly',
    amountPaise: 9900,
    amountInr: 99,
    periodLabel: 'per month',
    periodMonths: 1,
  },
  yearly: {
    id: 'yearly',
    label: 'Yearly',
    amountPaise: 99900,
    amountInr: 999,
    periodLabel: 'per year',
    periodMonths: 12,
  },
};

export function isBillingPlanId(value: unknown): value is BillingPlanId {
  return value === 'monthly' || value === 'yearly';
}

export function computePeriodEnd(plan: BillingPlanId, start: Date): Date {
  const end = new Date(start);
  end.setMonth(end.getMonth() + BILLING_PLANS[plan].periodMonths);
  return end;
}

export interface SubscriptionStatusRow {
  status: string;
  current_period_end: string | null;
}

/**
 * Paid access is active only for a subscription whose status is 'active' and
 * whose paid period has not yet ended. Everything else (created, failed,
 * expired, cancelled, missing) is treated as unpaid — fail closed.
 */
export function isSubscriptionActive(
  row: SubscriptionStatusRow | null | undefined,
  now: Date = new Date()
): boolean {
  if (!row || row.status !== 'active' || !row.current_period_end) return false;
  const end = new Date(row.current_period_end);
  return Number.isFinite(end.getTime()) && end.getTime() > now.getTime();
}
