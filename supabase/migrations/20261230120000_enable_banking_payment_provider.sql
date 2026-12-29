-- Enable Banking payment initiation: payment orders may name enable_banking
-- as well as open_payments, and the signing claim accepts both.
-- pg-test: covered-by tests/pg/payment-orders-enable-banking.pg.test.ts

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT conrelid::regclass AS tbl, conname
      FROM pg_constraint
     WHERE conrelid IN ('public.payment_orders'::regclass, 'public.payment_order_batches'::regclass)
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%open_payments%'
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.conname);
  END LOOP;
END $$;

ALTER TABLE public.payment_order_batches
  ADD CONSTRAINT payment_order_batches_provider_check
  CHECK (provider IN ('open_payments', 'enable_banking'));

ALTER TABLE public.payment_orders
  ADD CONSTRAINT payment_orders_provider_check
  CHECK (provider IS NULL OR provider IN ('open_payments', 'enable_banking'));

-- Owner reimbursement payee: the private account a 2893 payout is sent to.
ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS owner_payout_name text,
  ADD COLUMN IF NOT EXISTS owner_payout_clearing text,
  ADD COLUMN IF NOT EXISTS owner_payout_account text;

CREATE OR REPLACE FUNCTION public.claim_payment_orders_for_signing(
  p_company_id uuid,
  p_order_ids  uuid[],
  p_provider   text,
  p_user_id    uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_jwt_role    text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '');
  v_actor       uuid := COALESCE(p_user_id, auth.uid());
  v_caller_role text;
  v_ids         uuid[];
  v_details     jsonb;
  v_count       integer;
  v_total       numeric;
  v_currency    text;
  v_batch       public.payment_order_batches%ROWTYPE;
  v_orders      jsonb;
