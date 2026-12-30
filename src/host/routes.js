/**
 * Host HTTP & SSE routes for the meeting-notes plugin.
 */
import { writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { isTrustedRequest } from './auth.js'
import {
  KB_NOT_FOUND_TEXT,
  KB_WEB_NOT_FOUND_TEXT,
  answerFromLlmKnowledge,
  answerFromMeetingKb,
  answerFromWebResults,
  askAboutMeeting,
  generateFinalMinutes,
  generateLiveSummary,
  listAvailableModels,
  resolveDefaultModel,
  resolveEffectiveModel,
  reviseFinalMinutes,
} from './llm.js'
import {
  chunkDocumentSections,
  correctTranscriptWithDomainTerms,
  createKbSearchIndex,
  detectQuestionSignal,
  extractDomainTerms,
  isDuplicateQuery,
  selectKbContextFromIndex,
} from './kbIndex.js'
import { parseDocument, testRemoteParser } from './kbParser.js'
import { searchMultipleRemoteKbs, testRemoteKb } from './remoteKb.js'
import { searchWeb, testWebSearch } from './webSearch.js'
import { getSttStatus, prepareSttProvider, transcribeAudioChunk } from './stt.js'
import { applyGlossary, parseGlossaryRules } from '../shared/glossary.js'
import { renderMeetingMarkdown, renderMeetingSrt } from '../shared/format.js'

export const API_PREFIX = '/api/meeting-notes'
const JSON_LIMIT = 8 * 1024 * 1024 // Allows base64 WAV chunks up to ~6MB
const KB_UPLOAD_LIMIT = 32 * 1024 * 1024 // 支持多份参考文件批量 Base64 上传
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
  const assistInFlightCount = new Map() // meetingId -> active count (max 2)
  const assistLastAt = new Map() // meetingId -> timestamp ms
  const assistRecentQueries = new Map() // meetingId -> Array<{ text, at }>
  const kbIndexCache = new Map() // meetingId -> { updatedAt, kbData, index }

  const guard = (req, res) => {
    if (isTrustedRequest(req, getConnection)) return true
    sendJson(res, 403, { ok: false, error: 'Forbidden' })
    return false
  }

  const getCachedKbBundle = (meetingId) => {
    const kbData = store.getMeetingKb(meetingId)
    const stamp = kbData?.updatedAt || ''
    const cached = kbIndexCache.get(meetingId)
    if (cached && cached.updatedAt === stamp) return cached
    const index = createKbSearchIndex(kbData?.docs || [])
    const bundle = { updatedAt: stamp, kbData, index }
    kbIndexCache.set(meetingId, bundle)
    return bundle
  }

  const invalidateKbCache = (meetingId) => {
    kbIndexCache.delete(meetingId)
  }

  const getMeetingDomainTerms = (meeting, settings, kbBundle) => {
    const merged = []
    const seen = new Set()
    const push = (t) => {
      const clean = String(t || '').trim()
      if (!clean || seen.has(clean)) return
      seen.add(clean)
      merged.push(clean)
    }
    for (const rule of parseGlossaryRules(settings?.glossaryText || '')) push(rule.to)
    for (const t of extractDomainTerms({ title: meeting?.title || '', maxTerms: 12 })) push(t)
    for (const t of Array.isArray(kbBundle?.index?.domainTerms) ? kbBundle.index.domainTerms : []) push(t)
    return merged.slice(0, 40)
  }

  const getActiveRemoteKbSources = (settings, meeting) => {
    if (meeting?.remoteKbEnabled === false) return []
    const list = Array.isArray(settings?.remoteKbSources) ? settings.remoteKbSources : []
    const active = list.filter((s) => s && s.enabled !== false && String(s.url || '').trim())
    if (active.length > 0) return active
    if (settings?.remoteKbEnabled && String(settings?.remoteKbUrl || '').trim()) {
      return [{
        id: 'rkb_default',
        name: '远程知识库 1',
        enabled: true,
        url: String(settings.remoteKbUrl).trim(),
        apiKey: settings.remoteKbApiKey || '',
        authHeader: settings.remoteKbAuthHeader || 'Authorization',
        mode: settings.remoteKbMode || 'hybrid',
        topK: settings.remoteKbTopK || 5,
      }]
    }
    return []
  }

  const isRemoteKbActive = (settings, meeting) => getActiveRemoteKbSources(settings, meeting).length > 0

  const isWebSearchActive = (settings, meeting) => Boolean(
    settings?.webSearchEnabled && meeting?.webSearchEnabled !== false,
  )

  const collectRemoteKbHits = async (settings, meeting, queryText, kbIndex, signal) => {
    const activeSources = getActiveRemoteKbSources(settings, meeting)
    if (activeSources.length === 0) return { hits: [], skipLocal: false, error: '', errors: [] }
    const priority = settings.remoteKbPriority || 'merge'
    const hasLocalChunks = (kbIndex?.chunks || []).length > 0

    if (priority === 'local_first' && hasLocalChunks) {
      const probe = selectKbContextFromIndex(kbIndex, queryText, {
        directLimitChars: 3_500,
        topK: 3,
        maxContextChars: 2_000,
      })
      const strongLocal = (probe.mode === 'full' && probe.refs.length > 0)
        || (probe.refs.length > 0 && (probe.refs[0].score || 0) >= 2.0)
      if (strongLocal) return { hits: [], skipLocal: false, error: '', errors: [] }
    }

    const res = await searchMultipleRemoteKbs(activeSources, queryText, {
      topK: settings.remoteKbTopK,
      mode: settings.remoteKbMode,
    }, signal)
    const errSummary = res.errors.map((e) => `${e.sourceName}: ${e.error}`).join('；')
    return {
      hits: res.hits,
      skipLocal: priority === 'remote_only',
      error: res.hits.length === 0 && errSummary ? errSummary : '',
      errors: res.errors,
    }
  }

  const runAssistLookup = async (meeting, { triggerText, offsetMs, speaker, mode, modelRoute, kbIndex, settings }, signal) => {
    const { card: pendingCard } = store.createPendingAssistCard(meeting.id, {
      question: triggerText,
      triggerText,
      mode,
      offsetMs,
      speaker,
    })

    const curCount = assistInFlightCount.get(meeting.id) || 0
    assistInFlightCount.set(meeting.id, curCount + 1)
    store.emit({ type: 'assist-started', meetingId: meeting.id, cardId: pendingCard.id, triggerText })

    let lastDeltaSentAt = 0
    const emitDelta = (draft, force = false) => {
      const now = Date.now()
      if (!force && now - lastDeltaSentAt < 45) return
      lastDeltaSentAt = now
      store.emit({
        type: 'assist-delta',
        meetingId: meeting.id,
        cardId: pendingCard.id,
        question: draft.question,
        answer: draft.answer,
        latencyMs: draft.latencyMs,
      })
    }

    try {
      const stageStartAt = Date.now()
      const effectiveSettings = settings || store.getSettings()
      const webEnabled = isWebSearchActive(effectiveSettings, meeting)
      const domainTerms = getMeetingDomainTerms(meeting, effectiveSettings, { index: kbIndex })
      const remoteRes = await collectRemoteKbHits(effectiveSettings, meeting, triggerText, kbIndex, signal)
      if (remoteRes.error && remoteRes.skipLocal && (!kbIndex || (kbIndex.chunks || []).length === 0) && !webEnabled) {
        const updatedWrap = store.updateAssistCard(meeting.id, pendingCard.id, {
          status: 'not_found',
          answer: `远程知识库暂不可用：${remoteRes.error}`,
          confidence: 'low',
        })
        return { skipped: false, answered: true, card: updatedWrap?.card || pendingCard, meeting: updatedWrap?.meeting || store.getMeeting(meeting.id) }
      }
      const result = await answerFromMeetingKb(
        ctx,
        meeting,
        kbIndex,
        {
          triggerText,
          offsetMs,
          speaker,
          mode,
          modelRoute,
          onDelta: emitDelta,
          remoteHits: remoteRes.hits,
          skipLocal: remoteRes.skipLocal,
          domainTerms,
        },
        signal,
      )
      if (mode === 'auto' && result.skipped) {
        store.deleteAssistCard(meeting.id, pendingCard.id)
        return { skipped: true, answered: false, card: null, meeting: store.getMeeting(meeting.id) }
      }

      // 第二阶段：仅在知识库未命中且开启了联网/大模型兜底时触发，绝不拖慢内部库命中
      if ((result.status || 'not_found') === 'not_found' && webEnabled) {
        const webQuery = result.question || triggerText
        const fallbackModelRoute = effectiveSettings.webSearchModel || modelRoute
        const llmFallbackOn = effectiveSettings.webSearchLlmFallback !== false

        const runLlmFallback = async (noticeText) => {
          emitDelta({
            question: webQuery,
            answer: noticeText,
            latencyMs: Date.now() - stageStartAt,
          }, true)
          const llmOut = await answerFromLlmKnowledge(
            ctx,
            meeting,
            {
              triggerText,
              question: webQuery,
              offsetMs,
              speaker,
              mode,
              modelRoute: fallbackModelRoute,
              onDelta: emitDelta,
              domainTerms,
            },
            signal,
          )
          const llmWrap = store.updateAssistCard(meeting.id, pendingCard.id, {
            status: llmOut.status || 'not_found',
            question: llmOut.question || webQuery,
            answer: llmOut.answer || KB_WEB_NOT_FOUND_TEXT,
            confidence: llmOut.confidence || 'low',
            model: llmOut.model || '',
            latencyMs: Date.now() - stageStartAt,
            citations: [],
          })
          return {
            skipped: false,
            answered: true,
            card: llmWrap?.card || pendingCard,
            meeting: llmWrap?.meeting || store.getMeeting(meeting.id),
          }
        }

        if (effectiveSettings.webSearchProvider === 'llm_only') {
          return await runLlmFallback('知识库未命中，正在调用大模型参考回答...')
        }

        emitDelta({
          question: webQuery,
          answer: '知识库未命中，正在联网搜索...',
          latencyMs: Date.now() - stageStartAt,
        }, true)
        const webRes = await searchWeb(effectiveSettings, webQuery, {
          ctx,
          topK: effectiveSettings.webSearchTopK,
        }, signal)
        if (webRes.hits.length > 0) {
          const webOut = await answerFromWebResults(
            ctx,
            meeting,
            webRes.hits,
            {
              triggerText,
              question: webQuery,
              offsetMs,
              speaker,
              mode,
              modelRoute: fallbackModelRoute,
              onDelta: emitDelta,
              domainTerms,
            },
            signal,
          )
          if (webOut.status === 'web_answered') {
            const updatedWrap = store.updateAssistCard(meeting.id, pendingCard.id, {
              status: 'web_answered',
              question: webOut.question || webQuery,
              answer: webOut.answer || KB_WEB_NOT_FOUND_TEXT,
              confidence: webOut.confidence || 'medium',
              model: webOut.model || '',
              latencyMs: Date.now() - stageStartAt,
              citations: webOut.citations || [],
            })
            return {
              skipped: false,
              answered: true,
              card: updatedWrap?.card || pendingCard,
              meeting: updatedWrap?.meeting || store.getMeeting(meeting.id),
            }
          }
        }
        if (llmFallbackOn) {
          return await runLlmFallback('联网未直接命中，正由大模型生成参考回答...')
        }
        const missWrap = store.updateAssistCard(meeting.id, pendingCard.id, {
          status: 'not_found',
          question: webQuery,
          answer: KB_WEB_NOT_FOUND_TEXT,
          confidence: 'low',
          model: webRes.engine || '',
          latencyMs: Date.now() - stageStartAt,
          citations: [],
        })
        return {
          skipped: false,
          answered: true,
          card: missWrap?.card || pendingCard,
          meeting: missWrap?.meeting || store.getMeeting(meeting.id),
        }
      }

      const updatedWrap = store.updateAssistCard(meeting.id, pendingCard.id, {
        status: result.status || 'not_found',
        question: result.question || triggerText,
        answer: result.answer || KB_NOT_FOUND_TEXT,
        confidence: result.confidence || 'low',
        model: result.model || '',
        latencyMs: result.latencyMs,
        citations: result.citations || [],
      })
      return {
        skipped: false,
        answered: true,
        card: updatedWrap?.card || pendingCard,
        meeting: updatedWrap?.meeting || store.getMeeting(meeting.id),
      }
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error)
      store.updateAssistCard(meeting.id, pendingCard.id, {
        status: 'not_found',
        answer: `检索出错：${errMsg}`,
        confidence: 'low',
      })
      store.emit({ type: 'assist-error', meetingId: meeting.id, cardId: pendingCard.id, error: errMsg })
      throw error
    } finally {
      const next = Math.max(0, (assistInFlightCount.get(meeting.id) || 1) - 1)
      assistInFlightCount.set(meeting.id, next)
      if (next === 0) store.emit({ type: 'assist-idle', meetingId: meeting.id })
    }
  }

  const triggerAutoKbAssistIfDue = (meeting, latestSegment) => {
    if (!meeting) return
    const activeCount = assistInFlightCount.get(meeting.id) || 0
    if (activeCount >= 3) return
    const settings = store.getSettings()
    if (settings.autoKbAssist === false) return
    if (meeting.kbAssistEnabled === false) return
    if (!resolveEffectiveModel(ctx, settings.model) && !resolveEffectiveModel(ctx, settings.webSearchModel)) return

    const cooldownMs = Math.max(1, Number(settings.kbAssistCooldownSec) || 2) * 1000
    const lastTs = assistLastAt.get(meeting.id) || 0
    if (lastTs > 0 && Date.now() - lastTs < cooldownMs) return

    const hasLocalDocs = Array.isArray(meeting.kbDocs) && meeting.kbDocs.length > 0
    const hasRemoteKb = isRemoteKbActive(settings, meeting)
    const hasWebSearch = isWebSearchActive(settings, meeting)
    const bundle = hasLocalDocs ? getCachedKbBundle(meeting.id) : { index: createKbSearchIndex([]) }
    const sensitivity = settings.kbAssistSensitivity === 'balanced' ? 'balanced' : 'proactive'
    const sig = detectQuestionSignal(meeting.segments || [], bundle.index.vocab, { sensitivity })
    if (!sig.shouldCheck) return

    const recent = (assistRecentQueries.get(meeting.id) || []).filter((r) => Date.now() - r.at < 30_000)
    if (isDuplicateQuery(sig.triggerText, recent, 15_000, 0.72)) return

    assistLastAt.set(meeting.id, Date.now())
    recent.push({ text: sig.triggerText, at: Date.now() })
    assistRecentQueries.set(meeting.id, recent.slice(-20))

    // 0ms 立即在「会议助手」中列出问题占位卡并异步流式出答
    const offsetMs = latestSegment?.startMs ?? sig.latestSegment?.startMs ?? meeting.durationMs ?? 0
    const speaker = latestSegment?.speaker || sig.latestSegment?.speaker || ''
    if ((!hasLocalDocs || (bundle.index.chunks || []).length === 0) && !hasRemoteKb && !hasWebSearch) {
      store.appendAssistCard(meeting.id, {
        status: 'not_found',
        question: sig.triggerText.slice(0, 160),
        triggerText: sig.triggerText,
        answer: KB_NOT_FOUND_TEXT,
        confidence: 'low',
        mode: 'auto',
        offsetMs,
        speaker,
        model: 'no-docs',
        latencyMs: 0,
        citations: [],
      })
      return
    }

    void runAssistLookup(meeting, {
      triggerText: sig.triggerText,
      offsetMs,
      speaker,
      mode: 'auto',
      modelRoute: settings.model,
      kbIndex: bundle.index,
      settings,
    }).catch(() => {
      // 错误已通过 updateAssistCard 与 SSE 通知前端
    })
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
        sendJson(res, 200, { ok: true, plugin: 'dsh-live-meeting', version: '0.3.0' })
      },
    },

    route('/bootstrap', async (req, res) => {
      if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const defaultModel = resolveDefaultModel(ctx)
      const models = await listAvailableModels(ctx)
      sendJson(res, 200, {
        ok: true,
        capabilities: { multiRemoteKb: true, webSearch: true },
        meetings: store.listMeetings(),
        settings: store.getPublicSettings(),
        packs: store.listPacks(),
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
        } else if (body.status === 'recording') {
          meeting.endedAt = null
        }
      }
      if (typeof body.durationMs === 'number' && Number.isFinite(body.durationMs)) {
        meeting.durationMs = Math.max(meeting.durationMs || 0, Math.round(body.durationMs))
      }
      if (typeof body.language === 'string' && body.language.trim()) {
        meeting.language = body.language.trim()
      }
      if (typeof body.kbAssistEnabled === 'boolean') {
        meeting.kbAssistEnabled = body.kbAssistEnabled
      }
      if (typeof body.remoteKbEnabled === 'boolean') {
        meeting.remoteKbEnabled = body.remoteKbEnabled
      }
      if (typeof body.webSearchEnabled === 'boolean') {
        meeting.webSearchEnabled = body.webSearchEnabled
      }
      const saved = store.saveMeeting(meeting)
      sendJson(res, 200, { ok: true, meeting: saved })
    }),

    route('/meetings/delete', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const body = await readJsonBody(req)
      const deleted = store.deleteMeeting(body.id)
      invalidateKbCache(body.id)
      assistRecentQueries.delete(body.id)
      assistLastAt.delete(body.id)
      assistInFlightCount.delete(body.id)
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

      const kbBundle = Array.isArray(meeting.kbDocs) && meeting.kbDocs.length > 0
        ? getCachedKbBundle(meeting.id)
        : null
      const domainTerms = getMeetingDomainTerms(meeting, settings, kbBundle)

      const result = await transcribeAudioChunk(
        ctx,
        wavBuffer,
        {
          providerId: body.providerId,
          language: body.language || meeting.language || settings.language || 'auto',
          glossaryText: settings.glossaryText,
          domainTerms,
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
      if (body.autoKbAssist !== false) {
        triggerAutoKbAssistIfDue(updated, segment)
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
      const settings = store.getSettings()
      const modelRoute = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : settings.model
      const signal = requestAbortSignal(req)
      const kbBundle = Array.isArray(meeting.kbDocs) && meeting.kbDocs.length > 0
        ? getCachedKbBundle(meeting.id)
        : null
      const kbData = kbBundle ? kbBundle.kbData : store.getMeetingKb(meeting.id)
      const domainTerms = getMeetingDomainTerms(meeting, settings, kbBundle)
      let remoteHits = []
      const activeRemoteSources = getActiveRemoteKbSources(settings, meeting)
      if (activeRemoteSources.length > 0) {
        try {
          const rRes = await searchMultipleRemoteKbs(activeRemoteSources, body.question, {
            topK: settings.remoteKbTopK,
            mode: settings.remoteKbMode,
          }, signal)
          remoteHits = rRes.hits
        } catch {
          remoteHits = []
        }
      }
      const { answer, modelLabel } = await askAboutMeeting(
        ctx,
        meeting,
        body.question,
        { modelRoute, kbData, remoteHits, domainTerms },
        signal,
      )
      const { meeting: updated, entry } = store.appendQa(meeting.id, {
        question: body.question,
        answer,
        model: modelLabel,
      })
      sendJson(res, 200, { ok: true, meeting: updated, entry, model: modelLabel })
    }),

    route('/kb/upload', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const body = await readJsonBody(req, KB_UPLOAD_LIMIT)
      const meeting = store.getMeeting(body.meetingId)
      if (!meeting) return sendJson(res, 404, { ok: false, error: 'Meeting not found' })
      const files = Array.isArray(body.files) ? body.files : []
      if (files.length === 0) return sendJson(res, 400, { ok: false, error: '请至少选择一个参考文件' })

      const fullSettings = store.getSettings()
      const signal = requestAbortSignal(req)
      const results = []
      let latestMeeting = meeting

      for (const file of files) {
        const name = String(file?.name || '').trim()
        const b64 = typeof file?.contentBase64 === 'string' ? file.contentBase64 : ''
        if (!name || !b64) {
          results.push({ ok: false, name: name || '未知文件', error: '文件内容为空' })
          continue
        }
        try {
          const buffer = Buffer.from(b64, 'base64')
          const parsed = await parseDocument(
            { name, mimeType: file.mimeType || '', buffer },
            fullSettings,
            signal,
          )
          const docId = `doc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
          const chunks = chunkDocumentSections(docId, parsed.name, parsed.sections)
          const charCount = chunks.reduce((sum, ch) => sum + ch.text.length, 0)
          const { meeting: updated, doc } = store.addKbDoc(meeting.id, {
            id: docId,
            name: parsed.name,
            ext: parsed.ext,
            sizeBytes: buffer.length,
            charCount,
            source: parsed.source,
            parserDetail: parsed.parserDetail,
            scannedLikely: parsed.scannedLikely,
            warning: parsed.warning,
            chunks,
          })
          latestMeeting = updated
          invalidateKbCache(meeting.id)
          results.push({ ok: true, name: parsed.name, doc })
        } catch (err) {
          results.push({
            ok: false,
            name,
            error: err instanceof Error ? err.message : String(err),
          })
        }
      }

      sendJson(res, 200, { ok: true, meeting: latestMeeting, results })
    }),

    route('/kb/delete', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const body = await readJsonBody(req)
      if (!body.meetingId) return sendJson(res, 400, { ok: false, error: 'Missing meetingId' })
      const meeting = body.action === 'clear'
        ? store.clearMeetingKb(body.meetingId)
        : store.removeKbDoc(body.meetingId, body.docId)
      invalidateKbCache(body.meetingId)
      sendJson(res, 200, { ok: true, meeting })
    }),

    route('/kb/query', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const body = await readJsonBody(req)
      const meeting = store.getMeeting(body.meetingId)
      if (!meeting) return sendJson(res, 404, { ok: false, error: 'Meeting not found' })
      const queryText = String(body.query || body.triggerText || '').trim()
      if (!queryText) return sendJson(res, 400, { ok: false, error: '查询内容不能为空' })
      const offsetMs = Number.isFinite(body.offsetMs) ? body.offsetMs : (meeting.durationMs || 0)
      const speaker = typeof body.speaker === 'string' ? body.speaker : ''

      const settings = store.getSettings()
      const hasRemoteKb = isRemoteKbActive(settings, meeting)
      const hasWebSearch = isWebSearchActive(settings, meeting)
      const bundle = getCachedKbBundle(meeting.id)
      if ((!bundle.index || (bundle.index.chunks || []).length === 0) && !hasRemoteKb && !hasWebSearch) {
        const { meeting: updated, card } = store.appendAssistCard(meeting.id, {
          status: 'not_found',
          question: queryText.slice(0, 160),
          triggerText: queryText,
          answer: KB_NOT_FOUND_TEXT,
          confidence: 'low',
          mode: 'manual',
          offsetMs,
          speaker,
          model: 'no-docs',
          latencyMs: 0,
          citations: [],
        })
        return sendJson(res, 200, { ok: true, answered: true, meeting: updated, card })
      }

      const modelRoute = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : settings.model
      const out = await runAssistLookup(
        meeting,
        {
          triggerText: queryText,
          offsetMs,
          speaker,
          mode: 'manual',
          modelRoute,
          kbIndex: bundle.index,
          settings,
        },
        requestAbortSignal(req),
      )
      sendJson(res, 200, { ok: true, answered: out.answered, meeting: out.meeting, card: out.card })
    }),

    route('/kb/assist/mutate', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const body = await readJsonBody(req)
      if (!body.meetingId || !body.cardId) {
        return sendJson(res, 400, { ok: false, error: 'Missing meetingId or cardId' })
      }
      if (body.action === 'delete') {
        const meeting = store.deleteAssistCard(body.meetingId, body.cardId)
        return sendJson(res, 200, { ok: true, meeting })
      }
      if (body.action === 'pin-note') {
        const { meeting, note, card } = store.pinAssistCardToNote(body.meetingId, body.cardId)
        return sendJson(res, 200, { ok: true, meeting, note, card })
      }
      return sendJson(res, 400, { ok: false, error: 'Unsupported assist action' })
    }),

    route('/kb/test-remote-kb', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const body = await readJsonBody(req)
      const saved = store.getSettings()
      const savedSources = Array.isArray(saved.remoteKbSources) ? saved.remoteKbSources : []
      const hasSourceId = typeof body.sourceId === 'string' && body.sourceId.trim().length > 0
      const matchedSource = hasSourceId
        ? savedSources.find((s) => s.id === body.sourceId.trim())
        : savedSources[0]
      const fallbackKey = hasSourceId
        ? (matchedSource ? (matchedSource.apiKey || '') : '')
        : (matchedSource ? (matchedSource.apiKey || '') : saved.remoteKbApiKey)
      const merged = {
        remoteKbUrl: typeof body.remoteKbUrl === 'string' && body.remoteKbUrl.trim()
          ? body.remoteKbUrl.trim()
          : (matchedSource?.url || (hasSourceId ? '' : saved.remoteKbUrl)),
        remoteKbAuthHeader: typeof body.remoteKbAuthHeader === 'string' && body.remoteKbAuthHeader.trim()
          ? body.remoteKbAuthHeader.trim()
          : (matchedSource?.authHeader || saved.remoteKbAuthHeader),
        remoteKbMode: typeof body.remoteKbMode === 'string' && body.remoteKbMode.trim()
          ? body.remoteKbMode.trim()
          : (matchedSource?.mode || saved.remoteKbMode),
        remoteKbApiKey: body.clearApiKey === true
          ? ''
          : (typeof body.remoteKbApiKey === 'string' && body.remoteKbApiKey.trim()
              ? body.remoteKbApiKey.trim()
              : fallbackKey),
      }
      const result = await testRemoteKb(merged, requestAbortSignal(req))
      sendJson(res, 200, result)
    }),

    route('/kb/test-web-search', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const body = await readJsonBody(req)
      const saved = store.getSettings()
      const resolvedRoute = typeof body.webSearchModel === 'string' && body.webSearchModel.trim()
        ? body.webSearchModel.trim()
        : (saved.webSearchModel || saved.model)
      const effSel = resolveEffectiveModel(ctx, resolvedRoute)
      const effectiveModel = effSel ? `${effSel.provider}/${effSel.model}` : ''
      const merged = {
        webSearchProvider: typeof body.webSearchProvider === 'string' && body.webSearchProvider.trim()
          ? body.webSearchProvider.trim().toLowerCase()
          : saved.webSearchProvider,
        webSearchUrl: typeof body.webSearchUrl === 'string'
          ? body.webSearchUrl.trim()
          : saved.webSearchUrl,
        webSearchTopK: Number.isFinite(Number(body.webSearchTopK))
          ? Number(body.webSearchTopK)
          : saved.webSearchTopK,
        webSearchLlmFallback: typeof body.webSearchLlmFallback === 'boolean'
          ? body.webSearchLlmFallback
          : saved.webSearchLlmFallback,
        webSearchApiKey: typeof body.webSearchApiKey === 'string' && body.webSearchApiKey.trim()
          ? body.webSearchApiKey.trim()
          : (body.clearWebSearchApiKey ? '' : saved.webSearchApiKey),
        testQuery: typeof body.testQuery === 'string' ? body.testQuery.trim() : '',
      }
      const result = await testWebSearch(merged, { ctx, effectiveModel }, requestAbortSignal(req))
      sendJson(res, 200, result)
    }),

    route('/kb/test-remote-parser', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const body = await readJsonBody(req)
      const saved = store.getSettings()
      const merged = {
        remoteParserUrl: typeof body.remoteParserUrl === 'string' && body.remoteParserUrl.trim()
          ? body.remoteParserUrl.trim()
          : saved.remoteParserUrl,
        remoteParserAuthHeader: typeof body.remoteParserAuthHeader === 'string' && body.remoteParserAuthHeader.trim()
          ? body.remoteParserAuthHeader.trim()
          : saved.remoteParserAuthHeader,
        remoteParserApiKey: typeof body.remoteParserApiKey === 'string' && body.remoteParserApiKey.trim()
          ? body.remoteParserApiKey.trim()
          : saved.remoteParserApiKey,
      }
      const result = await testRemoteParser(merged, requestAbortSignal(req))
      sendJson(res, 200, result)
    }),

    route('/kb/packs', async (req, res) => {
      if (req.method === 'GET') {
        return sendJson(res, 200, { ok: true, packs: store.listPacks() })
      }
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      const body = await readJsonBody(req)
      if (body.action === 'save-from-meeting') {
        const pack = store.savePackFromMeeting(body.meetingId, {
          name: body.name,
          description: body.description,
        })
        return sendJson(res, 200, { ok: true, pack, packs: store.listPacks() })
      }
      if (body.action === 'apply-to-meeting') {
        const { meeting, addedCount, pack } = store.applyPackToMeeting(body.meetingId, body.packId)
        invalidateKbCache(body.meetingId)
        return sendJson(res, 200, { ok: true, meeting, addedCount, pack })
      }
      if (body.action === 'rename') {
        const pack = store.renamePack(body.packId, {
          name: body.name,
          description: body.description,
        })
        return sendJson(res, 200, { ok: true, pack, packs: store.listPacks() })
      }
      if (body.action === 'delete') {
        const deleted = store.deletePack(body.packId)
        return sendJson(res, 200, { ok: true, deleted, packs: store.listPacks() })
      }
      return sendJson(res, 400, { ok: false, error: 'Unsupported pack action' })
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
      const settings = store.getSettings()
      const rules = parseGlossaryRules(settings.glossaryText)
      const kbBundle = Array.isArray(meeting.kbDocs) && meeting.kbDocs.length > 0
        ? getCachedKbBundle(meeting.id)
        : null
      const domainTerms = getMeetingDomainTerms(meeting, settings, kbBundle)
      let changed = 0
      meeting.segments = (meeting.segments || []).map((seg) => {
        const source = seg.rawText || seg.text || ''
        const nextText = correctTranscriptWithDomainTerms(applyGlossary(source, rules), domainTerms)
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
