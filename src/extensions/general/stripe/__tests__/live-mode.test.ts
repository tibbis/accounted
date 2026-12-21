import { afterEach, describe, expect, it, vi } from 'vitest'
import { isLiveMode } from '../lib/connect'

describe('isLiveMode', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('treats a live secret key as live', () => {
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_live_123')
    expect(isLiveMode()).toBe(true)
  })

  it('treats a live restricted key as live', () => {
    vi.stubEnv('STRIPE_SECRET_KEY', 'rk_live_123')
    expect(isLiveMode()).toBe(true)
  })

  it('treats a test secret key as not live', () => {
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_123')
    expect(isLiveMode()).toBe(false)
  })
})
