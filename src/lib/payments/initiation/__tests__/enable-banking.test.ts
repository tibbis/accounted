import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/connect/upstreams/enable-banking-jwt', async (original) => ({
  ...(await original<typeof import('@/lib/connect/upstreams/enable-banking-jwt')>()),
  hasSigningCredentials: () => true,
}))

import {
  PAYMENT_NOT_FOUND,
  PaymentProviderError,
  getPaymentInitiationProvider,
  registerPaymentInitiationProvider,
  resetPaymentInitiationProviders,
  type PaymentInstruction,
  type PaymentPartyContext,
} from '../provider'
import { createEnableBankingPaymentsClient } from '../enable-banking-client'
import {
  aspspNameForBic,
  createEnableBankingPaymentsProvider,
  mapEnableBankingPaymentStatus,
  registerEnableBankingPaymentsProvider,
  resetEnableBankingPaymentAuthorisations,
} from '../enable-banking'

const CTX: PaymentPartyContext = {
  companyId: 'co-1',
  companyOrgNumber: '5595386219',
  accountContext: 'corporate',
  debtorBic: 'ESSESESS',
  affiliatedAspspId: null,
  signerPersonalNumber: '199001011230',
  psuIpAddress: '203.0.113.10',
  psuUserAgent: 'UA',
}

const INSTRUCTION: PaymentInstruction = {
  endToEndId: 'ACC123',
  amount: 1250.5,
  currency: 'SEK',
  requestedExecutionDate: '2026-12-30',
  debtor: { iban: 'SE0000000000000000000000', bban: null, currency: 'SEK' },
  payee: { type: 'bankgiro', bankgiro: '5050-1055', name: 'Leverantor AB' },
  reference: { type: 'ocr', value: '123456789' },
}

afterEach(() => {
  resetPaymentInitiationProviders()
  resetEnableBankingPaymentAuthorisations()
  vi.unstubAllEnvs()
})

describe('mapEnableBankingPaymentStatus', () => {
  it('maps received, accepted, executed, rejected and cancelled', () => {
    expect(mapEnableBankingPaymentStatus('RCVD')).toBe('submitted')
    expect(mapEnableBankingPaymentStatus('ACSP')).toBe('accepted')
    expect(mapEnableBankingPaymentStatus('ACCC')).toBe('executed')
    expect(mapEnableBankingPaymentStatus('RJCT')).toBe('rejected')
    expect(mapEnableBankingPaymentStatus('CANC')).toBe('cancelled')
  })
})

describe('aspspNameForBic', () => {
  it('names SEB from its BIC', () => {
    expect(aspspNameForBic('ESSESESS')).toBe('SEB')
    expect(aspspNameForBic('ESSESESSXXX')).toBe('SEB')
  })
})

describe('Enable Banking payments client', () => {
  it('creates a payment and reads it back', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ payment_id: 'pay-1', status: 'RCVD', url: 'https://auth.enablebanking.com/pis/start?payment_id=pay-1' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ payment_id: 'pay-1', status: 'ACSP' }), { status: 200 }))
    const client = createEnableBankingPaymentsClient({
      fetch: fetchMock as unknown as typeof fetch,
      authorizationHeader: () => 'Bearer test',
      apiUrl: 'https://api.enablebanking.com',
    })
    await expect(client.createPayment({ payment_type: 'DOMESTIC_SE_GIRO' })).resolves.toMatchObject({ payment_id: 'pay-1' })
    await expect(client.getPayment('pay-1')).resolves.toMatchObject({ status: 'ACSP' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.enablebanking.com/payments')
  })

  it('reports a missing payment as PAYMENT_NOT_FOUND', async () => {
    const client = createEnableBankingPaymentsClient({
      fetch: vi.fn().mockResolvedValue(new Response('{}', { status: 404 })) as unknown as typeof fetch,
      authorizationHeader: () => 'Bearer test',
      apiUrl: 'https://api.enablebanking.com',
    })
    await expect(client.getPayment('missing')).rejects.toMatchObject({ code: PAYMENT_NOT_FOUND })
  })
})

