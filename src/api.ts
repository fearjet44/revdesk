import type {
  AuthLoginResult,
  AuthSession,
  AuthSetupBeginResult,
  AuthSetupCompleteResult,
  ChangeAction,
  ChangeRecord,
  DeskPayload,
  DoctorReport,
  InstrumentRecord,
  IngestApplyResult,
  IngestPreview,
  IssueRecord,
  LaunchedStatus,
  LibraryInfo,
  LibrarySyncResult,
  CrewFinding,
  CrewSectionFile,
  IssuedSectionFile,
  ManualDetail,
  ManualRecord,
  ReviewComment,
  SectionFile,
  SectionReview,
  TrRecord,
} from './types.ts'

let unauthorizedHandler: (() => void) | null = null

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  })
  const data = (await response.json()) as T & { error?: string }
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith('/api/auth/')) {
      unauthorizedHandler?.()
    }
    throw new Error(data.error ?? `Request failed (${response.status})`)
  }
  return data
}

export const api = {
  authSession: () => request<AuthSession>('/api/auth/session'),
  authSetupBegin: (body: {
    claim_token: string
    email: string
    password: string
    name?: string
    mfa_method?: 'totp' | 'email' | 'none'
  }) => request<AuthSetupBeginResult>('/api/auth/setup/begin', { method: 'POST', body: JSON.stringify(body) }),
  authSetupPending: (token: string) =>
    request<AuthSetupBeginResult>(`/api/auth/setup/pending?token=${encodeURIComponent(token)}`),
  authSetupComplete: (body: { setup_token: string; code?: string; totp_code?: string }) =>
    request<AuthSetupCompleteResult>('/api/auth/setup/complete', { method: 'POST', body: JSON.stringify(body) }),
  authLogin: (body: { email: string; password: string; code?: string; challenge_token?: string }) =>
    request<AuthLoginResult>('/api/auth/login', { method: 'POST', body: JSON.stringify(body) }),
  authPasswordResetRequest: (email: string) =>
    request<{ ok: boolean }>('/api/auth/password-reset/request', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  authPasswordResetConfirm: (body: { token: string; password: string }) =>
    request<{ ok: boolean }>('/api/auth/password-reset/confirm', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  authLogout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST', body: '{}' }),
  desk: () => request<DeskPayload>('/api/desk'),
  launched: (manualId: string) => request<LaunchedStatus>(`/api/launched/${manualId}`),
  manuals: () => request<ManualRecord[]>('/api/manuals'),
  manual: (id: string) => request<ManualDetail>(`/api/manuals/${id}`),
  issuedSection: (manualId: string, sectionId: string) =>
    request<IssuedSectionFile>(`/api/manuals/${manualId}/sections/${sectionId}`),
  crewSection: (issueId: string, sectionId: string) =>
    request<CrewSectionFile>(`/api/issues/${issueId}/sections/${sectionId}`),
  findings: (manualId: string, sectionId: string) =>
    request<CrewFinding[]>(`/api/manuals/${manualId}/sections/${sectionId}/findings`),
  addFinding: (issueId: string, sectionId: string, body: string) =>
    request<CrewFinding>(`/api/issues/${issueId}/sections/${sectionId}/findings`, {
      method: 'POST',
      body: JSON.stringify({ body }),
    }),
  pdfUrl: (
    target: { manualId: string } | { issueId: string },
    opts?: { kind?: 'reference' | 'regulator'; download?: boolean },
  ) => {
    const query = new URLSearchParams()
    if (opts?.kind) query.set('kind', opts.kind)
    if (opts?.download) query.set('download', '1')
    const qs = query.toString()
    const path =
      'issueId' in target ? `/api/issues/${target.issueId}/pdf` : `/api/manuals/${target.manualId}/pdf`
    return `${path}${qs ? `?${qs}` : ''}`
  },
  changes: () => request<ChangeRecord[]>('/api/changes'),
  change: (id: string) => request<ChangeRecord>(`/api/changes/${id}`),
  startChange: (body: {
    manual: string
    title: string
    reason: string
    kind?: 'tr' | 'rev' | 'wip'
    sectionIds: string[]
    supersedes?: string
  }) => request<ChangeRecord>('/api/changes', { method: 'POST', body: JSON.stringify(body) }),
  workingSection: (changeId: string, sectionId: string) =>
    request<SectionFile>(`/api/changes/${changeId}/sections/${sectionId}`),
  reviewSection: (changeId: string, sectionId: string) =>
    request<SectionReview>(`/api/changes/${changeId}/sections/${sectionId}/review`),
  comments: (changeId: string) => request<ReviewComment[]>(`/api/changes/${changeId}/comments`),
  addComment: (
    changeId: string,
    body: { section: string; line: number; side: 'old' | 'new'; body: string },
  ) =>
    request<ReviewComment>(`/api/changes/${changeId}/comments`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  answerComment: (
    changeId: string,
    commentId: string,
    body: { status: 'done' | 'stand' | 'later'; reason?: string },
  ) =>
    request<ReviewComment>(`/api/changes/${changeId}/comments/${commentId}/answer`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  saveWorkingSection: (
    changeId: string,
    sectionId: string,
    markdown: string,
    mark?: { mark: string; note?: string },
  ) =>
    request<SectionFile>(`/api/changes/${changeId}/sections/${sectionId}`, {
      method: 'PUT',
      body: JSON.stringify({ markdown, mark: mark?.mark, note: mark?.note }),
    }),
  transition: (changeId: string, action: ChangeAction) =>
    request<ChangeRecord>(`/api/changes/${changeId}/transition`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),
  composeLetter: (
    changeId: string,
    body: {
      to: string
      from: string
      dated: string
      subject: string
      authority: string
      body: string
      as?: 'tr' | 'rev'
    },
  ) =>
    request<ChangeRecord>(`/api/changes/${changeId}/compose`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  attachInstrument: (
    changeId: string,
    body: { filename: string; content: string; type: string; authority: string; dated: string; reference?: string },
  ) =>
    request<ChangeRecord>(`/api/changes/${changeId}/instrument`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  issueFull: (changeId: string, effective: string) =>
    request<IssueRecord>(`/api/changes/${changeId}/issue`, {
      method: 'POST',
      body: JSON.stringify({ effective }),
    }),
  issueTr: (
    changeId: string,
    body: { parent: string; authority: string; filename?: string; content?: string; expires?: string },
  ) =>
    request<TrRecord>(`/api/changes/${changeId}/tr`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  withdraw: (changeId: string, why: string) =>
    request<ChangeRecord>(`/api/changes/${changeId}/withdraw`, {
      method: 'POST',
      body: JSON.stringify({ why }),
    }),
  returnToEdit: (changeId: string) =>
    request<ChangeRecord>(`/api/changes/${changeId}/return-to-edit`, { method: 'POST', body: '{}' }),
  issues: () => request<IssueRecord[]>('/api/issues'),
  issue: (id: string) => request<IssueRecord>(`/api/issues/${id}`),
  trs: (manual?: string) =>
    request<TrRecord[]>(manual ? `/api/trs?manual=${encodeURIComponent(manual)}` : '/api/trs'),
  instrument: (_changeId: string): Promise<InstrumentRecord> => {
    throw new Error('Use change.instrument')
  },
  doctor: () => request<DoctorReport>('/api/doctor'),
  config: () => request<LibraryInfo>('/api/config'),
  saveConfig: (remote: string) =>
    request<LibraryInfo>('/api/config', { method: 'PUT', body: JSON.stringify({ remote }) }),
  sync: () => request<LibrarySyncResult>('/api/sync', { method: 'POST', body: '{}' }),
  uploadFigure: async (manualId: string, file: File) =>
    request<{ src: string; bytes: number; existed: boolean }>(
      `/api/manuals/${encodeURIComponent(manualId)}/figures`,
      { method: 'POST', body: JSON.stringify({ filename: file.name, content: await encodeLetterFile(file) }) },
    ),
  classifyIngest: (body: { filename: string; content: string }) =>
    request<IngestPreview>('/api/ingest/classify', { method: 'POST', body: JSON.stringify(body) }),
  ingestBook: (body: {
    filename: string
    content: string
    bodies?: 'source' | 'practice'
    replace?: boolean
    accept_gaps?: boolean
  }) =>
    request<IngestApplyResult>('/api/ingest', { method: 'POST', body: JSON.stringify(body) }),
}

export function encodeLetterFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const dataUrl = String(reader.result ?? '')
      const comma = dataUrl.indexOf(',')
      if (comma < 0) {
        reject(new Error('Failed to encode letter.'))
        return
      }
      resolve(dataUrl.slice(comma + 1))
    }
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read letter.'))
    reader.readAsDataURL(file)
  })
}
