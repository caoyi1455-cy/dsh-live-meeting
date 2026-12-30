/**
 * 零依赖多引擎联网搜索模块（仅使用 Node 原生 fetch 与合法官方/开放 JSON 接口）。
 *
 * 支持通道：
 * - auto（智能自动）：优先使用已配置的官方搜索 API → 复用 DSH 内置搜索工具 → 回退免 Key 开放接口（维基百科 Open API + DuckDuckGo Instant Answer）
 * - bocha（博查 AI 搜索）
 * - tavily（Tavily Search API）
 * - serper（Serper Google Search API）
 * - searxng（自建 SearXNG JSON API）
 * - custom（自定义 HTTP POST { query, top_k } 接口）
 * - builtin_open（内置开放百科与即时问答 JSON API，免 Key）
 *
 * 严格约束：
 * - 绝不抓取反爬/验证码受限页面，绝不绕过访问控制
 * - 绝不在日志、报错或测试回显中泄露 API Key
 */

const WEB_SEARCH_TIMEOUT_MS = 4_500
const DSH_TOOL_TIMEOUT_MS = 8_000
const WEB_SEARCH_TEST_TIMEOUT_MS = 8_000

const DEFAULT_ENDPOINTS = {
  bocha: 'https://api.bochaai.com/v1/web-search',
  tavily: 'https://api.tavily.com/search',
  serper: 'https://google.serper.dev/search',
}

function redactSecret(text, secret) {
  const raw = String(text || '')
  const key = String(secret || '').trim()
  if (!key || key.length < 4) return raw
  return raw.split(key).join('***')
}

function stripHtml(input) {
  return String(input || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()
}

function extractDomain(rawUrl) {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '')
  } catch {
    return ''
  }
}

/**
 * 清洗口语化提问，提高外部搜索引擎命中率。
 */
export function cleanSearchQuery(rawQuery) {
  const original = String(rawQuery || '').trim().slice(0, 260)
  if (!original) return ''
  let q = original
    .replace(/[（(][^）)]*语音转写[^）)]*[）)]/g, '')
    .replace(/^(?:请问一下|请问|帮我查一下|帮忙查一下|查一下|搜一下|搜索一下|我想问一下|我想问|能不能问一下|能问下)\s*/i, '')
    .replace(/[？?！!。；;]+$/g, '')
    .replace(/\s*(?:分别是多少|到底是多少|是多少钱|是多少|是什么时候|什么时候|到底是什么|是什么|有哪些|怎么算|怎么样|有多大|在哪儿|在哪里|哪一天|哪天|吗|呢|呀|吧|啊)+$/g, '')
    .trim()
  if (q.length < 2) q = original.replace(/[？?！!。]+$/g, '').trim()
  return q || original
}

function isSafeHttpUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim())
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

function normalizeWebHit(raw, engine, idx) {
  if (!raw || typeof raw !== 'object') return null
  const url = String(raw.url || raw.link || raw.href || raw.FirstURL || '').trim()
  if (!isSafeHttpUrl(url)) return null
  const title = stripHtml(raw.title || raw.name || raw.heading || raw.Text || '').slice(0, 140)
  const snippet = stripHtml(
    raw.snippet || raw.summary || raw.content || raw.description || raw.body || raw.Text || '',
  ).slice(0, 600)
  if (!title && !snippet) return null
  return {
    title: title || extractDomain(url) || `网页结果 ${idx + 1}`,
    url,
    domain: extractDomain(url),
    snippet: snippet || title,
    engine,
  }
}

