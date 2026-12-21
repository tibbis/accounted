-- Upstream 20261215211500 recreated notification_log_notification_type_check
-- without bookkeeping_digest. The fork still writes that type, so put it
-- back on top of the newest list (skv_declaration_reminder included).

ALTER TABLE public.notification_log
  DROP CONSTRAINT IF EXISTS notification_log_notification_type_check;
ALTER TABLE public.notification_log
  ADD CONSTRAINT notification_log_notification_type_check
  CHECK (notification_type IN (
    'tax_deadline',
    'invoice_due',
    'invoice_overdue',
    'period_locked',
    'period_year_closed',
    'invoice_sent',
    'receipt_extracted',
    'receipt_matched',
    'missing_underlag',
    'skv_kvittens',
    'skv_connection_expired',
    'payment_failed',
    'skv_declaration_reminder',
    'bookkeeping_digest'
  )) NOT VALID;
ALTER TABLE public.notification_log
  VALIDATE CONSTRAINT notification_log_notification_type_check;

CREATE UNIQUE INDEX IF NOT EXISTS idx_notification_log_bookkeeping_digest_dedup
  ON public.notification_log (user_id, reference_id)
  WHERE notification_type = 'bookkeeping_digest';

NOTIFY pgrst, 'reload schema';
