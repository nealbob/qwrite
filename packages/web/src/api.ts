/**
 * Typed client for the qwrite server HTTP API (docs/ARCHITECTURE.md).
 * Same-origin only.
 */
import type { ContextItem } from '@qwrite/core';
import type {
  ApplyTemplateMode, ApplyTemplateResponse, PictureConflict, AttributeRequest,
  BibEntry,
  ChangeActionRequest,
  ChangeGroupRequest,
  ChangesResponse,
  QwriteSettings,
  CodeInfo,
  CodeLanguage,
  CodeSettings,
  InterpreterCheck,
  DocPayload,
  ExportRequest,
  ExportResponse,
  FsListResponse,
  PandocBlock,
  RecentDoc,
  RecentCard,
  ReferenceDocResponse,
  FontsResponse,
  TemplateGenerateResult,
  TemplateInfo,
  TemplateResponse,
  TemplateSpecFile,
  RenderCitationsRequest,
  RenderCitationsResponse,
  SaveBlocksRequest,
  SaveResponse,
  SaveTextRequest,
  SelectionInfo,
  ServerEvent,
  RepoStatus,
  CommitDraft,
  CommitResult,
  SyncResult,
  SyncErrorCode,
  ConflictChoice,
  GitIdentity,
  CloneRequest,
  ZoteroHit,
  ZoteroStatus,
  MemoryEntry,
  MemoryResponse,
  MemoryScope,
  StatsResponse,
  ToolsStatus,
  GitRemoteStatus,
  AiApiRunnerId,
  AiClientId,
  AiClientsResponse,
  AiConfig,
  AiConfigResponse,
  AiConnectionCheck,
  AiModelOption,
  AiPromptResponse,
  AiRunRequest,
  AiRunStatus,
  AiRunnerId,
  CleanPublishRequest,
  CleanPublishResult,
  ConsolidationStatus,
} from '@qwrite/core/types';

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: any = undefined;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const msg = (data && (data.error || data.message)) || text || res.statusText;
    throw new ApiError(`${method} ${path}: ${msg}`, res.status);
  }
  return data as T;
}

export interface CrossrefResult {
  title: string;
  authors: string;
  year: string | number;
  doi: string;
  container: string;
  bibtex: string;
}

/** A resolved comment thread from the history (`.qwrite/resolved-comments.jsonl`). */
export interface ResolvedComment {
  id: string;
  anchor: string;
  entries: Array<{ author: string; to?: string; date: string; body: string }>;
  resolvedBy: string;
  resolvedByKind: string;
  resolvedAt: string;
}

/** A proof render (server/src/proof.ts ProofResult). */
export interface ProofResult {
  ok: boolean;
  format: 'pdf' | 'docx' | 'html' | 'pptx';
  name?: string;
  engine?: string;
  label?: string;
  log: string;
  error?: string;
  ms: number;
}

/** What the new-document dialog puts in the front matter; blank fields are left out. */
export interface NewDocDetails {
  subtitle?: string;
  authors?: string[];
  date?: string;
  purpose?: string;
  context?: ContextItem[];
}

/** The user's name (GET/PATCH /api/profile). */
export interface ProfileInfo {
  /** The name the user chose, or null (git's is used). */
  displayName: string | null;
  /** The name used when none is chosen: the computer account's full name, else git's. */
  defaultName: string | null;
  /** The name in use now. */
  user: string | null;
  userAliases: string[];
}

