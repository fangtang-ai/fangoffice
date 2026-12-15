import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { Dropdown } from '@genoffice/ui'
import {
  DEFAULT_MAX_OUTPUT_TOKENS,
  MAX_MAX_OUTPUT_TOKENS,
  MIN_MAX_OUTPUT_TOKENS,
  clampMaxOutputTokens,
} from '@genoffice/ai-provider'
import type { AiSettings } from '@genoffice/ai-provider'
import { BUILTIN_PRESETS, type AiFeatures, type PresetSkillDef } from '@genoffice/agent-core'
import { useI18n } from './locale'
import type { StringKey, TFunc } from './locale'
import {
  useAccount,
  accountBalanceText,
  accountMonthUsedText,
  accountAiPendingText,
  accountMcpUsage,
  accountMcpWalletOpened,
  accountSharedWallet,
  accountSharedPaidText,
  accountSharedGiftText,
  accountMcpBalanceText,
  accountMcpUsedText,
  accountMcpPendingText,
} from './use-account'
import type { AiCatalogEntry, UiTheme } from '../../shared/home-api'
import { ProviderLogo } from './provider-logos'
import { AccountMcpSettings } from './AccountMcpSettings'
import './settings.css'

// ── Settings modal (opened from the account menu) ─────────
// Genspark-style two-pane dialog: section nav on the left, fields on the right.
// All values go through the existing home IPC; nothing is stored locally.

// sorted by ISO 639 language code — native-script labels have no natural
// shared alphabet, so the code is the ordering key
const LANG_OPTIONS = [
  { value: 'ar', label: 'العربية' },
  { value: 'de', label: 'Deutsch' },
  { value: 'en', label: 'English' },
  { value: 'es', label: 'Español' },
  { value: 'fr', label: 'Français' },
  { value: 'he', label: 'עברית' },
  { value: 'hi', label: 'हिन्दी' },
  { value: 'id', label: 'Bahasa Indonesia' },
  { value: 'it', label: 'Italiano' },
  { value: 'ja', label: '日本語' },
  { value: 'ko', label: '한국어' },
  { value: 'ms', label: 'Bahasa Melayu' },
  { value: 'nl', label: 'Nederlands' },
  { value: 'pl', label: 'Polski' },
  { value: 'pt', label: 'Português' },
  { value: 'ru', label: 'Русский' },
  { value: 'th', label: 'ไทย' },
  { value: 'zh', label: '简体中文' },
  { value: 'zh-TW', label: '繁體中文' },
] as const

// GenMail's option order: follow-system first, then the manual picks
const THEME_OPTIONS = [
  { value: 'system', labelKey: 'themeSystem' },
  { value: 'light', labelKey: 'themeLight' },
  { value: 'dark', labelKey: 'themeDark' },
] as const satisfies readonly { value: UiTheme; labelKey: StringKey }[]

const CHANNEL_OPTIONS = [
  { value: 'stable', labelKey: 'channelStable' },
  { value: 'beta', labelKey: 'channelBeta' },
] as const satisfies readonly { value: 'stable' | 'beta'; labelKey: StringKey }[]

/** GitHub-style abbreviated stargazer count (2591 → "2.6k") — the number is
 * social proof, not a metric; the cached/exact value would only look stale */
type SectionId = 'account' | 'aiModel' | 'skills' | 'general' | 'about'

const SECTIONS: readonly { id: SectionId; labelKey: StringKey }[] = [
  { id: 'account', labelKey: 'accountSection' },
  { id: 'aiModel', labelKey: 'setSecAiModel' },
  { id: 'skills', labelKey: 'setSecSkills' },
  { id: 'general', labelKey: 'setSecGeneral' },
  { id: 'about', labelKey: 'setSecAbout' },
]

