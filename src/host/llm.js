/**
 * System-default LLM bridge for rolling summaries, in-meeting Q&A, and final
 * structured meeting minutes.
 *
 * Strictly follows whatever default chat model is configured in DeepSeek Harness
 * (`ctx.agentDefaultModel`), without hardcoding any model provider or endpoint.
 */
import { randomUUID } from 'node:crypto'
import { formatElapsed } from '../shared/format.js'

const DEFAULT_TIMEOUT_MS = 60_000

/**
 * Safely resolve optional `llm` runtime service from Cordis context.
 */
export function resolveLlmRuntime(ctx) {
  try {
    const llm = ctx.get('llm')
    if (llm && (typeof llm.prepareCall === 'function' || typeof llm.stream === 'function')) {
      return llm
    }
  } catch {
    // No LLM service mounted.
  }
  return null
}

/**
 * Read the user's currently configured system default chat model from DSH.
 * @returns {{ provider: string, model: string, reasoningEffort?: string } | null}
 */
export function resolveDefaultModel(ctx) {
  try {
    const defaultModel = ctx.get('agentDefaultModel')
    if (defaultModel && typeof defaultModel.currentSelection === 'function') {
      const sel = defaultModel.currentSelection()
      if (sel && sel.provider && sel.model) {
        return {
          provider: String(sel.provider),
          model: String(sel.model),
          ...(sel.reasoningEffort ? { reasoningEffort: String(sel.reasoningEffort) } : {}),
        }
      }
    }
  } catch {
    // Fall back to catalog inspection below.
  }

  // Fallback if a minimal host does not mount agentDefaultModel
  try {
    const llm = resolveLlmRuntime(ctx)
    if (llm && typeof llm.listModels === 'function') {
      const models = llm.listModels()
      if (Array.isArray(models) && models.length > 0 && models[0].provider && models[0].id) {
        return { provider: String(models[0].provider), model: String(models[0].id) }
      }
    }
  } catch {
    // Ignore
  }
  return null
}

/**
 * Parse a qualified `provider/model` route string.
 * @param {string | undefined | null} route
 * @returns {{ provider: string, model: string } | null}
 */
export function parseModelRoute(route) {
  const raw = typeof route === 'string' ? route.trim() : ''
  if (!raw) return null
  const slash = raw.indexOf('/')
  if (slash <= 0 || slash === raw.length - 1) return null
  const provider = raw.slice(0, slash).trim()
  const model = raw.slice(slash + 1).trim()
  if (!provider || !model) return null
  return { provider, model }
}

/**
 * Resolve the effective model: explicit user selection if set, otherwise DSH's
 * system default chat model.
 */
export function resolveEffectiveModel(ctx, preferredRoute) {
  const explicit = parseModelRoute(preferredRoute)
  if (explicit) return explicit
  return resolveDefaultModel(ctx)
}

/**
 * Dynamically list all providers and models registered in DSH's `ctx.llm`.
 * @returns {Promise<Array<{ providerId: string, providerName: string, models: Array<{ route: string, id: string, name: string }> }>>}
 */
export async function listAvailableModels(ctx) {
  const llm = resolveLlmRuntime(ctx)
  const groups = []
  const seenRoutes = new Set()

  if (llm && typeof llm.listProviders === 'function') {
    let providers = []
    try {
      providers = llm.listProviders() || []
    } catch {
      providers = []
    }
    const resolved = await Promise.all(
      providers.map(async (p) => {
        const providerId = String(p?.id || '').trim()
        if (!providerId) return null
        const providerName = String(p?.name || providerId).trim()
        let rawModels = []
        if (typeof llm.listModels === 'function') {
          try {
            const list = await Promise.race([
              Promise.resolve(llm.listModels(providerId)),
              new Promise((r) => setTimeout(() => r([]), 4000)),
            ])
            if (Array.isArray(list)) rawModels = list
          } catch {
            rawModels = []
          }
        }
        const models = []
        for (const m of rawModels) {
          const mid = String(m?.id || '').trim()
          if (!mid) continue
          const route = `${providerId}/${mid}`
          if (seenRoutes.has(route)) continue
          seenRoutes.add(route)
          models.push({
            route,
            id: mid,
            name: String(m?.name || mid).trim(),
          })
        }
        return models.length > 0 ? { providerId, providerName, models } : null
      }),
    )
    for (const g of resolved) {
      if (g) groups.push(g)
    }
  }

  // Ensure the system default model is always represented if configured
  const def = resolveDefaultModel(ctx)
  if (def) {
    const defRoute = `${def.provider}/${def.model}`
    if (!seenRoutes.has(defRoute)) {
      const existing = groups.find((g) => g.providerId === def.provider)
      const entry = { route: defRoute, id: def.model, name: def.model }
      if (existing) existing.models.unshift(entry)
      else groups.unshift({ providerId: def.provider, providerName: def.provider, models: [entry] })
    }
  }

  return groups
}

