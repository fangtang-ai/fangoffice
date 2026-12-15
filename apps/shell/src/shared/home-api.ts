import type { PresetSkillDef } from '@genoffice/agent-core'
import type { AiChatResponse, AiProviderMeta, AiSettings } from '@genoffice/ai-provider'
import type {
  McpCallContext,
  McpCallResult,
  McpServerInfo,
  McpToolInfo,
  OfficeBillingProduct,
} from '@genoffice/agent-core'
import type { UpdateChannel } from './update-api'
import type { KnowledgeApi } from './knowledge-api'
import type { KnowledgeExpansionPack } from './knowledge-packages'

export type OfficeRechargeProduct = OfficeBillingProduct | 'knowledge_base'

/** UI language; kept self-contained here (mirrors Lang in @genoffice/i18n) */
export type UiLanguage =
  | 'zh'
  | 'en'
  | 'ja'
  | 'ko'
  | 'fr'
  | 'de'
  | 'es'
  | 'th'
  | 'id'
  | 'ru'
  | 'ar'
  | 'pt'
  | 'it'
  | 'pl'
  | 'nl'
  | 'ms'
  | 'he'
  | 'hi'
  | 'zh-TW'

/** UI theme preference */
export type UiTheme = 'light' | 'dark' | 'system'

/** a recent file entry shown on the home screen; type derives from the extension */
export interface RecentEntry {
  path: string
  name: string
  /** lowercased extension without the dot ('docx' | 'xlsx' | 'pptx') */
  ext: string
  /** last-modified time, ms since epoch */
  mtimeMs: number
  /** file size in bytes */
  sizeBytes: number
  /** whether the user starred this file */
  starred: boolean
  /** the path failed to stat (disconnected drive, moved, deleted) — kept
      listed like Word's recents instead of silently dropped (r158) */
  missing?: boolean
}

/** the account menu's view of the 方塘 account (empty = logged out / unavailable) */
export interface AccountView {
  sessionIssue?: 'expired' | 'refresh-failed'
  loggedIn: boolean
  userId?: string
  displayName?: string
  avatarUrl?: string
  /** one-shot: the session switched to another user while a recharge was open */
  rechargeAccountChanged?: boolean
}

/**
 * Aggregated balance/usage from GET /api/office/account (mapped in main:
 * monthChargedCny → monthUsedCny). Unknown fields pass through untouched so
 * the UI can render what exists.
 */
export type AccountUsage = Record<string, unknown>

/** the user-facing login errors (stable codes, localized in the renderer) */
export type AccountErrorCode =
  | 'account:not-configured'
  | 'account:busy'
  | 'account:canceled'
  | 'account:timeout'
  | 'account:failed'
  | 'account:expired'

/** paged query for the home file lists */
export interface RecentQuery {
  /** number of entries to skip (default 0) */
  offset?: number
  /** page size; 0 returns no entries but still reports totals (default 50) */
  limit?: number
  /** restrict to one extension ('docx' | 'xlsx' | 'pptx'); omit for all */
  ext?: string
}

export interface RecentPage {
  entries: RecentEntry[]
  /** total matching the query's ext filter */
  total: number
  /** total ignoring the ext filter (for the sidebar counters) */
  totalAll: number
}

