-- Cashfree Payment Gateway checkout support for manually renewed plans.
-- This migration is additive; it does not create or modify a hosted database.

ALTER TABLE public.payment_orders
  ADD COLUMN IF NOT EXISTS payment_session_id TEXT;

-- Reserve at most one pending Cashfree order per user. The user-scoped advisory
-- lock below makes checkout retries and simultaneous requests deterministic.
CREATE OR REPLACE FUNCTION public.reserve_cashfree_payment_order(
  p_user_id UUID,
  p_plan_key TEXT,
  p_idempotency_key TEXT,
  p_provider_order_id TEXT
)
RETURNS SETOF public.payment_orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.payment_orders%ROWTYPE;
  v_amount_paise BIGINT;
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

  v_amount_paise := CASE p_plan_key
    WHEN 'monthly' THEN 9900
    WHEN 'annual' THEN 99900
  END;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::TEXT, 0));

  SELECT * INTO v_order
  FROM public.payment_orders
  WHERE user_id = p_user_id AND idempotency_key = p_idempotency_key
  FOR UPDATE;
  IF FOUND THEN
    RETURN NEXT v_order;
    RETURN;
  END IF;

  UPDATE public.payment_orders
  SET status = 'cancelled', updated_at = pg_catalog.now()
  WHERE user_id = p_user_id
    AND status = 'pending'
    AND expires_at IS NOT NULL
    AND expires_at <= pg_catalog.now();

  IF EXISTS (
    SELECT 1 FROM public.subscriptions s
    WHERE s.user_id = p_user_id
      AND s.status = 'active'
      AND s.period_start <= pg_catalog.now()
      AND s.period_end > pg_catalog.now()
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'ACTIVE_SUBSCRIPTION_EXISTS';
  END IF;

  SELECT * INTO v_order
  FROM public.payment_orders
  WHERE user_id = p_user_id AND status = 'pending'
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;
  IF FOUND THEN
    RETURN NEXT v_order;
    RETURN;
  END IF;

  INSERT INTO public.payment_orders (
    user_id, plan_key, amount_paise, currency, provider,
    provider_order_id, status, idempotency_key, expires_at
  ) VALUES (
    p_user_id, p_plan_key, v_amount_paise, 'INR', 'cashfree',
    p_provider_order_id, 'pending', p_idempotency_key,
    pg_catalog.now() + INTERVAL '30 minutes'
  )
  RETURNING * INTO v_order;

  RETURN NEXT v_order;
END;
$$;

CREATE OR REPLACE FUNCTION public.process_cashfree_payment_event(
  p_provider_event_id TEXT,
  p_event_type TEXT,
  p_provider_order_id TEXT,
  p_provider_payment_id TEXT,
  p_payment_status TEXT,
  p_amount_paise BIGINT,
  p_currency TEXT,
  p_event_time TIMESTAMPTZ,
  p_metadata JSONB DEFAULT '{}'::JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.payment_orders%ROWTYPE;
  v_event_id UUID;
  v_event_inserted UUID;
  v_period_start TIMESTAMPTZ;
  v_period_end TIMESTAMPTZ;
BEGIN
  IF p_provider_event_id IS NULL OR p_provider_event_id = ''
    OR p_provider_order_id IS NULL OR p_provider_order_id = ''
    OR p_event_type IS NULL OR p_event_type = ''
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_PROVIDER_EVENT';
  END IF;

  SELECT * INTO v_order
  FROM public.payment_orders
  WHERE provider = 'cashfree' AND provider_order_id = p_provider_order_id
  FOR UPDATE;

  INSERT INTO public.payment_events (
    provider, provider_event_id, payment_order_id, event_type,
    verification_status, processing_status, metadata
  ) VALUES (
    'cashfree', p_provider_event_id, v_order.id, p_event_type,
    'verified', 'received', COALESCE(p_metadata, '{}'::JSONB)
  )
  ON CONFLICT (provider, provider_event_id) DO NOTHING
  RETURNING id INTO v_event_inserted;

  IF v_event_inserted IS NULL THEN
    RETURN jsonb_build_object('status', 'duplicate');
  END IF;
  v_event_id := v_event_inserted;

  IF v_order.id IS NULL THEN
    UPDATE public.payment_events
    SET processing_status = 'ignored', processed_at = pg_catalog.now()
    WHERE id = v_event_id;
    RETURN jsonb_build_object('status', 'unmatched');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_order.user_id::TEXT, 0));

  IF p_event_type LIKE 'REFUND_%' OR p_event_type LIKE 'CHARGEBACK_%' OR p_event_type LIKE 'DISPUTE_%' THEN
    UPDATE public.payment_orders
    SET status = 'needs_review', updated_at = pg_catalog.now()
    WHERE id = v_order.id AND status = 'verified';
    UPDATE public.payment_events
    SET verification_status = 'needs_review', processing_status = 'ignored', processed_at = pg_catalog.now()
    WHERE id = v_event_id;
    INSERT INTO public.subscription_audit_events (
      user_id, payment_order_id, source, action, reason, metadata
    ) VALUES (
      v_order.user_id, v_order.id, 'provider', 'refund_or_dispute_needs_review',
      'Refund and dispute entitlement rules require manual review.',
      jsonb_build_object('provider_event_id', p_provider_event_id, 'event_type', p_event_type)
    );
    RETURN jsonb_build_object('status', 'needs_review');
  END IF;

  IF p_amount_paise IS NULL OR p_amount_paise <> v_order.amount_paise
    OR p_currency IS DISTINCT FROM v_order.currency
  THEN
    UPDATE public.payment_orders
    SET status = 'needs_review', updated_at = pg_catalog.now()
    WHERE id = v_order.id AND status <> 'verified';

    UPDATE public.payment_events
    SET verification_status = 'needs_review', processing_status = 'ignored', processed_at = pg_catalog.now()
    WHERE id = v_event_id;

    INSERT INTO public.subscription_audit_events (
      user_id, payment_order_id, source, action, reason, metadata
    ) VALUES (
      v_order.user_id, v_order.id, 'provider', 'payment_needs_review',
      'Cashfree payment amount or currency did not match the server order.',
      jsonb_build_object('provider_event_id', p_provider_event_id, 'received_amount_paise', p_amount_paise, 'received_currency', p_currency)
    );
    RETURN jsonb_build_object('status', 'needs_review');
  END IF;

  IF p_event_type = 'PAYMENT_SUCCESS_WEBHOOK' AND p_payment_status = 'SUCCESS' THEN
    IF p_provider_payment_id IS NULL OR p_provider_payment_id = '' THEN
      UPDATE public.payment_orders SET status = 'needs_review', updated_at = pg_catalog.now()
      WHERE id = v_order.id AND status <> 'verified';
      UPDATE public.payment_events SET verification_status = 'needs_review', processing_status = 'ignored', processed_at = pg_catalog.now()
      WHERE id = v_event_id;
      RETURN jsonb_build_object('status', 'needs_review');
    END IF;

    IF v_order.status = 'verified' THEN
      IF v_order.provider_payment_id = p_provider_payment_id THEN
        UPDATE public.payment_events SET processing_status = 'processed', processed_at = pg_catalog.now()
        WHERE id = v_event_id;
        RETURN jsonb_build_object('status', 'already_verified');
      END IF;

      UPDATE public.payment_orders SET status = 'needs_review', updated_at = pg_catalog.now()
      WHERE id = v_order.id;
      UPDATE public.payment_events SET verification_status = 'needs_review', processing_status = 'ignored', processed_at = pg_catalog.now()
      WHERE id = v_event_id;
      INSERT INTO public.subscription_audit_events (
        user_id, payment_order_id, source, action, reason, metadata
      ) VALUES (
        v_order.user_id, v_order.id, 'provider', 'duplicate_success_needs_review',
        'A second successful Cashfree payment was reported for an already verified order.',
        jsonb_build_object('provider_event_id', p_provider_event_id, 'provider_payment_id', p_provider_payment_id)
      );
      RETURN jsonb_build_object('status', 'needs_review');
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.subscriptions s
      WHERE s.user_id = v_order.user_id
        AND s.status = 'active'
        AND s.period_start <= pg_catalog.now()
        AND s.period_end > pg_catalog.now()
    ) THEN
      UPDATE public.payment_orders SET status = 'needs_review', updated_at = pg_catalog.now()
      WHERE id = v_order.id;
      UPDATE public.payment_events SET verification_status = 'needs_review', processing_status = 'ignored', processed_at = pg_catalog.now()
      WHERE id = v_event_id;
      INSERT INTO public.subscription_audit_events (
        user_id, payment_order_id, source, action, reason, metadata
      ) VALUES (
        v_order.user_id, v_order.id, 'provider', 'payment_needs_review',
        'Another active subscription exists for this account.',
        jsonb_build_object('provider_event_id', p_provider_event_id, 'provider_payment_id', p_provider_payment_id)
      );
      RETURN jsonb_build_object('status', 'needs_review');
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.payment_orders other_order
      WHERE other_order.provider = 'cashfree'
        AND other_order.provider_payment_id = p_provider_payment_id
        AND other_order.id <> v_order.id
    ) THEN
      UPDATE public.payment_orders SET status = 'needs_review', updated_at = pg_catalog.now()
      WHERE id = v_order.id;
      UPDATE public.payment_events SET verification_status = 'needs_review', processing_status = 'ignored', processed_at = pg_catalog.now()
      WHERE id = v_event_id;
      RETURN jsonb_build_object('status', 'needs_review');
    END IF;

    UPDATE public.payment_orders
    SET status = 'verified', provider_payment_id = p_provider_payment_id,
        verified_at = COALESCE(p_event_time, pg_catalog.now()), updated_at = pg_catalog.now()
    WHERE id = v_order.id;

    UPDATE public.subscriptions
    SET status = 'expired', updated_at = pg_catalog.now()
    WHERE user_id = v_order.user_id AND status = 'active' AND period_end <= pg_catalog.now();

    v_period_start := pg_catalog.now();
    v_period_end := CASE v_order.plan_key
      WHEN 'monthly' THEN v_period_start + INTERVAL '1 month'
      WHEN 'annual' THEN v_period_start + INTERVAL '1 year'
      ELSE NULL
    END;

    IF v_period_end IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'UNKNOWN_SUBSCRIPTION_PLAN';
    END IF;

    INSERT INTO public.subscriptions (
      user_id, plan_key, status, period_start, period_end, provider, payment_order_id
    ) VALUES (
      v_order.user_id, v_order.plan_key, 'active', v_period_start, v_period_end,
      'cashfree', v_order.id
    );

    UPDATE public.payment_events SET processing_status = 'processed', processed_at = pg_catalog.now()
    WHERE id = v_event_id;

    INSERT INTO public.subscription_audit_events (
      user_id, subscription_id, payment_order_id, source, action, reason, metadata
    ) SELECT
      v_order.user_id, s.id, v_order.id, 'provider', 'subscription_activated',
      'Cashfree payment verified server-side.',
      jsonb_build_object('provider_event_id', p_provider_event_id, 'provider_order_id', p_provider_order_id, 'provider_payment_id', p_provider_payment_id)
    FROM public.subscriptions s WHERE s.payment_order_id = v_order.id;

    RETURN jsonb_build_object('status', 'verified');
  END IF;

  IF p_event_type = 'PAYMENT_FAILED_WEBHOOK' AND p_payment_status = 'FAILED' THEN
    UPDATE public.payment_orders SET status = 'failed', updated_at = pg_catalog.now()
    WHERE id = v_order.id AND status = 'pending';
  ELSIF p_event_type = 'PAYMENT_USER_DROPPED_WEBHOOK' AND p_payment_status = 'USER_DROPPED' THEN
    UPDATE public.payment_orders SET status = 'cancelled', updated_at = pg_catalog.now()
    WHERE id = v_order.id AND status = 'pending';
  ELSE
    UPDATE public.payment_events SET processing_status = 'ignored', processed_at = pg_catalog.now()
    WHERE id = v_event_id;
    RETURN jsonb_build_object('status', 'ignored');
  END IF;

  UPDATE public.payment_events SET processing_status = 'processed', processed_at = pg_catalog.now()
  WHERE id = v_event_id;
  RETURN jsonb_build_object('status', 'processed');
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_cashfree_payment_order(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_cashfree_payment_order(UUID, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.process_cashfree_payment_event(TEXT, TEXT, TEXT, TEXT, TEXT, BIGINT, TEXT, TIMESTAMPTZ, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_cashfree_payment_event(TEXT, TEXT, TEXT, TEXT, TEXT, BIGINT, TEXT, TIMESTAMPTZ, JSONB) TO service_role;
