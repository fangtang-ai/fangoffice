import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TokenSet } from '../src/main/auth-oidc'

const fixture = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  refresh: vi.fn<() => Promise<TokenSet>>(),
  network: vi.fn<typeof fetch>(),
  outcomes: [] as string[],
  stored: true,
  session: {
    userId: 'synthetic-account',
    accessToken: 'synthetic-expired-token',
    refreshToken: 'synthetic-refresh-token',
    expiresAt: 0,
  },
}))

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  app: { getPath: () => 'synthetic-no-profile', whenReady: () => Promise.resolve() },
  ipcMain: {
    handle: (name: string, handler: (...args: unknown[]) => unknown) =>
      fixture.handlers.set(name, handler),
  },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: { openExternal: vi.fn().mockResolvedValue(undefined) },
}))

vi.mock('node:fs', () => ({
  readFileSync: () => {
    if (!fixture.stored) throw new Error('no synthetic session')
    return JSON.stringify({ version: 1, plain: JSON.stringify(fixture.session) })
  },
  writeFileSync: vi.fn(),
  unlinkSync: () => {
    fixture.stored = false
  },
}))

vi.mock('node:fs/promises', () => ({
  appendFile: async (_path: string, line: string) => {
    fixture.outcomes.push(line)
  },
}))

vi.mock('../src/main/auth-oidc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/main/auth-oidc')>()),
  refreshTokens: fixture.refresh,
}))

beforeEach(async () => {
  vi.resetModules()
  fixture.handlers.clear()
  fixture.refresh.mockReset()
  fixture.network.mockReset()
  fixture.outcomes = []
  fixture.stored = true
  fixture.session.expiresAt = 0
  const defaults = await import('../../../packages/electron-utils/src/account-defaults')
  vi.doMock('@genoffice/electron-utils', () => ({
    ...defaults,
    loadFangTangAccountConfig: () => ({
      accountApiBase: 'https://synthetic.invalid',
      logtoEndpoint: 'https://synthetic-login.invalid',
      logtoClientId: 'synthetic-client',
      logtoApiResource: 'https://synthetic.invalid',
    }),
  }))
  fixture.refresh.mockResolvedValue({
    accessToken: 'synthetic-fresh-token',
    expiresAt: Date.now() + 3_600_000,
  })
  fixture.network.mockImplementation(
    async (address) =>
      new Response(
        JSON.stringify({
          data:
            new URL(String(address)).pathname === '/api/office/ai-endpoint'
              ? {
                  provider: 'fangtang',
                  baseUrl: 'https://synthetic.invalid/api/office/ai/chat',
                  model: 'glm-5.3-flash',
                }
              : { products: {} },
        }),
      ),
  )
  vi.stubGlobal('fetch', fixture.network)
})

afterEach(() => vi.unstubAllGlobals())

async function startAccount() {
  const defaults = await import('../../../packages/electron-utils/src/account-defaults')
  const auth = await import('../src/main/auth')
  auth.registerAccountIpc()
  await defaults.waitForAccountManagedDefaults()
  return defaults
}

it('recovers the account AI endpoint when usage succeeds after startup token refresh failed', async () => {
  fixture.refresh.mockRejectedValueOnce(new Error('synthetic transient failure'))
  const defaults = await startAccount()
  expect(fixture.outcomes.some((line) => line.includes('restore-failed'))).toBe(true)
  expect(fixture.handlers.get('account:session')!()).toMatchObject({
    loggedIn: true,
    sessionIssue: 'refresh-failed',
  })
  expect(defaults.getAccountManagedDefaults()).toBeNull()

  await fixture.handlers.get('account:usage')!()

  expect(fixture.handlers.get('account:session')!()).not.toHaveProperty('sessionIssue')
  expect(fixture.refresh).toHaveBeenCalledTimes(2)
  await vi.waitFor(() =>
    expect(defaults.getAccountManagedDefaults()).toMatchObject({
      provider: 'fangtang',
      model: 'glm-5.3-flash',
    }),
  )
})