export interface HomeApi {
  knowledge: KnowledgeApi
  /** unified recents across document types, newest first (paged) */
  recents(query?: RecentQuery): Promise<RecentPage>
  /** starred files (independent of the recent list), newest first (paged) */
  starred(query?: RecentQuery): Promise<RecentPage>
  /** stat a specific set of paths (project view); unstat-able files come back flagged `missing` */
  statPaths(paths: string[]): Promise<RecentEntry[]>
  /** star / unstar a file */
  toggleStar(path: string): Promise<void>
  /** open an existing file, routing to the right module by extension */
  openPath(path: string): Promise<void>
  /** file picker accepting every supported extension, then routes */
  browse(): Promise<void>
  /** open a docs window at its start screen */
  newDoc(opts?: { projectId?: string }): Promise<void>
  /** open a sheets window */
  newSheet(opts?: { projectId?: string }): Promise<void>
  /** open a slides tab at its start screen (open-a-pptx) */
  newSlide(opts?: { projectId?: string }): Promise<void>
  /** open a blank markdown editor tab */
  newMarkdown(opts?: { projectId?: string }): Promise<void>
  /** create a blank single-page PDF in the default save folder and open it */
  newPdf(opts?: { projectId?: string }): Promise<void>
  /** drop entries from the recent list (does not touch the files) */
  removeRecent(paths: string[]): Promise<void>
  /** reveal the file in Finder / Explorer */
  revealPath(path: string): Promise<void>
  /** rename the file on disk (same directory) and update the recent list */
  renameFile(path: string, newName: string): Promise<RenameResult>
  /** copy the file next to itself (localized "copy" suffix before .ext) and record it as recent */
  duplicateFile(path: string): Promise<void>
  /** move files to the trash and drop them from the recent list */
  deleteFiles(paths: string[]): Promise<void>
  /** open the OS trash, where deleted files can be restored */
  openTrash(): Promise<void>
  /** current UI language (persisted in userData/app-settings.json) */
  getLanguage(): Promise<UiLanguage>
  /** switch + persist the UI language; main rebuilds its menus to match */
  setLanguage(lang: UiLanguage): Promise<void>
  /** current update channel (persisted in userData/app-settings.json; default 'stable') */
  getUpdateChannel(): Promise<UpdateChannel>
  /** switch + persist the update channel; triggers an immediate update check */
  setUpdateChannel(channel: UpdateChannel): Promise<void>
  /** app version (from package.json / electron app.getVersion) */
  getAppVersion(): Promise<string>
  /** whether the first-run onboarding has been completed or skipped (persisted in userData/app-settings.json) */
  onboardingSeen(): Promise<boolean>
  /** mark onboarding done; analytics remains enabled unless separately opted out */
  setOnboardingSeen(): Promise<boolean>
  /** current UI theme preference (persisted in userData/app-settings.json) */
  getTheme(): Promise<UiTheme>
  /** switch + persist the UI theme; broadcasts 'app:theme-changed' to all web contents */
  setTheme(theme: UiTheme): Promise<void>
  /** whether anonymous usage statistics are enabled (default true in official builds) */
  getAnalyticsEnabled(): Promise<boolean>
  /** persist an explicit analytics opt-in or opt-out */
  setAnalyticsEnabled(enabled: boolean): Promise<boolean>
  /** effective default save folder for new/untitled files (configured in userData/app-settings.json, falls back to <Documents>/方塘Office) */
  getDefaultSaveDir(): Promise<string>
  /** directory picker to change the default save folder; resolves to the new folder, or null when canceled or the pick was unusable */
  pickDefaultSaveDir(): Promise<string | null>
  /** theme switched anywhere (broadcast from the main process) */
  onThemeChanged(handler: (theme: UiTheme) => void): () => void
  /** open the company website in the default browser */
  openCompanySite(): Promise<void>
  /** current 方塘 account (anonymous false-login view when not signed in) */
  getAccountSession(): Promise<AccountView>
  /** interactive Logto login via the system browser; resolves with the session view */
  loginAccount(): Promise<AccountView>
  /** sign out (end Logto session in the browser + clear local tokens) */
  logoutAccount(): Promise<void>
  /** aggregated AI usage/balance; null when signed out or the site is unreachable */
  getAccountUsage(): Promise<AccountUsage | null>
  /** Current public storage packs from the configured website; does not create an order. */
  getKnowledgeExpansionPacks(): Promise<KnowledgeExpansionPack[]>
  /** open the selected wallet's top-up page with the current desktop account */
  openRecharge(product: OfficeRechargeProduct): Promise<void>
  /** account session changed anywhere (login/logout/expiry, broadcast from main) */
  onAccountSessionChanged(handler: (session: AccountView) => void): () => void
  /** built-in skill visibility (Settings → 技能); shared across editors */
  getAiFeatures(): Promise<{ disabledPresets?: string[] }>
  /** effective built-in skill catalog (file presets replace compiled-in per app) */
  getPresetCatalog(): Promise<PresetSkillDef[]>
  /** built-in MCP servers (fangtang-mcp.json): status, tools, tool calls */
  getFangtangMcpEnabled(): Promise<boolean>
  setFangtangMcpEnabled(enabled: boolean): Promise<boolean>
  onFangtangMcpEnabledChanged(handler: (enabled: boolean) => void): () => void
  mcpStatus(): Promise<McpServerInfo[]>
  mcpListTools(server: string): Promise<McpToolInfo[]>
  mcpCallTool(
    server: string,
    tool: string,
    args: Record<string, unknown>,
    context?: McpCallContext,
  ): Promise<McpCallResult>

