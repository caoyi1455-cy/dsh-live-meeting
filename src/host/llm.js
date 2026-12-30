/**
 * System-default LLM bridge for rolling summaries, in-meeting Q&A, and final
 * structured meeting minutes.
 *
 * Strictly follows whatever default chat model is configured in DeepSeek Harness
 * (`ctx.agentDefaultModel`), without hardcoding any model provider or endpoint.
 */
import { randomUUID } from 'node:crypto'
import { formatElapsed } from '../shared/format.js'
import { selectKbContext, selectKbContextFromIndex } from './kbIndex.js'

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
async function streamModel(
  ctx,
  { system, userText, modelRoute, temperature = 0.2, timeoutMs = DEFAULT_TIMEOUT_MS, fastMode = false, onDelta },
  signal,
) {
  const llm = resolveLlmRuntime(ctx)
  if (!llm) throw new Error('DSH LLM service is not available')
  const selection = resolveEffectiveModel(ctx, modelRoute)
  if (!selection) throw new Error('No default chat model is configured in DeepSeek Harness settings')

  const callConfig = {
    provider: selection.provider,
    model: selection.model,
    // 实时会议助手 fastMode 下不透传 reasoningEffort，避免长思考拖慢首字延迟
    ...(!fastMode && selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}),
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
        if (typeof onDelta === 'function') {
          try { onDelta(reply, chunk.text) } catch {}
        }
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
  'Answer strictly based on the provided transcript, manual notes, summary, and reference documents (if present), in the SAME language as the user question.',
  'Cite meeting timestamps like [MM:SS] when referencing what was said, and cite document names like 《文件名》· 位置 when referencing uploaded files.',
  'If the information was not mentioned in the meeting or reference files, say so clearly instead of guessing.',
  'Keep answers concise, direct, and easy to scan while in a meeting.',
].join('\n')

/**
 * Answer an in-meeting or post-meeting question grounded in the transcript and optional temp KB.
 */
function formatDomainTermsHint(domainTerms) {
  if (!Array.isArray(domainTerms) || domainTerms.length === 0) return ''
  let out = ''
  let count = 0
  for (const term of domainTerms) {
    const clean = String(term || '').trim()
    if (!clean) continue
    const next = out ? `${out}、${clean}` : clean
    if (next.length > 220 || count >= 30) break
    out = next
    count += 1
  }
  return out ? `已知专有名词：${out}（输入来自语音转写，请结合专词按同音理解原意）` : ''
}

export async function askAboutMeeting(ctx, meeting, question, options = {}, signal) {
  const actualSignal = options instanceof AbortSignal ? options : signal
  const modelRoute = options instanceof AbortSignal ? undefined : options?.modelRoute
  const kbData = options instanceof AbortSignal ? null : options?.kbData
  const remoteHits = options instanceof AbortSignal ? [] : (Array.isArray(options?.remoteHits) ? options.remoteHits : [])
  const domainTerms = options instanceof AbortSignal ? [] : (Array.isArray(options?.domainTerms) ? options.domainTerms : [])
  const cleanQ = String(question || '').trim()
  if (!cleanQ) throw new Error('Question cannot be empty')
  const context = buildMeetingContextText(meeting)
  const termsHint = formatDomainTermsHint(domainTerms)
  const kbSelection = kbData && Array.isArray(kbData.docs) && kbData.docs.length > 0
    ? selectKbContext(kbData.docs, cleanQ, { directLimitChars: 12_000, topK: 8, maxContextChars: 8_000 })
    : null
  const kbSections = []
  if (kbSelection && kbSelection.contextText) {
    kbSections.push(`[Local Reference Documents (${kbSelection.mode === 'full' ? 'Full Text' : 'Top Relevant Chunks'})]\n${kbSelection.contextText}`)
  }
  if (remoteHits.length > 0) {
    const remoteText = remoteHits.map((h, i) => `[K${i + 1}] [${h.sourceName || '远程知识库'}] 《${h.docName}》· ${h.label || '远程库命中'}\n${h.text}`).join('\n\n---\n\n')
    kbSections.push(`[Remote Knowledge Base Hits]\n${remoteText}`)
  }
  const kbBlock = kbSections.length > 0 ? `\n\n${kbSections.join('\n\n')}` : ''
  const recentQa = Array.isArray(meeting.qa) && meeting.qa.length > 0
    ? '\n[Previous Q&A]\n' + meeting.qa.slice(-4).map((q) => `Q: ${q.question}\nA: ${q.answer}`).join('\n\n')
    : ''
  const termsBlock = termsHint ? `\n\n${termsHint}` : ''
  const userText = `${context}${termsBlock}${kbBlock}${recentQa}\n\n[User Question]\n${cleanQ}`
  const { text, modelLabel } = await streamModel(
    ctx,
    { system: ASK_MEETING_SYSTEM, userText, modelRoute, temperature: 0.2, timeoutMs: 60_000 },
    actualSignal,
  )
  return { answer: text, modelLabel }
}