function dedupeHits(hits, topK) {
  const out = []
  const seen = new Set()
  for (const h of hits) {
    if (!h || !h.url) continue
    const key = h.url.replace(/#.*$/, '')
    if (seen.has(key)) continue
    seen.add(key)
    out.push(h)
    if (out.length >= topK) break
  }
  return out
}

async function fetchWithTimeout(url, options, timeoutMs, signal) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    return await fetch(url, { ...options, signal: controller.signal })
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

function resolveAutoApiProvider(settings) {
  const url = String(settings?.webSearchUrl || '').trim().toLowerCase()
  const hasKey = Boolean(String(settings?.webSearchApiKey || '').trim())
  if (url.includes('bocha')) return 'bocha'
  if (url.includes('tavily')) return 'tavily'
  if (url.includes('serper')) return 'serper'
  if (url.includes('searx')) return 'searxng'
  if (url) return 'custom'
  if (hasKey) return 'bocha'
  return ''
}

function formatBearer(apiKey) {
  const clean = String(apiKey || '').trim()
  if (!clean) return ''
  return /^(?:Bearer|Basic)\s+/i.test(clean) ? clean : `Bearer ${clean}`
}

async function searchBocha(settings, query, topK, timeoutMs, signal) {
  const url = String(settings?.webSearchUrl || '').trim() || DEFAULT_ENDPOINTS.bocha
  const apiKey = String(settings?.webSearchApiKey || '').trim()
  if (!apiKey) throw new Error('博查搜索需要填写 API Key')
  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      Authorization: formatBearer(apiKey),
    },
    body: JSON.stringify({ query, summary: true, count: topK }),
  }, timeoutMs, signal)
  const raw = await res.text()
  if (!res.ok) {
    throw new Error(`博查搜索 HTTP ${res.status}：${redactSecret(raw.slice(0, 120), apiKey)}`)
  }
  const data = raw ? JSON.parse(raw) : {}
  const list = data?.data?.webPages?.value || data?.webPages?.value || data?.results || []
  return dedupeHits(
    list.map((item, i) => normalizeWebHit({
      title: item.name || item.title,
      url: item.url || item.displayUrl,
      snippet: item.summary || item.snippet,
    }, 'bocha', i)).filter(Boolean),
    topK,
  )
}

async function searchTavily(settings, query, topK, timeoutMs, signal) {
  const url = String(settings?.webSearchUrl || '').trim() || DEFAULT_ENDPOINTS.tavily
  const apiKey = String(settings?.webSearchApiKey || '').trim()
  if (!apiKey) throw new Error('Tavily 搜索需要填写 API Key')
  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      max_results: topK,
      search_depth: 'basic',
    }),
  }, timeoutMs, signal)
  const raw = await res.text()
  if (!res.ok) {
    throw new Error(`Tavily 搜索 HTTP ${res.status}：${redactSecret(raw.slice(0, 120), apiKey)}`)
  }
  const data = raw ? JSON.parse(raw) : {}
  const list = Array.isArray(data?.results) ? data.results : []
  return dedupeHits(list.map((item, i) => normalizeWebHit(item, 'tavily', i)).filter(Boolean), topK)
}

async function searchSerper(settings, query, topK, timeoutMs, signal) {
  const url = String(settings?.webSearchUrl || '').trim() || DEFAULT_ENDPOINTS.serper
  const apiKey = String(settings?.webSearchApiKey || '').trim()
  if (!apiKey) throw new Error('Serper 搜索需要填写 API Key')
  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'X-API-KEY': apiKey,
    },
    body: JSON.stringify({ q: query, num: topK, gl: 'cn', hl: 'zh-cn' }),
  }, timeoutMs, signal)
  const raw = await res.text()
  if (!res.ok) {
    throw new Error(`Serper 搜索 HTTP ${res.status}：${redactSecret(raw.slice(0, 120), apiKey)}`)
  }
  const data = raw ? JSON.parse(raw) : {}
  const collected = []
  if (data?.answerBox && typeof data.answerBox === 'object') {
    const ab = data.answerBox
    const abUrl = ab.link || ab.url || ''
    const abSnippet = ab.answer || ab.snippet || ''
    if (abUrl && abSnippet) {
      collected.push(normalizeWebHit({ title: ab.title || query, url: abUrl, snippet: abSnippet }, 'serper', 0))
    }
  }
  const organic = Array.isArray(data?.organic) ? data.organic : []
  organic.forEach((item, i) => {
    collected.push(normalizeWebHit({
      title: item.title,
      url: item.link || item.url,
      snippet: item.snippet,
    }, 'serper', i + 1))
  })
  return dedupeHits(collected.filter(Boolean), topK)
}

