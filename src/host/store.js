/**
 * Persistent host storage for meetings, transcript segments, manual notes,
 * rolling AI summaries, Q&A history, custom glossary, and optional 16kHz PCM audio.
 */
import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Resolve the plugin's data directory under $DSH_HOME/meeting-notes. */
export function defaultDataDir() {
  const dshHome = process.env.DSH_HOME && process.env.DSH_HOME.trim()
    ? process.env.DSH_HOME.trim()
    : join(homedir(), '.dsh')
  return join(dshHome, 'meeting-notes')
}

function atomicWriteJson(filePath, data) {
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
  renameSync(tmp, filePath)
}

function safeId(id) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{4,64}$/.test(id)) {
    throw new Error('Invalid meeting id')
  }
  return id
}

function maskSecret(raw) {
  const key = typeof raw === 'string' ? raw : ''
  const hasKey = key.length > 0
  const hint = hasKey
    ? (key.length > 8 ? `****${key.slice(-4)}` : '已配置')
    : ''
  return { hasKey, hint }
}

const VALID_WEB_PROVIDERS = ['auto', 'llm_only', 'bocha', 'tavily', 'serper', 'searxng', 'custom', 'builtin_open']
const MAX_REMOTE_KB_SOURCES = 6

function normalizeRemoteKbSource(item, idx, fallbackKey = '') {
  const src = item && typeof item === 'object' ? item : {}
  const rawId = String(src.id || '').trim()
  const id = /^[a-zA-Z0-9_-]{3,48}$/.test(rawId)
    ? rawId
    : `rkb_${Date.now().toString(36)}_${idx + 1}`
  const name = String(src.name || '').trim().slice(0, 48) || `远程知识库 ${idx + 1}`
  const enabled = src.enabled !== false
  const url = String(src.url || '').trim()
  let apiKey = fallbackKey || ''
  if (src.clearApiKey === true) {
    apiKey = ''
  } else if (typeof src.apiKey === 'string' && src.apiKey.trim()) {
    apiKey = src.apiKey.trim()
  }
  const authHeader = String(src.authHeader || 'Authorization').trim() || 'Authorization'
  const rawMode = String(src.mode || 'hybrid').trim().toLowerCase()
  const mode = ['hybrid', 'vector', 'keyword'].includes(rawMode) ? rawMode : 'hybrid'
  const topK = Math.min(15, Math.max(1, Math.round(Number(src.topK) || 5)))
  return { id, name, enabled, url, apiKey, authHeader, mode, topK }
}

/**
 * Build a 44-byte canonical 16kHz mono PCM16 WAV header for raw PCM byte length.
 * @param {number} pcmBytes
 * @returns {Buffer}
 */
