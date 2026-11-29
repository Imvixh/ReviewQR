-- One-time, Super Admin-only sandbox test coupon accounting.
-- The plaintext code is never stored in the database.

ALTER TABLE public.payment_orders
  ADD COLUMN IF NOT EXISTS coupon_code_hash TEXT,
  ADD COLUMN IF NOT EXISTS discount_paise BIGINT NOT NULL DEFAULT 0;

ALTER TABLE public.payment_orders
  ADD CONSTRAINT payment_orders_coupon_hash_format
    CHECK (coupon_code_hash IS NULL OR coupon_code_hash ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT payment_orders_discount_nonnegative
    CHECK (discount_paise >= 0),
  ADD CONSTRAINT payment_orders_discount_with_coupon
    CHECK ((coupon_code_hash IS NULL AND discount_paise = 0) OR (coupon_code_hash IS NOT NULL AND discount_paise > 0));

-- Reserve the final amount and coupon atomically with the per-user pending order.
DROP FUNCTION IF EXISTS public.reserve_cashfree_payment_order(UUID, TEXT, TEXT, TEXT);
CREATE OR REPLACE FUNCTION public.reserve_cashfree_payment_order(
  p_user_id UUID,
  p_plan_key TEXT,
  p_idempotency_key TEXT,
  p_provider_order_id TEXT,
  p_amount_paise BIGINT,
  p_coupon_code_hash TEXT DEFAULT NULL
)
RETURNS SETOF public.payment_orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.payment_orders%ROWTYPE;
  v_regular_amount_paise BIGINT;
BEGIN
  IF p_user_id IS NULL
    OR p_plan_key IS NULL
    OR p_idempotency_key IS NULL
    OR p_provider_order_id IS NULL
    OR p_plan_key NOT IN ('monthly', 'annual')
    OR p_idempotency_key !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR p_provider_order_id !~ '^[A-Za-z0-9_-]{3,45}$'
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_PAYMENT_ORDER';
  END IF;

  v_regular_amount_paise := CASE p_plan_key WHEN 'monthly' THEN 9900 WHEN 'annual' THEN 99900 END;
  IF p_coupon_code_hash IS NULL THEN
    IF p_amount_paise <> v_regular_amount_paise THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_PAYMENT_AMOUNT';
    END IF;
  ELSIF p_coupon_code_hash !~ '^[0-9a-f]{64}$' OR p_amount_paise <> 100 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_ADMIN_TEST_COUPON_ORDER';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::TEXT, 0));

  SELECT * INTO v_order FROM public.payment_orders
  WHERE user_id = p_user_id AND idempotency_key = p_idempotency_key FOR UPDATE;
  IF FOUND THEN RETURN NEXT v_order; RETURN; END IF;

  UPDATE public.payment_orders SET status = 'cancelled', updated_at = pg_catalog.now()
  WHERE user_id = p_user_id AND status = 'pending'
    AND expires_at IS NOT NULL AND expires_at <= pg_catalog.now();

  IF EXISTS (
    SELECT 1 FROM public.subscriptions s WHERE s.user_id = p_user_id
      AND s.status = 'active' AND s.period_start <= pg_catalog.now()
      AND s.period_end > pg_catalog.now()
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'ACTIVE_SUBSCRIPTION_EXISTS';
  END IF;

  SELECT * INTO v_order FROM public.payment_orders
  WHERE user_id = p_user_id AND status = 'pending'
  ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
  IF FOUND THEN RETURN NEXT v_order; RETURN; END IF;

  INSERT INTO public.payment_orders (
    user_id, plan_key, amount_paise, coupon_code_hash, discount_paise,
    currency, provider, provider_order_id, status, idempotency_key, expires_at
  ) VALUES (
    p_user_id, p_plan_key, p_amount_paise, p_coupon_code_hash,
    v_regular_amount_paise - p_amount_paise, 'INR', 'cashfree',
    p_provider_order_id, 'pending', p_idempotency_key,
    pg_catalog.now() + INTERVAL '30 minutes'
  ) RETURNING * INTO v_order;

  RETURN NEXT v_order;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_cashfree_payment_order(UUID, TEXT, TEXT, TEXT, BIGINT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_cashfree_payment_order(UUID, TEXT, TEXT, TEXT, BIGINT, TEXT) TO service_role;

-- A single successful sandbox payment may consume this code. Failed or cancelled
-- orders do not consume it, so the Super Admin can retry the test.
CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_orders_admin_coupon_once
  ON public.payment_orders (coupon_code_hash)
  WHERE coupon_code_hash IS NOT NULL AND status = 'verified';
