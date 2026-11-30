-- Cashfree subscription billing for ReviewQR (Revily).
-- Additive only: creates the subscriptions table used by /api/billing/* routes.
-- NOTE (2026-12-01): this migration has NOT been applied to any hosted project.
-- It was renamed from the earlier Razorpay draft before first application:
-- gateway columns are gateway-agnostic (gateway, gateway_order_id,
-- gateway_payment_id) with gateway = 'cashfree'.
-- A row is created in 'created' state when a Cashfree order is opened, and is
-- activated ('active' + current_period_end) only after a verified payment
-- (server-side order-status check in the verify route, or a signature-verified
-- Cashfree webhook). All writes are performed by the service role from server
-- routes; owners may read only their own rows.
CREATE TABLE IF NOT EXISTS public.subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  plan TEXT NOT NULL CHECK (plan IN ('monthly', 'yearly')),
  status TEXT NOT NULL DEFAULT 'created'
    CHECK (status IN ('created', 'active', 'failed', 'expired', 'cancelled')),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  gateway TEXT NOT NULL DEFAULT 'cashfree',
  gateway_order_id TEXT UNIQUE,
  gateway_payment_id TEXT,
  current_period_start TIMESTAMPTZ,
  current_period_end TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_subscriptions_user_status
  ON public.subscriptions(user_id, status, current_period_end DESC);

ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.subscriptions FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.subscriptions FROM authenticated;

DROP POLICY IF EXISTS "Users can view own subscriptions" ON public.subscriptions;
CREATE POLICY "Users can view own subscriptions"
  ON public.subscriptions
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);