export function buildWavHeader(pcmBytes) {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + pcmBytes, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(16000, 24)
  header.writeUInt32LE(32000, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(pcmBytes, 40)
  return header
}

export class MeetingStore {
  /**
   * @param {string} [rootDir]
   */
  constructor(rootDir = defaultDataDir()) {
    this.rootDir = rootDir
    this.meetingsDir = join(rootDir, 'meetings')
    this.audioDir = join(rootDir, 'audio')
    this.kbDir = join(rootDir, 'kb')
    this.packsDir = join(rootDir, 'packs')
    this.settingsPath = join(rootDir, 'settings.json')
    this.listeners = new Set()
    mkdirSync(this.meetingsDir, { recursive: true })
    mkdirSync(this.audioDir, { recursive: true })
    mkdirSync(this.kbDir, { recursive: true })
    mkdirSync(this.packsDir, { recursive: true })
  }

  /** @param {(event: object) => void} listener */
  subscribe(listener) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  emit(event) {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        // Never allow one broken subscriber to stall storage mutations.
      }
    }
  }

  getSettings() {
    const defaults = {
      glossaryText: '',
      autoSummaryIntervalSec: 60,
      autoSummaryMinNewSegments: 4,
      saveAudio: true,
      language: 'auto',
      model: '',
      autoKbAssist: true,
      kbAssistCooldownSec: 2,
      kbAssistSensitivity: 'proactive',
      remoteKbSources: [],
      remoteKbEnabled: false,
      remoteKbUrl: '',
      remoteKbApiKey: '',
      remoteKbAuthHeader: 'Authorization',
      remoteKbMode: 'hybrid',
      remoteKbTopK: 5,
      remoteKbPriority: 'merge',
      webSearchEnabled: false,
      webSearchProvider: 'auto',
      webSearchUrl: '',
      webSearchApiKey: '',
      webSearchTopK: 4,
      webSearchModel: '',
      webSearchLlmFallback: true,
      remoteParserEnabled: false,
      remoteParserUrl: '',
      remoteParserApiKey: '',
      remoteParserAuthHeader: 'Authorization',
      remoteParserMode: 'fallback',
      remoteParserFormat: 'multipart',
    }
    if (!existsSync(this.settingsPath)) return defaults
    try {
      const parsed = JSON.parse(readFileSync(this.settingsPath, 'utf8'))
      const merged = {
        ...defaults,
        ...(typeof parsed === 'object' && parsed !== null ? parsed : {}),
      }
      // 自动向后迁移：若存在旧单源配置且 remoteKbSources 为空，则平滑迁入 remoteKbSources[0]
      let sources = []
      if (Array.isArray(merged.remoteKbSources) && merged.remoteKbSources.length > 0) {
        sources = merged.remoteKbSources
          .slice(0, MAX_REMOTE_KB_SOURCES)
          .map((item, idx) => normalizeRemoteKbSource(item, idx, typeof item?.apiKey === 'string' ? item.apiKey : ''))
      } else if (typeof merged.remoteKbUrl === 'string' && merged.remoteKbUrl.trim()) {
        sources = [normalizeRemoteKbSource({
          id: 'rkb_default',
          name: '远程知识库 1',
          enabled: Boolean(merged.remoteKbEnabled),
          url: merged.remoteKbUrl.trim(),
          apiKey: typeof merged.remoteKbApiKey === 'string' ? merged.remoteKbApiKey : '',
          authHeader: merged.remoteKbAuthHeader || 'Authorization',
          mode: merged.remoteKbMode || 'hybrid',
          topK: merged.remoteKbTopK || 5,
        }, 0)]
      }
      const first = sources[0]
      const provider = VALID_WEB_PROVIDERS.includes(String(merged.webSearchProvider || '').toLowerCase())
        ? String(merged.webSearchProvider).toLowerCase()
        : 'auto'
      return {
        ...merged,
        remoteKbSources: sources,
        remoteKbEnabled: sources.some((s) => s.enabled && Boolean(s.url)),
        remoteKbUrl: first ? first.url : (merged.remoteKbUrl || ''),
        remoteKbApiKey: first ? first.apiKey : (merged.remoteKbApiKey || ''),
        remoteKbAuthHeader: first ? first.authHeader : (merged.remoteKbAuthHeader || 'Authorization'),
        remoteKbMode: first ? first.mode : (merged.remoteKbMode || 'hybrid'),
        remoteKbTopK: first ? first.topK : (merged.remoteKbTopK || 5),
        webSearchEnabled: Boolean(merged.webSearchEnabled),
        webSearchProvider: provider,
        webSearchUrl: typeof merged.webSearchUrl === 'string' ? merged.webSearchUrl.trim() : '',
        webSearchApiKey: typeof merged.webSearchApiKey === 'string' ? merged.webSearchApiKey : '',
        webSearchTopK: Math.min(10, Math.max(1, Math.round(Number(merged.webSearchTopK) || 4))),
        webSearchModel: typeof merged.webSearchModel === 'string' ? merged.webSearchModel.trim() : '',
        webSearchLlmFallback: merged.webSearchLlmFallback !== false,
      }
    } catch {
      return defaults
    }
  }

  /**
   * 对外返回脱敏后的设置（绝不回显任何 API Key 明文）。
   */
  getPublicSettings() {
    const raw = this.getSettings()
    const parserMask = maskSecret(raw.remoteParserApiKey)
    const kbMask = maskSecret(raw.remoteKbApiKey)
    const webMask = maskSecret(raw.webSearchApiKey)
    const publicSources = (Array.isArray(raw.remoteKbSources) ? raw.remoteKbSources : []).map((src) => {
      const m = maskSecret(src.apiKey)
      const copy = { ...src }
      delete copy.apiKey
      return {
        ...copy,
        hasKey: m.hasKey,
        apiKeyHint: m.hint,
      }
    })
    const rest = { ...raw }
    delete rest.remoteParserApiKey
    delete rest.remoteKbApiKey
    delete rest.webSearchApiKey
    return {
      ...rest,
      remoteKbSources: publicSources,
      remoteKbEnabled: publicSources.some((s) => s.enabled && Boolean(s.url)),
      remoteParserHasKey: parserMask.hasKey,
      remoteParserApiKeyHint: parserMask.hint,
      remoteKbHasKey: kbMask.hasKey,
      remoteKbApiKeyHint: kbMask.hint,
      webSearchHasKey: webMask.hasKey,
      webSearchApiKeyHint: webMask.hint,
    }
  }

  updateSettings(patch) {
    const current = this.getSettings()
    let nextApiKey = current.remoteParserApiKey || ''
    if (patch.clearRemoteParserApiKey === true) {
      nextApiKey = ''
    } else if (typeof patch.remoteParserApiKey === 'string' && patch.remoteParserApiKey.trim()) {
      nextApiKey = patch.remoteParserApiKey.trim()
    }

    let nextWebApiKey = current.webSearchApiKey || ''
    if (patch.clearWebSearchApiKey === true) {
      nextWebApiKey = ''
    } else if (typeof patch.webSearchApiKey === 'string' && patch.webSearchApiKey.trim()) {
      nextWebApiKey = patch.webSearchApiKey.trim()
    }

    // 多源远程知识库列表更新（按 id 保留已有 Key，留空不清空，支持 clearApiKey: true）
    const existingById = new Map((current.remoteKbSources || []).map((s) => [s.id, s]))
    let nextSources = Array.isArray(current.remoteKbSources) ? [...current.remoteKbSources] : []
    const hasLegacyRemotePatch = (
      typeof patch.remoteKbEnabled === 'boolean'
      || typeof patch.remoteKbUrl === 'string'
      || typeof patch.remoteKbApiKey === 'string'
      || patch.clearRemoteKbApiKey === true
      || typeof patch.remoteKbAuthHeader === 'string'
      || typeof patch.remoteKbMode === 'string'
      || typeof patch.remoteKbTopK === 'number'
    )

    if (Array.isArray(patch.remoteKbSources)) {
      const seenIds = new Set()
      nextSources = []
      for (let i = 0; i < patch.remoteKbSources.length && nextSources.length < MAX_REMOTE_KB_SOURCES; i++) {
        const rawItem = patch.remoteKbSources[i]
        const prev = rawItem?.id ? existingById.get(rawItem.id) : null
        const normalized = normalizeRemoteKbSource(rawItem, i, prev?.apiKey || '')
        if (seenIds.has(normalized.id)) {
          normalized.id = `${normalized.id}_${i + 1}`
        }
        seenIds.add(normalized.id)
        nextSources.push(normalized)
      }
    } else if (hasLegacyRemotePatch) {
      const firstPrev = nextSources[0] || {
        id: 'rkb_default',
        name: '远程知识库 1',
        enabled: false,
        url: '',
        apiKey: '',
        authHeader: 'Authorization',
        mode: 'hybrid',
        topK: 5,
      }
      const nextFirst = normalizeRemoteKbSource({
        ...firstPrev,
        ...(typeof patch.remoteKbEnabled === 'boolean' ? { enabled: patch.remoteKbEnabled } : {}),
        ...(typeof patch.remoteKbUrl === 'string' ? { url: patch.remoteKbUrl.trim() } : {}),
        ...(typeof patch.remoteKbAuthHeader === 'string' ? { authHeader: patch.remoteKbAuthHeader.trim() || 'Authorization' } : {}),
        ...(typeof patch.remoteKbMode === 'string' ? { mode: patch.remoteKbMode } : {}),
        ...(typeof patch.remoteKbTopK === 'number' && Number.isFinite(patch.remoteKbTopK) ? { topK: patch.remoteKbTopK } : {}),
        ...(patch.clearRemoteKbApiKey === true
          ? { clearApiKey: true }
          : (typeof patch.remoteKbApiKey === 'string' && patch.remoteKbApiKey.trim()
              ? { apiKey: patch.remoteKbApiKey.trim() }
              : {})),
      }, 0, firstPrev.apiKey || '')
      if (nextSources.length === 0) {
        if (nextFirst.url || nextFirst.apiKey || nextFirst.enabled) nextSources = [nextFirst]
      } else {
        nextSources[0] = nextFirst
      }
    }

    const firstSource = nextSources[0]
    const next = {
      ...current,
      ...(typeof patch.glossaryText === 'string' ? { glossaryText: patch.glossaryText } : {}),
      ...(typeof patch.autoSummaryIntervalSec === 'number'
        ? { autoSummaryIntervalSec: Math.min(600, Math.max(15, Math.round(patch.autoSummaryIntervalSec))) }
        : {}),
      ...(typeof patch.autoSummaryMinNewSegments === 'number'
        ? { autoSummaryMinNewSegments: Math.min(30, Math.max(1, Math.round(patch.autoSummaryMinNewSegments))) }
        : {}),
      ...(typeof patch.saveAudio === 'boolean' ? { saveAudio: patch.saveAudio } : {}),
      ...(typeof patch.language === 'string' && patch.language.trim() ? { language: patch.language.trim() } : {}),
      ...(typeof patch.model === 'string' ? { model: patch.model.trim() } : {}),
      ...(typeof patch.autoKbAssist === 'boolean' ? { autoKbAssist: patch.autoKbAssist } : {}),
      ...(typeof patch.kbAssistCooldownSec === 'number' && Number.isFinite(patch.kbAssistCooldownSec)
        ? { kbAssistCooldownSec: Math.min(120, Math.max(1, Math.round(patch.kbAssistCooldownSec))) }
        : {}),
      ...(typeof patch.kbAssistSensitivity === 'string' && ['proactive', 'balanced'].includes(patch.kbAssistSensitivity)
        ? { kbAssistSensitivity: patch.kbAssistSensitivity }
        : {}),
      remoteKbSources: nextSources,
      remoteKbEnabled: nextSources.some((s) => s.enabled && Boolean(s.url)),
      remoteKbUrl: firstSource ? firstSource.url : '',
      remoteKbApiKey: firstSource ? firstSource.apiKey : '',
      remoteKbAuthHeader: firstSource ? firstSource.authHeader : 'Authorization',
      remoteKbMode: firstSource ? firstSource.mode : 'hybrid',
      remoteKbTopK: firstSource ? firstSource.topK : 5,
      ...(typeof patch.remoteKbPriority === 'string' && ['merge', 'local_first', 'remote_only'].includes(patch.remoteKbPriority)
        ? { remoteKbPriority: patch.remoteKbPriority }
        : {}),
      ...(typeof patch.webSearchEnabled === 'boolean' ? { webSearchEnabled: patch.webSearchEnabled } : {}),
      ...(typeof patch.webSearchProvider === 'string' && VALID_WEB_PROVIDERS.includes(patch.webSearchProvider.trim().toLowerCase())
        ? { webSearchProvider: patch.webSearchProvider.trim().toLowerCase() }
        : {}),
      ...(typeof patch.webSearchUrl === 'string' ? { webSearchUrl: patch.webSearchUrl.trim() } : {}),
      ...(typeof patch.webSearchTopK === 'number' && Number.isFinite(patch.webSearchTopK)
        ? { webSearchTopK: Math.min(10, Math.max(1, Math.round(patch.webSearchTopK))) }
        : {}),
      ...(typeof patch.webSearchModel === 'string' ? { webSearchModel: patch.webSearchModel.trim() } : {}),
      ...(typeof patch.webSearchLlmFallback === 'boolean' ? { webSearchLlmFallback: patch.webSearchLlmFallback } : {}),
      webSearchApiKey: nextWebApiKey,
      ...(typeof patch.remoteParserEnabled === 'boolean' ? { remoteParserEnabled: patch.remoteParserEnabled } : {}),
      ...(typeof patch.remoteParserUrl === 'string' ? { remoteParserUrl: patch.remoteParserUrl.trim() } : {}),
      ...(typeof patch.remoteParserAuthHeader === 'string'
        ? { remoteParserAuthHeader: patch.remoteParserAuthHeader.trim() || 'Authorization' }
        : {}),
      ...(typeof patch.remoteParserMode === 'string' && ['fallback', 'always'].includes(patch.remoteParserMode)
        ? { remoteParserMode: patch.remoteParserMode }
        : {}),
      ...(typeof patch.remoteParserFormat === 'string' && ['multipart', 'json'].includes(patch.remoteParserFormat)
        ? { remoteParserFormat: patch.remoteParserFormat }
        : {}),
      remoteParserApiKey: nextApiKey,
    }
    atomicWriteJson(this.settingsPath, next)
    const hasAnySecret = Boolean(nextApiKey || nextWebApiKey || nextSources.some((s) => Boolean(s.apiKey)))
    if (hasAnySecret) {
      try {
        chmodSync(this.settingsPath, 0o600)
      } catch {
        // Windows 或受限文件系统忽略 chmod 错误
      }
    }
    const pub = this.getPublicSettings()
    this.emit({ type: 'settings-updated', settings: pub })
    return pub
  }

  meetingPath(id) {
    return join(this.meetingsDir, `${safeId(id)}.json`)
  }

  audioPath(id) {
    return join(this.audioDir, `${safeId(id)}.pcm`)
  }

  meetingKbDir(id) {
    return join(this.kbDir, safeId(id))
  }

  meetingKbIndexPath(id) {
    return join(this.meetingKbDir(id), 'index.json')
  }

  packPath(id) {
    return join(this.packsDir, `${safeId(id)}.json`)
  }

  hasAudio(id) {
    try {
      const p = this.audioPath(id)
      return existsSync(p) && statSync(p).size > 0
    } catch {
      return false
    }
  }

  /**
   * Append raw 16kHz mono PCM16 payload from a validated WAV buffer.
   * @param {string} id
   * @param {Buffer} wavBuffer
   */
  appendWavAudio(id, wavBuffer) {
    if (!Buffer.isBuffer(wavBuffer) || wavBuffer.length <= 44) return
    const pcm = wavBuffer.subarray(44)
    appendFileSync(this.audioPath(id), pcm)
  }

  /**
   * Read the recorded audio as a complete canonical WAV buffer.
   * @param {string} id
   * @returns {Buffer | null}
   */
  readCompleteWav(id) {
    const p = this.audioPath(id)
    if (!existsSync(p)) return null
    const pcm = readFileSync(p)
    if (pcm.length === 0) return null
    return Buffer.concat([buildWavHeader(pcm.length), pcm])
  }

  /**
   * List lightweight summaries of all meetings, newest first.
   */
  listMeetings() {
    if (!existsSync(this.meetingsDir)) return []
    const files = readdirSync(this.meetingsDir).filter((f) => f.endsWith('.json'))
    const items = []
    for (const file of files) {
      try {
        const m = JSON.parse(readFileSync(join(this.meetingsDir, file), 'utf8'))
        if (!m || typeof m.id !== 'string') continue
        items.push(this.toListItem(m))
      } catch {
        // Skip corrupted files rather than breaking the whole list.
      }
    }
    items.sort((a, b) => (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || ''))
    return items
  }

  toListItem(meeting) {
    return {
      id: meeting.id,
      title: meeting.title,
      status: meeting.status,
      createdAt: meeting.createdAt,
      updatedAt: meeting.updatedAt,
      endedAt: meeting.endedAt || null,
      durationMs: meeting.durationMs || 0,
      segmentCount: Array.isArray(meeting.segments) ? meeting.segments.length : 0,
      noteCount: Array.isArray(meeting.notes) ? meeting.notes.length : 0,
      hasSummary: Boolean(meeting.summary && (meeting.summary.overview || (meeting.summary.topics && meeting.summary.topics.length))),
      hasFinalMinutes: Boolean(meeting.finalMinutes && meeting.finalMinutes.trim()),
      hasAudio: this.hasAudio(meeting.id),
      kbDocCount: Array.isArray(meeting.kbDocs) ? meeting.kbDocs.length : 0,
      assistCount: Array.isArray(meeting.assistCards) ? meeting.assistCards.length : 0,
      preview: meeting.summary?.overview
        || (Array.isArray(meeting.segments) && meeting.segments.length > 0 ? meeting.segments[meeting.segments.length - 1].text : ''),
    }
  }

  getMeeting(id) {
    const p = this.meetingPath(id)
    if (!existsSync(p)) return null
    const meeting = JSON.parse(readFileSync(p, 'utf8'))
    return {
      kbAssistEnabled: true,
      remoteKbEnabled: true,
      webSearchEnabled: true,
      kbDocs: [],
      assistCards: [],
      ...meeting,
      hasAudio: this.hasAudio(id),
    }
  }

  createMeeting({ title, language } = {}) {
    const now = new Date()
    const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
    const id = `mtg_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`
    const meeting = {
      id,
      title: typeof title === 'string' && title.trim() ? title.trim() : `Meeting ${stamp}`,
      status: 'idle',
      language: typeof language === 'string' && language.trim() ? language.trim() : this.getSettings().language,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      endedAt: null,
      durationMs: 0,
      segments: [],
      notes: [],
      summary: null,
      summaryUpdatedAt: null,
      summarySegmentCount: 0,
      finalMinutes: '',
      finalMinutesUpdatedAt: null,
      qa: [],
      kbAssistEnabled: true,
      remoteKbEnabled: true,
      webSearchEnabled: true,
      kbDocs: [],
      assistCards: [],
    }
    atomicWriteJson(this.meetingPath(id), meeting)
    this.emit({ type: 'meeting-created', meeting: this.toListItem(meeting) })
    return { ...meeting, hasAudio: false }
  }

  saveMeeting(meeting, eventType = 'meeting-updated') {
    const updated = {
      ...meeting,
      updatedAt: new Date().toISOString(),
    }
    delete updated.hasAudio
    atomicWriteJson(this.meetingPath(updated.id), updated)
    const full = { ...updated, hasAudio: this.hasAudio(updated.id) }
    this.emit({ type: eventType, meetingId: updated.id, item: this.toListItem(full) })
    return full
  }

  deleteMeeting(id) {
    const p = this.meetingPath(id)
    if (!existsSync(p)) return false
    unlinkSync(p)
    const a = this.audioPath(id)
    if (existsSync(a)) {
      try {
        unlinkSync(a)
      } catch {
        // Ignore best-effort audio cleanup failure.
      }
    }
    const kbDir = this.meetingKbDir(id)
    if (existsSync(kbDir)) {
      try {
        rmSync(kbDir, { recursive: true, force: true })
      } catch {
        // Ignore best-effort temp KB cleanup failure.
      }
    }
    this.emit({ type: 'meeting-deleted', meetingId: id })
    return true
  }

  appendSegment(id, { text, rawText, startMs, endMs, speaker, providerId, audioSeconds }) {
    const meeting = this.getMeeting(id)
    if (!meeting) throw new Error('Meeting not found')
    const seg = {
      id: `seg_${randomUUID().slice(0, 8)}`,
      startMs: Math.max(0, Math.round(startMs || 0)),
      endMs: Math.max(0, Math.round(endMs || startMs || 0)),
      text: String(text || '').trim(),
      rawText: String(rawText || text || '').trim(),
      speaker: typeof speaker === 'string' ? speaker.trim() : '',
      starred: false,
      providerId: providerId || '',
      audioSeconds: typeof audioSeconds === 'number' ? audioSeconds : 0,
      createdAt: new Date().toISOString(),
    }
    meeting.segments.push(seg)
    meeting.durationMs = Math.max(meeting.durationMs || 0, seg.endMs)
    const saved = this.saveMeeting(meeting, 'segment-added')
    return { meeting: saved, segment: seg }
  }

  updateSegment(meetingId, segmentId, patch) {
    const meeting = this.getMeeting(meetingId)
    if (!meeting) throw new Error('Meeting not found')
    const idx = meeting.segments.findIndex((s) => s.id === segmentId)
    if (idx === -1) throw new Error('Segment not found')
    const cur = meeting.segments[idx]
    meeting.segments[idx] = {
      ...cur,
      ...(typeof patch.text === 'string' ? { text: patch.text.trim() } : {}),
      ...(typeof patch.speaker === 'string' ? { speaker: patch.speaker.trim() } : {}),
      ...(typeof patch.starred === 'boolean' ? { starred: patch.starred } : {}),
    }
    return this.saveMeeting(meeting)
  }

  deleteSegment(meetingId, segmentId) {
    const meeting = this.getMeeting(meetingId)
    if (!meeting) throw new Error('Meeting not found')
    meeting.segments = meeting.segments.filter((s) => s.id !== segmentId)
    return this.saveMeeting(meeting)
  }

  addNote(meetingId, { text, offsetMs }) {
    const meeting = this.getMeeting(meetingId)
    if (!meeting) throw new Error('Meeting not found')
    const clean = String(text || '').trim()
    if (!clean) throw new Error('Note text cannot be empty')
    const note = {
      id: `note_${randomUUID().slice(0, 8)}`,
      offsetMs: Math.max(0, Math.round(offsetMs || 0)),
      text: clean,
      createdAt: new Date().toISOString(),
    }
    meeting.notes.push(note)
    const saved = this.saveMeeting(meeting)
    return { meeting: saved, note }
  }

  updateNote(meetingId, noteId, { text }) {
    const meeting = this.getMeeting(meetingId)
    if (!meeting) throw new Error('Meeting not found')
    const idx = meeting.notes.findIndex((n) => n.id === noteId)
    if (idx === -1) throw new Error('Note not found')
    meeting.notes[idx] = { ...meeting.notes[idx], text: String(text || '').trim() }
    return this.saveMeeting(meeting)
  }

  deleteNote(meetingId, noteId) {
    const meeting = this.getMeeting(meetingId)
    if (!meeting) throw new Error('Meeting not found')
    meeting.notes = meeting.notes.filter((n) => n.id !== noteId)
    return this.saveMeeting(meeting)
  }

  appendQa(meetingId, { question, answer, model }) {
    const meeting = this.getMeeting(meetingId)
    if (!meeting) throw new Error('Meeting not found')
    const entry = {
      id: `qa_${randomUUID().slice(0, 8)}`,
      question: String(question || '').trim(),
      answer: String(answer || '').trim(),
      model: model || '',
      createdAt: new Date().toISOString(),
    }
    meeting.qa.push(entry)
    const saved = this.saveMeeting(meeting)
    return { meeting: saved, entry }
  }

  // --- 临时知识库（按会议隔离存储） ---

  toKbDocMeta(doc) {
    return {
      id: doc.id,
      name: doc.name,
      ext: doc.ext || '',
      sizeBytes: Number(doc.sizeBytes) || 0,
      charCount: Number(doc.charCount) || 0,
      chunkCount: Array.isArray(doc.chunks) ? doc.chunks.length : (Number(doc.chunkCount) || 0),
      source: doc.source || 'local',
      parserDetail: doc.parserDetail || '',
      scannedLikely: Boolean(doc.scannedLikely),
      warning: doc.warning || '',
      packId: doc.packId || null,
      addedAt: doc.addedAt || new Date().toISOString(),
    }
  }

  getMeetingKb(meetingId) {
    const p = this.meetingKbIndexPath(meetingId)
    if (!existsSync(p)) return { docs: [], updatedAt: null }
    try {
      const parsed = JSON.parse(readFileSync(p, 'utf8'))
      return {
        docs: Array.isArray(parsed?.docs) ? parsed.docs : [],
        updatedAt: parsed?.updatedAt || null,
      }
    } catch {
      return { docs: [], updatedAt: null }
    }
  }

  saveMeetingKb(meetingId, kbData) {
    const dir = this.meetingKbDir(meetingId)
    mkdirSync(dir, { recursive: true })
    const payload = {
      docs: Array.isArray(kbData?.docs) ? kbData.docs : [],
      updatedAt: new Date().toISOString(),
    }
    atomicWriteJson(this.meetingKbIndexPath(meetingId), payload)
    return payload
  }

  addKbDoc(meetingId, docRecord) {
    const meeting = this.getMeeting(meetingId)
    if (!meeting) throw new Error('Meeting not found')
    const kb = this.getMeetingKb(meetingId)
    const docId = docRecord.id || `doc_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`
    const chunks = Array.isArray(docRecord.chunks) ? docRecord.chunks : []
    const charCount = Number.isFinite(docRecord.charCount)
      ? docRecord.charCount
      : chunks.reduce((sum, ch) => sum + ((ch.text || '').length), 0)
    const fullDoc = {
      id: docId,
      name: String(docRecord.name || 'document').trim(),
      ext: String(docRecord.ext || '').toLowerCase(),
      sizeBytes: Number(docRecord.sizeBytes) || 0,
      charCount,
      chunkCount: chunks.length,
      source: docRecord.source || 'local',
      parserDetail: docRecord.parserDetail || '',
      scannedLikely: Boolean(docRecord.scannedLikely),
      warning: docRecord.warning || '',
      packId: docRecord.packId || null,
      addedAt: docRecord.addedAt || new Date().toISOString(),
      chunks: chunks.map((ch, idx) => ({
        ...ch,
        id: ch.id || `${docId}_c${idx + 1}`,
        docId,
        docName: String(docRecord.name || 'document').trim(),
        index: ch.index || idx + 1,
      })),
    }
    kb.docs.push(fullDoc)
    this.saveMeetingKb(meetingId, kb)
    meeting.kbDocs = kb.docs.map((d) => this.toKbDocMeta(d))
    const saved = this.saveMeeting(meeting, 'kb-updated')
    return { meeting: saved, doc: this.toKbDocMeta(fullDoc) }
  }

  removeKbDoc(meetingId, docId) {
    const meeting = this.getMeeting(meetingId)
    if (!meeting) throw new Error('Meeting not found')
    const kb = this.getMeetingKb(meetingId)
    kb.docs = kb.docs.filter((d) => d.id !== docId)
    this.saveMeetingKb(meetingId, kb)
    meeting.kbDocs = kb.docs.map((d) => this.toKbDocMeta(d))
    return this.saveMeeting(meeting, 'kb-updated')
  }

  clearMeetingKb(meetingId) {
    const meeting = this.getMeeting(meetingId)
    if (!meeting) throw new Error('Meeting not found')
    const kbDir = this.meetingKbDir(meetingId)
    if (existsSync(kbDir)) {
      try {
        rmSync(kbDir, { recursive: true, force: true })
      } catch {
        // Ignore cleanup failure
      }
    }
    meeting.kbDocs = []
    return this.saveMeeting(meeting, 'kb-updated')
  }

  // --- 会中资料速答卡（支持 0ms searching 占位 -> 流式增量 -> answered/not_found 定稿） ---

  saveMeetingWithPayload(meeting, eventType, extraEvent = {}) {
    const updated = {
      ...meeting,
      updatedAt: new Date().toISOString(),
    }
    delete updated.hasAudio
    atomicWriteJson(this.meetingPath(updated.id), updated)
    const full = { ...updated, hasAudio: this.hasAudio(updated.id) }
    this.emit({ type: eventType, meetingId: updated.id, item: this.toListItem(full), ...extraEvent })
    return full
  }

  createPendingAssistCard(meetingId, { question, triggerText, mode = 'auto', offsetMs = 0, speaker = '' }) {
    const meeting = this.getMeeting(meetingId)
    if (!meeting) throw new Error('Meeting not found')
    const card = {
      id: `ast_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`,
      status: 'searching',
      question: String(question || triggerText || '').trim().slice(0, 160),
      triggerText: String(triggerText || '').trim(),
      answer: '',
      confidence: 'medium',
      mode: mode === 'manual' ? 'manual' : 'auto',
      offsetMs: Math.max(0, Math.round(offsetMs || 0)),
      speaker: String(speaker || '').trim(),
      model: '',
      latencyMs: null,
      citations: [],
      pinnedNoteId: null,
      createdAt: new Date().toISOString(),
    }
    if (!Array.isArray(meeting.assistCards)) meeting.assistCards = []
    meeting.assistCards.unshift(card)
    if (meeting.assistCards.length > 100) {
      meeting.assistCards = meeting.assistCards.slice(0, 100)
    }
    const saved = this.saveMeetingWithPayload(meeting, 'assist-added', { card })
    return { meeting: saved, card }
  }

  updateAssistCard(meetingId, cardId, patch) {
    const meeting = this.getMeeting(meetingId)
    if (!meeting) return null
    const idx = (meeting.assistCards || []).findIndex((c) => c.id === cardId)
    if (idx === -1) return null
    const cur = meeting.assistCards[idx]
    const next = {
      ...cur,
      ...(typeof patch.status === 'string' ? { status: patch.status } : {}),
      ...(typeof patch.question === 'string' && patch.question.trim() ? { question: patch.question.trim().slice(0, 160) } : {}),
      ...(typeof patch.answer === 'string' ? { answer: patch.answer } : {}),
      ...(typeof patch.confidence === 'string' ? { confidence: patch.confidence } : {}),
      ...(typeof patch.model === 'string' ? { model: patch.model } : {}),
      ...(Number.isFinite(patch.latencyMs) ? { latencyMs: Math.round(patch.latencyMs) } : {}),
      ...(Array.isArray(patch.citations) ? { citations: patch.citations } : {}),
    }
    meeting.assistCards[idx] = next
    const saved = this.saveMeetingWithPayload(meeting, 'assist-updated', { card: next })
    return { meeting: saved, card: next }
  }

  appendAssistCard(meetingId, cardInput) {
    const meeting = this.getMeeting(meetingId)
    if (!meeting) throw new Error('Meeting not found')
    const card = {
      id: `ast_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`,
      status: cardInput.status || 'answered',
      question: String(cardInput.question || '').trim(),
      triggerText: String(cardInput.triggerText || '').trim(),
      answer: String(cardInput.answer || '').trim(),
      confidence: cardInput.confidence === 'high' ? 'high' : (cardInput.confidence === 'low' ? 'low' : 'medium'),
      mode: cardInput.mode === 'manual' ? 'manual' : 'auto',
      offsetMs: Math.max(0, Math.round(cardInput.offsetMs || 0)),
      speaker: String(cardInput.speaker || '').trim(),
      model: String(cardInput.model || ''),
      latencyMs: Number.isFinite(cardInput.latencyMs) ? Math.round(cardInput.latencyMs) : null,
      citations: Array.isArray(cardInput.citations) ? cardInput.citations : [],
      pinnedNoteId: null,
      createdAt: new Date().toISOString(),
    }
    if (!Array.isArray(meeting.assistCards)) meeting.assistCards = []
    meeting.assistCards.unshift(card)
    if (meeting.assistCards.length > 100) {
      meeting.assistCards = meeting.assistCards.slice(0, 100)
    }
    const saved = this.saveMeetingWithPayload(meeting, 'assist-added', { card })
    return { meeting: saved, card }
  }

  deleteAssistCard(meetingId, cardId) {
    const meeting = this.getMeeting(meetingId)
    if (!meeting) throw new Error('Meeting not found')
    meeting.assistCards = (meeting.assistCards || []).filter((c) => c.id !== cardId)
    return this.saveMeetingWithPayload(meeting, 'assist-updated', { deletedCardId: cardId })
  }

  pinAssistCardToNote(meetingId, cardId) {
    const meeting = this.getMeeting(meetingId)
    if (!meeting) throw new Error('Meeting not found')
    const idx = (meeting.assistCards || []).findIndex((c) => c.id === cardId)
    if (idx === -1) throw new Error('Assist card not found')
    const card = meeting.assistCards[idx]
    if (card.pinnedNoteId) {
      const existing = (meeting.notes || []).find((n) => n.id === card.pinnedNoteId)
      if (existing) return { meeting, note: existing, card }
    }
    const citeText = (card.citations || [])
      .map((c) => `《${c.docName}》${c.label ? `·${c.label}` : ''}`)
      .join('、')
    const noteText = [
      `[会议助手] ${card.question}`,
      card.answer,
      citeText ? `出处：${citeText}` : '',
    ].filter(Boolean).join('\n')
    const note = {
      id: `note_${randomUUID().slice(0, 8)}`,
      offsetMs: Math.max(0, Math.round(card.offsetMs || 0)),
      text: noteText,
      createdAt: new Date().toISOString(),
    }
    meeting.notes.push(note)
    meeting.assistCards[idx] = { ...card, pinnedNoteId: note.id }
    const saved = this.saveMeeting(meeting, 'assist-updated')
    return { meeting: saved, note, card: saved.assistCards[idx] }
  }

  // --- 常驻资料包（跨场复用） ---

  toPackSummary(pack) {
    const docs = Array.isArray(pack?.docs) ? pack.docs : []
    return {
      id: pack.id,
      name: pack.name,
      description: pack.description || '',
      docCount: docs.length,
      totalChars: docs.reduce((s, d) => s + (Number(d.charCount) || 0), 0),
      docNames: docs.map((d) => d.name),
      createdAt: pack.createdAt,
      updatedAt: pack.updatedAt,
    }
  }

  listPacks() {
    if (!existsSync(this.packsDir)) return []
    const files = readdirSync(this.packsDir).filter((f) => f.endsWith('.json'))
    const packs = []
    for (const file of files) {
      try {
        const parsed = JSON.parse(readFileSync(join(this.packsDir, file), 'utf8'))
        if (parsed && typeof parsed.id === 'string') {
          packs.push(this.toPackSummary(parsed))
        }
      } catch {
        // 跳过损坏的资料包文件
      }
    }
    packs.sort((a, b) => (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || ''))
    return packs
  }

  getPack(packId) {
    const p = this.packPath(packId)
    if (!existsSync(p)) return null
    return JSON.parse(readFileSync(p, 'utf8'))
  }

  savePackFromMeeting(meetingId, { name, description } = {}) {
    const meeting = this.getMeeting(meetingId)
    if (!meeting) throw new Error('Meeting not found')
    const kb = this.getMeetingKb(meetingId)
    if (!kb.docs || kb.docs.length === 0) {
      throw new Error('当前会议还没有上传参考资料，无法存为资料包')
    }
    const cleanName = String(name || '').trim()
    if (!cleanName) throw new Error('资料包名称不能为空')
    const now = new Date().toISOString()
    const id = `pack_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`
    const pack = {
      id,
      name: cleanName.slice(0, 80),
      description: String(description || '').trim().slice(0, 240),
      createdAt: now,
      updatedAt: now,
      docs: kb.docs.map((d) => ({
        ...d,
        chunks: Array.isArray(d.chunks) ? d.chunks : [],
      })),
    }
    atomicWriteJson(this.packPath(id), pack)
    const summary = this.toPackSummary(pack)
    this.emit({ type: 'packs-updated', packs: this.listPacks() })
    return summary
  }

  renamePack(packId, { name, description } = {}) {
    const pack = this.getPack(packId)
    if (!pack) throw new Error('资料包不存在')
    if (typeof name === 'string' && name.trim()) {
      pack.name = name.trim().slice(0, 80)
    }
    if (typeof description === 'string') {
      pack.description = description.trim().slice(0, 240)
    }
    pack.updatedAt = new Date().toISOString()
    atomicWriteJson(this.packPath(packId), pack)
    const summary = this.toPackSummary(pack)
    this.emit({ type: 'packs-updated', packs: this.listPacks() })
    return summary
  }

  deletePack(packId) {
    const p = this.packPath(packId)
    if (!existsSync(p)) return false
    unlinkSync(p)
    this.emit({ type: 'packs-updated', packs: this.listPacks() })
    return true
  }

  applyPackToMeeting(meetingId, packId) {
    const meeting = this.getMeeting(meetingId)
    if (!meeting) throw new Error('Meeting not found')
    const pack = this.getPack(packId)
    if (!pack) throw new Error('资料包不存在')
    const kb = this.getMeetingKb(meetingId)
    const existingKeys = new Set(kb.docs.map((d) => `${d.name}::${d.sizeBytes}::${d.charCount}`))
    let addedCount = 0
    for (const srcDoc of Array.isArray(pack.docs) ? pack.docs : []) {
      const key = `${srcDoc.name}::${srcDoc.sizeBytes}::${srcDoc.charCount}`
      if (existingKeys.has(key)) continue
      const newDocId = `doc_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`
      const clonedChunks = (srcDoc.chunks || []).map((ch, idx) => ({
        ...ch,
        id: `${newDocId}_c${idx + 1}`,
        docId: newDocId,
        docName: srcDoc.name,
        index: ch.index || idx + 1,
      }))
      kb.docs.push({
        ...srcDoc,
        id: newDocId,
        packId: pack.id,
        addedAt: new Date().toISOString(),
        chunkCount: clonedChunks.length,
        chunks: clonedChunks,
      })
      existingKeys.add(key)
      addedCount += 1
    }
    this.saveMeetingKb(meetingId, kb)
    meeting.kbDocs = kb.docs.map((d) => this.toKbDocMeta(d))
    const saved = this.saveMeeting(meeting, 'kb-updated')
    return { meeting: saved, addedCount, pack: this.toPackSummary(pack) }
  }

  searchMeetings(query, limit = 10) {
    const q = String(query || '').trim().toLowerCase()
    if (!q) return []
    const hits = []
    for (const item of this.listMeetings()) {
      const m = this.getMeeting(item.id)
      if (!m) continue
      const matchedSegments = (m.segments || [])
        .filter((s) => (s.text || '').toLowerCase().includes(q) || (s.speaker || '').toLowerCase().includes(q))
        .slice(0, 5)
        .map((s) => ({ startMs: s.startMs, speaker: s.speaker, text: s.text }))
      const matchedNotes = (m.notes || [])
        .filter((n) => (n.text || '').toLowerCase().includes(q))
        .slice(0, 3)
        .map((n) => ({ offsetMs: n.offsetMs, text: n.text }))
      const titleMatch = (m.title || '').toLowerCase().includes(q)
      const summaryMatch = JSON.stringify(m.summary || {}).toLowerCase().includes(q)
        || (m.finalMinutes || '').toLowerCase().includes(q)
      if (titleMatch || summaryMatch || matchedSegments.length > 0 || matchedNotes.length > 0) {
        hits.push({
          id: m.id,
          title: m.title,
          createdAt: m.createdAt,
          durationMs: m.durationMs,
          matchedSegments,
          matchedNotes,
          overview: m.summary?.overview || '',
        })
      }
      if (hits.length >= limit) break
    }
    return hits
  }
}