function SectionIcon({ id }: { id: SectionId }) {
  if (id === 'account') {
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="8" cy="5.2" r="2.9" stroke="currentColor" strokeWidth="1.3" />
        <path
          d="M2.7 13.6a5.5 5.5 0 0 1 10.6 0"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
        />
      </svg>
    )
  }
  if (id === 'aiModel') {
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M8 1.8 9.5 6l4.2 1.5L9.5 9 8 13.2 6.5 9 2.3 7.5 6.5 6 8 1.8Z"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
        <path
          d="M12.8 11.2v3M11.3 12.7h3"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
        />
      </svg>
    )
  }
  if (id === 'skills') {
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M8 1.8 9.4 5.6l3.8 1.4-3.8 1.4L8 12.2 6.6 8.4 2.8 7l3.8-1.4L8 1.8Z"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
        <circle cx="12.8" cy="12.4" r="1.4" stroke="currentColor" strokeWidth="1.2" />
      </svg>
    )
  }
  if (id === 'general') {
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M2 5h8M13 5h1M2 11h1M6 11h8"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
        />
        <circle cx="11.5" cy="5" r="1.7" stroke="currentColor" strokeWidth="1.3" />
        <circle cx="4.5" cy="11" r="1.7" stroke="currentColor" strokeWidth="1.3" />
      </svg>
    )
  }
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="6.3" stroke="currentColor" strokeWidth="1.3" />
      <path d="M8 7.4v3.4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <circle cx="8" cy="5.1" r="0.8" fill="currentColor" />
    </svg>
  )
}

/** label-over-value field row with an optional right-aligned action */
function Field({
  label,
  value,
  valueTitle,
  action,
}: {
  label: string
  value: string
  valueTitle?: string
  action?: ReactNode
}) {
  return (
    <div className="set-field">
      <div className="set-field-text">
        <div className="set-field-label">{label}</div>
        <div className="set-field-value" data-tip={valueTitle}>
          {value}
        </div>
      </div>
      {action}
    </div>
  )
}