  setAiFeatures(features: { disabledPresets?: string[] }): Promise<void>
  /** AI settings (userData/ai-settings.json, shared by every editor) */
  getAiSettings(): Promise<AiSettings>
  /** persist AI settings; open editors pick the change up on their next settings read */
  setAiSettings(settings: AiSettings): Promise<void>
  /** provider catalog with each fixed endpoint's default base URL ('' for custom) */
  getAiProviders(): AiCatalogEntry[]
  /** one-shot round trip against the given (possibly unsaved) settings — the settings-UI connection test */
  testAiSettings(settings: AiSettings): Promise<AiChatResponse>
}

export interface AiCatalogEntry extends AiProviderMeta {
  /** default endpoint for fixed-endpoint providers ('' = model-dependent or user-supplied) */
  defaultBaseUrl: string
}

export interface RenameResult {
  ok: boolean
  /** the new absolute path when ok */
  path?: string
  error?: string
}

// ── Project-related APIs (P1) ────────────────────────────────

export interface ProjectSummaryEntry {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  fileCount: number
  lastActiveAt: string
  isDefault: boolean
}

export interface TimelineEntryItem {
  filePath: string
  fileName: string
  chatId: string
  ts: string
  role: 'user' | 'assistant'
  preview: string
  seq: number
}

export interface ProjectHomeApi {
  /** list all projects (with file count + last-active time) */
  listProjects(): Promise<ProjectSummaryEntry[]>
  /** list existing files currently belonging to a project */
  listFiles(projectId: string): Promise<string[]>
  /** create a project */
  createProject(name: string): Promise<ProjectSummaryEntry>
  /** rename a project */
  renameProject(id: string, name: string): Promise<void>
  /** soft-delete a project */
  deleteProject(id: string): Promise<void>
  /** move a file into the given project */
  moveFile(filePath: string, projectId: string): Promise<void>
  /** fetch the project timeline */
  getTimeline(projectId: string, limit?: number): Promise<TimelineEntryItem[]>
}

export const HOME_CHANNELS = {
  recents: 'home:recents',
  starred: 'home:starred',
  statPaths: 'home:stat-paths',
  toggleStar: 'home:toggle-star',
  openPath: 'home:open-path',
  browse: 'home:browse',
  newDoc: 'home:new-doc',
  newSheet: 'home:new-sheet',
  newSlide: 'home:new-slide',
  newMarkdown: 'home:new-markdown',
  newPdf: 'home:new-pdf',
  removeRecent: 'home:remove-recent',
  revealPath: 'home:reveal-path',
  renameFile: 'home:rename-file',
  duplicateFile: 'home:duplicate-file',
  deleteFiles: 'home:delete-files',
  openTrash: 'home:open-trash',
  getLanguage: 'home:get-language',
  setLanguage: 'home:set-language',
  getUpdateChannel: 'home:get-update-channel',
  setUpdateChannel: 'home:set-update-channel',
  getAppVersion: 'home:get-app-version',
  onboardingSeen: 'home:onboarding-seen',
  setOnboardingSeen: 'home:set-onboarding-seen',
  getTheme: 'home:get-theme',
  setTheme: 'home:set-theme',
  getAnalyticsEnabled: 'home:get-analytics-enabled',
  setAnalyticsEnabled: 'home:set-analytics-enabled',
  getFangtangMcpEnabled: 'home:get-fangtang-mcp-enabled',
  setFangtangMcpEnabled: 'home:set-fangtang-mcp-enabled',
  getDefaultSaveDir: 'home:get-default-save-dir',
  pickDefaultSaveDir: 'home:pick-default-save-dir',
  openCompanySite: 'home:open-company-site',
  getAccountSession: 'account:session',
  loginAccount: 'account:login',
  logoutAccount: 'account:logout',
  getAccountUsage: 'account:usage',
  getKnowledgeExpansionPacks: 'account:knowledge-expansion-packs',
  openRecharge: 'account:open-recharge',
} as const

export const PROJECT_CHANNELS = {
  list: 'project:list',
  files: 'project:files',
  create: 'project:create',
  rename: 'project:rename',
  delete: 'project:delete',
  moveFile: 'project:moveFile',
  timeline: 'project:timeline',
} as const