async function searchSearxng(settings, query, topK, timeoutMs, signal) {
  const base = String(settings?.webSearchUrl || '').trim().replace(/\/+$/, '')
  if (!base) throw new Error('SearXNG 需要填写实例 URL')
  if (!isSafeHttpUrl(base)) throw new Error('SearXNG URL 格式无效，仅支持 http:// 或 https://')
  const endpoint = /\/search$/i.test(base) ? base : `${base}/search`
  const target = `${endpoint}?q=${encodeURIComponent(query)}&format=json&language=zh-CN`
  const apiKey = String(settings?.webSearchApiKey || '').trim()
  const headers = { accept: 'application/json' }
  if (apiKey) headers.Authorization = formatBearer(apiKey)

  const res = await fetchWithTimeout(target, { method: 'GET', headers }, timeoutMs, signal)
  const raw = await res.text()
  if (!res.ok) {
    throw new Error(`SearXNG 返回 HTTP ${res.status}：${redactSecret(raw.slice(0, 120), apiKey)}`)
  }
  const data = raw ? JSON.parse(raw) : {}
  const list = Array.isArray(data?.results) ? data.results : []
  return dedupeHits(
    list.map((item, i) => normalizeWebHit({
      title: item.title,
      url: item.url,
      snippet: item.content || item.snippet,
    }, 'searxng', i)).filter(Boolean),
    topK,
  )
}

async function searchCustom(settings, query, topK, timeoutMs, signal) {
  const url = String(settings?.webSearchUrl || '').trim()
  if (!url) throw new Error('自定义联网搜索需要填写接口 URL')
  if (!isSafeHttpUrl(url)) throw new Error('自定义搜索 URL 格式无效，仅支持 http:// 或 https://')
  const apiKey = String(settings?.webSearchApiKey || '').trim()
  const headers = {
    accept: 'application/json',
    'content-type': 'application/json',
  }
  if (apiKey) {
    headers.Authorization = formatBearer(apiKey)
    headers['X-API-Key'] = apiKey
  }
  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query, top_k: topK }),
  }, timeoutMs, signal)
  const raw = await res.text()
  if (!res.ok) {
    throw new Error(`自定义搜索 HTTP ${res.status}：${redactSecret(raw.slice(0, 120), apiKey)}`)
  }
  const data = raw ? JSON.parse(raw) : {}
  const list = data?.results
    || data?.items
    || data?.hits
    || data?.data?.results
    || data?.data?.hits
    || data?.data?.items
    || data?.data?.webPages?.value
    || data?.webPages?.value
    || []
  if (!Array.isArray(list)) return []
  return dedupeHits(
    list.map((item, i) => normalizeWebHit({
      title: item.title || item.name || item.file_name,
      url: item.url || item.link || item.displayUrl,
      snippet: item.snippet || item.summary || item.content || item.text || item.description,
    }, 'custom', i)).filter(Boolean),
    topK,
  )
}

