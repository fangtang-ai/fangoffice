/**
 * 方塘 account login (V1): Logto OIDC PKCE through the system browser with a
 * loopback HTTP callback, safeStorage-encrypted token persistence, and the
 * account-managed AI endpoint fetch that feeds the editors' settings merge.
 *
 * The shell registers the account:* IPC here; the pure OIDC logic lives in
 * auth-oidc.ts so it unit-tests without Electron.
 */

import { BrowserWindow, app, ipcMain, safeStorage, shell, dialog } from 'electron'
import { setBillingApprovalHandler } from '@genoffice/agent-core'
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { appendFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import type { OfficeRechargeProduct } from '../shared/home-api'
import type { KnowledgeAccountAccess } from '@genoffice/knowledge-client'
import {
  getAccountManagedDefaults,
  loadFangTangAccountConfig,
  setAccountManagedDefaults,
  setAccountManagedDefaultsLoader,
  setAccountManagedDefaultsPending,
  setAccountManagedTokenProvider,
  type AccountManagedDefaults,
} from '@genoffice/electron-utils'
import type { AccountErrorCode, AccountUsage, AccountView } from '../shared/home-api'
import { HOME_CHANNELS } from '../shared/home-api'
import { accountRechargeUrl, rechargeMismatchView } from './account-recharge'
import { fetchKnowledgeExpansionPacks } from './knowledge-packages'
import {
  AccountMcpError,
  type AccountMcpAccess,
  type AccountMcpBinding,
} from '@genoffice/mcp-bridge'
import {
  accountEndpointOutcome,
  buildAuthorizeUrl,
  buildEndSessionUrl,
  createAuthState,
  createPkcePair,
  exchangeCode,
  fetchAccountProfile,
  hasRestorableSessionAccessToken,
  parseCallbackQuery,
  profileFromIdToken,
  refreshTokens,
  type AccountOidcConfig,
  type PkcePair,
  type TokenSet,
} from './auth-oidc'

export interface AccountSession {
  userId: string
  displayName?: string
  avatarUrl?: string
  accessToken: string
  refreshToken?: string
  idToken?: string
  /** ms epoch when the access token goes stale */
  expiresAt: number
}

/** persisted shape: safeStorage ciphertext when available, plain JSON otherwise */
interface StoredAuth {
  version: 1
  encrypted?: string
  plain?: string
}

const LOGIN_TIMEOUT_MS = 5 * 60 * 1000
/** refresh the access token this long before its expiry */
const TOKEN_RENEW_MARGIN_MS = 60 * 1000

let session: AccountSession | null = null
let sessionLoaded = false
let loginInFlight: Promise<AccountView> | null = null
let tokenRefresh: { sessionId: number; promise: Promise<string> } | null = null
let accountSessionId = 0
let accountSessionController = new AbortController()
const accountInvalidationListeners = new Set<() => void>()

/** a user-facing login failure with a stable code the renderer localizes */
class AccountError extends Error {
  constructor(readonly code: AccountErrorCode) {
    super(code)
  }
}

function authStatePath(): string {
  return join(app.getPath('userData'), 'auth-state.json')
}

function loadSession(): AccountSession | null {
  try {
    const stored = JSON.parse(readFileSync(authStatePath(), 'utf8')) as StoredAuth
    const json =
      stored.encrypted !== undefined
        ? safeStorage.decryptString(Buffer.from(stored.encrypted, 'base64'))
        : stored.plain
    if (typeof json !== 'string') return null
    const parsed: unknown = JSON.parse(json)
    if (!parsed || typeof parsed !== 'object') return null
    const s = parsed as AccountSession
    return typeof s.userId === 'string' && typeof s.accessToken === 'string' ? s : null
  } catch {
    return null // missing / unreadable / undecryptable: treat as signed out
  }
}

function saveSession(value: AccountSession | null): void {
  if (!value) {
    try {
      unlinkSync(authStatePath())
    } catch {
      // already absent: a second logout racing the first is fine
    }
    return
  }
  const stored: StoredAuth = { version: 1 }
  const json = JSON.stringify(value)
  // plaintext fallback when no OS keyring exists (bare Linux); the file is
  // still inside the user's own profile directory
  if (safeStorage.isEncryptionAvailable()) {
    stored.encrypted = safeStorage.encryptString(json).toString('base64')
  } else {
    stored.plain = json
  }
  writeFileSync(authStatePath(), JSON.stringify(stored), 'utf8')
}

let sessionIssue: AccountView['sessionIssue']

function sessionView(value: AccountSession | null): AccountView {
  if (!value) return sessionIssue ? { loggedIn: false, sessionIssue } : { loggedIn: false }
  return {
    loggedIn: true,
    ...(sessionIssue && { sessionIssue }),
    userId: value.userId,
    displayName: value.displayName,
    avatarUrl: value.avatarUrl,
  }
}

/** user id the recharge page was opened under; null when none is open */
let rechargeUserIdAtOpen: string | null = null

/** session view plus the one-shot recharge account-mismatch flag (see
 * account-recharge.ts); used everywhere a session view is published */
function sessionViewWithRechargeCheck(value: AccountSession | null): AccountView {
  const checked = rechargeMismatchView(sessionView(value), rechargeUserIdAtOpen)
  rechargeUserIdAtOpen = checked.openedUserId
  return checked.view
}

function currentSession(): AccountSession | null {
  if (!sessionLoaded) {
    session = loadSession()
    sessionLoaded = true
  }
  return session
}

function bindAccountSession(): AccountMcpBinding {
  const current = currentSession()
  if (!current) throw new AccountError('account:expired')
  return {
    userId: current.userId,
    sessionId: accountSessionId,
    signal: accountSessionController.signal,
  }
}

function isCurrentAccount(binding: AccountMcpBinding) {
  return (
    !binding.signal.aborted &&
    binding.sessionId === accountSessionId &&
    currentSession()?.userId === binding.userId
  )
}

function requireCurrentAccount(binding: AccountMcpBinding) {
  if (!isCurrentAccount(binding)) throw new AccountError('account:expired')
}

function invalidateAccountSession() {
  accountSessionController.abort()
  accountSessionController = new AbortController()
  accountSessionId++
  tokenRefresh = null
  for (const listener of accountInvalidationListeners) listener()
}

export function onAccountSessionInvalidated(listener: () => void) {
  accountInvalidationListeners.add(listener)
  return () => {
    accountInvalidationListeners.delete(listener)
  }
}

export function getAccountUserId() {
  return currentSession()?.userId ?? null
}

export function getAccountKnowledgeAccess() {
  // Pin deployment configuration once; request boundary checks must not repeat synchronous file IO.
  const config = loadFangTangAccountConfig()
  return {
    apiBase: () => config.accountApiBase ?? null,
    knowledgeBase: () => config.knowledgeApiBase ?? null,
    bind: bindAccountSession,
    isCurrent: isCurrentAccount,
    token: validAccessToken,
    allowLoopback: !app.isPackaged && process.env.FANGTANG_ALLOW_LOOPBACK_ACCOUNT_API === '1',
  } satisfies KnowledgeAccountAccess
}

export function getAccountMcpAccess() {
  return {
    apiBase: () => loadFangTangAccountConfig().accountApiBase ?? null,
    bind: () => {
      try {
        return bindAccountSession()
      } catch {
        throw new AccountMcpError('account:required')
      }
    },
    isCurrent: isCurrentAccount,
    token: async (binding: AccountMcpBinding, rejectedToken?: string) => {
      if (!isCurrentAccount(binding)) throw new AccountMcpError('account:changed')
      try {
        return await validAccessToken(binding, rejectedToken)
      } catch {
        if (!isCurrentAccount(binding)) throw new AccountMcpError('account:changed')
        throw new AccountMcpError('account:required')
      }
    },
    subscribe: (listener: () => void) => {
      accountInvalidationListeners.add(listener)
      return () => {
        accountInvalidationListeners.delete(listener)
      }
    },
    allowLoopback: !app.isPackaged && process.env.FANGTANG_ALLOW_LOOPBACK_ACCOUNT_API === '1',
  } satisfies AccountMcpAccess
}

function broadcastSession(): void {
  const view = sessionViewWithRechargeCheck(currentSession())
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('account:session-changed', view)
  }
}