it('retries a failed startup restore on the next AI request without requiring a balance refresh', async () => {
  fixture.refresh.mockRejectedValueOnce(new Error('synthetic transient failure'))
  const defaults = await startAccount()
  expect(defaults.getAccountManagedDefaults()).toBeNull()

  await defaults.waitForAccountManagedDefaults()

  expect(fixture.refresh).toHaveBeenCalledTimes(2)
  expect(defaults.getAccountManagedDefaults()).toMatchObject({ provider: 'fangtang' })
})

it.each(['transport', 'http-503', 'invalid-response'])(
  'recovers from a startup endpoint %s failure with a still-valid access token',
  async (failure) => {
    fixture.session.expiresAt = Date.now() + 3_600_000
    if (failure === 'transport') {
      fixture.network.mockRejectedValueOnce(new Error('synthetic transport failure'))
    } else {
      fixture.network.mockResolvedValueOnce(
        new Response('{}', { status: failure === 'http-503' ? 503 : 200 }),
      )
    }
    const defaults = await startAccount()
    expect(defaults.getAccountManagedDefaults()).toBeNull()
    expect(fixture.network).toHaveBeenCalledTimes(1)

    await defaults.waitForAccountManagedDefaults()

    expect(fixture.refresh).not.toHaveBeenCalled()
    expect(fixture.network).toHaveBeenCalledTimes(2)
    expect(defaults.getAccountManagedDefaults()).toMatchObject({ provider: 'fangtang' })
  },
)

it('coalesces concurrent AI recovery requests and reuses the successful endpoint', async () => {
  fixture.refresh.mockRejectedValueOnce(new Error('synthetic transient failure'))
  const defaults = await startAccount()
  let finishLoad!: (response: Response) => void
  fixture.network.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      finishLoad = resolve
    }),
  )

  const requests = Array.from({ length: 5 }, () => defaults.waitForAccountManagedDefaults())
  await vi.waitFor(() => expect(fixture.network).toHaveBeenCalledTimes(1))
  expect(defaults.getAccountManagedDefaults()).toBeNull()
  finishLoad(
    new Response(
      JSON.stringify({ data: { provider: 'fangtang', baseUrl: 'https://synthetic.invalid/v1' } }),
    ),
  )
  await Promise.all(requests)
  await defaults.waitForAccountManagedDefaults()
  await fixture.handlers.get('account:usage')!()

  expect(defaults.getAccountManagedDefaults()).toMatchObject({ provider: 'fangtang' })
  expect(fixture.network).toHaveBeenCalledTimes(2)
  expect(fixture.network.mock.calls[0]?.[1]).toMatchObject({
    headers: { Authorization: 'Bearer synthetic-fresh-token' },
    redirect: 'error',
  })
})

it('discards a late recovery response after logout and does not request again while signed out', async () => {
  fixture.refresh.mockRejectedValueOnce(new Error('synthetic transient failure'))
  const defaults = await startAccount()
  let finishLoad!: (response: Response) => void
  fixture.network.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      finishLoad = resolve
    }),
  )
  const request = defaults.waitForAccountManagedDefaults()
  await vi.waitFor(() => expect(fixture.network).toHaveBeenCalledTimes(1))

  await fixture.handlers.get('account:logout')!()
  finishLoad(
    new Response(
      JSON.stringify({ data: { provider: 'fangtang', baseUrl: 'https://synthetic.invalid/v1' } }),
    ),
  )
  await request
  await defaults.waitForAccountManagedDefaults()

  expect(defaults.getAccountManagedDefaults()).toBeNull()
  expect(defaults.getAccountManagedToken()).toBeNull()
  expect(fixture.handlers.get('account:session')!()).toEqual({ loggedIn: false })
  expect(fixture.network.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
  expect(fixture.network).toHaveBeenCalledTimes(1)
})