function parseDshToolResult(output, topK) {
  if (!output) return []
  let obj = output
  if (typeof output === 'string') {
    const trimmed = output.trim()
    if (!trimmed) return []
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try { obj = JSON.parse(trimmed) } catch { obj = trimmed }
    }
  }
  if (Array.isArray(obj)) {
    const direct = dedupeHits(obj.map((item, i) => normalizeWebHit(item, 'dsh_tool', i)).filter(Boolean), topK)
    if (direct.length > 0) return direct
    // 兼容 render() 返回的 [{ type: 'text', text: '...' }]
    const joinedText = obj.map((item) => (typeof item?.text === 'string' ? item.text : '')).filter(Boolean).join('\n')
    if (joinedText) return parseDshToolResult(joinedText, topK)
    return []
  }
  if (obj && typeof obj === 'object') {
    const list = obj.results
      || obj.items
      || obj.hits
      || obj.sources
      || obj.links
      || obj.entries
      || obj.web
      || obj.organic
      || obj.data?.results
      || obj.data?.sources
      || obj.data?.links
      || obj.data?.webPages?.value
    if (Array.isArray(list)) {
      const parsedList = dedupeHits(list.map((item, i) => normalizeWebHit(item, 'dsh_tool', i)).filter(Boolean), topK)
      if (parsedList.length > 0) return parsedList
    }
    const textCandidate = typeof obj.content === 'string'
      ? obj.content
      : (Array.isArray(obj.content)
          ? obj.content.map((c) => c?.text || '').join('\n')
          : (typeof obj.text === 'string' ? obj.text : (typeof obj.summary === 'string' ? obj.summary : '')))
    if (textCandidate) return parseDshToolResult(textCandidate, topK)
  }
  if (typeof obj === 'string') {
    const trimmed = obj.trim()
    if (!trimmed) return []
    const hits = []
    const seenUrls = new Set()

    // 1) 优先解析 Markdown 链接 [标题](https://...) 并提取周边摘要
    const mdLinkRe = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g
    const lines = trimmed.split(/\n+/).map((l) => l.trim()).filter(Boolean)
    for (let i = 0; i < lines.length; i++) {
      mdLinkRe.lastIndex = 0
      const m = mdLinkRe.exec(lines[i])
      if (!m) continue
      const title = stripHtml(m[1]).slice(0, 140)
      const url = m[2].replace(/[.,;，。；]+$/, '')
      if (!isSafeHttpUrl(url) || seenUrls.has(url)) continue
      seenUrls.add(url)
      const sameLineRest = lines[i].replace(m[0], '').replace(/^[-*\d.\s:：—]+/, '').trim()
      const nextLine = lines[i + 1] && !/https?:\/\//.test(lines[i + 1]) ? lines[i + 1] : ''
      const snippet = stripHtml(sameLineRest || nextLine || title).slice(0, 600)
      const hit = normalizeWebHit({ title: title || extractDomain(url), url, snippet }, 'dsh_tool', hits.length)
      if (hit) hits.push(hit)
      if (hits.length >= topK) return dedupeHits(hits, topK)
    }

    // 2) 解析裸 URL 行
    const urlRegex = /(https?:\/\/[^\s)>"'\]）】]+)/g
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(urlRegex)
      if (!m) continue
      const url = m[0].replace(/[.,;，。；]+$/, '')
      if (!isSafeHttpUrl(url) || seenUrls.has(url)) continue
      seenUrls.add(url)
      const title = lines[i].replace(url, '').replace(/^[-*\d.\s\[\]]+/, '').trim().slice(0, 120)
      const snippet = lines[i + 1] && !/(https?:\/\/)/.test(lines[i + 1]) ? lines[i + 1].slice(0, 400) : title
      const hit = normalizeWebHit({ title: title || extractDomain(url), url, snippet }, 'dsh_tool', hits.length)
      if (hit) hits.push(hit)
      if (hits.length >= topK) return dedupeHits(hits, topK)
    }
    if (hits.length > 0) return dedupeHits(hits, topK)

    // 3) 纯文本摘要兜底：无外链但确有 >= 20 字有效搜索结果，绝不丢弃实时数据
    if (trimmed.length >= 20) {
      return [{
        title: 'DSH 联网搜索结果',
        url: '',
        domain: 'dsh:web_search',
        snippet: stripHtml(trimmed).slice(0, 1200),
        engine: 'dsh_tool',
      }]
    }
  }
  return []
}

const SEARCH_TOOL_NAME_RE = /(?:web_search|search_web|internet_search|online_search|bing_search|google_search|websearch)/i
const CORDIS_ORIGINAL_SYM = Symbol.for('cordis.original')