function requireAccountConfig(): AccountOidcConfig {
  const config = loadFangTangAccountConfig()
  if (!config.logtoEndpoint || !config.logtoClientId || !config.logtoApiResource) {
    throw new AccountError('account:not-configured')
  }
  return {
    logtoEndpoint: config.logtoEndpoint,
    clientId: config.logtoClientId,
    apiResource: config.logtoApiResource,
  }
}

/** persist + adopt a new token set, keeping the existing profile fields */
function adoptTokens(
  tokens: TokenSet,
  profile?: Partial<AccountSession>,
  binding?: AccountMcpBinding,
): AccountSession {
  if (binding) {
    requireCurrentAccount(binding)
    if (profile?.userId && profile.userId !== binding.userId)
      throw new AccountError('account:expired')
  } else if (currentSession()) clearSession()
  else invalidateAccountSession()
  const existing = binding ? currentSession() : null
  const next: AccountSession = {
    userId: profile?.userId ?? existing?.userId ?? '',
    displayName: profile?.displayName ?? existing?.displayName,
    avatarUrl: profile?.avatarUrl ?? existing?.avatarUrl,
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken ?? existing?.refreshToken,
    idToken: tokens.idToken ?? existing?.idToken,
    expiresAt: tokens.expiresAt,
  }
  session = next
  sessionLoaded = true
  saveSession(next)
  if (sessionIssue) {
    sessionIssue = undefined
    broadcastSession()
  }
  return next
}