export const api = {
  getProfile: () => call<ProfileInfo>('GET', '/api/profile'),
  setProfile: (p: { displayName: string | null }) => call<ProfileInfo>('PATCH', '/api/profile', p),
  getTools: (fresh = false) => call<ToolsStatus>('GET', `/api/tools${fresh ? '?fresh=1' : ''}`),
  setTools: (p: { quarto: string | null }) => call<ToolsStatus>('PATCH', '/api/tools', p),
  getAiClients: () => call<AiClientsResponse>('GET', '/api/ai-clients'),
  connectAiClient: (id: AiClientId) => call<{ status: AiClientsResponse; backupPath: string | null; restartNote?: string }>('POST', '/api/ai-clients/connect', { id }),
  getDoc: () => call<DocPayload>('GET', '/api/doc'),
  stats: () => call<StatsResponse>('GET', '/api/stats'),
  saveStats: (path: string, html: string, overwrite = false) => call<{ path: string }>('POST', '/api/stats/save', { path, html, overwrite }),
  saveBlocks: (req: SaveBlocksRequest) => call<SaveResponse>('PUT', '/api/doc/blocks', req),
  saveText: (req: SaveTextRequest) => call<SaveResponse>('PUT', '/api/doc/text', req),
  patchFrontmatter: (req: { baseVersion: string; set?: Record<string, unknown>; unset?: string[] }) =>
    call<SaveResponse>('PATCH', '/api/doc/frontmatter', req),
  parse: (markdown: string) => call<{ blocks: PandocBlock[] }>('POST', '/api/pandoc/parse', { markdown }),
  write: (blocks: PandocBlock[]) => call<{ markdown: string }>('POST', '/api/pandoc/write', { blocks }),
  getBib: () => call<{ files: string[]; entries: BibEntry[] }>('GET', '/api/bib'),
  addBib: (bibtex: string) =>
    call<{ entries: BibEntry[]; zotero?: { saved: Array<{ key: string; id: string; created: boolean }>; error?: string } }>('POST', '/api/bib', { bibtex }),
  searchBib: (q: string) => call<{ results: CrossrefResult[] }>('GET', `/api/bib/search?q=${encodeURIComponent(q)}`),
  // Zotero (a library to find references in; imported entries go into the .bib)
  zotero: () => call<ZoteroStatus>('GET', '/api/zotero'),
  zoteroConnect: (req: { apiKey: string } | { local: true }) => call<ZoteroStatus>('POST', '/api/zotero/connect', req),
  zoteroDisconnect: () => call<ZoteroStatus>('POST', '/api/zotero/disconnect'),
  zoteroSync: () => call<ZoteroStatus>('POST', '/api/zotero/sync'),
  zoteroOptions: (o: { saveNew?: boolean; saveCollection?: { key: string; name: string } | null }) => call<ZoteroStatus>('PATCH', '/api/zotero/options', o),
  zoteroCollections: () => call<{ collections: Array<{ key: string; name: string }> }>('GET', '/api/zotero/collections'),
  zoteroSearch: (q: string, limit = 12) => call<{ hits: ZoteroHit[] }>('GET', `/api/zotero/search?q=${encodeURIComponent(q)}&limit=${limit}`),
  zoteroImport: (ids: string[]) => call<{ items: Array<{ id: string; key: string; added: boolean }>; entries: BibEntry[] }>('POST', '/api/zotero/import', { ids }),
  zoteroRefresh: () => call<{ updated: string[]; failed: Array<{ key: string; error: string }>; entries: BibEntry[] }>('POST', '/api/zotero/refresh'),
  renderCitations: (req: RenderCitationsRequest) => call<RenderCitationsResponse>('POST', '/api/citations/render', req),
  exportDoc: (req: ExportRequest) => call<ExportResponse>('POST', '/api/export', req),
  referenceDoc: () => call<ReferenceDocResponse>('GET', '/api/reference-doc'),
  // Templates (`_extensions/<name>/qwrite-template.yml`)
  template: () => call<TemplateResponse>('GET', '/api/template'),
  templateSpec: (name: string) => call<TemplateSpecFile>('GET', `/api/template/spec?name=${encodeURIComponent(name)}`),
  /** `dir`: the styles' folder; refused when the open document's are elsewhere by now. */
  templateSave: (name: string, spec: Record<string, unknown>, dir?: string) =>
    call<{ file: TemplateSpecFile; generated: TemplateGenerateResult }>('PUT', '/api/template/spec', { name, spec, dir }),
  templateReset: (name: string) => call<TemplateSpecFile>('POST', '/api/template/reset', { name }),
  templateApply: (name: string, mode: ApplyTemplateMode) => call<ApplyTemplateResponse>('POST', '/api/template/apply', { name, mode }),
  fonts: (fresh = false) => call<FontsResponse>('GET', `/api/fonts${fresh ? '?fresh=1' : ''}`),
  selection: (info: SelectionInfo) => call<{ ok: true }>('POST', '/api/selection', info),
  // Files (File menu)
  fsList: (dir: string, filter?: 'images' | 'html' | 'all') => call<FsListResponse>('GET', `/api/fs/list?dir=${encodeURIComponent(dir)}${filter ? `&filter=${filter}` : ''}`),
  fsRecent: () => call<{ current: string | null; recent: RecentDoc[] }>('GET', '/api/fs/recent'),
  /** The start screen's gallery: recent documents as cards. */
  fsRecentCards: () => call<{ cards: RecentCard[] }>('GET', '/api/fs/recent-cards?draw=1'),
  fsOpen: (path: string) => call<{ path: string }>('POST', '/api/fs/open', { path }),
  /** Open a fresh editable copy of the bundled Getting Started guide. */
  fsGuide: (fresh = true) => call<{ path: string }>('POST', '/api/fs/guide', { fresh }),
  /** `folder`: `path` is the document's folder, and the file takes its name. */
  fsNew: (path: string, title?: string, template?: string, folder?: boolean, details?: NewDocDetails) =>
    call<{ path: string }>('POST', '/api/fs/new', { path, title, template, folder, ...details }),
  /** The proof pane: render the real output (server/src/proof.ts). */
  proof: (format: 'pdf' | 'docx' | 'html' | 'pptx') => call<ProofResult>('POST', '/api/proof', { format }),
  /** File > Save as template: the open document into My templates. */
  templateSaveAs: (b: { name: string; title: string; description?: string; keepText: boolean; spec?: Record<string, unknown> | null; replace?: boolean }) =>
    call<{ dir: string; name: string; assets: string[]; warnings: string[] }>('POST', '/api/template/save-as', b),
  /** Templates available for File > New from template (works with no document open). */
  templateList: () => call<{ templates: TemplateInfo[] }>('GET', '/api/template/list?draw=1'),
  /** Put a picture into the document's folder: a file (relative to the document, or absolute), or pasted data (base64). */
  pictureAdd: (b: { path: string; keep?: boolean } | { name: string; data: string }) => call<{ src: string }>('POST', '/api/picture', b),
  pictureConflicts: () => call<{ conflicts: PictureConflict[] }>('GET', '/api/picture/conflicts'),
  pictureResolve: (path: string, use: 'original' | 'copy') => call<{ conflicts: PictureConflict[] }>('POST', '/api/picture/resolve', { path, use }),
  /** File > Move to its own folder. */
  fsOwnFolder: () => call<{ path: string; warnings: string[] }>('POST', '/api/fs/own-folder', {}),
  fsSaveAs: (path: string, folder?: boolean) => call<{ path: string; warnings?: string[] }>('POST', '/api/fs/save-as', { path, folder }),
  fsReveal: () => call<{ ok: true }>('POST', '/api/fs/reveal'),
  fsClose: () => call<{ ok: true }>('POST', '/api/fs/close'),
  quit: () => call<{ ok: true }>('POST', '/api/quit'),
  // Review
  getChanges: () => call<ChangesResponse>('GET', '/api/changes'),
  acceptChange: (id: string, req: ChangeActionRequest = {}) => call<ChangesResponse>('POST', `/api/changes/${encodeURIComponent(id)}/accept`, req),
  rejectChange: (id: string, req: ChangeActionRequest = {}) =>
    call<{ doc: DocPayload; changes: ChangesResponse }>('POST', `/api/changes/${encodeURIComponent(id)}/reject`, req),
  attributeChange: (id: string, req: AttributeRequest) => call<ChangesResponse>('POST', `/api/changes/${encodeURIComponent(id)}/attribute`, req),
  attribute: (req: AttributeRequest) => call<ChangesResponse>('POST', '/api/attribute', req),
  getSettings: () => call<QwriteSettings>('GET', '/api/settings'),
  patchSettings: (p: Partial<QwriteSettings>) => call<QwriteSettings>('PATCH', '/api/settings', p),
  // code execution (kept on this computer)
  codeInfo: () => call<CodeInfo>('GET', '/api/code'),
  patchCode: (p: Partial<CodeSettings>) => call<CodeInfo>('PATCH', '/api/code', p),
  checkInterpreter: (language: CodeLanguage, path?: string) => call<InterpreterCheck>('POST', '/api/code/check', { language, path }),
  acceptAll: () => call<ChangesResponse>('POST', '/api/changes/accept-all'),
  acceptSelected: (req: ChangeGroupRequest) => call<ChangesResponse>('POST', '/api/changes/accept-selected', req),
  rejectSelected: (req: ChangeGroupRequest) => call<{ doc: DocPayload; changes: ChangesResponse }>('POST', '/api/changes/reject-selected', req),
  rejectAll: () => call<{ doc: DocPayload; changes: ChangesResponse }>('POST', '/api/changes/reject-all'),
  replyComment: (id: string, body: string) => call<SaveResponse>('POST', `/api/comments/${encodeURIComponent(id)}/reply`, { body }),
  resolvedComments: () => call<ResolvedComment[]>('GET', '/api/comments/resolved'),
  resolveComment: (id: string) => call<SaveResponse>('POST', `/api/comments/${encodeURIComponent(id)}/resolve`),
  // Repository (git)
  gitStatus: () => call<RepoStatus>('GET', '/api/git/status'),
  gitIdentities: () => call<GitIdentity[]>('GET', '/api/git/identities'),
  gitCommitDraft: () => call<CommitDraft>('GET', '/api/git/commit-draft'),
  gitCommit: (message: string) => call<CommitResult>('POST', '/api/git/commit', { message }),
  gitFetch: () => call<{ status: RepoStatus; error?: string; code?: SyncErrorCode }>('POST', '/api/git/fetch'),
  gitSync: () => call<SyncResult>('POST', '/api/git/sync'),
  gitResolveConflict: (choices: Record<string, ConflictChoice>) =>
    call<SyncResult>('POST', '/api/git/conflicts/resolve', { choices }),
  gitDismissConflict: () => call<RepoStatus>('POST', '/api/git/conflicts/dismiss'),
  gitPublish: (remote?: string) => call<SyncResult>('POST', '/api/git/publish', { remote }),
  gitPublishClean: (req: CleanPublishRequest) => call<CleanPublishResult>('POST', '/api/git/publish-clean', req),
  gitClone: (req: CloneRequest) => call<{ path: string }>('POST', '/api/git/clone', req),
  getGitRemote: () => call<GitRemoteStatus>('GET', '/api/git/remote'),
  connectGitRemote: (p: { token: string; host?: string; username?: string }) => call<GitRemoteStatus>('POST', '/api/git/remote/connect', p),
  loginGitRemoteBrowser: () => call<GitRemoteStatus>('POST', '/api/git/remote/login-browser', {}),
  disconnectGitRemote: () => call<GitRemoteStatus>('POST', '/api/git/remote/disconnect'),
  // Writing memory
  memory: () => call<MemoryResponse>('GET', '/api/memory'),
  memoryAccept: (id: string, text?: string) => call<MemoryEntry | null>('POST', '/api/memory/accept', { id, text }),
  memoryReject: (id: string, reason?: string) => call<{ ok: true }>('POST', '/api/memory/reject', { id, reason }),
  memoryDelete: (scope: MemoryScope, name: string, template?: string) => call<{ ok: true }>('POST', '/api/memory/delete', { scope, name, template }),
  // In-app AI runner, profiles & consolidation
  aiConfig: () => call<AiConfigResponse>('GET', '/api/ai/config'),
  patchAiConfig: (p: Partial<AiConfig>) => call<AiConfigResponse>('PATCH', '/api/ai/config', p),
  setAiKey: (runner: AiApiRunnerId, apiKey: string | null) => call<AiConfigResponse>('POST', '/api/ai/key', { runner, apiKey }),
  aiCheck: (runner?: AiRunnerId) =>
    call<{ check: AiConnectionCheck; connectionChecks: Partial<Record<AiRunnerId, AiConnectionCheck>> }>('POST', '/api/ai/check', { runner }),
  aiModels: (runner: AiApiRunnerId) =>
    call<{ runner: AiApiRunnerId; models: AiModelOption[] }>('GET', `/api/ai/models?runner=${encodeURIComponent(runner)}`),
  aiRun: (req: AiRunRequest) => call<AiRunStatus>('POST', '/api/ai/run', req),
  aiPrompt: (req: AiRunRequest) => call<AiPromptResponse>('POST', '/api/ai/prompt', req),
  aiCancel: () => call<{ cancelled: AiRunStatus | null }>('POST', '/api/ai/cancel', {}),
  aiConsolidation: () => call<ConsolidationStatus>('GET', '/api/ai/consolidation'),
};

/** Connect to /ws with automatic reconnect. Returns a disposer. */
export function connectEvents(onEvent: (e: ServerEvent) => void, onStatus?: (open: boolean) => void): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  let delay = 500;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const open = () => {
    if (closed) return;
    const url = new URL('ws', location.href.replace(/[^/]*$/, ''));
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(url);
    ws.onopen = () => {
      delay = 500;
      onStatus?.(true);
    };
    ws.onmessage = (m) => {
      try {
        onEvent(JSON.parse(String(m.data)) as ServerEvent);
      } catch {
        /* ignore malformed */
      }
    };
    ws.onclose = () => {
      onStatus?.(false);
      if (closed) return;
      timer = setTimeout(open, delay);
      delay = Math.min(delay * 2, 10_000);
    };
  };
  open();
  // Back from sleep / a background tab: don't wait out the backoff timer.
  const wake = () => {
    if (closed || document.visibilityState === 'hidden') return;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
    clearTimeout(timer);
    delay = 500;
    open();
  };
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('focus', wake);
  return () => {
    closed = true;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', wake);
    window.removeEventListener('focus', wake);
    ws?.close();
  };
}