function collectRegistryTools(registry) {
  if (!registry || typeof registry !== 'object') return []
  const out = []
  const seen = new Set()
  const addEntry = (item, fallbackName = '') => {
    if (!item || typeof item !== 'object') return
    const unwrapped = (item.definition && typeof item.definition === 'object')
      ? item.definition
      : ((item.tool && typeof item.tool === 'object') ? item.tool : item)
    const name = String(unwrapped.name || unwrapped.id || item.name || item.id || fallbackName || '').trim()
    if (!name || seen.has(name)) return
    seen.add(name)
    out.push({ name, tool: unwrapped })
  }

  const walkContainer = (items) => {
    if (!items) return
    if (items instanceof Map) {
      for (const [k, v] of items.entries()) addEntry(v, k)
    } else if (Array.isArray(items)) {
      for (const entry of items) {
        if (Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string') {
          addEntry(entry[1], entry[0])
        } else if (entry && typeof entry === 'object') {
          addEntry(entry)
        }
      }
    } else if (typeof items === 'object') {
      for (const [k, v] of Object.entries(items)) {
        if (v && typeof v === 'object') addEntry(v, k)
      }
    }
  }

  const targets = [registry]
  try {
    const raw = registry[CORDIS_ORIGINAL_SYM]
    if (raw && typeof raw === 'object' && raw !== registry) targets.unshift(raw)
  } catch {}

  for (const target of targets) {
    // 1) DSH 分层工具注册表：layers.global.tools 以及其余任意 layer.tools
    try {
      const globalTools = target?.layers?.global?.tools
      if (globalTools) walkContainer(globalTools)
      if (target?.layers && typeof target.layers === 'object') {
        for (const layer of Object.values(target.layers)) {
          if (layer && typeof layer === 'object' && layer.tools && layer.tools !== globalTools) {
            walkContainer(layer.tools)
          }
        }
      }
    } catch {}

    // 2) 常见直接查找方法
    for (const name of ['web_search', 'search_web', 'webSearch', 'internet_search', 'online_search', 'bing_search', 'google_search']) {
      try {
        if (typeof target.get === 'function') {
          const t = target.get(name)
          if (t) addEntry(t, name)
        }
      } catch {}
    }

    // 3) 兼容平铺容器与枚举方法
    const listSources = [
      () => (Array.isArray(target) ? target : null),
      () => (target instanceof Map ? Array.from(target.entries()) : null),
      () => (typeof target.list === 'function' ? target.list() : null),
      () => (typeof target.getAll === 'function' ? target.getAll() : null),
      () => (typeof target.all === 'function' ? target.all() : null),
      () => (typeof target.values === 'function' ? Array.from(target.values()) : null),
      () => (typeof target.entries === 'function' ? Array.from(target.entries()) : null),
      () => (typeof target.definitions === 'function' ? target.definitions() : null),
    ]
    for (const getter of listSources) {
      let items
      try { items = getter() } catch { items = null }
      if (items) walkContainer(items)
    }
  }
  return out
}

/**
 * 探测 DSH 宿主 `ctx.tools` 中已注册的联网搜索工具名称。
 */
export function inspectDshSearchTools(ctx) {
  let registry
  try {
    registry = ctx?.get?.('tools')
  } catch {
    return []
  }
  return collectRegistryTools(registry)
    .filter(({ name }) => SEARCH_TOOL_NAME_RE.test(name))
    .map(({ name }) => name)
}

function buildAdaptiveToolArgs(tool, query, topK) {
  const schemaProps = tool?.parameters?.properties || tool?.inputSchema?.properties || null
  const props = (schemaProps && typeof schemaProps === 'object')
    ? schemaProps
    : (tool?.parameters && typeof tool.parameters === 'object' ? tool.parameters : null)
  if (props && typeof props === 'object' && Object.keys(props).length > 0) {
    const args = {}
    if ('query' in props) args.query = query
    else if ('q' in props) args.q = query
    else if ('queries' in props) args.queries = [query]
    else if ('keyword' in props) args.keyword = query
    else if ('search_query' in props) args.search_query = query
    else args.query = query
    if ('max_results' in props) args.max_results = topK
    if ('limit' in props) args.limit = topK
    if ('count' in props) args.count = topK
    if ('top_k' in props) args.top_k = topK
    return args
  }
  return { query, max_results: topK, limit: topK }
}