/**
 * Build a DSH-compatible frozen user message object without hard runtime SDK imports.
 */
function buildUserMessage(text) {
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
    source: Object.freeze({ kind: 'user' }),
  })
}

/**
 * Dispatch one one-shot completion through DSH's registration-bound `prepareCall`
 * path (matching the official agent loop so third-party routing/retry hooks work).
 */
async function streamModel(ctx, { system, userText, modelRoute, temperature = 0.2, timeoutMs = DEFAULT_TIMEOUT_MS }, signal) {
  const llm = resolveLlmRuntime(ctx)
  if (!llm) throw new Error('DSH LLM service is not available')
  const selection = resolveEffectiveModel(ctx, modelRoute)
  if (!selection) throw new Error('No default chat model is configured in DeepSeek Harness settings')

  const callConfig = {
    provider: selection.provider,
    model: selection.model,
    ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}),
    temperature,
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    const request = {
      system,
      messages: [buildUserMessage(userText)],
      signal: controller.signal,
    }
    let stream
    if (typeof llm.prepareCall === 'function') {
      const prepared = await llm.prepareCall(callConfig, controller.signal)
      stream = await prepared.stream({ ...prepared.config, ...request })
    } else {
      stream = await llm.stream({ ...callConfig, ...request })
    }

    let reply = ''
    for await (const chunk of stream) {
      if (chunk && chunk.type === 'text-delta' && typeof chunk.text === 'string') {
        reply += chunk.text
      }
    }
    return {
      text: reply.trim(),
      modelLabel: `${selection.provider}/${selection.model}`,
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

/**
 * Format meeting transcript and manual notes into a compact LLM context block.
 * Keeps long meetings bounded while preserving recent dialogue and starred highlights.
 */
export function buildMeetingContextText(meeting, maxChars = 48_000) {
  const parts = []
  parts.push(`Meeting Title: ${meeting.title || 'Untitled Meeting'}`)
  parts.push(`Duration: ${formatElapsed(meeting.durationMs || 0)}`)

  if (Array.isArray(meeting.notes) && meeting.notes.length > 0) {
    parts.push('\n[Manual Notes by User]')
    for (const note of meeting.notes) {
      parts.push(`- [${formatElapsed(note.offsetMs || 0)}] ${note.text}`)
    }
  }

  const segments = Array.isArray(meeting.segments) ? meeting.segments : []
  parts.push('\n[Transcript]')
  const lines = segments.map((s) => {
    const star = s.starred ? ' [STARRED]' : ''
    const speaker = s.speaker ? ` ${s.speaker}:` : ''
    return `[${formatElapsed(s.startMs || 0)}]${star}${speaker} ${s.text}`
  })

  let transcriptBody = lines.join('\n')
  if (transcriptBody.length > maxChars) {
    const headBudget = Math.floor(maxChars * 0.25)
    const tailBudget = maxChars - headBudget - 120
    transcriptBody = `${transcriptBody.slice(0, headBudget)}\n\n... [middle transcript truncated for context length] ...\n\n${transcriptBody.slice(-tailBudget)}`
  }
  parts.push(transcriptBody)
  return parts.join('\n')
}

/**
 * Defensively parse JSON from an LLM summary response.
 */
export function parseSummaryJson(raw) {
  const cleaned = String(raw || '').replace(/```(?:json)?\s*/gi, '').replace(/```/g, '').trim()
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start === -1 || end <= start) {
    return {
      overview: cleaned.slice(0, 600),
      topics: [],
      decisions: [],
      actionItems: [],
    }
  }
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1))
    return {
      overview: typeof parsed.overview === 'string' ? parsed.overview.trim() : '',
      topics: Array.isArray(parsed.topics)
        ? parsed.topics
            .filter((item) => item && typeof item === 'object')
            .map((item) => ({
              title: String(item.title || '').trim(),
              detail: String(item.detail || '').trim(),
              timestamp: String(item.timestamp || '').trim(),
            }))
            .filter((item) => item.title || item.detail)
        : [],
      decisions: Array.isArray(parsed.decisions)
        ? parsed.decisions.map((d) => String(d || '').trim()).filter(Boolean)
        : [],
      actionItems: Array.isArray(parsed.actionItems)
        ? parsed.actionItems
            .filter((item) => item && typeof item === 'object')
            .map((item) => ({
              task: String(item.task || '').trim(),
              owner: String(item.owner || '').trim(),
              due: String(item.due || '').trim(),
            }))
            .filter((item) => item.task)
        : [],
    }
  } catch {
    return {
      overview: cleaned.slice(0, 600),
      topics: [],
      decisions: [],
      actionItems: [],
    }
  }
}