/** AI model pane: provider / model / key / base URL, saved to userData/ai-settings.json */
function AiModelPane({ t }: { t: TFunc }) {
  const [catalog] = useState<AiCatalogEntry[]>(() => window.aiOffice.getAiProviders?.() ?? [])
  const [settings, setSettings] = useState<AiSettings | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saved, setSaved] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; error?: string } | null>(null)
  /** free-typed value of the output-cap field; committed (and clamped) on blur */
  const [maxTokensDraft, setMaxTokensDraft] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void window.aiOffice.getAiSettings?.().then((s) => {
      // Display-only: s.provider may be the activeProvider fallback for a
      // half-configured BYOK selection, so writing anything back here would
      // clobber the stored choice.
      if (!alive || !s) return
      setSettings(s)
    })
    return () => {
      alive = false
    }
  }, [])

  if (!settings) return null
  const provider = settings.provider
  const meta = catalog.find((c) => c.id === provider)
  /** managed (FangTang billing) build: sign-in configures everything, so the
   * raw provider internals (model / key / base URL / output cap) stay out of
   * the settings UI — deployment overrides still work via ai-settings.json */
  const managed = catalog.length === 1 && catalog[0]?.id === 'fangtang'
  const config = settings.providers[provider] ?? {
    apiKey: '',
    model: meta?.defaultModel ?? '',
  }
  const touch = () => {
    setDirty(true)
    setSaved(false)
    setTestResult(null)
  }
  const updateConfig = (patch: Partial<typeof config>) => {
    setSettings({
      ...settings,
      providers: { ...settings.providers, [provider]: { ...config, ...patch } },
    })
    touch()
  }
  /** Commit the output-cap input: clamp what was typed and drop a no-op edit */
  const commitMaxTokens = () => {
    if (maxTokensDraft === null) return
    setMaxTokensDraft(null)
    const next = clampMaxOutputTokens(Number.parseInt(maxTokensDraft, 10))
    if (next === (settings.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS)) return
    setSettings({ ...settings, maxOutputTokens: next })
    touch()
  }
  const selectProvider = (id: AiSettings['provider']) => {
    setSettings({ ...settings, provider: id })
    touch()
  }
  const save = () => {
    window.aiOffice
      .setAiSettings?.(settings)
      .then(() => {
        setDirty(false)
        setSaved(true)
      })
      .catch((error) => {
        window.alert(error instanceof Error ? error.message : String(error))
      })
  }
  const test = () => {
    setTesting(true)
    setTestResult(null)
    window.aiOffice
      .testAiSettings?.(settings)
      .then((r) => setTestResult(r ?? { ok: false }))
      .catch((error) =>
        setTestResult({ ok: false, error: error instanceof Error ? error.message : String(error) }),
      )
      .finally(() => setTesting(false))
  }

  return (
    <>
      <h3 className="set-pane-title">{t('setSecAiModel')}</h3>
      <ManagedAiNote />
      <div className="set-field">
        <div className="set-field-text">
          <label className="set-field-label">{t('setAiProvider')}</label>
        </div>
        <Dropdown
          className="set-dd"
          value={managed ? 'fangtang' : provider}
          ariaLabel={t('setAiProvider')}
          options={catalog.map((c) => ({
            value: c.id,
            label: c.label,
            render: (
              <>
                <ProviderLogo id={c.id} />
                {c.label}
              </>
            ),
          }))}
          onPick={(v) => selectProvider(v as AiSettings['provider'])}
        />
      </div>

      {!managed && (
        <div className="set-field">
          <div className="set-field-text">
            <label className="set-field-label">{t('setAiModelId')}</label>
          </div>
          {meta && meta.models.length > 0 ? (
            <Dropdown
              className="set-dd"
              value={config.model || meta.defaultModel}
              ariaLabel={t('setAiModelId')}
              options={meta.models.map((m) => ({ value: m, label: m }))}
              onPick={(m) => updateConfig({ model: m })}
            />
          ) : (
            <input
              id="set-ai-model"
              className="set-input"
              type="text"
              value={config.model}
              placeholder="model-id"
              spellCheck={false}
              onChange={(e) => updateConfig({ model: e.target.value })}
            />
          )}
        </div>
      )}
      {!managed && (
        <>
          <div className="set-field">
            <div className="set-field-text">
              <div className="set-field-stack">
                <label className="set-field-label" htmlFor="set-ai-key">
                  {t('setAiApiKey')}
                </label>
                <div className="set-field-desc">{t('setAiKeyHint')}</div>
              </div>
            </div>
            <input
              id="set-ai-key"
              className="set-input"
              type="password"
              value={config.apiKey}
              placeholder={meta?.keyPlaceholder ?? 'API Key'}
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => updateConfig({ apiKey: e.target.value.trim() })}
            />
          </div>
          <div className="set-field">
            <div className="set-field-text">
              <div className="set-field-stack">
                <label className="set-field-label" htmlFor="set-ai-base-url">
                  {t('setAiBaseUrl')}
                </label>
                {!meta?.needsBaseUrl && (
                  <div className="set-field-desc">{t('setAiBaseUrlHint')}</div>
                )}
              </div>
            </div>
            <input
              id="set-ai-base-url"
              className="set-input"
              type="text"
              value={config.baseUrl ?? ''}
              placeholder={meta?.needsBaseUrl ? 'https://…/v1' : meta?.defaultBaseUrl}
              spellCheck={false}
              onChange={(e) => updateConfig({ baseUrl: e.target.value.trim() })}
            />
          </div>
        </>
      )}
      {!managed && (
        <div className="set-field">
          <div className="set-field-text">
            <div className="set-field-stack">
              <label className="set-field-label" htmlFor="set-ai-max-tokens">
                {t('setAiMaxTokens')}
              </label>
              <div className="set-field-desc">{t('setAiMaxTokensDesc')}</div>
            </div>
          </div>
          <input
            id="set-ai-max-tokens"
            className="set-input"
            type="number"
            min={MIN_MAX_OUTPUT_TOKENS}
            max={MAX_MAX_OUTPUT_TOKENS}
            step={1024}
            value={maxTokensDraft ?? String(settings.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS)}
            onChange={(e) => setMaxTokensDraft(e.target.value)}
            onBlur={commitMaxTokens}
          />
        </div>
      )}
      <div className="set-pane-footer">
        <AiStatusPill
          status={
            testing
              ? { kind: 'testing', text: t('setAiTesting') }
              : testResult
                ? testResult.ok
                  ? { kind: 'ok', text: t('setAiTestOk') }
                  : { kind: 'err', text: testResult.error || t('setAiTestFail') }
                : saved
                  ? { kind: 'ok', text: t('setAiSaved') }
                  : null
          }
        />
        {!managed && (
          <button className="set-btn" disabled={testing} onClick={test}>
            {t('setAiTest')}
          </button>
        )}
        {!managed && (
          <button className="set-btn primary" disabled={!dirty} onClick={save}>
            {t('setAiSave')}
          </button>
        )}
      </div>
    </>
  )
}

interface AiStatus {
  kind: 'testing' | 'ok' | 'err'
  text: string
}