async function searchDshTool(ctx, query, topK, signal, timeoutMs = DSH_TOOL_TIMEOUT_MS) {
  let registry
  try {
    registry = ctx?.get?.('tools')
  } catch {
    return { hits: [], error: '' }
  }
  if (!registry || typeof registry !== 'object') return { hits: [], error: '' }
  const candidates = collectRegistryTools(registry).filter(({ name }) => SEARCH_TOOL_NAME_RE.test(name))
  let lastError = ''
  for (const { name, tool } of candidates) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const onAbort = () => controller.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const args = buildAdaptiveToolArgs(tool, query, topK)
      const execCtx = {
        signal: controller.signal,
        abortSignal: controller.signal,
        cwd: typeof process !== 'undefined' && typeof process.cwd === 'function' ? process.cwd() : '/',
        toolCallId: `dsh_live_meeting_${Date.now()}`,
      }
      const runCall = async () => {
        if (tool && typeof tool.execute === 'function') {
          try {
            return await tool.execute(args, execCtx)
          } catch (innerErr) {
            if (innerErr?.name === 'AbortError' || controller.signal.aborted) throw innerErr
            return await tool.execute(args)
          }
        }
        if (typeof registry.invoke === 'function') return await registry.invoke(name, args)
        if (typeof registry.call === 'function') return await registry.call(name, args)
        return null
      }
      const rawResult = await Promise.race([
        runCall(),
        new Promise((_, reject) => {
          controller.signal.addEventListener('abort', () => reject(new Error(`宿主工具 ${name} 调用超时（>${timeoutMs}ms）`)), { once: true })
        }),
      ])
      let hits = parseDshToolResult(rawResult, topK)
      if (hits.length === 0 && rawResult !== null && rawResult !== undefined && typeof tool?.output?.render === 'function') {
        try {
          const rendered = tool.output.render(args, rawResult)
          hits = parseDshToolResult(rendered, topK)
        } catch {}
      }
      if (hits.length > 0) return { hits, error: '' }
    } catch (err) {
      lastError = `${name}：${err instanceof Error ? err.message : String(err)}`
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }
  return { hits: [], error: lastError }
}

async function fetchWikipediaHits(host, query, limit, timeoutMs, signal) {
  const url = `https://${host}/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=${limit}&format=json&utf8=1`
  const res = await fetchWithTimeout(url, {
    method: 'GET',
    headers: {
      accept: 'application/json',
      'user-agent': 'dsh-live-meeting/0.2 (meeting-assistant)',
    },
  }, timeoutMs, signal)
  if (!res.ok) return []
  const data = await res.json()
  const items = Array.isArray(data?.query?.search) ? data.query.search : []
  return items.map((item, i) => {
    const title = String(item?.title || '').trim()
    const snippet = stripHtml(item?.snippet || '')
    const pageUrl = `https://${host}/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`
    return normalizeWebHit({ title, url: pageUrl, snippet }, 'builtin_open', i)
  }).filter(Boolean)
}

