/**
 * 通用远程服务器知识库 API 客户端（零依赖，仅使用 Node 原生 fetch）。
 *
 * 开箱兼容：
 * - 标准只读知识库接口（如 `https://host:port/ro-api`，自动拼接 `/v1/kb/search` 与 `/v1/kb/stats`）
 * - 直接填写完整检索端点（以 `/search`、`/query` 或 `/retrieve` 结尾）
 * 严格过滤 `知识_*.md` 等 AI 派生文件，并保证 API Key 绝不写入日志或错误回显。
 */

const REMOTE_KB_TIMEOUT_MS = 6_000
const REMOTE_KB_TEST_TIMEOUT_MS = 8_000

function isExcludedGeneratedName(name) {
  return /^知识_.*\.md$/i.test(String(name || '').trim())
}

/**
 * 解析并校验远程知识库 URL，推导检索地址与可选的统计探活地址。
 * @param {string} rawUrl
 * @returns {{ baseUrl: string, searchUrl: string, statsUrl: string }}
 */
export function resolveRemoteKbUrls(rawUrl) {
  const clean = String(rawUrl || '').trim().replace(/\/+$/, '')
  if (!clean) throw new Error('远程知识库 API 地址不能为空')
  let parsed
  try {
    parsed = new URL(clean)
  } catch {
    throw new Error('远程知识库 API 地址格式无效')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('远程知识库 API 地址仅支持 http:// 或 https://')
  }

  const normalized = clean
  if (/\/(?:search|query|retrieve)$/i.test(normalized)) {
    const statsUrl = /\/v1\/kb\/search$/i.test(normalized)
      ? normalized.replace(/\/v1\/kb\/search$/i, '/v1/kb/stats')
      : ''
    const baseUrl = /\/v1\/kb\/search$/i.test(normalized)
      ? normalized.replace(/\/v1\/kb\/search$/i, '')
      : normalized.replace(/\/(?:search|query|retrieve)$/i, '')
    return { baseUrl, searchUrl: normalized, statsUrl }
  }

  return {
    baseUrl: normalized,
    searchUrl: `${normalized}/v1/kb/search`,
    statsUrl: `${normalized}/v1/kb/stats`,
  }
}

function buildRemoteKbHeaders(settings, withJsonBody = false) {
  const headers = {
    accept: 'application/json',
    ...(withJsonBody ? { 'content-type': 'application/json' } : {}),
  }
  const apiKey = String(settings?.remoteKbApiKey || '').trim()
  if (apiKey) {
    const headerName = String(settings?.remoteKbAuthHeader || 'Authorization').trim() || 'Authorization'
    if (headerName.toLowerCase() === 'authorization') {
      headers.Authorization = /^(?:Bearer|Basic)\s+/i.test(apiKey) ? apiKey : `Bearer ${apiKey}`
      headers['X-API-Key'] = apiKey
    } else {
      headers[headerName] = apiKey
    }
  }
  return headers
}

function normalizeRemoteHit(raw, idx) {
  if (!raw || typeof raw !== 'object') return null
  const docName = String(
    raw.file_name || raw.filename || raw.title || raw.doc_name || raw.document_name || raw.source || raw.name || `远程资料${idx + 1}`,
  ).trim()
  if (isExcludedGeneratedName(docName) || isExcludedGeneratedName(raw.title)) {
    return null
  }
  const text = String(
    raw.content || raw.text || raw.snippet || raw.chunk_text || raw.passage || raw.body || raw.document || '',
  ).trim()
  if (!text) return null

  const docId = String(raw.knowledge_id || raw.doc_id || raw.document_id || raw.id || `rkb_${idx + 1}`).trim()
  const chunkIndex = raw.chunk_index ?? raw.page ?? raw.page_number ?? raw.index
  const label = raw.label
    ? String(raw.label).trim()
    : Number.isFinite(Number(chunkIndex))
      ? (raw.page !== undefined || raw.page_number !== undefined ? `第${Number(chunkIndex)}页` : `片段${Number(chunkIndex) + 1}`)
      : (raw.section || raw.heading ? String(raw.section || raw.heading).trim() : '远程库命中')
  const score = Number.isFinite(Number(raw.score ?? raw.similarity ?? raw.relevance))
    ? Number(raw.score ?? raw.similarity ?? raw.relevance)
    : 0
  const chunkId = String(raw.chunk_id || raw.id || `${docId}_r${idx + 1}`).trim()

  return {
    docId,
    docName,
    label,
    chunkId,
    score: Number(score.toFixed(4)),
    text,
    excerpt: text.slice(0, 600),
    source: 'remote_kb',
  }
}