it('keeps login usable during repeated endpoint failures and only retries on demand', async () => {
  fixture.network.mockRejectedValue(new Error('synthetic offline endpoint'))
  const defaults = await startAccount()
  expect(fixture.network).toHaveBeenCalledTimes(1)

  await defaults.waitForAccountManagedDefaults()

  expect(fixture.network).toHaveBeenCalledTimes(2)
  expect(defaults.getAccountManagedDefaults()).toBeNull()
  expect(fixture.handlers.get('account:session')!()).toMatchObject({ loggedIn: true })
})

it('refreshes an expired token for concurrent managed requests after the endpoint is cached', async () => {
  const defaults = await startAccount()
  const later = Date.now() + 3_600_001
  const now = vi.spyOn(Date, 'now').mockReturnValue(later)
  try {
    fixture.refresh.mockResolvedValueOnce({
      accessToken: 'synthetic-renewed-token',
      expiresAt: later + 3_600_000,
    })
    const tokens = await Promise.all([
      defaults.getFreshAccountManagedToken(),
      defaults.getFreshAccountManagedToken(),
    ])
    expect(tokens).toEqual(['synthetic-renewed-token', 'synthetic-renewed-token'])
    expect(defaults.getAccountManagedToken()).toBe('synthetic-renewed-token')
    expect(fixture.refresh).toHaveBeenCalledTimes(2)
  } finally {
    now.mockRestore()
  }
})

it.each([200, 401])(
  'renews on an account 401 with HTTP %i and retries the read once',
  async (status) => {
    fixture.session.expiresAt = Date.now() + 3600000
    await startAccount()
    fixture.network.mockResolvedValueOnce(Response.json({ success: false, code: 401 }, { status }))
    await expect(fixture.handlers.get('account:usage')!()).resolves.toMatchObject({ products: {} })
    expect(fixture.refresh).toHaveBeenCalledOnce()
    expect(fixture.network.mock.calls.at(-1)?.[1]?.headers).toEqual({
      Authorization: 'Bearer synthetic-fresh-token',
    })
  },
)

it('requests sign-in when the refreshed token is rejected without looping', async () => {
  fixture.session.expiresAt = Date.now() + 3600000
  await startAccount()
  fixture.network.mockImplementation(async () => Response.json({ code: 401 }))
  expect(await fixture.handlers.get('account:usage')!()).toBeNull()
  expect(fixture.handlers.get('account:session')!()).toEqual({
    loggedIn: false,
    sessionIssue: 'expired',
  })
  expect(fixture.refresh).toHaveBeenCalledOnce()
  expect(fixture.network).toHaveBeenCalledTimes(3)
})

it('distinguishes revoked refresh grants from offline startup', async () => {
  fixture.refresh.mockRejectedValueOnce(new Error('invalid_grant'))
  await startAccount()
  expect(fixture.handlers.get('account:session')!()).toEqual({
    loggedIn: false,
    sessionIssue: 'expired',
  })
  expect(fixture.stored).toBe(false)
  expect(fixture.network).not.toHaveBeenCalled()
})

it('renews before retrying rejected AI configuration', async () => {
  fixture.session.expiresAt = Date.now() + 3600000
  fixture.network.mockResolvedValueOnce(Response.json({ code: 401 }))
  const defaults = await startAccount()
  expect(defaults.getAccountManagedDefaults()).toMatchObject({ provider: 'fangtang' })
  expect(fixture.refresh).toHaveBeenCalledOnce()
})

it('prompts for login when a stale legacy session has no refresh token', async () => {
  const saved = fixture.session.refreshToken
  try {
    fixture.session.refreshToken = ''
    await startAccount()
    expect(fixture.refresh).not.toHaveBeenCalled()
    expect(fixture.handlers.get('account:session')!()).toEqual({
      loggedIn: false,
      sessionIssue: 'expired',
    })
  } finally {
    fixture.session.refreshToken = saved
  }
})