export const KB_NOT_FOUND_TEXT = '资料库没有该资料'
export const KB_WEB_NOT_FOUND_TEXT = '资料库没有该资料（联网搜索未找到可靠结果）'

const WEB_ASSIST_SYSTEM = [
  '你是会议助手。内部知识库未命中该问题，以下是来自公开互联网搜索的参考片段 [W1..Wn]（非内部文件口径）。',
  '严格按以下 3 行纯文本输出，不要 Markdown 代码块或多余解释：',
  '问题：<用1句简短清晰的话概括提问>',
  `答案：<1~3句可直接口述的简洁参考结论，把核心事实/数字放最前面；若搜索片段也无法可靠回答，只写：${KB_WEB_NOT_FOUND_TEXT}>`,
  '出处：<如 W1, W2；没有出处则写 无>',
  '铁律：严禁编造片段中不存在的事实、数据或链接编号。',
].join('\n')

const KB_ASSIST_AUTO_SYSTEM = [
  '你是会议助手，实时为开会者从参考资料片段 [R1..Rn] 中极速检索答案。',
  '注意：开会时领导发言常是陈述句、提醒或随口提及某个事项（不一定带问号）。宁可多查也不要漏查：请将发言中涉及的任何具体事项、数据、进度、设备、条款、预算或节点都当作隐含提问去参考资料片段中查证。',
  '仅对纯麦克风试音/客套寒暄/无业务内容的短应答（如“好的继续”“大家辛苦了”“能听见吗”），只输出：SKIP',
  '其余所有实质发言严格按以下 3 行纯文本输出，不要 Markdown 代码块或任何多余解释：',
  '问题：<提炼成1句清晰简短的核查问题>',
  `答案：<1~3句可直接口述的简洁结论，把核心数字/日期/条款放最前面；如果资料片段里没有答案，只写：${KB_NOT_FOUND_TEXT}>`,
  '出处：<如 R1, R2；没有出处则写 无>',
  '铁律：严禁编造资料片段里不存在的事实、数字或引用编号。',
].join('\n')

const KB_ASSIST_MANUAL_SYSTEM = [
  '你是会议助手，针对用户提问从参考资料片段 [R1..Rn] 中极速检索答案。可参考最近几句对话消解“这个/刚才那个”的指代。',
  '严格按以下 3 行纯文本输出，不要 Markdown 代码块或任何多余解释：',
  '问题：<用1句简短清晰的话概括提问>',
  `答案：<1~3句可直接口述的简洁结论，把核心数字/日期/条款放最前面；如果资料片段里没有答案，只写：${KB_NOT_FOUND_TEXT}>`,
  '出处：<如 R1, R2；没有出处则写 无>',
  '铁律：严禁编造资料片段里不存在的事实、数字或引用编号。',
].join('\n')

const NOT_FOUND_HINTS = [
  '资料库没有该资料',
  '没有该资料',
  '资料库没有相关',
  '资料库中没有',
  '资料中没有',
  '文档中没有',
  '资料库未包含',
  '资料库未提及',
  '没有相关数据',
  '参考资料中没有',
  '参考资料未提及',
  '资料中未找到',
  '未在资料中找到',
  '未找到相关内容',
  '无相关资料',
]

const NO_CITE_NOT_FOUND_RE = /^(?:资料库|参考资料|资料|文档|目前资料|当前资料|现有资料).{0,24}(?:没有|未找到|未提及|未包含|未给出|未提供|无相关)/

