/**
 * Persistent host storage for meetings, transcript segments, manual notes,
 * rolling AI summaries, Q&A history, custom glossary, and optional 16kHz PCM audio.
 */
import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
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
    this.settingsPath = join(rootDir, 'settings.json')
    this.listeners = new Set()
    mkdirSync(this.meetingsDir, { recursive: true })
    mkdirSync(this.audioDir, { recursive: true })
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
    }
    if (!existsSync(this.settingsPath)) return defaults
    try {
      const parsed = JSON.parse(readFileSync(this.settingsPath, 'utf8'))
      return {
        ...defaults,
        ...(typeof parsed === 'object' && parsed !== null ? parsed : {}),
      }
    } catch {
      return defaults
    }
  }

  updateSettings(patch) {
    const current = this.getSettings()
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
    }
    atomicWriteJson(this.settingsPath, next)
    this.emit({ type: 'settings-updated', settings: next })
    return next
  }

  meetingPath(id) {
    return join(this.meetingsDir, `${safeId(id)}.json`)
  }

  audioPath(id) {
    return join(this.audioDir, `${safeId(id)}.pcm`)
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
      preview: meeting.summary?.overview
        || (Array.isArray(meeting.segments) && meeting.segments.length > 0 ? meeting.segments[meeting.segments.length - 1].text : ''),
    }
  }

  getMeeting(id) {
    const p = this.meetingPath(id)
    if (!existsSync(p)) return null
    const meeting = JSON.parse(readFileSync(p, 'utf8'))
    return {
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
