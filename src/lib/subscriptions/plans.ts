export const SUBSCRIPTION_PLANS = {
  monthly: {
    key: 'monthly',
    pricePaise: 9_900,
    currency: 'INR',
    durationMonths: 1,
    qrCreationLimit: 2,
  },
  annual: {
    key: 'annual',
    pricePaise: 99_900,
    currency: 'INR',
    durationYears: 1,
    qrCreationLimit: 5,
  },
} as const;

export type SubscriptionPlanKey = keyof typeof SUBSCRIPTION_PLANS;

export function isSubscriptionPlanKey(value: unknown): value is SubscriptionPlanKey {
  return value === 'monthly' || value === 'annual';
}
