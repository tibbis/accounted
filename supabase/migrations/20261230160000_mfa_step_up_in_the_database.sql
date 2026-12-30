-- The database refuses a password-only session of a user who has a second
-- factor, not just the app.
-- pg-test: tests/pg/mfa-step-up-in-database.pg.test.ts
--
-- MFA is enforced in the middleware and requireAuth. Whoever knows only the
-- password of a user WITH a factor can still take an AAL1 token straight from
-- GoTrue and use it on /rest/v1, /storage/v1 and Realtime. 20261102200822
-- closed that for API keys; this closes it for the rest, with the same
-- definition of "assured": session_is_mfa_assured(). Users without a factor,
-- anon and the service role are unaffected.
--
-- PostgREST: one pre-request hook covers every table and every RPC,
-- SECURITY DEFINER ones included, which policies per table would not. It
-- wraps pre_request_statement_timeout() instead of restating it: that
-- function is replaced often, and a copy of the check inside it would be lost
-- the next time. The timeout it sets is transaction-local and survives the
-- wrapper.
--
-- Storage and Realtime do not run the hook, so they get RESTRICTIVE policies:
-- on storage.objects for SELECT and INSERT (no client role may UPDATE or
-- DELETE there: the archive is write-once, and no policy names those commands),
-- and for reads on the three published tables.
--
-- A lost factor is recovered by deleting its auth.mfa_factors row (or the
-- factor in the Supabase dashboard); the password alone then signs in again.

CREATE FUNCTION public.pre_request_gate()
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  PERFORM public.pre_request_statement_timeout();

  -- Two IFs, not one AND: Postgres checks EXECUTE on every function in an
  -- expression before evaluating any of it, and anon may not execute
  -- session_is_mfa_assured().
  IF current_user = 'authenticated' THEN
    IF NOT public.session_is_mfa_assured() THEN
      -- PostgREST answers PTxyz with HTTP status xyz.
      RAISE EXCEPTION 'MFA verification required' USING ERRCODE = 'PT403';
    END IF;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.pre_request_gate() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pre_request_gate() TO anon, authenticated, service_role;

CREATE POLICY objects_select_requires_mfa ON storage.objects
  AS RESTRICTIVE
  FOR SELECT
  TO authenticated
  USING ((SELECT public.session_is_mfa_assured()));

CREATE POLICY objects_insert_requires_mfa ON storage.objects
  AS RESTRICTIVE
  FOR INSERT
  TO authenticated
  WITH CHECK ((SELECT public.session_is_mfa_assured()));

CREATE POLICY transactions_select_requires_mfa ON public.transactions
  AS RESTRICTIVE
  FOR SELECT
  TO authenticated
  USING ((SELECT public.session_is_mfa_assured()));

CREATE POLICY pending_operations_select_requires_mfa ON public.pending_operations
  AS RESTRICTIVE
  FOR SELECT
  TO authenticated
  USING ((SELECT public.session_is_mfa_assured()));

CREATE POLICY invoice_inbox_items_select_requires_mfa ON public.invoice_inbox_items
  AS RESTRICTIVE
  FOR SELECT
  TO authenticated
  USING ((SELECT public.session_is_mfa_assured()));

ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.pre_request_gate';

NOTIFY pgrst, 'reload config';
NOTIFY pgrst, 'reload schema';
