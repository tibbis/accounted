/**
 * Enable Banking adapter for PaymentInitiationProvider.
 *
 * Payment initiation at Enable Banking is one redirect: POST /payments returns
 * the bank's page, the person signs there with BankID, and the browser comes
 * back to Accounted. There is no QR and no decoupled BankID in this adapter,
 * so the signing dialog offers the bank link.
 *
 * Create stores the authorisation URL in process memory keyed by payment id.
 * startSigning returns that URL. The return route maps Enable Banking's
 * state/error query onto the existing /payments?signing=&result= resume.
 */

import { hasSigningCredentials } from '@/lib/connect/upstreams/enable-banking-jwt'
import { globalSingleton } from '@/lib/global-singleton'
import { roundOre } from '@/lib/money'
import type { PaymentOrderStatus } from '@/lib/payments/orders/status'
import {
  PAYMENT_NOT_FOUND,
  PaymentProviderError,
  registerPaymentInitiationProviderIfAbsent,
  type BankSigningCapabilities,
  type CreatedPayment,
  type PaymentCancelResult,
  type PaymentInitiationProvider,
  type PaymentInstruction,
  type PaymentPartyContext,
  type ProviderPaymentState,
  type SigningProgress,
  type SigningRedirectReturn,
  type SigningTarget,
  type StartedSigning,
} from './provider'
import {
  createEnableBankingPaymentsClient,
  type EnableBankingPaymentsClient,
} from './enable-banking-client'

const ASPSP_BY_BIC: Record<string, string> = {
  ESSESESS: 'SEB',
  SWEDSESS: 'Swedbank',
  HANDSESS: 'Handelsbanken',
  NDEASESS: 'Nordea',
  DABASESX: 'Danske Bank',
  ELLFSESS: 'Länsförsäkringar Bank',
}

interface PendingAuthorisation {
  url: string
  returnUrl: string | null
  returnState: string | null
}

const pending = globalSingleton('enableBankingPaymentAuthorisations', () => new Map<string, PendingAuthorisation>())

export function enableBankingPaymentReturnUrl(appUrl = process.env.NEXT_PUBLIC_APP_URL || ''): string {
  return `${appUrl.replace(/\/$/, '')}/api/payments/enable-banking/return`
}

export function aspspNameForBic(bic: string): string | null {
  const key = bic.replace(/\s/g, '').toUpperCase()
  return ASPSP_BY_BIC[key] ?? ASPSP_BY_BIC[key.slice(0, 8)] ?? null
}

export function mapEnableBankingPaymentStatus(status: string): PaymentOrderStatus {
  switch (status) {
    case 'RCVD':
    case 'PDNG':
    case 'ACTC':
      return 'submitted'
    case 'ACCP':
    case 'ACSP':
    case 'ACWC':
    case 'ACWP':
    case 'ACSC':
    case 'PART':
      return 'accepted'
    case 'ACCC':
      return 'executed'
    case 'RJCT':
      return 'rejected'
    case 'CANC':
    case 'ACCR':
      return 'cancelled'
    default:
      return 'submitted'
  }
}

function wireAmount(amount: number): string {
  const rounded = roundOre(amount)
  const negative = rounded < 0
  const [whole, frac = ''] = String(Math.abs(rounded)).split('.')
  return `${negative ? '-' : ''}${whole}.${(frac + '00').slice(0, 2)}`
}

function creditorAccount(payee: PaymentInstruction['payee']): { scheme_name: string; identification: string } {
  if (payee.type === 'bankgiro') return { scheme_name: 'BGNR', identification: payee.bankgiro.replace(/\D/g, '') }
  if (payee.type === 'plusgiro') return { scheme_name: 'PGNR', identification: payee.plusgiro.replace(/\D/g, '') }
  if (payee.type === 'iban') return { scheme_name: 'IBAN', identification: payee.iban.replace(/\s/g, '') }
  return { scheme_name: 'BBAN', identification: `${payee.clearing}${payee.account}`.replace(/\D/g, '') }
}

function paymentType(payee: PaymentInstruction['payee']): 'DOMESTIC' | 'DOMESTIC_SE_GIRO' {
  return payee.type === 'bankgiro' || payee.type === 'plusgiro' ? 'DOMESTIC_SE_GIRO' : 'DOMESTIC'
}

function debtorAccount(instruction: PaymentInstruction): { scheme_name: string; identification: string } | undefined {
  if (instruction.debtor.iban) return { scheme_name: 'IBAN', identification: instruction.debtor.iban.replace(/\s/g, '') }
  if (instruction.debtor.bban) return { scheme_name: 'BBAN', identification: instruction.debtor.bban.replace(/\s/g, '') }
  return undefined
}

