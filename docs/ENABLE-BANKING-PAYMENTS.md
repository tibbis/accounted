# Pay through Enable Banking

Accounted can start Swedish domestic payments and Bankgiro payments with the same Enable Banking application that already reads the bank feed. The person clicks Pay, Accounted sends them to the bank, and they sign with BankID. SEB supports that redirect.

**Off by default.** Enable Banking starts payments in production only for a company that holds a PISP licence, so the bank feed's credentials alone do not switch this on. It is used when `ENABLE_BANKING_PAYMENTS_ENABLED=true` and the installation has its own Enable Banking credentials. Otherwise, if `GNUBOK_CONNECTOR_KEY` is set, payments still go through Accounted Connect.

## Enable Banking control panel

1. Open the application that already syncs SEB.
2. Turn on payment initiation (PIS) for that application. Account information alone cannot start a payment.
3. Add this redirect URL next to the existing bank-feed callback:
   - `https://accounting.helle.cc/api/payments/enable-banking/return`
   - Keep `https://accounting.helle.cc/api/extensions/enable-banking/callback` for connecting and renewing the feed.
4. Production access needs Enable Banking's production approval. The sandbox API is `https://api.tilisy.com`.

## Environment

Reuse the bank-feed variables and add the switch. No new secret is required.

| Variable | Role |
| --- | --- |
| `ENABLE_BANKING_PAYMENTS_ENABLED` | `true` switches payments on. Anything else, or unset, leaves them off; the bank feed is not affected |
| `ENABLE_BANKING_APP_ID` or `ENABLE_BANKING_APP_ID_PRODUCTION` | Application id, the JWT `kid` |
| `ENABLE_BANKING_PRIVATE_KEY` or `ENABLE_BANKING_PRIVATE_KEY_PRODUCTION` | Base64-encoded PEM private key |
| `ENABLE_BANKING_API_URL` or `ENABLE_BANKING_API_URL_PRODUCTION` | `https://api.enablebanking.com` in production |
| `NEXT_PUBLIC_APP_URL` | Must be `https://accounting.helle.cc` so the return URL matches the control panel |
| `OPENPAYMENTS_COMPANY_IDS` | Unset: paid `bank_sync` companies. `*` opens payments for every company, including a self-hosted install with no paid plan |

`GNUBOK_CONNECTOR_KEY` is only needed for the Connect fallback.

## Database

Apply `supabase/migrations/20261230120000_enable_banking_payment_provider.sql` after the upstream migrations from the sync PR. It lets payment orders name `enable_banking` and stores the owner's private account for reimbursements.

## What the owner does

1. Confirm the SEB feed is connected for the paying company.
2. Prepare a supplier invoice payment with Pay.
3. Approve the draft under Betalningar and sign. The browser goes to SEB. After BankID it returns to Betalningar.

Enable Banking signs one payment at a time. Several selected payments are signed one after another. An unsigned payment is not cancelled by Enable Banking's delete call; cancel it in the online bank if the bank still holds it.

## Paying the owner's expenses

**Betala ut utlägg** on Utlägg does not use Enable Banking. It downloads a pain.001 file that pays the 2893 balance to the owner's private account, which is saved for the next time. Upload and sign the file in the online bank. The file books nothing: when the bank row arrives and equals the owner's unpaid expenses, Accounted offers to book it as the repayment, debit 2893 and credit the bank account.
