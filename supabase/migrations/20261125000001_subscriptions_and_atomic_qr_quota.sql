-- Additive billing foundation. This migration is intentionally not applied to
-- any hosted Supabase project by the application.

CREATE TABLE IF NOT EXISTS public.payment_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  plan_key TEXT NOT NULL CHECK (plan_key IN ('monthly', 'annual')),
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
  currency TEXT NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  provider TEXT NOT NULL CHECK (provider = 'cashfree'),
  provider_order_id TEXT,
  provider_payment_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'verified', 'failed', 'cancelled', 'refunded', 'needs_review')),
  idempotency_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ,
  verified_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT payment_orders_user_id_idempotency_key_key UNIQUE (user_id, idempotency_key),
  CONSTRAINT payment_orders_provider_order_id_key UNIQUE (provider, provider_order_id),
  CONSTRAINT payment_orders_provider_payment_id_key UNIQUE (provider, provider_payment_id)
);

CREATE INDEX IF NOT EXISTS idx_payment_orders_user_created
  ON public.payment_orders(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  plan_key TEXT NOT NULL CHECK (plan_key IN ('monthly', 'annual')),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'expired', 'cancelled', 'suspended')),
  period_start TIMESTAMPTZ NOT NULL,
  period_end TIMESTAMPTZ NOT NULL,
  provider TEXT NOT NULL CHECK (provider = 'cashfree'),
  provider_subscription_id TEXT,
  payment_order_id UUID REFERENCES public.payment_orders(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT subscriptions_period_valid CHECK (period_end > period_start),
  CONSTRAINT subscriptions_payment_order_id_key UNIQUE (payment_order_id),
  CONSTRAINT subscriptions_provider_subscription_id_key UNIQUE (provider, provider_subscription_id)
);