export interface EnableBankingPaymentsProviderDeps {
  client?: EnableBankingPaymentsClient
  available?: () => boolean
}

export function createEnableBankingPaymentsProvider(
  deps: EnableBankingPaymentsProviderDeps = {},
): PaymentInitiationProvider {
  const client = deps.client ?? createEnableBankingPaymentsClient()
  const available = deps.available ?? enableBankingPaymentsSwitchedOn

  async function readState(providerPaymentId: string): Promise<ProviderPaymentState> {
    const payment = await client.getPayment(providerPaymentId)
    const reason = payment.status_reason_information?.status_reason_code
    return {
      providerStatus: payment.status,
      status: mapEnableBankingPaymentStatus(payment.status),
      messages: reason ? [reason] : [],
      ...(reason && (payment.status === 'RJCT' || payment.status === 'CANC') ? { refusalCode: reason } : {}),
    }
  }

  return {
    id: 'enable_banking',

    isAvailableFor() {
      return available()
    },

    async createPayment(ctx: PaymentPartyContext, instruction: PaymentInstruction): Promise<CreatedPayment> {
      if (instruction.fxQuoteId) {
        throw new PaymentProviderError('Enable Banking payments here are Swedish domestic only', 'CROSS_BORDER_UNSUPPORTED', false)
      }
      const aspsp = aspspNameForBic(ctx.debtorBic)
      if (!aspsp) {
        throw new PaymentProviderError(`No Enable Banking ASPSP is known for BIC ${ctx.debtorBic}`, 'ASPSP_UNKNOWN', false)
      }
      const created = await client.createPayment({
        payment_type: paymentType(instruction.payee),
        payment_request: {
          debtor_account: debtorAccount(instruction),
          credit_transfer_transaction: [
            {
              beneficiary: {
                creditor: { name: instruction.payee.name },
                creditor_account: creditorAccount(instruction.payee),
              },
              instructed_amount: { amount: wireAmount(instruction.amount), currency: instruction.currency },
              payment_id: { end_to_end_id: instruction.endToEndId },
              requested_execution_date: instruction.requestedExecutionDate,
              ...(instruction.reference.type === 'ocr'
                ? { reference_number: instruction.reference.value }
                : { remittance_information: [instruction.reference.value] }),
            },
          ],
        },
        aspsp: { name: aspsp, country: 'SE' },
        state: instruction.endToEndId,
        redirect_url: enableBankingPaymentReturnUrl(),
        psu_type: ctx.accountContext === 'private' ? 'personal' : 'business',
        language: 'sv',
        psu_id: ctx.companyId,
      })
      if (!created?.payment_id || !created.url) {
        throw new PaymentProviderError('Enable Banking created a payment without an id or redirect URL', 'PAYMENT_REFUSED', false, null, true)
      }
      pending.set(created.payment_id, { url: created.url, returnUrl: null, returnState: null })
      return {
        providerPaymentId: created.payment_id,
        product: paymentType(instruction.payee),
        providerStatus: created.status || 'RCVD',
        status: mapEnableBankingPaymentStatus(created.status || 'RCVD'),
        messages: [],
      }
    },

    getPaymentState(_ctx, providerPaymentId) {
      return readState(providerPaymentId)
    },

    async createSigningBasket() {
      throw new PaymentProviderError('Enable Banking signs one payment at a time', 'PAYMENT_SIGNING_BASKET_UNSUPPORTED', false)
    },

    async startSigning(_ctx, target: SigningTarget, method, redirect?: SigningRedirectReturn | null): Promise<StartedSigning> {
      if (target.kind !== 'payment') {
        throw new PaymentProviderError('Enable Banking signs one payment at a time', 'PAYMENT_SIGNING_BASKET_UNSUPPORTED', false)
      }
      if (method !== 'redirect') {
        throw new PaymentProviderError('Enable Banking signing is a redirect to the bank', 'PAYMENT_SIGNING_REDIRECT_UNSUPPORTED', false)
      }
      const held = pending.get(target.providerPaymentId)
      if (!held) {
        throw new PaymentProviderError('The Enable Banking authorisation URL is no longer held', 'PAYMENT_NOT_FOUND', false)
      }
      if (redirect) {
        held.returnUrl = redirect.returnUrl
        held.returnState = redirect.returnState
      }
      return {
        providerAuthorisationId: target.providerPaymentId,
        method: 'redirect',
        state: 'pending',
        challenge: {
          approach: 'redirect',
          autostartToken: null,
          qrData: null,
          qrImage: null,
          redirectUrl: held.url,
        },
        failureCode: null,
        step: 'sign',
      }
    },

    async pollSigning(_ctx, target, providerAuthorisationId): Promise<SigningProgress> {
      const paymentId = target.kind === 'payment' ? target.providerPaymentId : providerAuthorisationId
      try {
        const state = await readState(paymentId)
        if (state.status === 'rejected' || state.status === 'failed' || state.status === 'cancelled') {
          return { state: 'failed', challenge: null, failureCode: state.refusalCode ?? state.providerStatus, step: 'sign' }
        }
        if (state.status === 'submitted') {
          const held = pending.get(paymentId)
          return {
            state: 'pending',
            challenge: held
              ? { approach: 'redirect', autostartToken: null, qrData: null, qrImage: null, redirectUrl: held.url }
              : null,
            failureCode: null,
            step: 'sign',
          }
        }
        return { state: 'finalised', challenge: null, failureCode: null, step: 'sign' }
      } catch (error) {
        if (error instanceof PaymentProviderError && error.code === PAYMENT_NOT_FOUND) {
          return { state: 'failed', challenge: null, failureCode: PAYMENT_NOT_FOUND, step: 'sign' }
        }
        throw error
      }
    },

    async cancelPayment(_ctx, providerPaymentId): Promise<PaymentCancelResult> {
      let current: ProviderPaymentState | null = null
      try {
        current = await readState(providerPaymentId)
      } catch (error) {
        if (!(error instanceof PaymentProviderError && error.code === PAYMENT_NOT_FOUND)) throw error
      }
      if (current?.status === 'cancelled') {
        return { outcome: 'cancelled', providerStatus: current.providerStatus, unsigned: true }
      }
      if (current && (current.status === 'accepted' || current.status === 'executed')) {
        return { outcome: 'too_late', providerStatus: current.providerStatus }
      }
      // DELETE removes a finished or failed payment at Enable Banking. An
      // unsigned payment that is still open is not cancelled by that call, so
      // the answer stays not_cancelled unless the bank already reports CANC.
      if (current && (current.status === 'rejected' || current.status === 'failed')) {
        try {
          await client.deletePayment(providerPaymentId)
        } catch {
          // The payment already ended; a failed delete does not change that.
        }
        return { outcome: 'not_cancelled', providerStatus: current.providerStatus }
      }
      return {
        outcome: 'not_cancelled',
        providerStatus: current?.providerStatus ?? null,
        unsigned: current?.status === 'submitted',
      }
    },

    async getBankCapabilities(ctx): Promise<BankSigningCapabilities> {
      return {
        decoupled: false,
        redirect: aspspNameForBic(ctx.debtorBic) !== null,
        basket: { supported: false, maxPayments: 1 },
        crossBorder: false,
      }
    },

    async createFxQuote() {
      throw new PaymentProviderError('Enable Banking payments here are Swedish domestic only', 'CROSS_BORDER_UNSUPPORTED', false)
    },

    async getCompanyVerification() {
      return { status: 'valid', validUntil: null }
    },

    async startCompanyVerification() {
      return { url: process.env.NEXT_PUBLIC_APP_URL || '/' }
    },
  }
}

export function rememberEnableBankingReturn(paymentId: string): PendingAuthorisation | null {
  return pending.get(paymentId) ?? null
}

export function findEnableBankingPaymentIdByState(state: string): string | null {
  for (const [paymentId, held] of pending.entries()) {
    if (held.returnState === state) return paymentId
  }
  return null
}

/**
 * Off unless asked for. Enable Banking starts payments in production only for
 * a company with a PISP licence, so credentials for the bank feed must not
 * switch payments on.
 */
function enableBankingPaymentsSwitchedOn(): boolean {
  return process.env.ENABLE_BANKING_PAYMENTS_ENABLED === 'true' && hasSigningCredentials()
}

export function registerEnableBankingPaymentsProvider(deps: EnableBankingPaymentsProviderDeps = {}): boolean {
  return registerPaymentInitiationProviderIfAbsent('enable_banking', () => {
    const available = deps.available ?? enableBankingPaymentsSwitchedOn
    return available() ? createEnableBankingPaymentsProvider({ ...deps, available }) : null
  })
}

/** Tests only. */
export function resetEnableBankingPaymentAuthorisations(): void {
  pending.clear()
}