function parseFastKbReply(raw, fallbackQuestion) {
  const cleaned = String(raw || '').replace(/```[a-z]*\s*/gi, '').replace(/```/g, '').trim()
  if (!cleaned) return null

  if (/^SKIP\b/i.test(cleaned) && cleaned.length <= 12) {
    return { skip: true }
  }

  // 兼容部分模型偶尔仍输出 JSON 的情况
  if (cleaned.startsWith('{') && cleaned.endsWith('}')) {
    try {
      const obj = JSON.parse(cleaned)
      if (obj.shouldAnswer === false) return { skip: true }
      return {
        skip: false,
        question: String(obj.question || fallbackQuestion || '').trim(),
        answer: String(obj.answer || '').trim(),
        citationRefs: Array.isArray(obj.citationRefs) ? obj.citationRefs : [],
      }
    } catch {
      // 回落纯文本解析
    }
  }

  const qMatch = cleaned.match(/(?:^|\n)\s*问题\s*[:：]\s*(.+)/)
  const aMatch = cleaned.match(/(?:^|\n)\s*答案\s*[:：]\s*([\s\S]*?)(?=\n\s*出处\s*[:：]|$)/)
  const cMatch = cleaned.match(/(?:^|\n)\s*出处\s*[:：]\s*(.+)/)

  const question = (qMatch ? qMatch[1] : fallbackQuestion || '').trim().replace(/^["「『]|["」』]$/g, '')
  let answer = aMatch ? aMatch[1].trim() : ''
  if (!answer && !qMatch) {
    answer = cleaned.replace(/(?:^|\n)\s*出处\s*[:：].*$/s, '').trim()
  }
  const citeRaw = cMatch ? cMatch[1].trim() : ''
  const citationRefs = citeRaw && citeRaw !== '无' && !/^(?:none|n\/a)$/i.test(citeRaw)
    ? (citeRaw.match(/R\d+/gi) || [])
    : []

  return { skip: false, question, answer, citationRefs }
}