function expireSession(binding: AccountMcpBinding): never {
  requireCurrentAccount(binding)
  clearSession()
  sessionIssue = 'expired'
  broadcastSession()
  throw new AccountError('account:expired')
}

function clearSession(): void {
  sessionIssue = undefined
  invalidateAccountSession()
  session = null
  sessionLoaded = true
  saveSession(null)
  accountAiEndpointLoad = null
  setAccountManagedDefaults(null)
  setAccountManagedDefaultsPending(null)
}

/**
 * Exchange the refresh token when the access token is stale. An invalid_grant
 * (revoked session / expired refresh token) signs the user out; network
 * failures keep the session so an offline start doesn't log anyone out.
 */
async function validAccessToken(
  binding = bindAccountSession(),
  rejectedToken?: string,
): Promise<string> {
  requireCurrentAccount(binding)
  const current = currentSession()
  if (!current) throw new AccountError('account:not-configured')
  if (
    current.expiresAt - Date.now() > TOKEN_RENEW_MARGIN_MS &&
    current.accessToken !== rejectedToken
  )
    return current.accessToken
  if (!current.refreshToken) expireSession(binding)
  if (tokenRefresh?.sessionId === binding.sessionId) return tokenRefresh.promise
  const promise = refreshCurrentTokens(current, binding)
  tokenRefresh = { sessionId: binding.sessionId, promise }
  try {
    return await promise
  } finally {
    if (tokenRefresh?.promise === promise) tokenRefresh = null
  }
}

async function refreshCurrentTokens(
  current: AccountSession,
  binding: AccountMcpBinding,
): Promise<string> {
  try {
    const tokens = await refreshTokens(requireAccountConfig(), current.refreshToken!)
    // re-derive the profile from the fresh ID token so sessions logged in
    // before the display-name precedence change self-heal on the next refresh
    return adoptTokens(tokens, profileFromIdToken(tokens.idToken) ?? undefined, binding).accessToken
  } catch (error) {
    requireCurrentAccount(binding)
    if (error instanceof Error && error.message.includes('invalid_grant')) {
      expireSession(binding)
    }
    if (!sessionIssue) {
      sessionIssue = 'refresh-failed'
      broadcastSession()
    }
    throw new AccountError('account:failed')
  }
}