/** colored feedback pill in the AI pane footer: spinner while testing, then success/error */
function AiStatusPill({ status }: { status: AiStatus | null }) {
  if (!status) return null
  return (
    <span
      className={`set-ai-status ${status.kind}`}
      role="status"
      // error text (HTTP body, network message) can be long — full text via native tooltip
      title={status.kind === 'err' ? status.text : undefined}
    >
      {status.kind === 'testing' ? (
        <span className="set-ai-spin" aria-hidden="true" />
      ) : status.kind === 'ok' ? (
        <svg
          className="set-ai-status-icon"
          width="14"
          height="14"
          viewBox="0 0 14 14"
          aria-hidden="true"
        >
          <circle cx="7" cy="7" r="6.3" fill="currentColor" opacity="0.16" />
          <path
            d="M4.2 7.3l1.9 1.9 3.7-4.3"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </svg>
      ) : (
        <svg
          className="set-ai-status-icon"
          width="14"
          height="14"
          viewBox="0 0 14 14"
          aria-hidden="true"
        >
          <circle cx="7" cy="7" r="6.3" fill="currentColor" opacity="0.16" />
          <path d="M7 3.8v3.9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <circle cx="7" cy="10.1" r="1" fill="currentColor" />
        </svg>
      )}
      <span className="set-ai-status-text">{status.text}</span>
    </span>
  )
}

const APP_LABELS: Record<string, string> = {
  docs: 'Docs',
  sheets: 'Sheets',
  slides: 'Slides',
  pdf: 'PDF',
  markdown: 'Markdown',
}

/** Built-in generation skills pane: per-app visibility of the chat picker.
 * Lists the EFFECTIVE catalog — file presets (presets/<app>/*.md) replace the
 * compiled-in entries per app, exactly what the chat pickers offer. */