BEGIN
  IF v_jwt_role IN ('anon', 'authenticated') THEN
    IF NOT public.caller_is_company_member(p_company_id) THEN
      RAISE EXCEPTION 'unauthorized: caller is not a member of company %', p_company_id
        USING ERRCODE = '42501';
    END IF;
    v_actor := auth.uid();
  END IF;
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'unauthorized: no actor' USING ERRCODE = '42501';
  END IF;
  SELECT cm.role INTO v_caller_role
    FROM public.company_members cm
   WHERE cm.company_id = p_company_id AND cm.user_id = v_actor;
  IF v_caller_role IS NULL OR v_caller_role NOT IN ('owner', 'admin', 'member') THEN
    RAISE EXCEPTION 'unauthorized: caller has no write role in company %', p_company_id
      USING ERRCODE = '42501';
  END IF;

  SELECT array_agg(DISTINCT x) INTO v_ids FROM unnest(p_order_ids) AS x WHERE x IS NOT NULL;
  IF v_ids IS NULL OR p_provider IS NULL OR p_provider NOT IN ('open_payments', 'enable_banking') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'invalid_payload', 'details', 'orders and a known provider are required');
  END IF;

  -- Invoices first, then orders, the order every writer that touches both
  -- takes them in (an invoice UPDATE firing
  -- cancel_open_payment_orders_for_closed_invoice, create_payment_orders, the
  -- rebatch, the settlement triggers): two of them wait for each other in
  -- turn instead of each holding what the other needs.
  PERFORM si.id
     FROM public.supplier_invoices si
    WHERE si.company_id = p_company_id
      AND si.id IN (SELECT po.supplier_invoice_id FROM public.payment_orders po
                     WHERE po.company_id = p_company_id AND po.id = ANY(v_ids))
    ORDER BY si.id
    FOR UPDATE;
  PERFORM po.id
     FROM public.payment_orders po
    WHERE po.company_id = p_company_id AND po.id = ANY(v_ids)
    ORDER BY po.id
    FOR UPDATE;

  SELECT jsonb_agg(x.id) INTO v_details
    FROM unnest(v_ids) AS x(id)
   WHERE NOT EXISTS (SELECT 1 FROM public.payment_orders po WHERE po.id = x.id AND po.company_id = p_company_id);
  IF v_details IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'not_found', 'details', v_details);
  END IF;

  SELECT jsonb_agg(jsonb_build_object('id', po.id, 'status', po.status)) INTO v_details
    FROM public.payment_orders po
   WHERE po.company_id = p_company_id AND po.id = ANY(v_ids) AND po.status <> 'approved';
  IF v_details IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'not_approved', 'details', v_details);
  END IF;

  IF (SELECT count(DISTINCT po.cash_account_id) FROM public.payment_orders po
       WHERE po.company_id = p_company_id AND po.id = ANY(v_ids)) > 1 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'mixed_accounts', 'details', 'one signing pays from one account');
  END IF;
  IF (SELECT count(DISTINCT po.currency) FROM public.payment_orders po
       WHERE po.company_id = p_company_id AND po.id = ANY(v_ids)) > 1 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'mixed_currency', 'details', 'one signing pays in one currency');
  END IF;

  -- Still owed: the payable list matches PAYABLE_SUPPLIER_INVOICE_STATUSES.
  SELECT jsonb_agg(jsonb_build_object(
           'id', po.id,
           'supplier_invoice_id', po.supplier_invoice_id,
           'reason', CASE WHEN si.is_credit_note THEN 'credit_note'
                          WHEN si.status NOT IN ('registered', 'approved', 'partially_paid', 'overdue') THEN 'not_payable'
                          ELSE 'amount_exceeds_remaining' END))
    INTO v_details
    FROM public.payment_orders po
    JOIN public.supplier_invoices si ON si.id = po.supplier_invoice_id AND si.company_id = po.company_id
   WHERE po.company_id = p_company_id
     AND po.id = ANY(v_ids)
     AND (si.is_credit_note
          OR si.status NOT IN ('registered', 'approved', 'partially_paid', 'overdue')
          OR po.amount > si.remaining_amount + 0.005);
  IF v_details IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ineligible', 'details', v_details);
  END IF;

  SELECT count(*), round(sum(po.amount), 2), min(po.currency)
    INTO v_count, v_total, v_currency
    FROM public.payment_orders po
   WHERE po.company_id = p_company_id AND po.id = ANY(v_ids);

  INSERT INTO public.payment_order_batches
    (company_id, user_id, provider, signing_target, status, order_count, total_amount, currency)
  VALUES
    (p_company_id, v_actor, p_provider, CASE WHEN v_count > 1 THEN 'basket' ELSE 'payment' END,
     'created', v_count, v_total, v_currency)
  RETURNING * INTO v_batch;

  -- An order claimed before (its payment cancelled at the bank, or never
  -- sent) gets a new end-to-end id: a bank may refuse a repeated one. The
  -- event keeps the old id first, so a debit that still carries it settles.
  INSERT INTO public.payment_order_events (company_id, payment_order_id, batch_id, event_type, from_status, to_status, actor_user_id, detail)
  SELECT p_company_id, po.id, v_batch.id, 'submitted', 'approved', 'submitted', v_actor,
         CASE WHEN po.submitted_at IS NOT NULL
              THEN jsonb_build_object('previous_end_to_end_id', po.end_to_end_id)
              ELSE '{}'::jsonb END
    FROM public.payment_orders po
   WHERE po.company_id = p_company_id AND po.id = ANY(v_ids);

  UPDATE public.payment_orders po
     SET status = 'submitted',
         provider = p_provider,
         batch_id = v_batch.id,
         submitted_by = v_actor,
         submitted_at = now(),
         end_to_end_id = CASE WHEN po.submitted_at IS NOT NULL
                              THEN 'ACC' || replace(gen_random_uuid()::text, '-', '')
                              ELSE po.end_to_end_id END,
         -- A new attempt starts without the last one's answer (rule 1).
         provider_error_code = NULL,
         provider_error_message = NULL
   WHERE po.company_id = p_company_id AND po.id = ANY(v_ids);

  SELECT jsonb_agg(to_jsonb(po) ORDER BY po.id) INTO v_orders
    FROM public.payment_orders po
   WHERE po.company_id = p_company_id AND po.id = ANY(v_ids);

  RETURN jsonb_build_object('ok', true, 'batch', to_jsonb(v_batch), 'orders', v_orders);
END;
$function$;


REVOKE ALL ON FUNCTION public.claim_payment_orders_for_signing(uuid, uuid[], text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_payment_orders_for_signing(uuid, uuid[], text, uuid) TO service_role;