/** loopback callback: resolve { code, redirectUri } once the browser comes back */
/** registered in the Logto tenant's 方塘Office app; keep in sync there */
const LOGIN_LOOPBACK_PORTS = [5731, 5732]

function awaitAuthorizationCode(
  config: AccountOidcConfig,
): Promise<{ code: string; redirectUri: string; pkce: PkcePair }> {
  return new Promise((resolve, reject) => {
    const pkce = createPkcePair()
    const state = createAuthState()
    const settle = (error: AccountError | undefined, code?: string) => {
      clearTimeout(timer)
      server.close()
      if (error) reject(error)
      else resolve({ code: code!, redirectUri, pkce })
    }
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (url.pathname !== '/callback') {
        res.writeHead(404).end()
        return
      }
      const result = parseCallbackQuery(url.search)
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      if (result.error) {
        res.end(LOGIN_FAILURE_PAGE)
        settle(
          new AccountError(
            result.error === 'access_denied' ? 'account:canceled' : 'account:failed',
          ),
        )
        return
      }
      if (result.state !== state || !result.code) {
        res.end(LOGIN_FAILURE_PAGE)
        settle(new AccountError('account:failed'))
        return
      }
      res.end(LOGIN_SUCCESS_PAGE)
      settle(undefined, result.code)
    })
    let redirectUri = ''
    const timer = setTimeout(() => settle(new AccountError('account:timeout')), LOGIN_TIMEOUT_MS)
    // Logto matches redirect URIs exactly (no wildcard/any-port), so the port is
    // fixed and must stay in sync with the app's registered redirect URIs in
    // the Logto tenant (5731 primary, 5732 fallback if 5731 is occupied).
    const tryListen = (ports: number[]) => {
      if (ports.length === 0) {
        settle(new AccountError('account:failed'))
        return
      }
      const port = ports[0]!
      server.once('error', () => {
        server.removeAllListeners('error')
        tryListen(ports.slice(1))
      })
      server.listen(port, '127.0.0.1', () => {
        server.removeAllListeners('error')
        redirectUri = `http://127.0.0.1:${port}/callback`
        const authorizeUrl = buildAuthorizeUrl(config, redirectUri, pkce, state)
        shell.openExternal(authorizeUrl).catch(() => settle(new AccountError('account:failed')))
      })
    }
    tryListen(LOGIN_LOOPBACK_PORTS)
  })
}

const LOGIN_SUCCESS_PAGE =
  '<!doctype html><meta charset="utf-8"><body style="font-family:sans-serif;text-align:center;padding-top:20vh">' +
  '<h2>登录成功</h2><p>请回到方塘Office继续使用。</p></body>'
const LOGIN_FAILURE_PAGE =
  '<!doctype html><meta charset="utf-8"><body style="font-family:sans-serif;text-align:center;padding-top:20vh">' +
  '<h2>登录未完成</h2><p>请回到方塘Office重试。</p></body>'

async function performLogin(): Promise<AccountSession> {
  const config = requireAccountConfig()
  const { code, redirectUri, pkce } = await awaitAuthorizationCode(config)
  const tokens = await exchangeCode(config, code, redirectUri, pkce.verifier)
  // /oidc/me rejects resource-JWTs (401), so prefer the ID token's own claims;
  // only fall back to /oidc/me when no ID token was minted
  const profile =
    profileFromIdToken(tokens.idToken) ??
    (await fetchAccountProfile(config.logtoEndpoint, tokens.accessToken))
  return adoptTokens(tokens, profile)
}

/**
 * After login/startup-refresh: pull the managed AI endpoint from the site and
 * register it as the account defaults layer. A missing site module (V1
 * pre-S3) or a transient failure leaves login usable and preserves any
 * previously loaded endpoint.
 */
let accountAiEndpointLoad: Promise<void> | null = null