function SkillsPane({ t }: { t: TFunc }) {
  const [features, setFeatures] = useState<AiFeatures | null>(null)
  const [disabled, setDisabled] = useState<ReadonlySet<string>>(new Set())
  const [catalog, setCatalog] = useState<readonly PresetSkillDef[]>(BUILTIN_PRESETS)

  useEffect(() => {
    let alive = true
    void window.aiOffice
      .getAiFeatures()
      .then((f) => {
        if (!alive) return
        setFeatures(f ?? {})
        setDisabled(new Set(f?.disabledPresets ?? []))
      })
      .catch(() => {})
    void window.aiOffice
      .getPresetCatalog()
      .then((presets) => {
        if (alive && presets.length > 0) setCatalog(presets)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  const toggle = (id: string) => {
    const next = new Set(disabled)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setDisabled(next)
    const updated: AiFeatures = { ...(features ?? {}), disabledPresets: [...next] }
    setFeatures(updated)
    void window.aiOffice.setAiFeatures(updated).catch(() => {})
  }

  const apps = [...new Set(catalog.map((p) => p.app))]
  return (
    <>
      <h3 className="set-pane-title">{t('setSecSkills')}</h3>
      <div className="set-field-desc set-skills-desc">{t('setSkillsDesc')}</div>
      {apps.map((app) => (
        <div key={app} className="set-skills-group">
          <div className="set-skills-app">{APP_LABELS[app] ?? app}</div>
          {catalog
            .filter((p) => p.app === app)
            .map((preset) => (
              <div key={preset.id} className="set-field set-skill-row">
                <div className="set-field-text">
                  <div className="set-field-stack">
                    <div className="set-field-label">
                      {preset.nameEn ? `${preset.name} · ${preset.nameEn}` : preset.name}
                    </div>
                    <div className="set-field-desc">{preset.description}</div>
                  </div>
                </div>
                <button
                  className="set-switch"
                  role="switch"
                  aria-checked={!disabled.has(preset.id)}
                  aria-label={`${preset.name} (${APP_LABELS[app] ?? app})`}
                  onClick={() => toggle(preset.id)}
                />
              </div>
            ))}
        </div>
      ))}
    </>
  )
}

/** one-line note on the AI pane: signed-in users are billed from the 方塘 balance */
function ManagedAiNote() {
  const { t } = useI18n()
  const account = useAccount()
  if (!account.loggedIn) return <p className="set-ai-note">{t('setAiByokNote')}</p>
  return <p className="set-ai-note">{t('accountManagedNote')}</p>
}

/** Account pane: 方塘 sign-in state, balance, recharge and sign-out */
function AccountPane() {
  const { t } = useI18n()
  const account = useAccount()
  if (!account.loggedIn || account.session?.sessionIssue) {
    return (
      <>
        <h3 className="set-pane-title">{t('accountSection')}</h3>
        <Field
          label={t('accountSection')}
          value={account.errorText ?? t('accountSignedOut')}
          action={
            <>
              {account.session?.sessionIssue === 'refresh-failed' && (
                <button className="set-btn" onClick={account.refreshUsage} disabled={account.busy}>
                  {t('cloudRetry')}
                </button>
              )}
              <button
                className="set-btn primary"
                onClick={() => void account.login()}
                disabled={account.busy}
              >
                {t('accountSignIn')}
              </button>
            </>
          }
        />
        <AccountMcpSettings account={account} />
      </>
    )
  }
  return (
    <>
      <h3 className="set-pane-title">{t('accountSection')}</h3>
      {account.session?.rechargeAccountChanged && (
        <p className="set-ai-note">{t('accountRechargeChanged')}</p>
      )}
      <Field
        label={t('accountSection')}
        value={account.name}
        action={
          <button className="set-btn danger" onClick={account.logout}>
            {t('accountSignOut')}
          </button>
        }
      />
      <Field
        label={t('accountBalance')}
        value={accountBalanceText(account.usage) ?? '—'}
        action={
          <button className="set-btn" onClick={() => account.recharge('office_ai')}>
            {t('accountRecharge')}
          </button>
        }
      />
      {accountSharedWallet(account.usage) && (
        <>
          <Field
            label={t('accountPaidBalance')}
            value={accountSharedPaidText(account.usage) ?? '—'}
          />
          <Field
            label={t('accountGiftBalance')}
            value={accountSharedGiftText(account.usage) ?? '—'}
          />
        </>
      )}
      <p className="set-ai-note">{t('accountManagedNote')}</p>
      <Field label={t('accountMonthUsed')} value={accountMonthUsedText(account.usage) ?? '—'} />
      {accountAiPendingText(account.usage) && (
        <Field label={t('accountAiPending')} value={accountAiPendingText(account.usage)!} />
      )}
      <AccountMcpSettings account={account} />
      {accountMcpUsage(account.usage) && (
        <>
          {!accountSharedWallet(account.usage) && (
            <Field
              label={t('accountMcpBalance')}
              value={
                accountMcpWalletOpened(account.usage) === false
                  ? t('accountMcpNotOpened')
                  : (accountMcpBalanceText(account.usage) ?? '—')
              }
              action={
                <button className="set-btn" onClick={() => account.recharge('office_ai')}>
                  {t('accountRecharge')}
                </button>
              }
            />
          )}
          <Field label={t('accountMcpUsed')} value={accountMcpUsedText(account.usage) ?? '—'} />
          <Field
            label={t('accountMcpPending')}
            value={accountMcpPendingText(account.usage) ?? '—'}
          />
        </>
      )}
    </>
  )
}

export interface SettingsModalProps {
  onClose: () => void
}

export function SettingsModal({ onClose }: SettingsModalProps) {
  const { lang, setLang, t } = useI18n()
  const [section, setSection] = useState<SectionId>('general')
  const [theme, setTheme] = useState<UiTheme>('system')
  const [saveDir, setSaveDir] = useState('')
  const [analyticsOn, setAnalyticsOn] = useState(true)
  const [analyticsSaving, setAnalyticsSaving] = useState(false)
  const [channel, setChannel] = useState<'stable' | 'beta'>('stable')
  const [appVersion, setAppVersion] = useState('')

  useEffect(() => {
    let alive = true
    void window.aiOffice.getTheme?.().then((th) => {
      if (alive) setTheme(th)
    })
    void window.aiOffice.getDefaultSaveDir?.().then((dir) => {
      if (alive && dir) setSaveDir(dir)
    })
    void window.aiOffice.getAnalyticsEnabled?.().then((on) => {
      if (alive) setAnalyticsOn(on !== false)
    })
    void window.aiOffice.getUpdateChannel?.().then((ch) => {
      if (alive) setChannel(ch)
    })
    void window.aiOffice.getAppVersion?.().then((v) => {
      if (alive && v) setAppVersion(v)
    })
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose])

  const applyTheme = (next: UiTheme) => {
    setTheme(next)
    void window.aiOffice.setTheme(next)
    if (next === 'system') document.documentElement.removeAttribute('data-theme')
    else document.documentElement.setAttribute('data-theme', next)
  }

  const changeSaveDir = () => {
    void window.aiOffice.pickDefaultSaveDir?.().then((dir) => {
      if (dir) setSaveDir(dir)
    })
  }

  return (
    <div
      className="set-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="set-dialog" role="dialog" aria-modal="true" aria-label={t('settings')}>
        <div className="set-header">
          <h2 className="set-title">{t('settings')}</h2>
          <button className="set-close" onClick={onClose} aria-label={t('cancel')}>
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
              <path
                d="M2 2l10 10M12 2L2 12"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
        <div className="set-body">
          <nav className="set-nav" aria-label={t('settings')}>
            {SECTIONS.map((s) => (
              <button
                key={s.id}
                className={`set-nav-item${section === s.id ? ' active' : ''}`}
                aria-current={section === s.id}
                onClick={() => setSection(s.id)}
              >
                <SectionIcon id={s.id} />
                {t(s.labelKey)}
              </button>
            ))}
          </nav>
          <div className="set-pane">
            {section === 'account' && <AccountPane />}
            {section === 'aiModel' && <AiModelPane t={t} />}
            {section === 'skills' && <SkillsPane t={t} />}
            {section === 'general' && (
              <>
                <h3 className="set-pane-title">{t('setSecGeneral')}</h3>
                <div className="set-field">
                  <div className="set-field-text">
                    <label className="set-field-label">{t('language')}</label>
                  </div>
                  <Dropdown
                    className="set-dd"
                    value={lang}
                    ariaLabel={t('language')}
                    options={LANG_OPTIONS.map((opt) => ({ value: opt.value, label: opt.label }))}
                    onPick={(v) => setLang(v as typeof lang)}
                  />
                </div>
                <div className="set-field">
                  <div className="set-field-text">
                    <label className="set-field-label">{t('theme')}</label>
                  </div>
                  <Dropdown
                    className="set-dd"
                    value={theme}
                    ariaLabel={t('theme')}
                    options={THEME_OPTIONS.map((opt) => ({
                      value: opt.value,
                      label: t(opt.labelKey),
                    }))}
                    onPick={(v) => applyTheme(v as UiTheme)}
                  />
                </div>
                <Field
                  label={t('saveLocation')}
                  value={saveDir || '—'}
                  valueTitle={saveDir}
                  action={
                    <button className="set-btn" onClick={changeSaveDir}>
                      {t('setChange')}
                    </button>
                  }
                />
                <div className="set-field">
                  <div className="set-field-text">
                    <div className="set-field-stack">
                      <div className="set-field-label">{t('setAnalytics')}</div>
                      <div className="set-field-desc">{t('setAnalyticsDesc')}</div>
                    </div>
                  </div>
                  <button
                    className="set-switch"
                    role="switch"
                    aria-checked={analyticsOn}
                    aria-label={t('setAnalytics')}
                    disabled={analyticsSaving}
                    onClick={() => {
                      const next = !analyticsOn
                      setAnalyticsSaving(true)
                      void window.aiOffice
                        .setAnalyticsEnabled(next)
                        .then((persisted) => {
                          if (persisted) setAnalyticsOn(next)
                        })
                        .catch(() => {})
                        .finally(() => setAnalyticsSaving(false))
                    }}
                  />
                </div>
              </>
            )}
            {section === 'about' && (
              <>
                <h3 className="set-pane-title">{t('setSecAbout')}</h3>
                <Field label={t('versionLabel')} value={appVersion || '—'} />
                <div className="set-field">
                  <div className="set-field-text">
                    <label className="set-field-label">{t('updateChannel')}</label>
                  </div>
                  <Dropdown
                    className="set-dd"
                    value={channel}
                    ariaLabel={t('updateChannel')}
                    options={CHANNEL_OPTIONS.map((opt) => ({
                      value: opt.value,
                      label: t(opt.labelKey),
                    }))}
                    onPick={(v) => {
                      const next = v === 'beta' ? 'beta' : 'stable'
                      setChannel(next)
                      void window.aiOffice.setUpdateChannel(next)
                    }}
                  />
                </div>
                <Field
                  label={t('setWebsite')}
                  value="www.fang-tang.cn"
                  action={
                    <button
                      className="set-btn"
                      onClick={() => void window.aiOffice.openCompanySite?.()}
                    >
                      {t('setVisitSite')}
                    </button>
                  }
                />
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
