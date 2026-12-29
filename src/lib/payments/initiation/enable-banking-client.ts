/**
 * HTTP client for Enable Banking payment initiation.
 *
 * Uses the same application credentials and API URL as the bank-feed
 * integration (ENABLE_BANKING_APP_ID / ENABLE_BANKING_PRIVATE_KEY, with the
 * _PRODUCTION variants winning). Core cannot import the enable-banking
 * extension, so JWT signing comes from lib/connect/upstreams.
 */

import { getAuthorizationHeader, hasSigningCredentials } from '@/lib/connect/upstreams/enable-banking-jwt'
import { requireHttpsUrl } from '@/lib/http/require-https'
import { PaymentProviderError, PAYMENT_NOT_FOUND } from './provider'

export const ENABLE_BANKING_PAYMENTS_TIMEOUT_MS = 30_000

export interface EnableBankingPaymentsClientDeps {
  fetch?: typeof fetch
  timeoutMs?: number
  authorizationHeader?: () => string
  apiUrl?: string
}

export interface EnableBankingCreatedPayment {
  payment_id: string
  status: string
  url: string
}

export interface EnableBankingPaymentDetails {
  payment_id: string
  status: string
  status_reason_information?: {
    status_reason_code?: string
    status_reason_description?: string
  } | null
}

function apiBase(override?: string): string {
  const raw =
    override ||
    process.env.ENABLE_BANKING_API_URL_PRODUCTION ||
    process.env.ENABLE_BANKING_API_URL ||
    'https://api.enablebanking.com'
  return requireHttpsUrl(raw, 'ENABLE_BANKING_API_URL').replace(/\/$/, '')
}

function errorCode(body: unknown, status: number): string {
  if (body && typeof body === 'object') {
    const record = body as { error?: unknown; code?: unknown; message?: unknown }
    for (const value of [record.code, record.error, record.message]) {
      if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 64)
    }
  }
  return `HTTP_${status}`
}

export function createEnableBankingPaymentsClient(deps: EnableBankingPaymentsClientDeps = {}) {
  const doFetch = deps.fetch ?? fetch
  const timeoutMs = deps.timeoutMs ?? ENABLE_BANKING_PAYMENTS_TIMEOUT_MS

  async function request(method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }> {
    if (!hasSigningCredentials() && !deps.authorizationHeader) {
      throw new PaymentProviderError('Enable Banking credentials are not configured', 'NO_PROVIDER', false)
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    let response: Response
    try {
      response = await doFetch(`${apiBase(deps.apiUrl)}${path}`, {
        method,
        headers: {
          Authorization: (deps.authorizationHeader ?? getAuthorizationHeader)(),
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      })
    } catch (error) {
      const aborted = error instanceof Error && error.name === 'AbortError'
      throw new PaymentProviderError(
        aborted ? 'Enable Banking payment request timed out' : 'Enable Banking payment request failed',
        aborted ? 'TIMEOUT' : 'UNREACHABLE',
        true,
        null,
        method !== 'GET',
      )
    } finally {
      clearTimeout(timer)
    }

    let json: unknown = null
    const text = await response.text()
    if (text) {
      try {
        json = JSON.parse(text) as unknown
      } catch {
        json = { message: text.slice(0, 200) }
      }
    }

    if (response.status === 404) {
      throw new PaymentProviderError('Enable Banking does not know this payment', PAYMENT_NOT_FOUND, false, 404)
    }
    if (!response.ok) {
      const retryable = response.status === 429 || response.status >= 500
      throw new PaymentProviderError(
        `Enable Banking refused the payment request (${response.status})`,
        errorCode(json, response.status),
        retryable,
        response.status,
        method !== 'GET' && response.status >= 500,
      )
    }
    return { status: response.status, json }
  }

  return {
    createPayment(body: unknown) {
      return request('POST', '/payments', body).then((result) => result.json as EnableBankingCreatedPayment)
    },
    getPayment(paymentId: string) {
      return request('GET', `/payments/${encodeURIComponent(paymentId)}`).then(
        (result) => result.json as EnableBankingPaymentDetails,
      )
    },
    deletePayment(paymentId: string) {
      return request('DELETE', `/payments/${encodeURIComponent(paymentId)}`)
    },
  }
}

export type EnableBankingPaymentsClient = ReturnType<typeof createEnableBankingPaymentsClient>