const LIVE_SUMMARY_SYSTEM = [
  'You are a real-time AI meeting note-taker.',
  'Analyze the ongoing meeting transcript and user manual notes, and produce an accurate, concise structured summary in the SAME language as the meeting.',
  'Reply with ONLY a single valid JSON object (no markdown fences, no extra prose) with this exact schema:',
  '{',
  '  "overview": "2-4 sentence executive summary of what has been discussed so far",',
  '  "topics": [{ "title": "short topic title", "detail": "concise bullet points or key facts", "timestamp": "MM:SS" }],',
  '  "decisions": ["confirmed conclusion, agreement, or key number mentioned"],',
  '  "actionItems": [{ "task": "concrete next step", "owner": "person/role if mentioned else empty string", "due": "deadline if mentioned else empty string" }]',
  '}',
  'Rules:',
  '- Never fabricate facts, owners, dates, or numbers not present in the transcript or notes.',
  '- Prioritize items marked [STARRED] and user manual notes.',
  '- Keep entries crisp and scannable for someone reading live during the meeting.',
].join('\n')

/**
 * Generate or refresh the live rolling structured summary for a meeting.
 */
export async function generateLiveSummary(ctx, meeting, options = {}, signal) {
  const actualSignal = options instanceof AbortSignal ? options : signal
  const modelRoute = options instanceof AbortSignal ? undefined : options?.modelRoute
  if (!Array.isArray(meeting.segments) || meeting.segments.length === 0) {
    throw new Error('No transcript segments yet to summarize')
  }
  const userText = buildMeetingContextText(meeting)
  const { text, modelLabel } = await streamModel(
    ctx,
    { system: LIVE_SUMMARY_SYSTEM, userText, modelRoute, temperature: 0.2, timeoutMs: 60_000 },
    actualSignal,
  )
  const summary = parseSummaryJson(text)
  return { summary, modelLabel }
}

const ASK_MEETING_SYSTEM = [
  'You are an in-meeting AI assistant answering questions about an ongoing or completed meeting.',
  'Answer strictly based on the provided transcript, manual notes, and summary, in the SAME language as the user question.',
  'Cite relevant timestamps like [MM:SS] when referencing what was said.',
  'If the information was not mentioned in the meeting, say so clearly instead of guessing.',
  'Keep answers concise, direct, and easy to scan while in a meeting.',
].join('\n')

/**
 * Answer an in-meeting or post-meeting question grounded in the transcript.
 */