function parseStreamingKbDraft(accumulated, fallbackQuestion) {
  const cleaned = String(accumulated || '').replace(/```[a-z]*\s*/gi, '').trim()
  if (!cleaned || /^S(?:K(?:I(?:P)?)?)?$/i.test(cleaned)) {
    return null
  }
  const qMatch = cleaned.match(/(?:^|\n)\s*问题\s*[:：]\s*([^\n]+)/)
  const aMatch = cleaned.match(/(?:^|\n)\s*答案\s*[:：]\s*([\s\S]*?)(?=\n\s*出处\s*[:：]|$)/)
  if (!qMatch && !aMatch) return null
  return {
    question: qMatch ? qMatch[1].trim().slice(0, 160) : String(fallbackQuestion || '').trim().slice(0, 160),
    answer: aMatch ? aMatch[1].trim() : '',
  }
}

/**
 * 极速流式会议助手检索：
 * - 优先使用预构建内存索引 kbIndex（0 磁盘、检索 < 1ms）
 * - 紧凑上下文预算（直喂 3,500 字 / BM25 Top-4 共 3,200 字 / 最近 5 句 ≤ 600 字）
 * - 极简 3 行纯文本流式协议 + fastMode 跳过推理思考
 * - 无答案统一规范为 `资料库没有该资料`
 */
export async function answerFromMeetingKb(
  ctx,
  meeting,
  kbDataOrIndex,
  { triggerText, offsetMs = 0, speaker = '', mode = 'auto', modelRoute, onDelta, remoteHits = [], skipLocal = false, domainTerms = [] } = {},
  signal,
) {
  const startAt = Date.now()
  const cleanTrigger = String(triggerText || '').trim()
  if (!cleanTrigger) return { answered: false, skipped: true, latencyMs: 0 }

  const isIndex = Boolean(kbDataOrIndex && Array.isArray(kbDataOrIndex.docTfs))
  const hasLocalDocs = !skipLocal && (isIndex
    ? (kbDataOrIndex.chunks || []).length > 0
    : Array.isArray(kbDataOrIndex?.docs) && kbDataOrIndex.docs.length > 0)
  const validRemoteHits = Array.isArray(remoteHits) ? remoteHits.filter((h) => h && h.text) : []

  if (!hasLocalDocs && validRemoteHits.length === 0) {
    return {
      answered: true,
      skipped: false,
      status: 'not_found',
      question: cleanTrigger.slice(0, 160),
      triggerText: cleanTrigger,
      answer: KB_NOT_FOUND_TEXT,
      confidence: 'low',
      mode: mode === 'manual' ? 'manual' : 'auto',
      offsetMs,
      speaker,
      model: '',
      latencyMs: Date.now() - startAt,
      citations: [],
    }
  }

  // 紧凑上下文：仅取最近 5 句逐字稿（总长 ≤ 600 字）用于指代消解
  const segments = Array.isArray(meeting?.segments) ? meeting.segments : []
  const recentSegments = segments.slice(-5)
  let recentText = recentSegments
    .map((s) => `[${formatElapsed(s.startMs || 0)}]${s.speaker ? ` ${s.speaker}:` : ''} ${s.text}`)
    .join('\n')
  if (recentText.length > 600) recentText = recentText.slice(-600)

  const retrievalQuery = [cleanTrigger, recentSegments.slice(-2).map((s) => s.text).join(' ')].join(' ')
  const localSelection = hasLocalDocs
    ? (isIndex
        ? selectKbContextFromIndex(kbDataOrIndex, retrievalQuery, {
            directLimitChars: 3_500,
            topK: 4,
            maxContextChars: validRemoteHits.length > 0 ? 2_200 : 3_200,
          })
        : selectKbContext(kbDataOrIndex.docs, retrievalQuery, {
            directLimitChars: 3_500,
            topK: 4,
            maxContextChars: validRemoteHits.length > 0 ? 2_200 : 3_200,
          }))
    : { mode: 'empty', refs: [], contextText: '' }

  // 合并本地与远程知识库片段，统一编号为 R1..Rn，总预算 ≤ 3,800 字
  const mergedRefs = []
  const mergedBlocks = []
  let usedChars = 0
  const MAX_MERGED_CHARS = 3_800

  for (const r of localSelection.refs || []) {
    const refId = `R${mergedRefs.length + 1}`
    const body = String(r.excerpt || '').trim()
    const block = `[${refId}] 《${r.docName}》· ${r.label}\n${body}`
    if (mergedBlocks.length > 0 && usedChars + block.length > MAX_MERGED_CHARS) break
    mergedRefs.push({ ...r, refId, source: 'local' })
    mergedBlocks.push(block)
    usedChars += block.length
  }

  for (const h of validRemoteHits) {
    const refId = `R${mergedRefs.length + 1}`
    const body = String(h.text || '').trim().slice(0, 900)
    const srcName = String(h.sourceName || '远程知识库').trim()
    const block = `[${refId}] [${srcName}] 《${h.docName}》· ${h.label || '命中片段'}\n${body}`
    if (mergedBlocks.length > 0 && usedChars + block.length > MAX_MERGED_CHARS) break
    mergedRefs.push({
      refId,
      docId: h.docId,
      docName: h.docName,
      label: h.label || '远程库命中',
      chunkId: h.chunkId,
      score: h.score || 0,
      excerpt: body.slice(0, 600),
      source: 'remote_kb',
      sourceId: h.sourceId || '',
      sourceName: srcName,
      url: h.url || '',
    })
    mergedBlocks.push(block)
    usedChars += block.length
  }

  const selection = {
    mode: hasLocalDocs && validRemoteHits.length > 0 ? 'merged' : (validRemoteHits.length > 0 ? 'remote_kb' : localSelection.mode),
    refs: mergedRefs,
    contextText: mergedBlocks.join('\n\n---\n\n'),
  }

  // 如果本地与远程均无任何有效命中，秒回「资料库没有该资料」，不浪费一次模型调用！
  if (!selection.contextText) {
    return {
      answered: true,
      skipped: false,
      status: 'not_found',
      question: cleanTrigger.slice(0, 160),
      triggerText: cleanTrigger,
      answer: KB_NOT_FOUND_TEXT,
      confidence: 'low',
      mode: mode === 'manual' ? 'manual' : 'auto',
      offsetMs,
      speaker,
      model: 'fast-miss',
      latencyMs: Date.now() - startAt,
      citations: [],
    }
  }

  const effectiveTerms = Array.isArray(domainTerms) && domainTerms.length > 0
    ? domainTerms
    : (Array.isArray(kbDataOrIndex?.domainTerms) ? kbDataOrIndex.domainTerms : [])
  const termsHint = formatDomainTermsHint(effectiveTerms)
  const system = mode === 'manual' ? KB_ASSIST_MANUAL_SYSTEM : KB_ASSIST_AUTO_SYSTEM
  const userText = [
    termsHint,
    recentText ? `最近对话：\n${recentText}` : '',
    `当前提问：\n${cleanTrigger}`,
    `参考资料片段：\n${selection.contextText}`,
  ].filter(Boolean).join('\n\n')

  let lastEmitAt = 0
  const { text, modelLabel } = await streamModel(
    ctx,
    {
      system,
      userText,
      modelRoute,
      temperature: 0.05,
      timeoutMs: 30_000,
      fastMode: true,
      onDelta: typeof onDelta === 'function'
        ? (acc) => {
            const now = Date.now()
            if (now - lastEmitAt < 40) return
            const draft = parseStreamingKbDraft(acc, cleanTrigger)
            if (draft && (draft.answer || draft.question)) {
              lastEmitAt = now
              onDelta({ ...draft, latencyMs: now - startAt })
            }
          }
        : undefined,
    },
    signal,
  )

  const latencyMs = Date.now() - startAt
  const parsed = parseFastKbReply(text, cleanTrigger)
  if (!parsed) {
    return {
      answered: true,
      skipped: false,
      status: 'not_found',
      question: cleanTrigger.slice(0, 160),
      triggerText: cleanTrigger,
      answer: KB_NOT_FOUND_TEXT,
      confidence: 'low',
      mode: mode === 'manual' ? 'manual' : 'auto',
      offsetMs,
      speaker,
      model: modelLabel,
      latencyMs,
      citations: [],
    }
  }

  if (mode === 'auto' && parsed.skip) {
    return { answered: false, skipped: true, model: modelLabel, latencyMs }
  }

  const rawAnswer = String(parsed.answer || '').trim()
  const refMap = new Map(selection.refs.map((r) => [r.refId.toUpperCase(), r]))
  const citations = []
  const seenChunks = new Set()
  for (const ref of Array.isArray(parsed.citationRefs) ? parsed.citationRefs : []) {
    const key = String(ref || '').trim().toUpperCase().replace(/^\[|\]$/g, '')
    const hit = refMap.get(key)
    if (!hit || seenChunks.has(hit.chunkId)) continue
    seenChunks.add(hit.chunkId)
    citations.push({
      refId: hit.refId,
      docId: hit.docId,
      docName: hit.docName,
      label: hit.label,
      chunkId: hit.chunkId,
      excerpt: hit.excerpt,
      source: hit.source || 'local',
      ...(hit.sourceName ? { sourceName: hit.sourceName } : {}),
      ...(hit.url ? { url: hit.url } : {}),
    })
  }

  const isNotFound = !rawAnswer
    || NOT_FOUND_HINTS.some((hint) => rawAnswer.includes(hint))
    || (citations.length === 0 && (
      NO_CITE_NOT_FOUND_RE.test(rawAnswer)
      || /(?:未给出|未提供)/.test(rawAnswer)
      || (selection.mode === 'bm25' && rawAnswer.length < 40 && /没有|未找到|未提及/.test(rawAnswer))
    ))

  if (isNotFound) {
    return {
      answered: true,
      skipped: false,
      status: 'not_found',
      question: String(parsed.question || cleanTrigger).trim().slice(0, 160),
      triggerText: cleanTrigger,
      answer: KB_NOT_FOUND_TEXT,
      confidence: 'low',
      mode: mode === 'manual' ? 'manual' : 'auto',
      offsetMs,
      speaker,
      model: modelLabel,
      latencyMs,
      citations: [],
    }
  }

  return {
    answered: true,
    skipped: false,
    status: 'answered',
    question: String(parsed.question || cleanTrigger).trim().slice(0, 160),
    triggerText: cleanTrigger,
    answer: rawAnswer,
    confidence: citations.length > 0 ? 'high' : 'medium',
    mode: mode === 'manual' ? 'manual' : 'auto',
    offsetMs,
    speaker,
    model: modelLabel,
    latencyMs,
    citations,
  }
}

/**
 * 知识库未命中后的第二阶段联网参考速答（独立 status: 'web_answered'，严格映射真实 URL）。
 */
export async function answerFromWebResults(
  ctx,
  meeting,
  webHits,
  { triggerText, question = '', offsetMs = 0, speaker = '', mode = 'auto', modelRoute, onDelta, domainTerms = [] } = {},
  signal,
) {
  const startAt = Date.now()
  const cleanQ = String(question || triggerText || '').trim().slice(0, 160)
  const validHits = (Array.isArray(webHits) ? webHits : []).filter((h) => h && (h.snippet || h.title))
  if (validHits.length === 0) {
    return {
      status: 'not_found',
      question: cleanQ,
      answer: KB_WEB_NOT_FOUND_TEXT,
      confidence: 'low',
      model: 'web-empty',
      latencyMs: Date.now() - startAt,
      citations: [],
    }
  }

  const refs = validHits.slice(0, 6).map((h, i) => {
    const safeUrl = typeof h.url === 'string' && /^https?:\/\//i.test(h.url.trim()) ? h.url.trim() : ''
    return {
      refId: `W${i + 1}`,
      docId: `web_${i + 1}`,
      docName: String(h.title || h.domain || `联网结果 ${i + 1}`).trim(),
      label: String(h.domain || h.engine || '联网').trim(),
      ...(safeUrl ? { url: safeUrl } : {}),
      chunkId: `web_${i + 1}_${encodeURIComponent((safeUrl || h.title || String(i)).slice(0, 48))}`,
      excerpt: String(h.snippet || '').trim().slice(0, 600),
      source: 'web',
      sourceName: '联网搜索',
    }
  })

  const webContext = refs
    .map((r) => `[${r.refId}] 《${r.docName}》 (${r.label})\n${r.excerpt}`)
    .join('\n\n---\n\n')
  const termsHint = formatDomainTermsHint(domainTerms)
  const userText = [
    termsHint,
    `当前提问：\n${cleanQ}`,
    `互联网搜索参考片段：\n${webContext}`,
  ].filter(Boolean).join('\n\n')

  let lastEmitAt = 0
  const { text, modelLabel } = await streamModel(
    ctx,
    {
      system: WEB_ASSIST_SYSTEM,
      userText,
      modelRoute,
      temperature: 0.1,
      timeoutMs: 30_000,
      fastMode: true,
      onDelta: typeof onDelta === 'function'
        ? (acc) => {
            const now = Date.now()
            if (now - lastEmitAt < 40) return
            const draft = parseStreamingKbDraft(acc, cleanQ)
            if (draft && (draft.answer || draft.question)) {
              lastEmitAt = now
              onDelta({ ...draft, latencyMs: now - startAt })
            }
          }
        : undefined,
    },
    signal,
  )

  const latencyMs = Date.now() - startAt
  const cleaned = String(text || '').replace(/```[a-z]*\s*/gi, '').replace(/```/g, '').trim()
  const qMatch = cleaned.match(/(?:^|\n)\s*问题\s*[:：]\s*(.+)/)
  const aMatch = cleaned.match(/(?:^|\n)\s*答案\s*[:：]\s*([\s\S]*?)(?=\n\s*出处\s*[:：]|$)/)
  const cMatch = cleaned.match(/(?:^|\n)\s*出处\s*[:：]\s*(.+)/)
  const finalQ = (qMatch ? qMatch[1] : cleanQ).trim().slice(0, 160)
  const finalA = (aMatch ? aMatch[1] : cleaned.replace(/(?:^|\n)\s*出处\s*[:：].*$/s, '')).trim()
  const citeRaw = cMatch ? cMatch[1].trim() : ''
  const citeTokens = citeRaw && citeRaw !== '无' ? (citeRaw.match(/W\d+/gi) || []) : []
  const refMap = new Map(refs.map((r) => [r.refId.toUpperCase(), r]))
  const citations = []
  const seen = new Set()
  for (const tok of citeTokens) {
    const hit = refMap.get(tok.toUpperCase())
    const dedupeKey = hit ? (hit.url || hit.chunkId) : ''
    if (!hit || seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    citations.push(hit)
  }

  const isMissing = !finalA
    || finalA.includes('联网搜索未找到可靠结果')
    || (NOT_FOUND_HINTS.some((hint) => finalA.includes(hint)) && citations.length === 0)
  if (isMissing) {
    return {
      status: 'not_found',
      question: finalQ,
      answer: KB_WEB_NOT_FOUND_TEXT,
      confidence: 'low',
      model: modelLabel,
      latencyMs,
      citations: [],
    }
  }

  // 若模型给出了有效回答但漏写 W 编号，默认附上前 2 条真实搜索结果避免无出处
  const finalCitations = citations.length > 0 ? citations : refs.slice(0, 2)
  return {
    status: 'web_answered',
    question: finalQ,
    answer: finalA,
    confidence: citations.length > 0 ? 'medium' : 'low',
    mode: mode === 'manual' ? 'manual' : 'auto',
    offsetMs,
    speaker,
    model: modelLabel,
    latencyMs,
    citations: finalCitations,
  }
}

const LLM_FALLBACK_SYSTEM = [
  '你是会议助手。内部知识库未命中该问题，请你基于自身通用知识直接为开会者提供准确、简洁的参考回答（非公司内部文件口径）。',
  '严格按以下 2 行纯文本输出，不要 Markdown 代码块或任何多余说明：',
  '问题：<用1句简短清晰的话概括提问>',
  '答案：<1~4句可直接口述的简洁参考结论，把核心事实/数字/概念放最前面；绝不伪造URL链接或冒充内部文件；若该问题强依赖当日实时动态（如今天最新股价/现货价/实时天气/刚发布公告），请在答案末尾补一句：（提示：当前未联网获取实时数据，以上为模型通用参考）>',
].join('\n')

/**
 * 知识库未命中后的大模型通用知识极速兜底（独立 status: 'llm_answered'，不伪造引用链接）。
 */
export async function answerFromLlmKnowledge(
  ctx,
  meeting,
  { triggerText, question = '', offsetMs = 0, speaker = '', mode = 'auto', modelRoute, onDelta, domainTerms = [] } = {},
  signal,
) {
  const startAt = Date.now()
  const cleanQ = String(question || triggerText || '').trim().slice(0, 160)
  const segments = Array.isArray(meeting?.segments) ? meeting.segments : []
  const recentText = segments
    .slice(-3)
    .map((s) => `[${formatElapsed(s.startMs || 0)}]${s.speaker ? ` ${s.speaker}:` : ''} ${s.text}`)
    .join('\n')
    .slice(-400)
  const termsHint = formatDomainTermsHint(domainTerms)
  const userText = [
    termsHint,
    recentText ? `最近对话：\n${recentText}` : '',
    `当前提问：\n${cleanQ}`,
  ].filter(Boolean).join('\n\n')

  let lastEmitAt = 0
  const { text, modelLabel } = await streamModel(
    ctx,
    {
      system: LLM_FALLBACK_SYSTEM,
      userText,
      modelRoute,
      temperature: 0.2,
      timeoutMs: 30_000,
      fastMode: true,
      onDelta: typeof onDelta === 'function'
        ? (acc) => {
            const now = Date.now()
            if (now - lastEmitAt < 40) return
            const draft = parseStreamingKbDraft(acc, cleanQ)
            if (draft && (draft.answer || draft.question)) {
              lastEmitAt = now
              onDelta({ ...draft, latencyMs: now - startAt })
            }
          }
        : undefined,
    },
    signal,
  )

  const latencyMs = Date.now() - startAt
  const cleaned = String(text || '').replace(/```[a-z]*\s*/gi, '').replace(/```/g, '').trim()
  const qMatch = cleaned.match(/(?:^|\n)\s*问题\s*[:：]\s*(.+)/)
  const aMatch = cleaned.match(/(?:^|\n)\s*答案\s*[:：]\s*([\s\S]*?)$/)
  const finalQ = (qMatch ? qMatch[1] : cleanQ).trim().slice(0, 160)
  const finalA = (aMatch ? aMatch[1] : cleaned).trim()

  if (!finalA) {
    return {
      status: 'not_found',
      question: finalQ,
      answer: KB_WEB_NOT_FOUND_TEXT,
      confidence: 'low',
      mode: mode === 'manual' ? 'manual' : 'auto',
      offsetMs,
      speaker,
      model: modelLabel,
      latencyMs,
      citations: [],
    }
  }

  return {
    status: 'llm_answered',
    question: finalQ,
    answer: finalA,
    confidence: 'medium',
    mode: mode === 'manual' ? 'manual' : 'auto',
    offsetMs,
    speaker,
    model: modelLabel,
    latencyMs,
    citations: [],
  }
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