function applyAccountAiEndpoint(): Promise<void> {
  if (accountAiEndpointLoad) return accountAiEndpointLoad
  const load = fetchAccountAiEndpoint().catch(() => undefined)
  accountAiEndpointLoad = load
  setAccountManagedDefaultsPending(load)
  const clearPending = () => {
    if (accountAiEndpointLoad !== load) return
    accountAiEndpointLoad = null
    setAccountManagedDefaultsPending(null)
  }
  void load.then(clearPending, clearPending)
  return load
}

// Retry only read-only account requests. A paid operation must never be replayed here.
async function readAccountApi(url: URL, binding: AccountMcpBinding) {
  let token = await validAccessToken(binding)
  for (let attempt = 0; ; attempt++) {
    requireCurrentAccount(binding)
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.any([binding.signal, AbortSignal.timeout(15_000)]),
      redirect: 'error',
    })
    const body: unknown = await response.json().catch(() => null)
    requireCurrentAccount(binding)
    const code = body && typeof body === 'object' && 'code' in body ? body.code : null
    if (response.status !== 401 && !(response.ok && String(code) === '401')) {
      return { response, body }
    }
    if (attempt > 0) {
      if (currentSession()?.accessToken === token) expireSession(binding)
      throw new AccountError('account:failed')
    }
    token = await validAccessToken(binding, token)
  }
}

async function fetchAccountAiEndpoint(): Promise<void> {
  const current = currentSession()
  if (!current) return
  const binding = bindAccountSession()

  let next: AccountManagedDefaults | null
  try {
    const accountApiBase = loadFangTangAccountConfig().accountApiBase
    if (!accountApiBase) {
      await recordAccountAiEndpointOutcome('missing-api-base')
      return
    }
    const { response, body } = await readAccountApi(
      new URL('/api/office/ai-endpoint', accountApiBase),
      binding,
    )
    const outcome = accountEndpointOutcome(response.status, body)
    if (outcome.kind === 'http-error') {
      await recordAccountAiEndpointOutcome(`http-${outcome.status}`)
      return
    }
    if (outcome.kind === 'invalid-response') {
      next = null
      await recordAccountAiEndpointOutcome('invalid-response')
    } else {
      next = outcome.defaults
      await recordAccountAiEndpointOutcome(`ready-${next.provider}`)
    }
  } catch (error) {
    // A transport failure leaves the last known good account configuration in place.
    await recordAccountAiEndpointOutcome(
      error instanceof Error && error.name === 'TimeoutError'
        ? 'request-timeout'
        : 'request-failed',
    )
    return
  }
  // Logout or account replacement while the request was in flight must not
  // install a stale user's endpoint into the process-wide cache.
  if (!isCurrentAccount(binding)) return

  const previous = getAccountManagedDefaults()
  const changed = JSON.stringify(previous ?? null) !== JSON.stringify(next ?? null)
  setAccountManagedDefaults(next)
  if (changed) broadcastSession()
}

/** Write only a category/status code to the local user-data directory. */
async function recordAccountAiEndpointOutcome(outcome: string): Promise<void> {
  try {
    await appendFile(
      join(app.getPath('userData'), 'account-ai-endpoint.log'),
      `${new Date().toISOString()} ${outcome}\n`,
      'utf8',
    )
  } catch {
    // Diagnostics must never interrupt login or endpoint provisioning.
  }
}