describe('Enable Banking payments provider', () => {
  function providerWith(fetchMock: ReturnType<typeof vi.fn>) {
    return createEnableBankingPaymentsProvider({
      available: () => true,
      client: createEnableBankingPaymentsClient({
        fetch: fetchMock as unknown as typeof fetch,
        authorizationHeader: () => 'Bearer test',
        apiUrl: 'https://api.enablebanking.com',
      }),
    })
  }

  it('creates a Bankgiro payment and returns the bank redirect for signing', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://accounting.helle.cc')
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        payment_id: 'pay-1',
        status: 'RCVD',
        url: 'https://auth.enablebanking.com/pis/start?payment_id=pay-1',
      }), { status: 200 }),
    )
    const provider = providerWith(fetchMock)
    const created = await provider.createPayment(CTX, INSTRUCTION)
    expect(created).toMatchObject({ providerPaymentId: 'pay-1', product: 'DOMESTIC_SE_GIRO', status: 'submitted' })
    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body))
    expect(body.aspsp).toEqual({ name: 'SEB', country: 'SE' })
    expect(body.payment_type).toBe('DOMESTIC_SE_GIRO')
    expect(body.redirect_url).toBe('https://accounting.helle.cc/api/payments/enable-banking/return')
    expect(body.payment_request.credit_transfer_transaction[0].beneficiary.creditor_account).toEqual({
      scheme_name: 'BGNR',
      identification: '50501055',
    })
    expect(body.payment_request.credit_transfer_transaction[0].instructed_amount.amount).toBe('1250.50')
    expect(body.payment_request.credit_transfer_transaction[0].reference_number).toBe('123456789')

    const started = await provider.startSigning(CTX, { kind: 'payment', providerPaymentId: 'pay-1', product: 'DOMESTIC_SE_GIRO' }, 'redirect', {
      returnUrl: 'https://accounting.helle.cc/payments?signing=batch-1',
      returnState: 'batch-1',
    })
    expect(started.method).toBe('redirect')
    expect(started.challenge?.redirectUrl).toBe('https://auth.enablebanking.com/pis/start?payment_id=pay-1')
    expect(started.challenge?.qrData).toBeNull()
  })

  it('polls until the bank accepts the payment', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ payment_id: 'pay-1', status: 'RCVD', url: 'https://bank.example/sign' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ payment_id: 'pay-1', status: 'RCVD' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ payment_id: 'pay-1', status: 'ACSP' }), { status: 200 }))
    const provider = providerWith(fetchMock)
    await provider.createPayment(CTX, INSTRUCTION)
    await expect(provider.pollSigning(CTX, { kind: 'payment', providerPaymentId: 'pay-1', product: 'DOMESTIC' }, 'pay-1', 'redirect'))
      .resolves.toMatchObject({ state: 'pending' })
    await expect(provider.pollSigning(CTX, { kind: 'payment', providerPaymentId: 'pay-1', product: 'DOMESTIC' }, 'pay-1', 'redirect'))
      .resolves.toMatchObject({ state: 'finalised' })
  })

  it('does not claim a cancel the bank did not confirm', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ payment_id: 'pay-1', status: 'RCVD' }), { status: 200 }))
    const provider = providerWith(fetchMock)
    await expect(provider.cancelPayment(CTX, 'pay-1', 'DOMESTIC')).resolves.toEqual({
      outcome: 'not_cancelled',
      providerStatus: 'RCVD',
      unsigned: true,
    })
  })

  it('is preferred over Connect when both are registered', async () => {
    registerPaymentInitiationProvider(createEnableBankingPaymentsProvider({ available: () => true }))
    registerPaymentInitiationProvider({
      id: 'open_payments',
      isAvailableFor: () => true,
    } as never)
    const chosen = await getPaymentInitiationProvider('co-1')
    expect(chosen?.id).toBe('enable_banking')
  })

  it('registers only when credentials are present', () => {
    expect(registerEnableBankingPaymentsProvider({ available: () => false })).toBe(false)
    expect(registerEnableBankingPaymentsProvider({ available: () => true })).toBe(true)
  })

  it('stays off with the bank feed credentials alone, and on with the switch', () => {
    vi.stubEnv('ENABLE_BANKING_PAYMENTS_ENABLED', '')
    expect(registerEnableBankingPaymentsProvider()).toBe(false)
    vi.stubEnv('ENABLE_BANKING_PAYMENTS_ENABLED', 'true')
    expect(registerEnableBankingPaymentsProvider()).toBe(true)
  })
})

describe('Enable Banking client failures', () => {
  it('marks a 500 on create as an unknown outcome', async () => {
    const client = createEnableBankingPaymentsClient({
      fetch: vi.fn().mockImplementation(async () => new Response('{"error":"UPSTREAM"}', { status: 500 })) as unknown as typeof fetch,
      authorizationHeader: () => 'Bearer test',
      apiUrl: 'https://api.enablebanking.com',
    })
    await expect(client.createPayment({})).rejects.toMatchObject({ outcomeUnknown: true })
  })
})