CREATE INDEX IF NOT EXISTS idx_subscriptions_user_period
  ON public.subscriptions(user_id, period_start DESC, period_end DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_subscriptions_one_active_per_user
  ON public.subscriptions(user_id) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS public.payment_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL CHECK (provider = 'cashfree'),
  provider_event_id TEXT NOT NULL,
  payment_order_id UUID REFERENCES public.payment_orders(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  verification_status TEXT NOT NULL
    CHECK (verification_status IN ('verified', 'rejected', 'needs_review')),
  processing_status TEXT NOT NULL DEFAULT 'received'
    CHECK (processing_status IN ('received', 'processed', 'failed', 'ignored')),
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT payment_events_provider_event_id_key UNIQUE (provider, provider_event_id)
);

CREATE INDEX IF NOT EXISTS idx_payment_events_order_received
  ON public.payment_events(payment_order_id, received_at DESC);

CREATE TABLE IF NOT EXISTS public.subscription_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  subscription_id UUID REFERENCES public.subscriptions(id) ON DELETE SET NULL,
  payment_order_id UUID REFERENCES public.payment_orders(id) ON DELETE SET NULL,
  actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  source TEXT NOT NULL CHECK (source IN ('system', 'provider', 'super_admin')),
  action TEXT NOT NULL,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_subscription_audit_user_created
  ON public.subscription_audit_events(user_id, created_at DESC);

ALTER TABLE public.payment_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscription_audit_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.payment_orders FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.subscriptions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.payment_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.subscription_audit_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.payment_orders TO service_role;
GRANT ALL ON public.subscriptions TO service_role;
GRANT ALL ON public.payment_events TO service_role;
GRANT ALL ON public.subscription_audit_events TO service_role;

GRANT SELECT ON public.payment_orders TO authenticated;
GRANT SELECT ON public.subscriptions TO authenticated;

CREATE POLICY "Users can read own payment orders"
  ON public.payment_orders FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY "Users can read own subscriptions"
  ON public.subscriptions FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

-- There are intentionally no browser-role policies for provider events or the
-- subscription audit log. Trusted server code uses the service role for writes.

-- A definer function is required to row-lock a subscription without granting
-- browser users UPDATE privileges on billing rows. It derives the owner only
-- from auth.uid(), verifies business ownership, and scopes all reads/inserts to
-- that identity. Keep the fixed empty search_path and authenticated-only grant.
CREATE OR REPLACE FUNCTION public.create_qr_code_with_subscription_quota(
  p_business_id UUID,
  p_token TEXT,
  p_placement_name TEXT,
  p_headline TEXT,
  p_tagline TEXT,
  p_supporting_text TEXT,
  p_accent_color TEXT,
  p_template TEXT,
  p_preset TEXT,
  p_geometry TEXT,
  p_center_emblem TEXT,
  p_destination_mode TEXT
)
RETURNS public.qr_codes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_subscription public.subscriptions%ROWTYPE;
  v_qr public.qr_codes%ROWTYPE;
  v_created_count BIGINT;
  v_limit INTEGER;
  v_has_destination_mode BOOLEAN;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'UNAUTHENTICATED';
  END IF;

  IF p_destination_mode IS NULL OR p_destination_mode NOT IN ('direct', 'guided') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_DESTINATION_MODE';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.businesses b
    WHERE b.id = p_business_id AND b.owner_id = v_user_id
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'BUSINESS_NOT_OWNED';
  END IF;

  -- Lock the active subscription row so concurrent requests cannot both pass
  -- the quota count before either QR insert becomes visible.
  SELECT s.* INTO v_subscription
  FROM public.subscriptions s
  WHERE s.user_id = v_user_id
    AND s.status = 'active'
    AND s.period_start <= now()
    AND s.period_end > now()
  ORDER BY s.period_start DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    v_limit := CASE v_subscription.plan_key
      WHEN 'monthly' THEN 2
      WHEN 'annual' THEN 5
      ELSE NULL
    END;

    IF v_limit IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'UNKNOWN_SUBSCRIPTION_PLAN';
    END IF;

    SELECT count(*) INTO v_created_count
    FROM public.qr_codes q
    WHERE q.owner_id = v_user_id
      AND q.created_at >= v_subscription.period_start
      AND q.created_at < v_subscription.period_end;

    IF v_created_count >= v_limit THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'QR_QUOTA_EXCEEDED';
    END IF;
  END IF;

  -- The destination-mode migration is deployed independently in existing
  -- environments. Keep the existing guided fallback until it is present.
  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns c
    WHERE c.table_schema = 'public'
      AND c.table_name = 'qr_codes'
      AND c.column_name = 'destination_mode'
  ) INTO v_has_destination_mode;

  IF v_has_destination_mode THEN
    EXECUTE 'INSERT INTO public.qr_codes (
        business_id, owner_id, token, placement_name, headline, tagline,
        supporting_text, accent_color, template, preset, geometry,
        center_emblem, destination_mode, status, show_star_bar
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, ''active'', false
      ) RETURNING *'
      INTO v_qr
      USING p_business_id, v_user_id, p_token, p_placement_name, p_headline,
        p_tagline, p_supporting_text, p_accent_color, p_template, p_preset,
        p_geometry, p_center_emblem, p_destination_mode;
  ELSE
    IF p_destination_mode = 'direct' THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'QR_DESTINATION_MODE_MIGRATION_REQUIRED';
    END IF;

    EXECUTE 'INSERT INTO public.qr_codes (
        business_id, owner_id, token, placement_name, headline, tagline,
        supporting_text, accent_color, template, preset, geometry,
        center_emblem, status, show_star_bar
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, ''active'', false
      ) RETURNING *'
      INTO v_qr
      USING p_business_id, v_user_id, p_token, p_placement_name, p_headline,
        p_tagline, p_supporting_text, p_accent_color, p_template, p_preset,
        p_geometry, p_center_emblem;
  END IF;

  RETURN v_qr;
END;
$$;

REVOKE ALL ON FUNCTION public.create_qr_code_with_subscription_quota(
  UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_qr_code_with_subscription_quota(
  UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT
) TO authenticated;
