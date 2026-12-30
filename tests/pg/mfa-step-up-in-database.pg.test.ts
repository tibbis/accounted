import type { PoolClient } from 'pg'
import { describe, expect, it } from 'vitest'
import { getClient, getPool } from './setup'
import { insertAuthUser, insertCompany, insertCompanyMember, setActiveCompany } from './fixtures'

/**
 * Migration 20261230160000: a password-only (AAL1) session of a user with a
 * verified factor gets nothing out of the database, whichever door it takes.
 * PostgREST runs pre_request_gate() before the main statement; Storage and
 * Realtime do not, and are held by restrictive policies.
 */

type Aal = 'aal1' | 'aal2'
type Role = 'anon' | 'authenticated' | 'service_role'

/** A request as PostgREST makes it: claims, path and role, always rolled back. */
async function asRequest<T>(
  { role, userId, aal, path = '' }: { role: Role; userId?: string; aal?: Aal; path?: string },
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await getClient()
  try {
    await client.query('BEGIN')
    await client.query(`SET LOCAL statement_timeout = '8s'`)
    await client.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: userId, role, aal })])
    await client.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [userId ?? ''])
    await client.query(`SELECT set_config('request.path', $1, true)`, [path])
    await client.query(`SET LOCAL ROLE ${role}`)
    return await fn(client)
  } finally {
    await client.query('ROLLBACK').catch(() => {})
    client.release()
  }
}

const gate = (client: PoolClient) => client.query('SELECT public.pre_request_gate()')

async function enrolFactor(userId: string, status: 'verified' | 'unverified' = 'verified'): Promise<void> {
  await getPool().query(
    `INSERT INTO auth.mfa_factors (user_id, friendly_name, factor_type, status) VALUES ($1, 'Passkey', 'webauthn', $2)`,
    [userId, status],
  )
}

describe('pre_request_gate', () => {
  it('is the hook PostgREST runs', async () => {
    const { rows } = await getPool().query<{ rolconfig: string[] }>(
      `SELECT rolconfig FROM pg_roles WHERE rolname = 'authenticator'`,
    )
    expect(rows[0]!.rolconfig).toContain('pgrst.db_pre_request=public.pre_request_gate')
  })

  it('refuses AAL1 and lets AAL2 through once a factor is verified', async () => {
    const userId = await insertAuthUser()
    await enrolFactor(userId)
    await expect(asRequest({ role: 'authenticated', userId, aal: 'aal1' }, gate)).rejects.toMatchObject({ code: 'PT403' })
    await expect(asRequest({ role: 'authenticated', userId, aal: 'aal2' }, gate)).resolves.toBeDefined()
  })

  it('leaves a user without a verified factor alone', async () => {
    const userId = await insertAuthUser()
    await expect(asRequest({ role: 'authenticated', userId, aal: 'aal1' }, gate)).resolves.toBeDefined()
    await enrolFactor(userId, 'unverified')
    await expect(asRequest({ role: 'authenticated', userId, aal: 'aal1' }, gate)).resolves.toBeDefined()
  })

  it.each(['anon', 'service_role'] as const)('never refuses %s', async (role) => {
    await expect(asRequest({ role }, gate)).resolves.toBeDefined()
  })

  it('keeps the statement timeout of the hook it wraps', async () => {
    const userId = await insertAuthUser()
    const timeout = await asRequest(
      { role: 'authenticated', userId, aal: 'aal1', path: '/rpc/import_sie_chunk' },
      async (client) => {
        await gate(client)
        return (await client.query<{ timeout: string }>(`SELECT current_setting('statement_timeout') AS timeout`)).rows[0]!.timeout
      },
    )
    expect(timeout).toBe('30s')
  })
})

describe('the doors that do not run the hook', () => {
  it('hides published rows from AAL1, not from AAL2', async () => {
    const userId = await insertAuthUser()
    const companyId = await insertCompany({ createdBy: userId })
    await insertCompanyMember({ companyId, userId, role: 'owner' })
    await setActiveCompany(userId, companyId)
    await getPool().query(
      `INSERT INTO public.transactions (user_id, company_id, date, description, amount, currency, category)
       VALUES ($1, $2, '2026-12-01', 'Kortköp', -100, 'SEK', 'uncategorized')`,
      [userId, companyId],
    )
    const count = (aal: Aal) =>
      asRequest({ role: 'authenticated', userId, aal }, async (client) =>
        Number((await client.query(`SELECT count(*) FROM public.transactions WHERE company_id = $1`, [companyId])).rows[0].count),
      )
    expect(await count('aal1')).toBe(1)
    await enrolFactor(userId)
    expect(await count('aal1')).toBe(0)
    expect(await count('aal2')).toBe(1)
  })

  it('covers storage and every table Realtime publishes', async () => {
    const { rows } = await getPool().query<{ tbl: string }>(
      `SELECT schemaname || '.' || tablename AS tbl FROM pg_policies
        WHERE permissive = 'RESTRICTIVE' AND cmd = 'SELECT' AND qual LIKE '%session_is_mfa_assured%'`,
    )
    const covered = rows.map((row) => row.tbl)
    expect(covered).toContain('storage.objects')
    const published = await getPool().query<{ tbl: string }>(
      `SELECT schemaname || '.' || tablename AS tbl FROM pg_publication_tables WHERE pubname = 'supabase_realtime'`,
    )
    for (const { tbl } of published.rows) expect(covered).toContain(tbl)
    const upload = await getPool().query(
      `SELECT 1 FROM pg_policies
        WHERE schemaname = 'storage' AND tablename = 'objects' AND permissive = 'RESTRICTIVE'
          AND cmd = 'INSERT' AND with_check LIKE '%session_is_mfa_assured%'`,
    )
    expect(upload.rows).toHaveLength(1)
  })
})
