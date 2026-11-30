-- Update QR creation limits to match the confirmed plan entitlements:
-- monthly (₹99) allows 1 new QR code per period, annual (₹999) allows 3.
-- Replaces create_qr_code_with_subscription_quota from
-- 20261125000001_subscriptions_and_atomic_qr_quota.sql with an identical
-- body; only the two CASE limit values change (monthly 2 -> 1, annual 5 -> 3).
-- Run this file in the Supabase SQL editor; it is not applied automatically.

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
      WHEN 'monthly' THEN 1
      WHEN 'annual' THEN 3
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