function extractHitArray(payload) {
  if (!payload || typeof payload !== 'object') return []
  const candidates = [
    payload.hits,
    payload.results,
    payload.items,
    payload.chunks,
    payload.records,
    payload.data?.hits,
    payload.data?.results,
    payload.data?.items,
    payload.data?.chunks,
    payload.data?.records,
  ]
  for (const list of candidates) {
    if (Array.isArray(list)) return list
  }
  return []
}

/**
 * 调用远程服务器知识库执行实时检索（默认超时 6s，避免拖慢会议）。
 */
export async function searchRemoteKb(settings = {}, queryText, { topK, mode, timeoutMs = REMOTE_KB_TIMEOUT_MS } = {}, signal) {
  const cleanQuery = String(queryText || '').trim().slice(0, 500)
  if (!cleanQuery) return []
  const { searchUrl } = resolveRemoteKbUrls(settings?.remoteKbUrl)
  const resolvedTopK = Math.min(15, Math.max(1, Number(topK ?? settings?.remoteKbTopK) || 5))
  const rawMode = String(mode ?? settings?.remoteKbMode ?? 'hybrid').toLowerCase()
  const resolvedMode = ['hybrid', 'vector', 'keyword'].includes(rawMode) ? rawMode : 'hybrid'

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    const res = await fetch(searchUrl, {
      method: 'POST',
      headers: buildRemoteKbHeaders(settings, true),
      body: JSON.stringify({
        query: cleanQuery,
        mode: resolvedMode,
        top_k: resolvedTopK,
      }),
      signal: controller.signal,
    })
    const rawText = await res.text()
    let data = null
    try { data = rawText ? JSON.parse(rawText) : null } catch {}

    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new Error('远程知识库认证失败（HTTP ' + res.status + '），请检查 API Key 或认证请求头')
      }
      if (res.status === 429) {
        throw new Error('远程知识库请求触发限流（HTTP 429）')
      }
      const detail = data?.detail || data?.error || rawText.slice(0, 140)
      throw new Error(`远程知识库返回 HTTP ${res.status}${detail ? `：${detail}` : ''}`)
    }

    const list = extractHitArray(data)
    const normalized = []
    for (let i = 0; i < list.length; i++) {
      const hit = normalizeRemoteHit(list[i], i)
      if (hit) normalized.push(hit)
      if (normalized.length >= resolvedTopK) break
    }
    return normalized
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error(`远程知识库检索超时（>${timeoutMs}ms）`)
    }
    throw err
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

/**
 * 测试远程知识库 API 连通性（优先 GET stats，不可用则轻量 POST search 探活；绝不回显 API Key）。
 */
