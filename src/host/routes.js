/**
 * Host HTTP & SSE routes for the meeting-notes plugin.
 */
import { writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { isTrustedRequest } from './auth.js'
import {
  askAboutMeeting,
  generateFinalMinutes,
  generateLiveSummary,
  listAvailableModels,
  resolveDefaultModel,
  resolveEffectiveModel,
  reviseFinalMinutes,
} from './llm.js'
import { getSttStatus, prepareSttProvider, transcribeAudioChunk } from './stt.js'
import { applyGlossary, parseGlossaryRules } from '../shared/glossary.js'
import { renderMeetingMarkdown, renderMeetingSrt } from '../shared/format.js'

export const API_PREFIX = '/api/meeting-notes'
const JSON_LIMIT = 8 * 1024 * 1024 // Allows base64 WAV chunks up to ~6MB
const SSE_HEARTBEAT_MS = 15_000

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

async function readJsonBody(req, maxBytes = JSON_LIMIT) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buf.length
    if (size > maxBytes) throw new Error('Request payload too large')
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  return JSON.parse(raw)
}

function queryOf(req) {
  try {
    return new URL(req.url || '/', 'http://localhost').searchParams
  } catch {
    return new URLSearchParams()
  }
}

function safeFilename(title, ext) {
  const base = String(title || 'meeting')
    .replace(/[\\/:*?"<>|\r\n]+/g, '_')
    .trim()
    .slice(0, 64) || 'meeting'
  return `${base}.${ext}`
}

function requestAbortSignal(req) {
  const controller = new AbortController()
  req.on('close', () => {
    if (!req.complete) controller.abort()
  })
  return controller.signal
}

/**
 * Create all WebRoute entries for `ctx.webServer.register(...)`.
 */
export function createMeetingRoutes(ctx, store, { getConnection }) {
  const summaryInFlight = new Set()

  const guard = (req, res) => {
    if (isTrustedRequest(req, getConnection)) return true
    sendJson(res, 403, { ok: false, error: 'Forbidden' })
    return false
  }

  const triggerAutoSummaryIfDue = (meeting) => {
    const settings = store.getSettings()
    if (!meeting || summaryInFlight.has(meeting.id)) return
    const total = Array.isArray(meeting.segments) ? meeting.segments.length : 0
    const newCount = total - (meeting.summarySegmentCount || 0)
    if (newCount < settings.autoSummaryMinNewSegments) return
    const lastTs = meeting.summaryUpdatedAt ? Date.parse(meeting.summaryUpdatedAt) : 0
    const elapsedSec = lastTs > 0 ? (Date.now() - lastTs) / 1000 : Infinity
    if (lastTs > 0 && elapsedSec < settings.autoSummaryIntervalSec) return
    if (!resolveEffectiveModel(ctx, settings.model)) return

    summaryInFlight.add(meeting.id)
    store.emit({ type: 'summary-started', meetingId: meeting.id })
    void (async () => {
      try {
        const latest = store.getMeeting(meeting.id)
        if (!latest || latest.segments.length === 0) return
        const { summary, modelLabel } = await generateLiveSummary(ctx, latest, { modelRoute: settings.model })
        const refreshed = store.getMeeting(meeting.id)
        if (!refreshed) return
        refreshed.summary = summary
        refreshed.summaryModel = modelLabel
        refreshed.summaryUpdatedAt = new Date().toISOString()
        refreshed.summarySegmentCount = refreshed.segments.length
        store.saveMeeting(refreshed, 'summary-updated')
      } catch (error) {
        store.emit({
          type: 'summary-error',
          meetingId: meeting.id,
          error: error instanceof Error ? error.message : String(error),
        })
      } finally {
        summaryInFlight.delete(meeting.id)
      }
    })()
  }

  const route = (subPath, handler) => ({
    kind: 'exact',
    path: `${API_PREFIX}${subPath}`,
    handler: (req, res) => {
      if (!guard(req, res)) return
      Promise.resolve(handler(req, res)).catch((error) => {
        if (!res.headersSent) {
          sendJson(res, 400, {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      })
    },
  })

  return [
    {
      kind: 'exact',
      path: `${API_PREFIX}/health`,
      handler: (req, res) => {
        if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
        sendJson(res, 200, { ok: true, plugin: 'dsh-meeting-notes', version: '0.1.0' })
      },
    },

    route('/bootstrap', async (req, res) => {
      if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const defaultModel = resolveDefaultModel(ctx)
      const models = await listAvailableModels(ctx)
      sendJson(res, 200, {
        ok: true,
        meetings: store.listMeetings(),
        settings: store.getSettings(),
        stt: getSttStatus(ctx),
        defaultModel: defaultModel ? `${defaultModel.provider}/${defaultModel.model}` : null,
        models,
      })
    }),

    route('/models', async (req, res) => {
      if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const defaultModel = resolveDefaultModel(ctx)
      const models = await listAvailableModels(ctx)
      sendJson(res, 200, {
        ok: true,
        defaultModel: defaultModel ? `${defaultModel.provider}/${defaultModel.model}` : null,
        models,
      })
    }),

    route('/events', (req, res) => {
      if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
      })
      res.write(': connected\n\n')
      const unsubscribe = store.subscribe((event) => {
        try {
          res.write(`data: ${JSON.stringify(event)}\n\n`)
        } catch {
          // Connection closed.
        }
      })
      const timer = setInterval(() => {
        try {
          res.write(': ping\n\n')
        } catch {
          // Connection closed.
        }
      }, SSE_HEARTBEAT_MS)
      req.on('close', () => {
        clearInterval(timer)
        unsubscribe()
      })
    }),

    route('/meetings', async (req, res) => {
      if (req.method === 'GET') {
        return sendJson(res, 200, { ok: true, meetings: store.listMeetings() })
      }
      if (req.method === 'POST') {
        const body = await readJsonBody(req)
        const meeting = store.createMeeting({
          title: body.title,
          language: body.language,
        })
        return sendJson(res, 200, { ok: true, meeting })
      }
      return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
    }),

    route('/meetings/detail', (req, res) => {
      if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const id = queryOf(req).get('id')
      if (!id) return sendJson(res, 400, { ok: false, error: 'Missing meeting id' })
      const meeting = store.getMeeting(id)
      if (!meeting) return sendJson(res, 404, { ok: false, error: 'Meeting not found' })
      sendJson(res, 200, { ok: true, meeting })
    }),

    route('/meetings/update', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const body = await readJsonBody(req)
      const meeting = store.getMeeting(body.id)
      if (!meeting) return sendJson(res, 404, { ok: false, error: 'Meeting not found' })
      if (typeof body.title === 'string' && body.title.trim()) meeting.title = body.title.trim()
      if (typeof body.status === 'string' && ['idle', 'recording', 'paused', 'completed'].includes(body.status)) {
        meeting.status = body.status
        if (body.status === 'completed' && !meeting.endedAt) {
          meeting.endedAt = new Date().toISOString()
        }
      }
      if (typeof body.durationMs === 'number' && Number.isFinite(body.durationMs)) {
        meeting.durationMs = Math.max(meeting.durationMs || 0, Math.round(body.durationMs))
      }
      if (typeof body.language === 'string' && body.language.trim()) {
        meeting.language = body.language.trim()
      }
      const saved = store.saveMeeting(meeting)
      sendJson(res, 200, { ok: true, meeting: saved })
    }),

    route('/meetings/delete', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const body = await readJsonBody(req)
      const deleted = store.deleteMeeting(body.id)
      sendJson(res, 200, { ok: true, deleted })
    }),

    route('/segments/update', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const body = await readJsonBody(req)
      if (body.action === 'delete') {
        const meeting = store.deleteSegment(body.meetingId, body.segmentId)
        return sendJson(res, 200, { ok: true, meeting })
      }
      const meeting = store.updateSegment(body.meetingId, body.segmentId, {
        text: body.text,
        speaker: body.speaker,
        starred: body.starred,
      })
      sendJson(res, 200, { ok: true, meeting })
    }),

    route('/notes', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const body = await readJsonBody(req)
      if (body.action === 'delete') {
        const meeting = store.deleteNote(body.meetingId, body.noteId)
        return sendJson(res, 200, { ok: true, meeting })
      }
      if (body.action === 'update') {
        const meeting = store.updateNote(body.meetingId, body.noteId, { text: body.text })
        return sendJson(res, 200, { ok: true, meeting })
      }
      const { meeting, note } = store.addNote(body.meetingId, {
        text: body.text,
        offsetMs: body.offsetMs,
      })
      sendJson(res, 200, { ok: true, meeting, note })
    }),

    route('/transcribe', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const body = await readJsonBody(req)
      const meeting = store.getMeeting(body.meetingId)
      if (!meeting) return sendJson(res, 404, { ok: false, error: 'Meeting not found' })
      if (typeof body.audioBase64 !== 'string' || body.audioBase64.length === 0) {
        return sendJson(res, 400, { ok: false, error: 'Missing audioBase64 payload' })
      }

      const wavBuffer = Buffer.from(body.audioBase64, 'base64')
      const settings = store.getSettings()
      if (settings.saveAudio) {
        store.appendWavAudio(meeting.id, wavBuffer)
      }

      const result = await transcribeAudioChunk(
        ctx,
        wavBuffer,
        {
          providerId: body.providerId,
          language: body.language || meeting.language || settings.language || 'auto',
          glossaryText: settings.glossaryText,
        },
        requestAbortSignal(req),
      )

      if (!result.meaningful) {
        return sendJson(res, 200, {
          ok: true,
          skipped: true,
          providerId: result.providerId,
          audioSeconds: result.audioSeconds,
        })
      }

      const { meeting: updated, segment } = store.appendSegment(meeting.id, {
        text: result.text,
        rawText: result.rawText,
        startMs: body.startMs,
        endMs: body.endMs,
        speaker: body.speaker || '',
        providerId: result.providerId,
        audioSeconds: result.audioSeconds,
      })

      if (body.autoSummarize !== false) {
        triggerAutoSummaryIfDue(updated)
      }

      sendJson(res, 200, {
        ok: true,
        skipped: false,
        segment,
        meeting: updated,
      })
    }),

    route('/stt/prepare', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const body = await readJsonBody(req)
      if (!body.providerId) return sendJson(res, 400, { ok: false, error: 'Missing providerId' })
      const stt = prepareSttProvider(ctx, body.providerId)
      sendJson(res, 200, { ok: true, stt })
    }),

    route('/summary', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const body = await readJsonBody(req)
      const meeting = store.getMeeting(body.meetingId)
      if (!meeting) return sendJson(res, 404, { ok: false, error: 'Meeting not found' })
      if (summaryInFlight.has(meeting.id)) {
        return sendJson(res, 409, { ok: false, error: 'Summary update is already running for this meeting' })
      }
      summaryInFlight.add(meeting.id)
      store.emit({ type: 'summary-started', meetingId: meeting.id })
      try {
        const modelRoute = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : store.getSettings().model
        const { summary, modelLabel } = await generateLiveSummary(ctx, meeting, { modelRoute }, requestAbortSignal(req))
        const latest = store.getMeeting(meeting.id)
        if (!latest) return sendJson(res, 404, { ok: false, error: 'Meeting not found' })
        latest.summary = summary
        latest.summaryModel = modelLabel
        latest.summaryUpdatedAt = new Date().toISOString()
        latest.summarySegmentCount = latest.segments.length
        const saved = store.saveMeeting(latest, 'summary-updated')
        sendJson(res, 200, { ok: true, meeting: saved, model: modelLabel })
      } finally {
        summaryInFlight.delete(meeting.id)
      }
    }),

    route('/minutes', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const body = await readJsonBody(req)
      const meeting = store.getMeeting(body.meetingId)
      if (!meeting) return sendJson(res, 404, { ok: false, error: 'Meeting not found' })
      const modelRoute = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : store.getSettings().model
      const { minutes, modelLabel } = await generateFinalMinutes(ctx, meeting, { modelRoute }, requestAbortSignal(req))
      const latest = store.getMeeting(meeting.id)
      if (!latest) return sendJson(res, 404, { ok: false, error: 'Meeting not found' })
      if (latest.finalMinutes && latest.finalMinutes.trim()) {
        latest.previousFinalMinutes = latest.finalMinutes
      }
      latest.finalMinutes = minutes
      latest.finalMinutesModel = modelLabel
      latest.finalMinutesUpdatedAt = new Date().toISOString()
      const saved = store.saveMeeting(latest, 'minutes-updated')
      sendJson(res, 200, { ok: true, meeting: saved, model: modelLabel })
    }),

    route('/minutes/revise', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const body = await readJsonBody(req)
      const meeting = store.getMeeting(body.meetingId)
      if (!meeting) return sendJson(res, 404, { ok: false, error: 'Meeting not found' })
      const modelRoute = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : store.getSettings().model
      const { minutes, modelLabel } = await reviseFinalMinutes(
        ctx,
        meeting,
        body.instruction,
        { modelRoute },
        requestAbortSignal(req),
      )
      const latest = store.getMeeting(meeting.id)
      if (!latest) return sendJson(res, 404, { ok: false, error: 'Meeting not found' })
      if (latest.finalMinutes && latest.finalMinutes.trim()) {
        latest.previousFinalMinutes = latest.finalMinutes
      }
      latest.finalMinutes = minutes
      latest.finalMinutesModel = modelLabel
      latest.finalMinutesUpdatedAt = new Date().toISOString()
      const saved = store.saveMeeting(latest, 'minutes-updated')
      sendJson(res, 200, { ok: true, meeting: saved, model: modelLabel })
    }),

    route('/minutes/save', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const body = await readJsonBody(req)
      const meeting = store.getMeeting(body.meetingId)
      if (!meeting) return sendJson(res, 404, { ok: false, error: 'Meeting not found' })
      if (body.action === 'undo') {
        if (!meeting.previousFinalMinutes) {
          return sendJson(res, 400, { ok: false, error: 'No previous version to restore' })
        }
        const current = meeting.finalMinutes
        meeting.finalMinutes = meeting.previousFinalMinutes
        meeting.previousFinalMinutes = current || ''
        meeting.finalMinutesUpdatedAt = new Date().toISOString()
        const saved = store.saveMeeting(meeting, 'minutes-updated')
        return sendJson(res, 200, { ok: true, meeting: saved })
      }
      if (typeof body.minutes !== 'string') {
        return sendJson(res, 400, { ok: false, error: 'Missing minutes content' })
      }
      if (meeting.finalMinutes && meeting.finalMinutes !== body.minutes) {
        meeting.previousFinalMinutes = meeting.finalMinutes
      }
      meeting.finalMinutes = body.minutes
      meeting.finalMinutesUpdatedAt = new Date().toISOString()
      const saved = store.saveMeeting(meeting, 'minutes-updated')
      sendJson(res, 200, { ok: true, meeting: saved })
    }),

    route('/ask', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const body = await readJsonBody(req)
      const meeting = store.getMeeting(body.meetingId)
      if (!meeting) return sendJson(res, 404, { ok: false, error: 'Meeting not found' })
      const modelRoute = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : store.getSettings().model
      const { answer, modelLabel } = await askAboutMeeting(ctx, meeting, body.question, { modelRoute }, requestAbortSignal(req))
      const { meeting: updated, entry } = store.appendQa(meeting.id, {
        question: body.question,
        answer,
        model: modelLabel,
      })
      sendJson(res, 200, { ok: true, meeting: updated, entry, model: modelLabel })
    }),

    route('/settings', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const body = await readJsonBody(req)
      const settings = store.updateSettings(body)
      sendJson(res, 200, { ok: true, settings })
    }),

    route('/glossary/reapply', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const body = await readJsonBody(req)
      const meeting = store.getMeeting(body.meetingId)
      if (!meeting) return sendJson(res, 404, { ok: false, error: 'Meeting not found' })
      const rules = parseGlossaryRules(store.getSettings().glossaryText)
      let changed = 0
      meeting.segments = (meeting.segments || []).map((seg) => {
        const source = seg.rawText || seg.text || ''
        const nextText = applyGlossary(source, rules)
        if (nextText !== seg.text) changed += 1
        return { ...seg, text: nextText }
      })
      const saved = store.saveMeeting(meeting)
      sendJson(res, 200, { ok: true, meeting: saved, changed })
    }),

    route('/export', (req, res) => {
      if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const q = queryOf(req)
      const id = q.get('id')
      const format = (q.get('format') || 'md').toLowerCase()
      if (!id) return sendJson(res, 400, { ok: false, error: 'Missing meeting id' })
      const meeting = store.getMeeting(id)
      if (!meeting) return sendJson(res, 404, { ok: false, error: 'Meeting not found' })

      if (format === 'wav') {
        const wav = store.readCompleteWav(id)
        if (!wav) return sendJson(res, 404, { ok: false, error: 'No recorded audio for this meeting' })
        const name = encodeURIComponent(safeFilename(meeting.title, 'wav'))
        res.writeHead(200, {
          'content-type': 'audio/wav',
          'content-disposition': `attachment; filename*=UTF-8''${name}`,
          'content-length': wav.length,
          'cache-control': 'no-store',
        })
        return res.end(wav)
      }

      const text = format === 'srt' ? renderMeetingSrt(meeting) : renderMeetingMarkdown(meeting)
      const ext = format === 'srt' ? 'srt' : 'md'
      const mime = format === 'srt' ? 'application/x-subrip; charset=utf-8' : 'text/markdown; charset=utf-8'
      const name = encodeURIComponent(safeFilename(meeting.title, ext))
      const buf = Buffer.from(text, 'utf8')
      res.writeHead(200, {
        'content-type': mime,
        'content-disposition': `attachment; filename*=UTF-8''${name}`,
        'content-length': buf.length,
        'cache-control': 'no-store',
      })
      res.end(buf)
    }),

    route('/save-file', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const body = await readJsonBody(req)
      const meeting = store.getMeeting(body.meetingId)
      if (!meeting) return sendJson(res, 404, { ok: false, error: 'Meeting not found' })
      const md = renderMeetingMarkdown(meeting)
      let targetDir = typeof body.directory === 'string' && body.directory.trim() ? body.directory.trim() : ''
      if (!targetDir) {
        try {
          const ws = ctx.get('workspaceRegistry')
          const list = typeof ws?.list === 'function' ? ws.list() : []
          if (Array.isArray(list) && list.length > 0 && list[0]?.path) {
            targetDir = String(list[0].path)
          }
        } catch {
          // Ignore workspace registry absence.
        }
      }
      if (!targetDir || !isAbsolute(targetDir)) {
        targetDir = store.rootDir
      }
      const filePath = resolve(join(targetDir, safeFilename(meeting.title, 'md')))
      writeFileSync(filePath, md, 'utf8')
      sendJson(res, 200, { ok: true, path: filePath })
    }),
  ]
}