async function fetchDuckDuckGoHits(query, limit, timeoutMs, signal) {
  const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`
  const res = await fetchWithTimeout(url, {
    method: 'GET',
    headers: {
      accept: 'application/json',
      'user-agent': 'dsh-live-meeting/0.2 (meeting-assistant)',
    },
  }, timeoutMs, signal)
  if (!res.ok) return []
  const data = await res.json()
  const out = []
  if (data?.AbstractText && data?.AbstractURL) {
    out.push(normalizeWebHit({
      title: data.Heading || query,
      url: data.AbstractURL,
      snippet: data.AbstractText,
    }, 'builtin_open', 0))
  }
  const flattenTopics = (topics) => {
    for (const item of Array.isArray(topics) ? topics : []) {
      if (item && Array.isArray(item.Topics)) {
        flattenTopics(item.Topics)
      } else if (item?.FirstURL && item?.Text) {
        out.push(normalizeWebHit({
          title: String(item.Text).split(' - ')[0].slice(0, 120),
          url: item.FirstURL,
          snippet: item.Text,
        }, 'builtin_open', out.length))
      }
      if (out.length >= limit) break
    }
  }
  flattenTopics(data?.RelatedTopics)
  return out.filter(Boolean).slice(0, limit)
}

async function searchBuiltinOpen(query, topK, timeoutMs, signal) {
  const tasks = [
    fetchWikipediaHits('zh.wikipedia.org', query, topK, timeoutMs, signal),
    fetchDuckDuckGoHits(query, topK, timeoutMs, signal),
  ]
  if (/[a-zA-Z]{2,}/.test(query)) {
    tasks.push(fetchWikipediaHits('en.wikipedia.org', query, Math.max(2, topK - 1), timeoutMs, signal))
  }
  const settled = await Promise.allSettled(tasks)
  const merged = []
  for (const s of settled) {
    if (s.status === 'fulfilled' && Array.isArray(s.value)) {
      merged.push(...s.value)
    }
  }
  return dedupeHits(merged, topK)
}

async function runProvider(provider, settings, query, topK, timeoutMs, ctx, signal) {
  switch (provider) {
    case 'bocha': return searchBocha(settings, query, topK, timeoutMs, signal)
    case 'tavily': return searchTavily(settings, query, topK, timeoutMs, signal)
    case 'serper': return searchSerper(settings, query, topK, timeoutMs, signal)
    case 'searxng': return searchSearxng(settings, query, topK, timeoutMs, signal)
    case 'custom': return searchCustom(settings, query, topK, timeoutMs, signal)
    case 'dsh_tool': return (await searchDshTool(ctx, query, topK, signal, timeoutMs)).hits
    case 'builtin_open': return searchBuiltinOpen(query, topK, timeoutMs, signal)
    default: return []
  }
}

/**
 * 执行一次联网搜索，统一返回 { hits, engine, error }。
 */
export async function searchWeb(settings = {}, queryText, { ctx, topK, timeoutMs = WEB_SEARCH_TIMEOUT_MS } = {}, signal) {
  const cleanQuery = cleanSearchQuery(queryText)
  if (!cleanQuery) return { hits: [], engine: '', error: '' }
  const resolvedTopK = Math.min(10, Math.max(1, Number(topK ?? settings?.webSearchTopK) || 4))
  const provider = String(settings?.webSearchProvider || 'auto').trim().toLowerCase()

  if (provider === 'llm_only') {
    return { hits: [], engine: 'llm_only', error: '' }
  }

  if (provider !== 'auto') {
    try {
      const hits = await runProvider(provider, settings, cleanQuery, resolvedTopK, timeoutMs, ctx, signal)
      return { hits, engine: provider, error: '' }
    } catch (err) {
      const msg = err?.name === 'AbortError'
        ? `联网搜索超时（>${timeoutMs}ms）`
        : redactSecret(err instanceof Error ? err.message : String(err), settings?.webSearchApiKey)
      return { hits: [], engine: provider, error: msg }
    }
  }

  // auto 智能回退链：已配官方/自定义 API → DSH 内置搜索工具 → 免 Key 开放 JSON 接口
  let lastError = ''
  const autoApi = resolveAutoApiProvider(settings)
  if (autoApi) {
    try {
      const hits = await runProvider(autoApi, settings, cleanQuery, resolvedTopK, timeoutMs, ctx, signal)
      if (hits.length > 0) return { hits, engine: autoApi, error: '' }
    } catch (err) {
      lastError = err?.name === 'AbortError'
        ? `联网搜索超时（>${timeoutMs}ms）`
        : redactSecret(err instanceof Error ? err.message : String(err), settings?.webSearchApiKey)
    }
  }

  const toolRes = await searchDshTool(ctx, cleanQuery, resolvedTopK, signal, DSH_TOOL_TIMEOUT_MS)
  if (toolRes.hits.length > 0) return { hits: toolRes.hits, engine: 'dsh_tool', error: '' }
  if (toolRes.error && !lastError) {
    lastError = redactSecret(toolRes.error, settings?.webSearchApiKey)
  }

  try {
    const openHits = await searchBuiltinOpen(cleanQuery, resolvedTopK, timeoutMs, signal)
    return { hits: openHits, engine: 'builtin_open', error: openHits.length > 0 ? '' : lastError }
  } catch (err) {
    const msg = err?.name === 'AbortError'
      ? `联网搜索超时（>${timeoutMs}ms）`
      : redactSecret(err instanceof Error ? err.message : String(err), settings?.webSearchApiKey)
    return { hits: [], engine: 'builtin_open', error: lastError || msg }
  }
}

/**
 * 测试联网搜索/大模型兜底连通性（绝不回显 API Key）。
 */
export async function testWebSearch(settings = {}, { ctx, effectiveModel = '' } = {}, signal) {
  const provider = String(settings?.webSearchProvider || 'auto').trim().toLowerCase()
  const llmFallbackOn = settings?.webSearchLlmFallback !== false
  const hostTools = inspectDshSearchTools(ctx)

  if (provider === 'llm_only') {
    if (effectiveModel) {
      return {
        ok: true,
        engine: 'llm_only',
        latencyMs: 0,
        count: 1,
        hostTools,
        message: `大模型直答模式已就绪（模型：${effectiveModel}）`,
      }
    }
    return {
      ok: false,
      engine: 'llm_only',
      latencyMs: 0,
      count: 0,
      hostTools,
      message: '未检测到可用大模型，请先在 DeepSeek Harness 设置中配置默认模型',
    }
  }

  const start = Date.now()
  const probeQuery = String(settings?.testQuery || '中华人民共和国').trim().slice(0, 80) || '中华人民共和国'
  const res = await searchWeb(settings, probeQuery, {
    ctx,
    topK: 2,
    timeoutMs: WEB_SEARCH_TEST_TIMEOUT_MS,
  }, signal)
  const latencyMs = Date.now() - start
  const count = Array.isArray(res.hits) ? res.hits.length : 0
  const extras = []
  if (hostTools.length > 0) extras.push(`宿主搜索工具：${hostTools.join('/')}`)
  if (llmFallbackOn && effectiveModel) extras.push(`未命中转大模型：${effectiveModel}`)
  const extraStr = extras.length > 0 ? ` · ${extras.join(' · ')}` : ''

  if (count > 0) {
    return {
      ok: true,
      engine: res.engine,
      latencyMs,
      count,
      hostTools,
      message: `连接成功（引擎：${res.engine}，返回 ${count} 条，${latencyMs}ms）${extraStr}`,
    }
  }
  if (llmFallbackOn && effectiveModel) {
    return {
      ok: true,
      engine: res.engine || provider,
      latencyMs,
      count: 0,
      hostTools,
      message: `外部搜索未返回（${res.error || '无命中'}），但已开启大模型兜底：${effectiveModel}${extraStr}`,
    }
  }
  if (res.error) {
    return {
      ok: false,
      engine: res.engine,
      latencyMs,
      count: 0,
      hostTools,
      message: `测试失败：${redactSecret(res.error, settings?.webSearchApiKey)}`,
    }
  }
  return {
    ok: false,
    engine: res.engine || provider || 'auto',
    latencyMs,
    count: 0,
    hostTools,
    message: `未返回有效结果（引擎：${res.engine || 'auto'}，${latencyMs}ms），建议开启「大模型兜底」或切换为大模型直答`,
  }
}