export async function testRemoteKb(settings = {}, signal) {
  const start = Date.now()
  let urls
  try {
    urls = resolveRemoteKbUrls(settings?.remoteKbUrl)
  } catch (err) {
    return { ok: false, status: 0, latencyMs: 0, message: err instanceof Error ? err.message : String(err) }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REMOTE_KB_TEST_TIMEOUT_MS)
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    if (urls.statsUrl) {
      const res = await fetch(urls.statsUrl, {
        method: 'GET',
        headers: buildRemoteKbHeaders(settings, false),
        signal: controller.signal,
      })
      const latencyMs = Date.now() - start
      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          status: res.status,
          latencyMs,
          message: `认证失败（HTTP ${res.status}），请检查 API Key 或认证头`,
        }
      }
      if (res.ok) {
        const raw = await res.text()
        let data = null
        try { data = raw ? JSON.parse(raw) : null } catch {}
        const docCount = data?.document_count ?? data?.documents ?? data?.doc_count ?? data?.total_documents ?? data?.total ?? data?.data?.document_count
        const chunkCount = data?.chunk_count ?? data?.chunks ?? data?.total_chunks ?? data?.data?.chunk_count
        const parts = [`连接成功（HTTP ${res.status}，${latencyMs}ms）`]
        if (Number.isFinite(Number(docCount))) parts.push(`文档 ${Number(docCount)} 份`)
        if (Number.isFinite(Number(chunkCount))) parts.push(`分块 ${Number(chunkCount)} 条`)
        return {
          ok: true,
          status: res.status,
          latencyMs,
          searchUrl: urls.searchUrl,
          message: parts.join(' · '),
        }
      }
      // 404/405 说明该服务没有 stats 端点，继续用 POST search 探测
      if (res.status !== 404 && res.status !== 405 && res.status !== 501) {
        return {
          ok: false,
          status: res.status,
          latencyMs,
          message: `远程知识库返回异常 HTTP ${res.status}`,
        }
      }
    }

    const probeStart = Date.now()
    const probeRes = await fetch(urls.searchUrl, {
      method: 'POST',
      headers: buildRemoteKbHeaders(settings, true),
      body: JSON.stringify({
        query: '测试',
        mode: ['hybrid', 'vector', 'keyword'].includes(settings?.remoteKbMode) ? settings.remoteKbMode : 'hybrid',
        top_k: 1,
      }),
      signal: controller.signal,
    })
    const latencyMs = Date.now() - probeStart
    if (probeRes.status === 401 || probeRes.status === 403) {
      return {
        ok: false,
        status: probeRes.status,
        latencyMs,
        message: `认证失败（HTTP ${probeRes.status}），请检查 API Key 或认证头`,
      }
    }
    if (!probeRes.ok) {
      return {
        ok: false,
        status: probeRes.status,
        latencyMs,
        message: `检索接口返回 HTTP ${probeRes.status}`,
      }
    }
    return {
      ok: true,
      status: probeRes.status,
      latencyMs,
      searchUrl: urls.searchUrl,
      message: `检索接口连接成功（HTTP ${probeRes.status}，${latencyMs}ms）`,
    }
  } catch (err) {
    const latencyMs = Date.now() - start
    const msg = err?.name === 'AbortError'
      ? `连接超时（>${REMOTE_KB_TEST_TIMEOUT_MS}ms）`
      : (err instanceof Error ? err.message : String(err))
    return { ok: false, status: 0, latencyMs, message: `无法连接远程知识库：${msg}` }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

/**
 * 并行检索多个远程服务器知识库（Promise.allSettled），总耗时取最慢单路而非相加。
 * 单路超时或报错不影响其余库返回；结果按轮询交错合并，确保各库 Top 命中均有展示机会。
 */
export async function searchMultipleRemoteKbs(sources, queryText, opts = {}, signal) {
  const activeSources = Array.isArray(sources)
    ? sources.filter((s) => s && s.enabled !== false && String(s.url || '').trim())
    : []
  if (activeSources.length === 0) {
    return { hits: [], errors: [], activeCount: 0 }
  }

  const settled = await Promise.allSettled(
    activeSources.map(async (src, idx) => {
      const sourceId = String(src.id || `rkb_${idx + 1}`).trim()
      const sourceName = String(src.name || `远程库 ${idx + 1}`).trim()
      const singleSettings = {
        remoteKbUrl: src.url,
        remoteKbApiKey: src.apiKey || '',
        remoteKbAuthHeader: src.authHeader || 'Authorization',
        remoteKbMode: src.mode || opts.mode || 'hybrid',
        remoteKbTopK: src.topK || opts.topK || 5,
      }
      const list = await searchRemoteKb(
        singleSettings,
        queryText,
        {
          topK: singleSettings.remoteKbTopK,
          mode: singleSettings.remoteKbMode,
          timeoutMs: opts.timeoutMs ?? REMOTE_KB_TIMEOUT_MS,
        },
        signal,
      )
      return {
        sourceId,
        sourceName,
        hits: list.map((h) => ({ ...h, sourceId, sourceName })),
      }
    }),
  )

  const buckets = []
  const errors = []
  for (let i = 0; i < settled.length; i++) {
    const res = settled[i]
    const src = activeSources[i]
    const sourceId = String(src.id || `rkb_${i + 1}`).trim()
    const sourceName = String(src.name || `远程库 ${i + 1}`).trim()
    if (res.status === 'fulfilled') {
      if (res.value.hits.length > 0) buckets.push(res.value.hits)
    } else {
      errors.push({
        sourceId,
        sourceName,
        error: res.reason instanceof Error ? res.reason.message : String(res.reason),
      })
    }
  }

  // 轮询交错合并（Round-Robin Interleave），避免单个返回条数多的库挤占其他库的高分结果
  const maxTotal = Math.min(
    15,
    Math.max(Number(opts.maxTotal) || 0, Math.max(6, activeSources.length * 3)),
  )
  const merged = []
  let round = 0
  let added = true
  while (added && merged.length < maxTotal) {
    added = false
    for (const bucket of buckets) {
      if (round < bucket.length) {
        merged.push(bucket[round])
        added = true
        if (merged.length >= maxTotal) break
      }
    }
    round += 1
  }

  return { hits: merged, errors, activeCount: activeSources.length }
}