export function registerAccountIpc(): void {
  setBillingApprovalHandler(async (message, signal) => {
    const owner = getAccountUserId()
    if (!owner || signal?.aborted) return false
    const result = await dialog.showMessageBox({
      type: 'question',
      title: '方塘Office · 费用确认',
      message: '本次需要使用实付余额',
      detail: message,
      buttons: ['确认使用实付余额', '取消'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    })
    return result.response === 0 && owner === getAccountUserId() && !signal?.aborted
  })
  setAccountManagedDefaultsLoader(applyAccountAiEndpoint)
  // the fangtang billing proxy authenticates with the user's live Logto access
  // token; the ai:stream handlers (docs bundle, same process) read it per request
  setAccountManagedTokenProvider(
    () => currentSession()?.accessToken ?? null,
    async () => (currentSession() ? validAccessToken() : null),
  )

  ipcMain.handle(HOME_CHANNELS.getAccountSession, (): AccountView =>
    sessionViewWithRechargeCheck(currentSession()),
  )

  ipcMain.handle(HOME_CHANNELS.loginAccount, async (): Promise<AccountView> => {
    if (loginInFlight) return loginInFlight
    loginInFlight = (async () => {
      try {
        const next = await performLogin()
        broadcastSession()
        void applyAccountAiEndpoint()
        return sessionView(next)
      } catch (error) {
        throw error instanceof AccountError ? error : new AccountError('account:failed')
      } finally {
        loginInFlight = null
      }
    })()
    return loginInFlight
  })

  ipcMain.handle(HOME_CHANNELS.logoutAccount, async (): Promise<void> => {
    const current = currentSession()
    clearSession()
    broadcastSession()
    const endpoint = loadFangTangAccountConfig().logtoEndpoint
    if (endpoint) {
      // best-effort: sign the browser SSO session out too (its cookie lives there)
      shell.openExternal(buildEndSessionUrl(endpoint, current?.idToken)).catch(() => undefined)
    }
  })

  ipcMain.handle(HOME_CHANNELS.getAccountUsage, async (): Promise<AccountUsage | null> => {
    const current = currentSession()
    const apiBase = loadFangTangAccountConfig().accountApiBase
    if (!current || !apiBase) {
      // misconfigured packaging (missing fangtang-defaults.local.json) must not be fully silent:
      // balance/AI-endpoint all early-return here and the UI shows "—"
      if (!apiBase)
        console.error(
          '[account:usage] accountApiBase missing — fangtang-defaults.local.json not packaged?',
        )
      return null
    }
    try {
      const binding = bindAccountSession()
      const { response, body } = await readAccountApi(
        new URL('/api/office/account', apiBase),
        binding,
      )
      if (!response.ok) return null
      const payload = body && typeof body === 'object' ? (body as { data?: unknown }).data : null
      const account =
        payload && typeof payload === 'object' && !Array.isArray(payload)
          ? (payload as Record<string, unknown>)
          : null
      if (!account) return null
      if (!getAccountManagedDefaults()) void applyAccountAiEndpoint()
      return { ...account, monthUsedCny: account.monthChargedCny }
    } catch {
      return null
    }
  })

  ipcMain.handle(HOME_CHANNELS.getKnowledgeExpansionPacks, () =>
    fetchKnowledgeExpansionPacks(loadFangTangAccountConfig().accountApiBase),
  )

  ipcMain.handle(HOME_CHANNELS.openRecharge, (_event, product: OfficeRechargeProduct) => {
    // remember whose wallet the user went to top up; a different user on the
    // next published session view gets flagged once (rechargeMismatchView)
    const userId = currentSession()?.userId
    const rechargeUrl = accountRechargeUrl(loadFangTangAccountConfig().rechargeUrl, product, userId)
    rechargeUserIdAtOpen = userId ?? null
    return shell.openExternal(rechargeUrl)
  })

  // IPC is registered before app.ready. safeStorage cannot decrypt then, so
  // defer the entire restore (including reading the session) until ready.
  // Publish the promise immediately so early AI requests wait for this one
  // initialization instead of observing a logged-in account with no endpoint.
  const restore = app
    .whenReady()
    .then(async () => {
      if (!hasRestorableSessionAccessToken(currentSession())) return
      await validAccessToken()
      await applyAccountAiEndpoint()
      broadcastSession()
    })
    .catch((error) =>
      recordAccountAiEndpointOutcome(
        error instanceof AccountError && error.code === 'account:expired'
          ? 'restore-session-expired'
          : 'restore-failed',
      ),
    )
  setAccountManagedDefaultsPending(restore)
  void restore.then(() => {
    if (!accountAiEndpointLoad) setAccountManagedDefaultsPending(null)
  })
}