export async function askAboutMeeting(ctx, meeting, question, options = {}, signal) {
  const actualSignal = options instanceof AbortSignal ? options : signal
  const modelRoute = options instanceof AbortSignal ? undefined : options?.modelRoute
  const cleanQ = String(question || '').trim()
  if (!cleanQ) throw new Error('Question cannot be empty')
  const context = buildMeetingContextText(meeting)
  const recentQa = Array.isArray(meeting.qa) && meeting.qa.length > 0
    ? '\n[Previous Q&A]\n' + meeting.qa.slice(-4).map((q) => `Q: ${q.question}\nA: ${q.answer}`).join('\n\n')
    : ''
  const userText = `${context}${recentQa}\n\n[User Question]\n${cleanQ}`
  const { text, modelLabel } = await streamModel(
    ctx,
    { system: ASK_MEETING_SYSTEM, userText, modelRoute, temperature: 0.2, timeoutMs: 60_000 },
    actualSignal,
  )
  return { answer: text, modelLabel }
}

const FINAL_MINUTES_SYSTEM = [
  'You are a professional meeting secretary.',
  'Turn the meeting transcript and user manual notes into well-structured, publication-ready Markdown meeting minutes in the SAME language as the meeting.',
  'Structure:',
  '1. Core Summary (3-5 crisp sentences)',
  '2. Topic-by-Topic Discussion (grouped logically with key viewpoints, numbers, and timestamps like [MM:SS])',
  '3. Decisions & Agreements (bullet list)',
  '4. Action Items (Markdown table or checklist with Task / Owner / Deadline)',
  '5. Open Issues / Risks (only if actually raised)',
  'Rules:',
  '- Integrate user manual notes and [STARRED] highlights naturally.',
  '- Stay 100% faithful to the transcript; never invent facts or numbers.',
  '- Clean up filler words and obvious ASR typos where context makes the intent unambiguous.',
].join('\n')

/**
 * Generate full polished Markdown meeting minutes at or after meeting end.
 */
export async function generateFinalMinutes(ctx, meeting, options = {}, signal) {
  const actualSignal = options instanceof AbortSignal ? options : signal
  const modelRoute = options instanceof AbortSignal ? undefined : options?.modelRoute
  if ((!meeting.segments || meeting.segments.length === 0) && (!meeting.notes || meeting.notes.length === 0)) {
    throw new Error('No transcript or notes available to generate minutes')
  }
  const userText = buildMeetingContextText(meeting, 64_000)
  const { text, modelLabel } = await streamModel(
    ctx,
    { system: FINAL_MINUTES_SYSTEM, userText, modelRoute, temperature: 0.2, timeoutMs: 90_000 },
    actualSignal,
  )
  return { minutes: text, modelLabel }
}

const REVISE_MINUTES_SYSTEM = [
  'You are a professional meeting secretary revising an existing Markdown meeting minutes draft according to the user\'s explicit instructions.',
  'Follow the user\'s revision request faithfully (tone, length, structure, format, focus, added details from the transcript, etc.).',
  'Rules:',
  '- Cross-check against the original transcript and manual notes so every fact, number, owner, and date remains 100% grounded.',
  '- Never fabricate details that do not exist in the transcript or notes.',
  '- Return ONLY the revised Markdown meeting minutes (no meta commentary like "Here is the revised version").',
  '- Keep the language matching the user\'s instruction or the meeting language.',
].join('\n')

/**
 * Revise existing Markdown meeting minutes according to a natural-language user instruction.
 */
export async function reviseFinalMinutes(ctx, meeting, instruction, options = {}, signal) {
  const actualSignal = options instanceof AbortSignal ? options : signal
  const modelRoute = options instanceof AbortSignal ? undefined : options?.modelRoute
  const cleanInstruction = String(instruction || '').trim()
  if (!cleanInstruction) throw new Error('Revision instruction cannot be empty')
  const context = buildMeetingContextText(meeting, 52_000)
  const currentDraft = (meeting.finalMinutes || '').trim()
  const userText = [
    currentDraft ? `[Current Meeting Minutes Draft]\n${currentDraft}` : '[Current Meeting Minutes Draft]\n(none yet — generate directly according to the instruction below)',
    `\n[Original Meeting Transcript & Notes]\n${context}`,
    `\n[User Revision Instruction]\n${cleanInstruction}`,
  ].join('\n')
  const { text, modelLabel } = await streamModel(
    ctx,
    { system: REVISE_MINUTES_SYSTEM, userText, modelRoute, temperature: 0.25, timeoutMs: 90_000 },
    actualSignal,
  )
  return { minutes: text, modelLabel }
}
