import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { deflateRawSync } from 'node:zlib'
import vm from 'node:vm'

import { applyGlossary, parseGlossaryRules } from '../src/shared/glossary.js'
import { formatElapsed, formatSrtTime, renderMeetingMarkdown, renderMeetingSrt } from '../src/shared/format.js'
import { encodeWav16k, resampleTo16k } from '../src/client/audio.js'
import { MeetingStore } from '../src/host/store.js'
import { isMeaningfulTranscript, transcribeAudioChunk, validateCanonicalWave } from '../src/host/stt.js'
import { askAboutMeeting, generateFinalMinutes, generateLiveSummary, listAvailableModels, parseSummaryJson, reviseFinalMinutes } from '../src/host/llm.js'
import { createMeetingRoutes } from '../src/host/routes.js'
import { buildMeetingTools } from '../src/host/tools.js'
import { parseDocument, testRemoteParser } from '../src/host/kbParser.js'
import { resolveRemoteKbUrls, searchMultipleRemoteKbs, searchRemoteKb, testRemoteKb } from '../src/host/remoteKb.js'
import { searchWeb, inspectDshSearchTools } from '../src/host/webSearch.js'
import {
  buildKbVocabulary,
  chunkDocumentSections,
  correctTranscriptWithDomainTerms,
  createKbSearchIndex,
  detectQuestionSignal,
  extractDomainTerms,
  isDuplicateQuery,
  searchKbChunks,
  selectKbContext,
  selectKbContextFromIndex,
} from '../src/host/kbIndex.js'
import { charToPinyin, textToPinyinList, toFuzzyPinyin } from '../src/shared/pinyin.js'

test('glossary parser handles arrows, equals, multi-variants, comments, and longest-first order', () => {
  const rules = parseGlossaryRules(`
    # comment line
    foo|bar = Baz
    bazooka -> SuperBaz
    音近词→正确术语
  `)
  assert.equal(rules.length, 4)
  assert.equal(applyGlossary('This foo and bar and bazooka with 音近词.', rules), 'This Baz and Baz and SuperBaz with 正确术语.')
})

test('WAV encoder produces canonical 16kHz mono PCM16 accepted by Host validator', () => {
  const input48k = new Float32Array(48000) // 1 second
  for (let i = 0; i < input48k.length; i++) {
    input48k[i] = Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.5
  }
  const downsampled = resampleTo16k(input48k, 48000)
  assert.equal(downsampled.length, 16000)
  const wav = encodeWav16k(downsampled)
  const buf = Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength)
  const seconds = validateCanonicalWave(buf)
  assert.equal(seconds, 1)
})

test('MeetingStore persists meetings, segments, notes, audio WAV merge, and search', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-meeting-test-'))
  try {
    const store = new MeetingStore(dir)
    const m = store.createMeeting({ title: 'Architecture Sync' })
    assert.ok(m.id.startsWith('mtg_'))

    const wav = Buffer.from(encodeWav16k(new Float32Array(8000)))
    store.appendWavAudio(m.id, wav)
    const mergedWav = store.readCompleteWav(m.id)
    assert.ok(mergedWav)
    assert.equal(validateCanonicalWave(mergedWav), 0.5)

    store.appendSegment(m.id, {
      text: 'We agreed on shipping v1 on Friday.',
      rawText: 'We agreed on shipping v1 on Friday.',
      startMs: 1200,
      endMs: 4200,
      speaker: 'Alice',
      providerId: 'mock',
      audioSeconds: 3,
    })
    store.addNote(m.id, { text: 'Double check release checklist', offsetMs: 5000 })

    const loaded = store.getMeeting(m.id)
    assert.equal(loaded.segments.length, 1)
    assert.equal(loaded.notes.length, 1)
    assert.equal(loaded.hasAudio, true)

    const hits = store.searchMeetings('Friday')
    assert.equal(hits.length, 1)
    assert.equal(hits[0].id, m.id)

    const md = renderMeetingMarkdown(loaded)
    assert.match(md, /# Architecture Sync/)
    assert.match(md, /\[00:01\]/)
    assert.match(md, /Double check release checklist/)

    const srt = renderMeetingSrt(loaded)
    assert.match(srt, /00:00:01,200 --> 00:00:04,200/)

    const tools = buildMeetingTools(store)
    assert.equal(tools.length, 3)

    assert.equal(store.deleteMeeting(m.id), true)
    assert.equal(store.getMeeting(m.id), null)
    assert.equal(store.hasAudio(m.id), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('STT + system-default LLM bridge works without hardcoded model routes', async () => {
  const mockCtx = {
    get(name) {
      if (name === 'speechToText') {
        return {
          snapshot: () => ({ providers: [], selection: null }),
          resolve: (req) => ({ ...req, provider: { info: { id: 'mock-stt' } } }),
          transcribe: async () => ({ text: '讨论可严报告', audioSeconds: 1, inferenceSeconds: 0.1 }),
        }
      }
      if (name === 'agentDefaultModel') {
        return {
          currentSelection: () => ({ provider: 'system-provider', model: 'system-chat' }),
        }
      }
      if (name === 'llm') {
        return {
          listProviders: () => [
            { id: 'system-provider', name: 'System Provider' },
            { id: 'alt-provider', name: 'Alt Provider' },
          ],
          listModels: async (pid) => (pid === 'alt-provider'
            ? [{ provider: 'alt-provider', id: 'fast-model', name: 'Fast Model' }]
            : [{ provider: 'system-provider', id: 'system-chat', name: 'System Chat' }]),
          prepareCall: async (cfg) => ({
            config: cfg,
            stream: async ({ system }) => {
              const payload = system.includes('JSON object')
                ? '{"overview":"讨论了可研报告进度","topics":[{"title":"可研报告","detail":"确认下周提交","timestamp":"00:01"}],"decisions":["下周提交可研"],"actionItems":[{"task":"整理数据","owner":"张三","due":"周五"}]}'
                : '根据 [00:01]，会议讨论了可研报告。'
              return (async function* () {
                yield { type: 'text-delta', text: payload }
              })()
            },
          }),
        }
      }
      return undefined
    },
  }

  const wav = Buffer.from(encodeWav16k(new Float32Array(16000)))
  const sttRes = await transcribeAudioChunk(mockCtx, wav, { glossaryText: '可严=可研' })
  assert.equal(sttRes.text, '讨论可研报告')
  assert.equal(sttRes.meaningful, true)
  assert.equal(isMeaningfulTranscript('... ，。 '), false)

  const meeting = {
    id: 'mtg_demo',
    title: 'Demo',
    durationMs: 10000,
    segments: [{ startMs: 1000, endMs: 4000, text: '讨论可研报告，下周提交，张三周五前整理数据。', speaker: '主持人' }],
    notes: [{ offsetMs: 2000, text: '重点跟进提交节点' }],
    qa: [],
  }

  const available = await listAvailableModels(mockCtx)
  assert.equal(available.length, 2)
  assert.equal(available[1].models[0].route, 'alt-provider/fast-model')

  const sumRes = await generateLiveSummary(mockCtx, meeting)
  assert.equal(sumRes.modelLabel, 'system-provider/system-chat')
  assert.equal(sumRes.summary.overview, '讨论了可研报告进度')
  assert.equal(sumRes.summary.actionItems[0].owner, '张三')

  const altSumRes = await generateLiveSummary(mockCtx, meeting, { modelRoute: 'alt-provider/fast-model' })
  assert.equal(altSumRes.modelLabel, 'alt-provider/fast-model')

  const qaRes = await askAboutMeeting(mockCtx, meeting, '刚才讨论了什么？')
  assert.match(qaRes.answer, /可研报告/)

  const minRes = await generateFinalMinutes(mockCtx, meeting)
  assert.ok(minRes.minutes.length > 0)
  const revRes = await reviseFinalMinutes(mockCtx, { ...meeting, finalMinutes: minRes.minutes }, '精简到 200 字')
  assert.ok(revRes.minutes.length > 0)
  assert.equal(parseSummaryJson('```json\n{"overview":"ok"}\n```').overview, 'ok')
})

test('Host HTTP routes serve bootstrap, meeting CRUD, transcription, and export on loopback', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-meeting-http-'))
  const store = new MeetingStore(dir)
  const mockCtx = {
    get(name) {
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'sys', model: 'default' }) }
      if (name === 'speechToText') {
        return {
          snapshot: () => ({ providers: [{ id: 'mock', name: 'Mock STT', preparation: { phase: 'ready' } }], selection: null }),
          resolve: (req) => ({ ...req, provider: { info: { id: 'mock' } } }),
          transcribe: async () => ({ text: 'Hello real-time meeting', audioSeconds: 1, inferenceSeconds: 0.05 }),
        }
      }
      return undefined
    },
  }
  const routes = createMeetingRoutes(mockCtx, store, { getConnection: () => undefined })
  const routeMap = new Map(routes.map((r) => [r.path, r.handler]))

  const server = createServer((req, res) => {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname
    const handler = routeMap.get(pathname)
    if (!handler) {
      res.writeHead(404)
      return res.end('not found')
    }
    handler(req, res)
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const base = `http://127.0.0.1:${port}/api/meeting-notes`

  try {
    const boot = await (await fetch(`${base}/bootstrap`)).json()
    assert.equal(boot.ok, true)
    assert.equal(boot.capabilities?.multiRemoteKb, true)
    assert.equal(boot.capabilities?.webSearch, true)
    assert.equal(boot.defaultModel, 'sys/default')
    assert.equal(boot.stt.available, true)

    const created = await (await fetch(`${base}/meetings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'HTTP Test' }),
    })).json()
    assert.equal(created.ok, true)
    const id = created.meeting.id

    const wav = Buffer.from(encodeWav16k(new Float32Array(16000)))
    const trans = await (await fetch(`${base}/transcribe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        meetingId: id,
        audioBase64: wav.toString('base64'),
        startMs: 0,
        endMs: 1000,
        autoSummarize: false,
      }),
    })).json()
    assert.equal(trans.ok, true)
    assert.equal(trans.segment.text, 'Hello real-time meeting')

    const mdRes = await fetch(`${base}/export?id=${encodeURIComponent(id)}&format=md`)
    assert.equal(mdRes.status, 200)
    const mdText = await mdRes.text()
    assert.match(mdText, /Hello real-time meeting/)
  } finally {
    server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Built client bundle loads cleanly under window.__ModuleLoader__ and registers sidebar + main slots', () => {
  const bundleCode = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  let loadedModule = null
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(entry) {
          assert.equal(entry.id, 'dsh-live-meeting')
          loadedModule = entry.factory((mod) => {
            if (mod === 'react') {
              return {
                createElement: () => null,
                Fragment: Symbol('Fragment'),
                useState: (v) => [v, () => {}],
                useEffect: () => {},
                useRef: (v) => ({ current: v }),
                useMemo: (fn) => fn(),
                useCallback: (fn) => fn,
              }
            }
            throw new Error(`Unexpected require: ${mod}`)
          })
        },
      },
    },
    console,
    navigator: { language: 'zh-CN' },
  }
  vm.runInNewContext(bundleCode, sandbox)
  assert.ok(loadedModule)
  assert.equal(typeof loadedModule.apply, 'function')
  assert.deepEqual(Array.from(loadedModule.inject), ['slots'])

  const registered = []
  const fakeCtx = {
    get: () => undefined,
    effect: (fn) => { fn() },
    slots: {
      inject: (seat, cb) => {
        registered.push(seat)
        return cb()
      },
      register: (opts) => {
        registered.push(`${opts.name}:${opts.id || opts.key}`)
        return () => {}
      },
    },
  }
  loadedModule.apply(fakeCtx)
  assert.deepEqual(registered, [
    'sidebar.panellist',
    'sidebar.panellist:meeting-notes',
    'main',
    'main:meeting-notes',
  ])
  assert.equal(formatElapsed(3661000), '01:01:01')
  assert.equal(formatSrtTime(65432), '00:01:05,432')
  // 确认独立「会议助手」面板已打包且历史栏默认收起
  assert.match(bundleCode, /meeting-assistant/)
  assert.match(bundleCode, /会议助手/)
  assert.match(bundleCode, /资料库没有该资料/)
  assert.match(bundleCode, /useState\(false\)/)
  assert.match(bundleCode, /\[\.\.\.filtered\]\.reverse\(\)/)
  assert.match(bundleCode, /暂停录音/)
  assert.match(bundleCode, /继续本场录音/)
  assert.match(bundleCode, /dmn-btn-pause-soft/)
  assert.match(bundleCode, /添加远程知识库/)
  assert.match(bundleCode, /知识库未命中 · 联网搜索参考/)
  assert.match(bundleCode, /web-answered/)
  assert.match(bundleCode, /联网兜底/)
  assert.match(bundleCode, /hostOutdated/)
  assert.match(bundleCode, /开箱即用/)
  assert.match(bundleCode, /llm-answered/)
  assert.match(bundleCode, /大模型直接兜底/)
  assert.match(bundleCode, /兜底大模型/)
})

function buildTestZip(fileMap) {
  const localParts = []
  const centralParts = []
  let offset = 0

  for (const [entryName, content] of Object.entries(fileMap)) {
    const nameBuf = Buffer.from(entryName, 'utf8')
    const rawBuf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
    const compressed = deflateRawSync(rawBuf)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(8, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0, 12)
    local.writeUInt32LE(0, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(rawBuf.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    localParts.push(local, nameBuf, compressed)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 8)
    central.writeUInt16LE(8, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0, 14)
    central.writeUInt32LE(0, 16)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(rawBuf.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centralParts.push(central, nameBuf)

    offset += local.length + nameBuf.length + compressed.length
  }

  const cdBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(Object.keys(fileMap).length, 8)
  eocd.writeUInt16LE(Object.keys(fileMap).length, 10)
  eocd.writeUInt32LE(cdBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, cdBuf, eocd])
}

test('kbParser extracts DOCX/XLSX/PPTX, detects scanned PDF, and handles GB18030 CSV', async () => {
  const docxBuf = buildTestZip({
    'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>项目总投资 8500 万元</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>开工日期</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>2027-06-15</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>',
  })
  const docx = await parseDocument({ name: '可研摘要.docx', buffer: docxBuf })
  assert.equal(docx.source, 'local')
  assert.match(docx.sections[0].text, /8500 万元/)
  assert.match(docx.sections[0].text, /开工日期 \| 2027-06-15/)

  const xlsxBuf = buildTestZip({
    'xl/sharedStrings.xml': '<sst><si><t>设备名称</t></si><si><t>报价(万元)</t></si><si><t>铸轧机</t></si></sst>',
    'xl/workbook.xml': '<workbook><sheets><sheet name="预算清单" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>3200</v></c></row></sheetData></worksheet>',
  })
  const xlsx = await parseDocument({ name: '设备表.xlsx', buffer: xlsxBuf })
  assert.equal(xlsx.sections[0].label, 'Sheet: 预算清单')
  assert.match(xlsx.sections[0].text, /铸轧机 \| 3200/)

  const pptxBuf = buildTestZip({
    'ppt/slides/slide1.xml': '<p:sld><a:p><a:r><a:t>第一页：一期产能 8 万吨</a:t></a:r></a:p></p:sld>',
    'ppt/slides/slide2.xml': '<p:sld><a:p><a:r><a:t>第二页：二期规划 12 万吨</a:t></a:r></a:p></p:sld>',
  })
  const pptx = await parseDocument({ name: '汇报.pptx', buffer: pptxBuf })
  assert.equal(pptx.sections.length, 2)
  assert.equal(pptx.sections[1].label, '第2页')
  assert.match(pptx.sections[1].text, /12 万吨/)

  // 构造最小无文本 PDF，确认标记 scannedLikely
  const blankPdf = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n', 'latin1')
  const pdf = await parseDocument({ name: '扫描件.pdf', buffer: blankPdf })
  assert.equal(pdf.scannedLikely, true)
  assert.match(pdf.warning, /扫描版/)

  // GBK/GB18030 中文 CSV 解码（"姓名,报价\n张三,500"）
  const gb18030Bytes = Buffer.from([
    0xd0, 0xd5, 0xc3, 0xfb, 0x2c, 0xb1, 0xa8, 0xbc, 0xdb, 0x0a,
    0xd5, 0xc5, 0xc8, 0xfd, 0x2c, 0x35, 0x30, 0x30,
  ])
  const csv = await parseDocument({ name: '清单.csv', buffer: gb18030Bytes })
  assert.match(csv.sections[0].text, /张三,500/)
})

test('kbParser supports remote parser API fallback/always modes and testRemoteParser without exposing keys', async () => {
  const seenAuth = []
  const remoteServer = createServer(async (req, res) => {
    seenAuth.push(`${req.method}:${req.headers['x-api-key'] || req.headers.authorization || ''}`)
    if (req.method === 'HEAD') {
      res.writeHead(405)
      return res.end()
    }
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ ok: true }))
    }
    // 消费请求体
    for await (const _ of req) {}
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      pages: [
        { page: 1, markdown: '远程OCR提取：合同违约金为每日千分之五，上限 10%。' },
      ],
    }))
  })
  await new Promise((resolve) => remoteServer.listen(0, '127.0.0.1', resolve))
  const { port } = remoteServer.address()
  const remoteUrl = `http://127.0.0.1:${port}/parse`

  try {
    const settings = {
      remoteParserEnabled: true,
      remoteParserUrl: remoteUrl,
      remoteParserApiKey: 'secret-test-token-1234',
      remoteParserAuthHeader: 'Authorization',
      remoteParserMode: 'fallback',
      remoteParserFormat: 'multipart',
    }
    const testRes = await testRemoteParser(settings)
    assert.equal(testRes.ok, true)
    assert.equal(testRes.status, 200)
    assert.ok(!JSON.stringify(testRes).includes('secret-test-token-1234'))

    // 扫描版 PDF 在 fallback 模式下自动走远程解析
    const blankPdf = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n', 'latin1')
    const parsed = await parseDocument({ name: '盖章合同.pdf', mimeType: 'application/pdf', buffer: blankPdf }, settings)
    assert.equal(parsed.source, 'remote')
    assert.equal(parsed.scannedLikely, false)
    assert.match(parsed.sections[0].text, /千分之五/)
    assert.ok(seenAuth.some((h) => h === 'POST:Bearer secret-test-token-1234'))

    // always 模式即使本地 TXT 也优先走远程
    const alwaysParsed = await parseDocument(
      { name: '说明.txt', mimeType: 'text/plain', buffer: Buffer.from('本地文字', 'utf8') },
      { ...settings, remoteParserMode: 'always', remoteParserFormat: 'json', remoteParserAuthHeader: 'X-Api-Key' },
    )
    assert.equal(alwaysParsed.source, 'remote')
    assert.ok(seenAuth.some((h) => h === 'POST:secret-test-token-1234'))
  } finally {
    remoteServer.close()
  }
})

test('kbIndex handles full vs BM25 retrieval, question pre-filter, and 45s deduplication', () => {
  const smallChunks = chunkDocumentSections('doc1', '报价单.md', [
    { label: '报价', text: '一期铸轧线设备报价为 3200 万元，交货周期 180 天，质保期 24 个月。' },
  ])
  const fullCtx = selectKbContext([{ id: 'doc1', name: '报价单.md', chunks: smallChunks }], '质保期多久')
  assert.equal(fullCtx.mode, 'full')
  assert.equal(fullCtx.refs[0].refId, 'R1')

  // 构造超过 12,000 字的多文档触发 BM25
  const filler = '本段为背景通用说明文字，描述行业常规管理流程与会议纪要归档要求。'.repeat(22)
  const bigDocs = []
  for (let i = 1; i <= 24; i++) {
    const body = i === 17
      ? '核心合同条款：保证金缴纳起始时间为 2027年06月15日，金额 1500 万元。'
      : `${filler} 编号${i}`
    bigDocs.push({
      id: `d${i}`,
      name: `文档${i}.txt`,
      chunks: chunkDocumentSections(`d${i}`, `文档${i}.txt`, [{ label: '正文', text: body }]),
    })
  }
  const bm25Ctx = selectKbContext(bigDocs, '保证金什么时候开始交，多少钱？', { directLimitChars: 12_000, topK: 5 })
  assert.equal(bm25Ctx.mode, 'bm25')
  assert.equal(bm25Ctx.refs[0].docId, 'd17')

  const hit = searchKbChunks(bigDocs.flatMap((d) => d.chunks), '1500万元 保证金', { topK: 3 })
  assert.equal(hit[0].chunk.docId, 'd17')

  const vocab = buildKbVocabulary([{ id: 'doc1', name: '报价单.md', chunks: smallChunks }])
  assert.equal(detectQuestionSignal([{ startMs: 0, endMs: 2000, text: '那个铸轧线设备报价多少？' }], vocab).shouldCheck, true)
  assert.equal(detectQuestionSignal([{ startMs: 0, endMs: 2000, text: '查一下合同里保证金条款' }], new Set(['保证金', '条款', '合同'])).shouldCheck, true)
  assert.equal(detectQuestionSignal([{ startMs: 0, endMs: 2000, text: '好的没问题，我们继续看下一页' }], vocab).shouldCheck, false)

  const recent = [{ text: '铸轧线设备报价是多少钱？', at: Date.now() }]
  assert.equal(isDuplicateQuery('铸轧线设备报价是多少钱', recent, 45_000, 0.55), true)
  assert.equal(isDuplicateQuery('项目什么时候进场开工？', recent, 45_000, 0.55), false)
})

test('MeetingStore isolates temp KB per meeting, masks API keys, and manages reusable packs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-meeting-kb-store-'))
  try {
    const store = new MeetingStore(dir)
    const updatedSettings = store.updateSettings({
      remoteParserEnabled: true,
      remoteParserUrl: 'https://parser.example.com/api',
      remoteParserApiKey: 'super-secret-xyz9',
    })
    assert.equal(updatedSettings.remoteParserApiKey, undefined)
    assert.equal(updatedSettings.remoteParserHasKey, true)
    assert.equal(updatedSettings.remoteParserApiKeyHint, '****xyz9')
    // 留空保存不应清空已保存密钥
    const keepSettings = store.updateSettings({ remoteParserMode: 'always' })
    assert.equal(keepSettings.remoteParserHasKey, true)
    assert.equal(store.getSettings().remoteParserApiKey, 'super-secret-xyz9')

    const m1 = store.createMeeting({ title: 'Meeting One' })
    const m2 = store.createMeeting({ title: 'Meeting Two' })
    const chunks = chunkDocumentSections('doc_a', '方案.md', [{ label: '正文', text: '一期投资总额 8500 万元。' }])
    store.addKbDoc(m1.id, { id: 'doc_a', name: '方案.md', ext: '.md', sizeBytes: 100, chunks })
    assert.equal(store.getMeeting(m1.id).kbDocs.length, 1)
    assert.equal(store.getMeeting(m2.id).kbDocs.length, 0)

    // 存为常驻资料包并加载到 m2
    const pack = store.savePackFromMeeting(m1.id, { name: '例会基础包' })
    assert.equal(pack.docCount, 1)
    const applied = store.applyPackToMeeting(m2.id, pack.id)
    assert.equal(applied.addedCount, 1)
    assert.equal(store.getMeeting(m2.id).kbDocs.length, 1)

    const renamed = store.renamePack(pack.id, { name: '青山基础资料包' })
    assert.equal(renamed.name, '青山基础资料包')

    // 删除 m1 应连带删除其临时库，但不影响资料包和 m2 副本
    assert.equal(store.deleteMeeting(m1.id), true)
    assert.equal(store.getMeetingKb(m1.id).docs.length, 0)
    assert.equal(store.getMeetingKb(m2.id).docs.length, 1)
    assert.equal(store.listPacks().length, 1)

    assert.equal(store.deletePack(pack.id), true)
    assert.equal(store.listPacks().length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('End-to-end KB upload, auto-assist streaming, not-found notice, concurrent 2 questions, pin-note, and /ask fusion', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-meeting-kb-e2e-'))
  const store = new MeetingStore(dir)
  store.updateSettings({ kbAssistCooldownSec: 1 })
  const seenAskSystems = []
  const sseEvents = []
  const unsub = store.subscribe((ev) => sseEvents.push(ev))

  let sttTurn = 0
  const sttReplies = [
    '请问这个项目进场开工时间定在哪天？',
    '那食堂每天伙食标准是多少钱？',
    '另外项目总投资备案金额是多少万元？',
  ]

  const mockCtx = {
    get(name) {
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'sys', model: 'fast' }) }
      if (name === 'speechToText') {
        return {
          snapshot: () => ({ providers: [{ id: 'mock', name: 'Mock STT', preparation: { phase: 'ready' } }], selection: null }),
          resolve: (req) => ({ ...req, provider: { info: { id: 'mock' } } }),
          transcribe: async () => {
            const text = sttReplies[Math.min(sttTurn++, sttReplies.length - 1)]
            return { text, audioSeconds: 2, inferenceSeconds: 0.05 }
          },
        }
      }
      if (name === 'llm') {
        return {
          listProviders: () => [{ id: 'sys', name: 'Sys' }],
          listModels: async () => [{ provider: 'sys', id: 'fast', name: 'Fast' }],
          prepareCall: async (cfg) => ({
            config: cfg,
            stream: async ({ system, messages }) => {
              const userPrompt = messages[0].content[0].text
              if (system.includes('会议助手')) {
                const afterQ = (userPrompt.split('当前提问：')[1] || userPrompt)
                const currentPart = afterQ.split('参考资料片段：')[0] || afterQ
                const isMissing = currentPart.includes('伙食标准')
                const isInvest = currentPart.includes('总投资')
                const isManual = currentPart.includes('试产节点')
                const parts = isMissing
                  ? ['问题：食堂每天伙食标准是多少？\n', '答案：资料库没有该资料\n', '出处：无']
                  : isInvest
                    ? ['问题：项目总投资备案金额是多少？\n', '答案：一期总投资备案金额为 8,500 万元。\n', '出处：R1']
                    : isManual
                      ? ['问题：试产节点是什么时候？\n', '答案：计划 2027年9月15日 开始试生产。\n', '出处：R1']
                      : ['问题：项目进场开工日期是什么时候？\n', '答案：项目计划于 2027年3月12日 ', '进场开工，9月15日试生产。\n', '出处：R1, FAKE99']
                return (async function* () {
                  for (const chunk of parts) {
                    await new Promise((r) => setTimeout(r, 25))
                    yield { type: 'text-delta', text: chunk }
                  }
                })()
              }
              seenAskSystems.push(userPrompt)
              return (async function* () {
                yield { type: 'text-delta', text: '根据《总控计划.md》· 正文，项目 2027年3月12日 进场开工。' }
              })()
            },
          }),
        }
      }
      return undefined
    },
  }

  const routes = createMeetingRoutes(mockCtx, store, { getConnection: () => undefined })
  const routeMap = new Map(routes.map((r) => [r.path, r.handler]))
  const server = createServer((req, res) => {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname
    const handler = routeMap.get(pathname)
    if (!handler) {
      res.writeHead(404)
      return res.end('not found')
    }
    handler(req, res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const base = `http://127.0.0.1:${port}/api/meeting-notes`

  try {
    const health = await (await fetch(`${base}/health`)).json()
    assert.equal(health.version, '0.3.0')

    const created = await (await fetch(`${base}/meetings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '开工协调会' }),
    })).json()
    const id = created.meeting.id

    const docContent = '项目总控计划：2027年3月12日进场开工，2027年9月15日试生产。一期总投资备案金额为 8,500 万元。'
    const up = await (await fetch(`${base}/kb/upload`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        meetingId: id,
        files: [{
          name: '总控计划.md',
          mimeType: 'text/markdown',
          contentBase64: Buffer.from(docContent, 'utf8').toString('base64'),
        }],
      }),
    })).json()
    assert.equal(up.ok, true)
    assert.equal(up.results[0].ok, true)
    assert.equal(up.meeting.kbDocs.length, 1)

    // 1) 触发第 1 个问题（存在资料），应立刻出现 searching 占位卡 + 流式 delta + 定稿 answered
    const wav = Buffer.from(encodeWav16k(new Float32Array(16000)))
    const tr1 = await (await fetch(`${base}/transcribe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        meetingId: id,
        audioBase64: wav.toString('base64'),
        startMs: 3000,
        endMs: 5000,
        autoSummarize: false,
      }),
    })).json()
    assert.equal(tr1.ok, true)
    // 立刻检查占位卡是否已在 0ms 落盘
    const immediateAdd = sseEvents.find((e) => e.type === 'assist-added')
    assert.ok(immediateAdd)
    assert.equal(immediateAdd.card.status, 'searching')

    let detail
    for (let i = 0; i < 40; i++) {
      detail = (await (await fetch(`${base}/meetings/detail?id=${encodeURIComponent(id)}`)).json()).meeting
      if (detail.assistCards.length === 1 && detail.assistCards[0].status === 'answered') break
      await new Promise((r) => setTimeout(r, 25))
    }
    assert.equal(detail.assistCards.length, 1)
    const card = detail.assistCards[0]
    assert.equal(card.status, 'answered')
    assert.equal(card.mode, 'auto')
    assert.ok(Number.isFinite(card.latencyMs))
    // 应收到流式 assist-delta 推送
    assert.ok(sseEvents.some((e) => e.type === 'assist-delta' && e.cardId === card.id))
    // 宿主侧应过滤掉编造的 FAKE99，仅保留真实映射的 R1
    assert.equal(card.citations.length, 1)
    assert.equal(card.citations[0].docName, '总控计划.md')

    // 等待超过 1 秒冷却，验证“无资料明确提示 + 2 路并发不漏题”
    await new Promise((r) => setTimeout(r, 1050))
    await fetch(`${base}/transcribe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ meetingId: id, audioBase64: wav.toString('base64'), startMs: 12000, endMs: 14000, autoSummarize: false }),
    })
    await new Promise((r) => setTimeout(r, 1050))
    await fetch(`${base}/transcribe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ meetingId: id, audioBase64: wav.toString('base64'), startMs: 22000, endMs: 24000, autoSummarize: false }),
    })
    for (let i = 0; i < 40; i++) {
      detail = (await (await fetch(`${base}/meetings/detail?id=${encodeURIComponent(id)}`)).json()).meeting
      if (detail.assistCards.length >= 3 && detail.assistCards.every((c) => c.status !== 'searching')) break
      await new Promise((r) => setTimeout(r, 25))
    }
    assert.equal(detail.assistCards.length, 3)
    const missingCard = detail.assistCards.find((c) => c.question.includes('伙食标准'))
    assert.ok(missingCard)
    assert.equal(missingCard.status, 'not_found')
    assert.equal(missingCard.answer, '资料库没有该资料')
    const investCard = detail.assistCards.find((c) => c.question.includes('总投资'))
    assert.ok(investCard)
    assert.equal(investCard.status, 'answered')
    assert.match(investCard.answer, /8,500/)

    // 一键记入笔记
    const pin = await (await fetch(`${base}/kb/assist/mutate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ meetingId: id, cardId: card.id, action: 'pin-note' }),
    })).json()
    assert.equal(pin.ok, true)
    assert.equal(pin.meeting.notes.length, 1)
    assert.match(pin.meeting.notes[0].text, /2027年3月12日/)

    // 手动查资料
    const manual = await (await fetch(`${base}/kb/query`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ meetingId: id, query: '试产节点是什么时候' }),
    })).json()
    assert.equal(manual.ok, true)
    assert.equal(manual.card.mode, 'manual')
    assert.equal(manual.card.status, 'answered')

    // /ask 自动融合参考资料上下文
    const ask = await (await fetch(`${base}/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ meetingId: id, question: '进场开工是什么时候？' }),
    })).json()
    assert.equal(ask.ok, true)
    assert.ok(seenAskSystems[0].includes('[Local Reference Documents'))
    assert.ok(seenAskSystems[0].includes('总控计划.md'))

    // Markdown 导出应包含会中资料速答
    const mdText = await (await fetch(`${base}/export?id=${encodeURIComponent(id)}&format=md`)).text()
    assert.match(mdText, /## In-Meeting Reference Q&A/)
  } finally {
    unsub()
    server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Prebuilt KB index benchmark (120 chunks) stays under 10ms per query and filters mic-check noise', () => {
  const filler = '星海科技项目推进例会纪要涉及设计审查、采购招标、施工组织、安全环保等常规流程说明。'.repeat(10)
  const docs = []
  for (let i = 1; i <= 120; i++) {
    const body = i === 73
      ? '关键设备参数：华东制造 2200/1800 铸轧机设计产能 8 万吨/年，主电机功率 400kW。'
      : `${filler} 条目编号 ${i}`
    docs.push({
      id: `bench_${i}`,
      name: `资料_${i}.md`,
      chunks: chunkDocumentSections(`bench_${i}`, `资料_${i}.md`, [{ label: '正文', text: body }]),
    })
  }

  const tBuild0 = performance.now()
  const idx = createKbSearchIndex(docs)
  const buildMs = performance.now() - tBuild0

  const queries = [
    '铸轧机设计产能多少？',
    '主电机功率多大？',
    '华东制造 2200 参数是什么？',
    '条目编号 73 写了啥？',
    '合同违约金比例是多少？',
  ]
  const tSearch0 = performance.now()
  let firstHitDoc = ''
  for (let r = 0; r < 20; r++) {
    const res = selectKbContextFromIndex(idx, queries[r % queries.length], { directLimitChars: 3_500, topK: 4, maxContextChars: 3_200 })
    if (r === 0) firstHitDoc = res.refs[0]?.docId || ''
  }
  const avgSearchMs = (performance.now() - tSearch0) / 20
  assert.equal(firstHitDoc, 'bench_73')
  assert.ok(avgSearchMs < 10, `Expected <10ms avg search, got ${avgSearchMs.toFixed(2)}ms`)
  console.log(`[bench] 120 chunks build=${buildMs.toFixed(2)}ms, avgSearch=${avgSearchMs.toFixed(2)}ms`)

  // 麦克风试音/寒暄噪音过滤
  assert.equal(detectQuestionSignal([{ startMs: 0, endMs: 1500, text: '喂，能听得到吗？' }], idx.vocab).shouldCheck, false)
  assert.equal(detectQuestionSignal([{ startMs: 0, endMs: 1500, text: '铸轧机设计产能多少？' }], idx.vocab).shouldCheck, true)
})

test('Remote KB API client + store masking + 0-local-file live auto-assist + merge + empty not-found', async () => {
  const seenRequests = []
  let forceEmpty = false

  const remoteKbServer = createServer(async (req, res) => {
    const auth = req.headers.authorization || ''
    const apiKey = req.headers['x-api-key'] || ''
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    seenRequests.push({ method: req.method, path: url.pathname, auth, apiKey })

    if (auth !== 'Bearer rkb-secret-token-8888' && apiKey !== 'rkb-secret-token-8888') {
      res.writeHead(401, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ detail: 'Unauthorized' }))
    }

    if (req.method === 'GET' && url.pathname === '/ro-api/v1/kb/stats') {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ document_count: 18, chunk_count: 420 }))
    }

    if (req.method === 'POST' && (url.pathname === '/ro-api/v1/kb/search' || url.pathname === '/custom/search')) {
      let bodyStr = ''
      for await (const chunk of req) bodyStr += chunk
      const parsed = JSON.parse(bodyStr || '{}')
      res.writeHead(200, { 'content-type': 'application/json' })
      if (forceEmpty || String(parsed.query || '').includes('班车')) {
        return res.end(JSON.stringify({ hits: [] }))
      }
      return res.end(JSON.stringify({
        hits: [
          {
            knowledge_id: 'kb_001',
            file_name: '知识_自动摘要.md',
            content: '这条AI生成文件必须被过滤掉。',
            score: 0.99,
          },
          {
            knowledge_id: 'kb_002',
            file_name: '土地挂牌公告.pdf',
            page: 3,
            content: '园区公告要求竞买保证金可自 2027年06月15日 起缴纳，金额为 1500 万元。',
            score: 0.91,
          },
        ],
      }))
    }

    res.writeHead(404)
    res.end('not found')
  })
  await new Promise((resolve) => remoteKbServer.listen(0, '127.0.0.1', resolve))
  const rkbPort = remoteKbServer.address().port
  const baseUrl = `http://127.0.0.1:${rkbPort}/ro-api`

  // 1) URL 推导与直连测试（无密钥泄露）
  assert.equal(resolveRemoteKbUrls(baseUrl).searchUrl, `${baseUrl}/v1/kb/search`)
  assert.equal(resolveRemoteKbUrls(baseUrl).statsUrl, `${baseUrl}/v1/kb/stats`)
  assert.equal(resolveRemoteKbUrls(`http://127.0.0.1:${rkbPort}/custom/search`).searchUrl, `http://127.0.0.1:${rkbPort}/custom/search`)

  const dir = mkdtempSync(join(tmpdir(), 'dsh-meeting-rkb-'))
  const store = new MeetingStore(dir)
  const pubSettings = store.updateSettings({
    kbAssistCooldownSec: 1,
    remoteKbEnabled: true,
    remoteKbUrl: baseUrl,
    remoteKbApiKey: 'rkb-secret-token-8888',
    remoteKbMode: 'hybrid',
    remoteKbTopK: 5,
    remoteKbPriority: 'merge',
  })
  assert.equal(pubSettings.remoteKbApiKey, undefined)
  assert.equal(pubSettings.remoteKbHasKey, true)
  assert.equal(pubSettings.remoteKbApiKeyHint, '****8888')

  const testRes = await testRemoteKb(store.getSettings())
  assert.equal(testRes.ok, true)
  assert.match(testRes.message, /文档 18 份/)
  assert.match(testRes.message, /分块 420 条/)
  assert.ok(!JSON.stringify(testRes).includes('rkb-secret-token-8888'))

  // 过滤 知识_*.md 验证
  const directHits = await searchRemoteKb(store.getSettings(), '保证金')
  assert.equal(directHits.length, 1)
  assert.equal(directHits[0].docName, '土地挂牌公告.pdf')
  assert.equal(directHits[0].source, 'remote_kb')

  // 2) 端到端路由：0 本地文件时依然可自动查远程知识库；本地+远程 merge 归因；空结果写「资料库没有该资料」
  let sttTurn = 0
  const sttMsgs = [
    '土地挂牌保证金什么时候可以开始交？',
    '公司班车每天几点发车？',
    '保证金金额和本地计划开工日期分别是什么？',
  ]
  const mockCtx = {
    get(name) {
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'sys', model: 'fast' }) }
      if (name === 'speechToText') {
        return {
          snapshot: () => ({ providers: [{ id: 'mock', name: 'Mock', preparation: { phase: 'ready' } }], selection: null }),
          resolve: (req) => ({ ...req, provider: { info: { id: 'mock' } } }),
          transcribe: async () => ({ text: sttMsgs[Math.min(sttTurn++, sttMsgs.length - 1)], audioSeconds: 2, inferenceSeconds: 0.05 }),
        }
      }
      if (name === 'llm') {
        return {
          listProviders: () => [{ id: 'sys', name: 'Sys' }],
          listModels: async () => [{ provider: 'sys', id: 'fast', name: 'Fast' }],
          prepareCall: async (cfg) => ({
            config: cfg,
            stream: async ({ messages }) => {
              const prompt = messages[0].content[0].text
              const hasLocal = prompt.includes('本地总控.md')
              const reply = hasLocal
                ? '问题：保证金金额和本地计划开工日期分别是多少？\n答案：保证金 1500 万元，计划 2027年3月12日 进场开工。\n出处：R1, R2'
                : '问题：土地挂牌保证金什么时候可以开始交？\n答案：可自 2027年06月15日 起缴纳，金额 1500 万元。\n出处：R1'
              return (async function* () {
                yield { type: 'text-delta', text: reply }
              })()
            },
          }),
        }
      }
      return undefined
    },
  }

  const routes = createMeetingRoutes(mockCtx, store, { getConnection: () => undefined })
  const routeMap = new Map(routes.map((r) => [r.path, r.handler]))
  const hostServer = createServer((req, res) => {
    const handler = routeMap.get(new URL(req.url || '/', 'http://127.0.0.1').pathname)
    if (!handler) {
      res.writeHead(404)
      return res.end('not found')
    }
    handler(req, res)
  })
  await new Promise((resolve) => hostServer.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${hostServer.address().port}/api/meeting-notes`

  try {
    // 测试连接路由不泄露 Key
    const apiTest = await (await fetch(`${base}/kb/test-remote-kb`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ remoteKbUrl: baseUrl }),
    })).json()
    assert.equal(apiTest.ok, true)
    assert.ok(!JSON.stringify(apiTest).includes('rkb-secret-token-8888'))

    const created = await (await fetch(`${base}/meetings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '远程库测试会' }),
    })).json()
    const id = created.meeting.id
    const wav = Buffer.from(encodeWav16k(new Float32Array(16000)))

    // A) 0 本地文件 + 启用远程知识库 -> 自动出答且 source === 'remote_kb'
    await fetch(`${base}/transcribe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ meetingId: id, audioBase64: wav.toString('base64'), startMs: 1000, endMs: 3000, autoSummarize: false }),
    })
    let detail
    for (let i = 0; i < 40; i++) {
      detail = (await (await fetch(`${base}/meetings/detail?id=${encodeURIComponent(id)}`)).json()).meeting
      if (detail.assistCards.length === 1 && detail.assistCards[0].status === 'answered') break
      await new Promise((r) => setTimeout(r, 25))
    }
    assert.equal(detail.assistCards[0].citations[0].source, 'remote_kb')
    assert.equal(detail.assistCards[0].citations[0].docName, '土地挂牌公告.pdf')

    // B) 远程返回空 hits -> 秒回「资料库没有该资料」
    await new Promise((r) => setTimeout(r, 1050))
    await fetch(`${base}/transcribe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ meetingId: id, audioBase64: wav.toString('base64'), startMs: 10000, endMs: 12000, autoSummarize: false }),
    })
    for (let i = 0; i < 40; i++) {
      detail = (await (await fetch(`${base}/meetings/detail?id=${encodeURIComponent(id)}`)).json()).meeting
      if (detail.assistCards.length === 2 && detail.assistCards.every((c) => c.status !== 'searching')) break
      await new Promise((r) => setTimeout(r, 25))
    }
    const emptyCard = detail.assistCards.find((c) => c.question.includes('班车'))
    assert.ok(emptyCard)
    assert.equal(emptyCard.status, 'not_found')
    assert.equal(emptyCard.answer, '资料库没有该资料')

    // C) 上传 1 份本地文件，测试 merge 同时融合本地与远程来源
    await fetch(`${base}/kb/upload`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        meetingId: id,
        files: [{
          name: '本地总控.md',
          mimeType: 'text/markdown',
          contentBase64: Buffer.from('计划 2027年3月12日 进场开工。', 'utf8').toString('base64'),
        }],
      }),
    })
    await new Promise((r) => setTimeout(r, 1050))
    await fetch(`${base}/transcribe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ meetingId: id, audioBase64: wav.toString('base64'), startMs: 20000, endMs: 22000, autoSummarize: false }),
    })
    for (let i = 0; i < 40; i++) {
      detail = (await (await fetch(`${base}/meetings/detail?id=${encodeURIComponent(id)}`)).json()).meeting
      if (detail.assistCards.length === 3 && detail.assistCards.every((c) => c.status !== 'searching')) break
      await new Promise((r) => setTimeout(r, 25))
    }
    const mergeCard = detail.assistCards.find((c) => c.question.includes('开工日期'))
    assert.ok(mergeCard)
    assert.ok(mergeCard.citations.some((c) => c.source === 'local' && c.docName === '本地总控.md'))
    assert.ok(mergeCard.citations.some((c) => c.source === 'remote_kb' && c.docName === '土地挂牌公告.pdf'))
    assert.ok(seenRequests.length >= 4)
  } finally {
    hostServer.close()
    remoteKbServer.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Pinyin homophone correction, dual-channel BM25 retrieval, STT hotword passthrough & fallback, and LLM term hints', async () => {
  // 1) 拼音映射与模糊音归一化校验
  assert.equal(charToPinyin('铸'), charToPinyin('注'))
  assert.equal(charToPinyin('注'), charToPinyin('主'))
  assert.equal(charToPinyin('轧'), charToPinyin('闸'))
  assert.equal(charToPinyin('闸'), charToPinyin('扎'))
  assert.equal(charToPinyin('盂'), charToPinyin('于'))
  assert.equal(charToPinyin('于'), charToPinyin('余'))
  assert.equal(charToPinyin('地'), charToPinyin('底'))
  assert.equal(charToPinyin('勘'), charToPinyin('看'))
  assert.equal(charToPinyin('铝'), charToPinyin('绿'))
  assert.equal(charToPinyin('绿'), charToPinyin('滤'))
  assert.equal(charToPinyin('铬'), charToPinyin('格'))
  assert.deepEqual(textToPinyinList('铸轧机'), ['zhu', 'zha', 'ji'])
  assert.equal(toFuzzyPinyin('zhu'), toFuzzyPinyin('zu'))
  assert.equal(toFuzzyPinyin('zhan'), toFuzzyPinyin('zhang'))

  // 2) 自动专词提取 + 同音秒纠（不误改日常词语）
  const docs = [
    {
      id: 'd1',
      name: '青山基地技术方案.md',
      chunks: chunkDocumentSections('d1', '青山基地技术方案.md', [{
        label: '正文',
        text: '星海科技采购华东制造 2200/1800 铸轧机与 AlphaMill 连铸连轧机，目前地勘工作已进入收尾阶段。铸轧机报价 3200 万元，青山基地地勘报告下周出。',
      }]),
    },
  ]
  const terms = extractDomainTerms({
    title: '青山铸轧机地勘协调会',
    docs,
    glossaryText: '星还科技=星海科技',
    maxTerms: 40,
  })
  assert.ok(terms.includes('星海科技'))
  assert.ok(terms.includes('铸轧机'))
  assert.ok(terms.includes('青山'))
  assert.ok(terms.includes('地勘'))
  assert.ok(terms.includes('AlphaMill'))

  const tCorr0 = performance.now()
  const fixed = correctTranscriptWithDomainTerms(
    '今天星还科技的清山项目底勘报告出了，alpha mill 和注闸机报价多少？',
    terms,
  )
  const corrMs = performance.now() - tCorr0
  assert.match(fixed, /星海科技/)
  assert.match(fixed, /青山/)
  assert.match(fixed, /地勘/)
  assert.match(fixed, /AlphaMill/)
  assert.match(fixed, /铸轧机/)
  assert.ok(corrMs < 2, `Expected homophone correction < 2ms, got ${corrMs.toFixed(3)}ms`)
  console.log(`[bench] homophone correction=${corrMs.toFixed(3)}ms`)

  // 日常高频词保护：不应被误改
  const dailySentence = '我们主要核对一下方案进度，时间安排没有问题。'
  assert.equal(correctTranscriptWithDomainTerms(dailySentence, terms), dailySentence)

  // 3) 双通道 BM25（汉字 + 拼音）：用错别字查询仍 100% 命中目标文档
  const filler = '常规行政管理、安全教育、考勤制度与会议室预订说明。'.repeat(18)
  const bigDocs = []
  for (let i = 1; i <= 120; i++) {
    const body = i === 58
      ? '青山一期铸轧机设备报价 3200 万元，地勘最新进展已完成 80%。'
      : `${filler} 序号${i}`
    bigDocs.push({
      id: `py_${i}`,
      name: `资料_${i}.md`,
      chunks: chunkDocumentSections(`py_${i}`, `资料_${i}.md`, [{ label: '正文', text: body }]),
    })
  }
  const pyIndex = createKbSearchIndex(bigDocs)
  const tPy0 = performance.now()
  let typoHit1 = ''
  let typoHit2 = ''
  for (let r = 0; r < 10; r++) {
    const r1 = selectKbContextFromIndex(pyIndex, '注闸机报价多少', { directLimitChars: 3_500, topK: 4 })
    const r2 = selectKbContextFromIndex(pyIndex, '清山底勘进展', { directLimitChars: 3_500, topK: 4 })
    if (r === 0) {
      typoHit1 = r1.refs[0]?.docId || ''
      typoHit2 = r2.refs[0]?.docId || ''
    }
  }
  const avgDualMs = (performance.now() - tPy0) / 20
  assert.equal(typoHit1, 'py_58')
  assert.equal(typoHit2, 'py_58')
  assert.ok(avgDualMs < 5, `Expected dual-channel BM25 < 5ms, got ${avgDualMs.toFixed(2)}ms`)
  console.log(`[bench] dual-channel BM25 (120 chunks) avgSearch=${avgDualMs.toFixed(2)}ms`)

  // 4) STT 热词透传 + 严格校验引擎安全回退
  const seenPrompts = []
  const sttPassCtx = {
    get(name) {
      if (name === 'speechToText') {
        return {
          snapshot: () => ({ providers: [], selection: null }),
          resolve: (req) => {
            seenPrompts.push(req.prompt)
            return { ...req, provider: { info: { id: 'mock-hotword' } } }
          },
          transcribe: async () => ({ text: '清山注闸机怎么样', audioSeconds: 1, inferenceSeconds: 0.05 }),
        }
      }
      return undefined
    },
  }
  const wav = Buffer.from(encodeWav16k(new Float32Array(16000)))
  const sttRes = await transcribeAudioChunk(sttPassCtx, wav, { domainTerms: terms })
  assert.ok(seenPrompts[0] && seenPrompts[0].includes('铸轧机'))
  assert.equal(sttRes.text, '青山铸轧机怎么样')

  // 模拟严格拒绝 prompt 字段的语音引擎 -> 自动回退
  let fallbackCalls = 0
  const sttStrictCtx = {
    get(name) {
      if (name === 'speechToText') {
        return {
          snapshot: () => ({ providers: [], selection: null }),
          resolve: (req) => {
            fallbackCalls += 1
            if ('prompt' in req) throw new Error('Unexpected field prompt')
            return { ...req, provider: { info: { id: 'strict-stt' } } }
          },
          transcribe: async () => ({ text: '底勘已启动', audioSeconds: 1, inferenceSeconds: 0.05 }),
        }
      }
      return undefined
    },
  }
  const strictRes = await transcribeAudioChunk(sttStrictCtx, wav, { domainTerms: terms })
  assert.equal(fallbackCalls, 2)
  assert.equal(strictRes.text, '地勘已启动')

  // 5) LLM Prompt 包含专有名词提示
  const seenUserPrompts = []
  const llmCtx = {
    get(name) {
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'sys', model: 'fast' }) }
      if (name === 'llm') {
        return {
          prepareCall: async (cfg) => ({
            config: cfg,
            stream: async ({ messages }) => {
              seenUserPrompts.push(messages[0].content[0].text)
              return (async function* () {
                yield { type: 'text-delta', text: '回答内容' }
              })()
            },
          }),
        }
      }
      return undefined
    },
  }
  await askAboutMeeting(
    llmCtx,
    { id: 'm', title: 'Test', durationMs: 5000, segments: [], notes: [], qa: [] },
    '注闸机进展',
    { domainTerms: terms },
  )
  assert.ok(seenUserPrompts[0].includes('已知专有名词：'))
  assert.ok(seenUserPrompts[0].includes('铸轧机'))
})

test('Proactive high-recall mode treats implicit leader statements as queries while filtering filler chatter', async () => {
  const vocab = new Set(['铸轧机', '地勘', '产能', '报价'])

  // 1) 默认 proactive 模式：不带问号的领导陈述句均应放行触发
  assert.equal(detectQuestionSignal([{ startMs: 0, endMs: 2000, text: '二期产能跟一期好像有点变化' }], vocab).shouldCheck, true)
  assert.equal(detectQuestionSignal([{ startMs: 0, endMs: 2000, text: '地勘那边进展不太清楚' }], vocab).shouldCheck, true)
  assert.equal(detectQuestionSignal([{ startMs: 0, endMs: 2000, text: '把铸轧机报价和交期核一下' }], vocab).shouldCheck, true)
  // 即使不命中本地词表（比如仅连远程知识库），>= 6 字的实质陈述句也放行
  assert.equal(detectQuestionSignal([{ startMs: 0, endMs: 2000, text: '上个月安全生产费用支出偏高' }], new Set()).shouldCheck, true)

  // 2) 纯寒暄/短应答/试音噪音仍被准确拦截
  assert.equal(detectQuestionSignal([{ startMs: 0, endMs: 1200, text: '好的没问题' }], vocab).shouldCheck, false)
  assert.equal(detectQuestionSignal([{ startMs: 0, endMs: 1200, text: '谢谢大家' }], vocab).shouldCheck, false)
  assert.equal(detectQuestionSignal([{ startMs: 0, endMs: 1200, text: '嗯嗯' }], vocab).shouldCheck, false)
  assert.equal(detectQuestionSignal([{ startMs: 0, endMs: 1200, text: '喂，能听得到吗？' }], vocab).shouldCheck, false)

  // 3) 保守 balanced 模式：纯陈述句不触发，显式问句正常触发
  assert.equal(detectQuestionSignal([{ startMs: 0, endMs: 2000, text: '上个月安全生产费用支出偏高' }], vocab, { sensitivity: 'balanced' }).shouldCheck, false)
  assert.equal(detectQuestionSignal([{ startMs: 0, endMs: 2000, text: '二期产能到底是多少？' }], vocab, { sensitivity: 'balanced' }).shouldCheck, true)

  // 4) 端到端 HTTP 验证：领导随口一句无问号陈述句也能自动出答案
  const dir = mkdtempSync(join(tmpdir(), 'dsh-meeting-proactive-'))
  const store = new MeetingStore(dir)
  store.updateSettings({ kbAssistCooldownSec: 1 })
  const mockCtx = {
    get(name) {
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'sys', model: 'fast' }) }
      if (name === 'speechToText') {
        return {
          snapshot: () => ({ providers: [{ id: 'mock', name: 'Mock', preparation: { phase: 'ready' } }], selection: null }),
          resolve: (req) => ({ ...req, provider: { info: { id: 'mock' } } }),
          transcribe: async () => ({ text: '刚才说那个交付周期我记不太清了', audioSeconds: 2, inferenceSeconds: 0.05 }),
        }
      }
      if (name === 'llm') {
        return {
          listProviders: () => [{ id: 'sys', name: 'Sys' }],
          listModels: async () => [{ provider: 'sys', id: 'fast', name: 'Fast' }],
          prepareCall: async (cfg) => ({
            config: cfg,
            stream: async () => (async function* () {
              yield { type: 'text-delta', text: '问题：设备交付周期是多久？\n答案：核心设备交付周期为 180 天。\n出处：R1' }
            })(),
          }),
        }
      }
      return undefined
    },
  }
  const routes = createMeetingRoutes(mockCtx, store, { getConnection: () => undefined })
  const routeMap = new Map(routes.map((r) => [r.path, r.handler]))
  const server = createServer((req, res) => {
    const handler = routeMap.get(new URL(req.url || '/', 'http://127.0.0.1').pathname)
    if (!handler) {
      res.writeHead(404)
      return res.end('not found')
    }
    handler(req, res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}/api/meeting-notes`

  try {
    const created = await (await fetch(`${base}/meetings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '周例会' }),
    })).json()
    const id = created.meeting.id
    await fetch(`${base}/kb/upload`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        meetingId: id,
        files: [{
          name: '技术合同.md',
          mimeType: 'text/markdown',
          contentBase64: Buffer.from('核心设备交付周期为 180 天，质保期 24 个月。', 'utf8').toString('base64'),
        }],
      }),
    })
    const wav = Buffer.from(encodeWav16k(new Float32Array(16000)))
    await fetch(`${base}/transcribe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ meetingId: id, audioBase64: wav.toString('base64'), startMs: 1000, endMs: 3000, autoSummarize: false }),
    })
    let detail
    for (let i = 0; i < 40; i++) {
      detail = (await (await fetch(`${base}/meetings/detail?id=${encodeURIComponent(id)}`)).json()).meeting
      if (detail.assistCards.length === 1 && detail.assistCards[0].status === 'answered') break
      await new Promise((r) => setTimeout(r, 25))
    }
    assert.equal(detail.assistCards.length, 1)
    assert.equal(detail.assistCards[0].status, 'answered')
    assert.match(detail.assistCards[0].answer, /180 天/)

    // 5) 验证暂停与结束会议后仍可续录本场（清空 endedAt 且保留时长、逐字稿与参考资料）
    const paused = await (await fetch(`${base}/meetings/update`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, status: 'paused', durationMs: 5500 }),
    })).json()
    assert.equal(paused.meeting.status, 'paused')
    assert.equal(paused.meeting.durationMs, 5500)

    const ended = await (await fetch(`${base}/meetings/update`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, status: 'completed', durationMs: 6000 }),
    })).json()
    assert.equal(ended.meeting.status, 'completed')
    assert.ok(ended.meeting.endedAt)

    const resumed = await (await fetch(`${base}/meetings/update`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, status: 'recording' }),
    })).json()
    assert.equal(resumed.meeting.status, 'recording')
    assert.equal(resumed.meeting.endedAt, null)
    assert.equal(resumed.meeting.durationMs, 6000)
    assert.equal(resumed.meeting.segments.length, 1)
    assert.equal(resumed.meeting.kbDocs.length, 1)
  } finally {
    server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Dual remote KB parallel search, legacy migration, per-source key masking, and fault tolerance', async () => {
  let failServerA = false
  let seenUnknownAuth = ''
  const serverA = createServer(async (req, res) => {
    const auth = req.headers.authorization || ''
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (req.method === 'GET' && url.pathname === '/api/v1/kb/stats') {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ document_count: 5 }))
    }
    if (failServerA) {
      res.writeHead(500, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: 'simulated outage' }))
    }
    if (auth !== 'Bearer secret-key-AAAA') {
      res.writeHead(401, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ detail: 'Unauthorized' }))
    }
    for await (const _ of req) {}
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      hits: [{
        knowledge_id: 'a1',
        file_name: '设备参数表.pdf',
        page: 2,
        content: '主轧机电机额定功率为 450kW。',
        score: 0.93,
      }],
    }))
  })
  const serverB = createServer(async (req, res) => {
    const auth = req.headers.authorization || ''
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (req.method === 'GET' && url.pathname === '/api/v1/kb/stats') {
      seenUnknownAuth = auth
      if (auth !== 'Bearer secret-key-BBBB') {
        res.writeHead(401, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ detail: 'Unauthorized' }))
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ document_count: 9 }))
    }
    if (auth !== 'Bearer secret-key-BBBB') {
      res.writeHead(401, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ detail: 'Unauthorized' }))
    }
    for await (const _ of req) {}
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      hits: [{
        knowledge_id: 'b1',
        file_name: '项目工期批复.pdf',
        page: 1,
        content: '环评批复计划于 2027年5月20日 前取得。',
        score: 0.89,
      }],
    }))
  })
  await new Promise((r) => serverA.listen(0, '127.0.0.1', r))
  await new Promise((r) => serverB.listen(0, '127.0.0.1', r))
  const urlA = `http://127.0.0.1:${serverA.address().port}/api`
  const urlB = `http://127.0.0.1:${serverB.address().port}/api`

  const dir = mkdtempSync(join(tmpdir(), 'dsh-meeting-dual-rkb-'))
  try {
    // 1) 验证旧单源 settings.json 自动平滑迁移为 remoteKbSources[0]
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({
      remoteKbEnabled: true,
      remoteKbUrl: urlA,
      remoteKbApiKey: 'secret-key-AAAA',
      remoteKbAuthHeader: 'Authorization',
      remoteKbMode: 'hybrid',
      remoteKbTopK: 4,
    }), 'utf8')
    const store = new MeetingStore(dir)
    const migrated = store.getSettings()
    assert.equal(migrated.remoteKbSources.length, 1)
    assert.equal(migrated.remoteKbSources[0].id, 'rkb_default')
    assert.equal(migrated.remoteKbSources[0].url, urlA)
    assert.equal(migrated.remoteKbSources[0].apiKey, 'secret-key-AAAA')

    // 2) 添加第二个源（库B），保留库A已有密钥，对外脱敏绝不泄露明文
    const pub = store.updateSettings({
      kbAssistCooldownSec: 1,
      remoteKbSources: [
        { id: 'rkb_default', name: '库A', enabled: true, url: urlA, authHeader: 'Authorization', mode: 'hybrid', topK: 4 },
        { id: 'rkb_second', name: '库B', enabled: true, url: urlB, apiKey: 'secret-key-BBBB', authHeader: 'Authorization', mode: 'hybrid', topK: 4 },
      ],
    })
    assert.equal(pub.remoteKbSources.length, 2)
    assert.equal(pub.remoteKbSources[0].apiKey, undefined)
    assert.equal(pub.remoteKbSources[0].hasKey, true)
    assert.equal(pub.remoteKbSources[0].apiKeyHint, '****AAAA')
    assert.equal(pub.remoteKbSources[1].apiKey, undefined)
    assert.equal(pub.remoteKbSources[1].hasKey, true)
    assert.equal(pub.remoteKbSources[1].apiKeyHint, '****BBBB')
    assert.equal(pub.remoteKbEnabled, true)

    // 3) 端到端并行命中库A + 库B，且库A 500 宕机时库B依然正常返回
    let turn = 0
    const msgs = ['主轧机电机功率和环评批复时间分别是什么？', '环评批复哪天取得？']
    const mockCtx = {
      get(name) {
        if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'sys', model: 'fast' }) }
        if (name === 'speechToText') {
          return {
            snapshot: () => ({ providers: [{ id: 'mock', name: 'Mock', preparation: { phase: 'ready' } }], selection: null }),
            resolve: (req) => ({ ...req, provider: { info: { id: 'mock' } } }),
            transcribe: async () => ({ text: msgs[Math.min(turn++, msgs.length - 1)], audioSeconds: 2, inferenceSeconds: 0.05 }),
          }
        }
        if (name === 'llm') {
          return {
            listProviders: () => [{ id: 'sys', name: 'Sys' }],
            listModels: async () => [{ provider: 'sys', id: 'fast', name: 'Fast' }],
            prepareCall: async (cfg) => ({
              config: cfg,
              stream: async ({ messages }) => {
                const prompt = messages[0].content[0].text
                const both = prompt.includes('[库A]') && prompt.includes('[库B]')
                const reply = both
                  ? '问题：电机功率与环评时间？\n答案：功率 450kW，环评 2027年5月20日 前取得。\n出处：R1, R2'
                  : '问题：环评时间？\n答案：环评批复计划 2027年5月20日 前取得。\n出处：R1'
                return (async function* () {
                  yield { type: 'text-delta', text: reply }
                })()
              },
            }),
          }
        }
        return undefined
      },
    }

    const routes = createMeetingRoutes(mockCtx, store, { getConnection: () => undefined })
    const routeMap = new Map(routes.map((r) => [r.path, r.handler]))
    const hostServer = createServer((req, res) => {
      const handler = routeMap.get(new URL(req.url || '/', 'http://127.0.0.1').pathname)
      if (!handler) {
        res.writeHead(404)
        return res.end('not found')
      }
      handler(req, res)
    })
    await new Promise((r) => hostServer.listen(0, '127.0.0.1', r))
    const base = `http://127.0.0.1:${hostServer.address().port}/api/meeting-notes`

    try {
      // 未保存新 sourceId 测试不应把库A的密钥发给库B URL
      const unsavedTest = await (await fetch(`${base}/kb/test-remote-kb`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sourceId: 'rkb_brand_new', remoteKbUrl: urlB }),
      })).json()
      assert.equal(unsavedTest.ok, false)
      assert.equal(seenUnknownAuth, '')

      // 已保存库B测试应正常使用库B自身密钥且不回显
      const savedBTest = await (await fetch(`${base}/kb/test-remote-kb`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sourceId: 'rkb_second' }),
      })).json()
      assert.equal(savedBTest.ok, true)
      assert.ok(!JSON.stringify(savedBTest).includes('secret-key-BBBB'))

      const created = await (await fetch(`${base}/meetings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: '双库并行会' }),
      })).json()
      const id = created.meeting.id
      const wav = Buffer.from(encodeWav16k(new Float32Array(16000)))

      await fetch(`${base}/transcribe`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ meetingId: id, audioBase64: wav.toString('base64'), startMs: 1000, endMs: 3000, autoSummarize: false }),
      })
      let detail
      for (let i = 0; i < 40; i++) {
        detail = (await (await fetch(`${base}/meetings/detail?id=${encodeURIComponent(id)}`)).json()).meeting
        if (detail.assistCards.length === 1 && detail.assistCards[0].status === 'answered') break
        await new Promise((r) => setTimeout(r, 25))
      }
      assert.equal(detail.assistCards[0].citations.length, 2)
      assert.ok(detail.assistCards[0].citations.some((c) => c.sourceName === '库A' && c.docName === '设备参数表.pdf'))
      assert.ok(detail.assistCards[0].citations.some((c) => c.sourceName === '库B' && c.docName === '项目工期批复.pdf'))

      // 模拟库A宕机 500 -> 库B仍正常工作不崩溃
      failServerA = true
      const resilient = await searchMultipleRemoteKbs(store.getSettings().remoteKbSources, '环评批复')
      assert.equal(resilient.activeCount, 2)
      assert.equal(resilient.errors.length, 1)
      assert.equal(resilient.errors[0].sourceName, '库A')
      assert.equal(resilient.hits.length, 1)
      assert.equal(resilient.hits[0].sourceName, '库B')

      await new Promise((r) => setTimeout(r, 1050))
      await fetch(`${base}/transcribe`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ meetingId: id, audioBase64: wav.toString('base64'), startMs: 12000, endMs: 14000, autoSummarize: false }),
      })
      for (let i = 0; i < 40; i++) {
        detail = (await (await fetch(`${base}/meetings/detail?id=${encodeURIComponent(id)}`)).json()).meeting
        if (detail.assistCards.length === 2 && detail.assistCards.every((c) => c.status !== 'searching')) break
        await new Promise((r) => setTimeout(r, 25))
      }
      const fallbackB = detail.assistCards.find((c) => c.question.includes('环评时间'))
      assert.ok(fallbackB)
      assert.equal(fallbackB.status, 'answered')
      assert.equal(fallbackB.citations[0].sourceName, '库B')
    } finally {
      hostServer.close()
    }
  } finally {
    serverA.close()
    serverB.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Web search fallback runs only on KB miss, streams notice, cites clickable URLs, and masks API key', async () => {
  let webCallCount = 0
  const webServer = createServer(async (req, res) => {
    webCallCount += 1
    let raw = ''
    for await (const chunk of req) raw += chunk
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const auth = req.headers.authorization || ''
    if (auth !== 'Bearer web-secret-7777') {
      res.writeHead(401, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: 'Unauthorized' }))
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    if (url.pathname === '/bocha') {
      return res.end(JSON.stringify({
        data: {
          webPages: {
            value: [{
              name: '铝材行业公开标准',
              url: 'https://standards.example.org/aluminum-density',
              summary: '工业纯铝在常温下的密度约为 2.7 g/cm³。',
            }],
          },
        },
      }))
    }
    const body = JSON.parse(raw || '{}')
    res.end(JSON.stringify({
      results: [{
        title: '公开百科参考',
        url: 'https://info.example.org/gb-standard',
        snippet: `针对「${body.query || ''}」的公开资料：工业纯铝常温密度约为 2.7 g/cm³。`,
      }],
    }))
  })
  await new Promise((r) => webServer.listen(0, '127.0.0.1', r))
  const webPort = webServer.address().port
  const customWebUrl = `http://127.0.0.1:${webPort}/search`
  const bochaWebUrl = `http://127.0.0.1:${webPort}/bocha`

  // 校验 bocha 协议解析
  const bochaRes = await searchWeb({
    webSearchProvider: 'bocha',
    webSearchUrl: bochaWebUrl,
    webSearchApiKey: 'web-secret-7777',
    webSearchTopK: 3,
  }, '纯铝密度是多少')
  assert.equal(bochaRes.engine, 'bocha')
  assert.equal(bochaRes.hits[0].url, 'https://standards.example.org/aluminum-density')
  webCallCount = 0

  const dir = mkdtempSync(join(tmpdir(), 'dsh-meeting-web-fallback-'))
  const store = new MeetingStore(dir)
  const pub = store.updateSettings({
    kbAssistCooldownSec: 1,
    webSearchEnabled: true,
    webSearchProvider: 'custom',
    webSearchUrl: customWebUrl,
    webSearchApiKey: 'web-secret-7777',
    webSearchTopK: 3,
  })
  assert.equal(pub.webSearchApiKey, undefined)
  assert.equal(pub.webSearchHasKey, true)
  assert.equal(pub.webSearchApiKeyHint, '****7777')

  const sseEvents = []
  const unsub = store.subscribe((ev) => sseEvents.push(ev))

  const mockCtx = {
    get(name) {
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'sys', model: 'fast' }) }
      if (name === 'llm') {
        return {
          listProviders: () => [{ id: 'sys', name: 'Sys' }],
          listModels: async () => [{ provider: 'sys', id: 'fast', name: 'Fast' }],
          prepareCall: async (cfg) => ({
            config: cfg,
            stream: async ({ system, messages }) => {
              const prompt = messages[0].content[0].text
              const afterQ = prompt.split('当前提问：')[1] || prompt
              const currentQ = afterQ.split('参考资料片段：')[0] || afterQ
              let reply
              if (system.includes('公开互联网搜索')) {
                reply = '问题：工业纯铝密度是多少？\n答案：工业纯铝在常温下的密度约为 2.7 g/cm³。\n出处：W1'
              } else if (currentQ.includes('开工日期')) {
                reply = '问题：开工日期是什么时候？\n答案：内部计划 2027年3月12日 进场开工。\n出处：R1'
              } else {
                reply = '问题：工业纯铝密度是多少？\n答案：资料库没有该资料\n出处：无'
              }
              return (async function* () {
                yield { type: 'text-delta', text: reply }
              })()
            },
          }),
        }
      }
      return undefined
    },
  }
  const routes = createMeetingRoutes(mockCtx, store, { getConnection: () => undefined })
  const routeMap = new Map(routes.map((r) => [r.path, r.handler]))
  const hostServer = createServer((req, res) => {
    const handler = routeMap.get(new URL(req.url || '/', 'http://127.0.0.1').pathname)
    if (!handler) {
      res.writeHead(404)
      return res.end('not found')
    }
    handler(req, res)
  })
  await new Promise((r) => hostServer.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${hostServer.address().port}/api/meeting-notes`

  try {
    const created = await (await fetch(`${base}/meetings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '联网兜底测试会' }),
    })).json()
    const id = created.meeting.id

    // A) 知识库命中内部文件 -> 联网搜索调用计数必须严格为 0
    await fetch(`${base}/kb/upload`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        meetingId: id,
        files: [{
          name: '内部计划.md',
          mimeType: 'text/markdown',
          contentBase64: Buffer.from('项目计划 2027年3月12日 进场开工。', 'utf8').toString('base64'),
        }],
      }),
    })
    const hitRes = await (await fetch(`${base}/kb/query`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ meetingId: id, query: '开工日期是什么时候？' }),
    })).json()
    assert.equal(hitRes.card.status, 'answered')
    assert.equal(webCallCount, 0)

    // B) 知识库未命中 -> 推送过渡提示 + 联网兜底返回 web_answered 与真实可点击 URL
    const missRes = await (await fetch(`${base}/kb/query`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ meetingId: id, query: '工业纯铝密度是多少？' }),
    })).json()
    assert.equal(webCallCount, 1)
    assert.equal(missRes.card.status, 'web_answered')
    assert.match(missRes.card.answer, /2\.7 g\/cm³/)
    assert.equal(missRes.card.citations.length, 1)
    assert.equal(missRes.card.citations[0].source, 'web')
    assert.equal(missRes.card.citations[0].url, 'https://info.example.org/gb-standard')
    assert.ok(sseEvents.some((e) => e.type === 'assist-delta' && String(e.answer || '').includes('正在联网搜索')))

    // C) 测试联网搜索路由（留空 Key 复用已存密钥，返回不泄露明文）
    const testRes = await (await fetch(`${base}/kb/test-web-search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ webSearchProvider: 'custom', webSearchUrl: customWebUrl }),
    })).json()
    assert.equal(testRes.ok, true)
    assert.equal(testRes.engine, 'custom')
    assert.ok(!JSON.stringify(testRes).includes('web-secret-7777'))
    // D) 0 本地文档且 0 远程库时，开启联网兜底依然可直接联网回答
    const emptyM = await (await fetch(`${base}/meetings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '纯联网测试会' }),
    })).json()
    const zeroDocRes = await (await fetch(`${base}/kb/query`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ meetingId: emptyM.meeting.id, query: '工业纯铝密度是多少？' }),
    })).json()
    assert.equal(zeroDocRes.card.status, 'web_answered')
    assert.equal(zeroDocRes.card.citations[0].source, 'web')
    assert.equal(webCallCount, 3)
  } finally {
    unsub()
    hostServer.close()
    webServer.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LLM direct fallback (llm_only), web-miss-to-LLM cascade toggle, and DSH ctx.tools web_search discovery', async () => {
  let emptyWebCalls = 0
  const emptyWebServer = createServer(async (req, res) => {
    emptyWebCalls += 1
    for await (const _ of req) {}
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ results: [] }))
  })
  await new Promise((r) => emptyWebServer.listen(0, '127.0.0.1', r))
  const emptyWebUrl = `http://127.0.0.1:${emptyWebServer.address().port}/search`

  const dir = mkdtempSync(join(tmpdir(), 'dsh-meeting-llm-fallback-'))
  const store = new MeetingStore(dir)
  const seenModels = []
  const toolQueries = []
  const mockCtx = {
    get(name) {
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'sys', model: 'local-small' }) }
      if (name === 'tools') {
        return {
          list: () => [{
            name: 'web_search',
            parameters: { properties: { query: { type: 'string' }, limit: { type: 'number' } } },
            execute: async (args) => {
              toolQueries.push(args.query)
              return JSON.stringify({
                results: [{
                  title: '国家标准查询',
                  url: 'https://std.example.org/item-1',
                  snippet: 'GB/T 示例标准规定了通用检测方法。',
                }],
              })
            },
          }],
        }
      }
      if (name === 'llm') {
        return {
          listProviders: () => [{ id: 'sys', name: 'Sys' }, { id: 'cloud', name: 'Cloud' }],
          listModels: async (pid) => (pid === 'cloud'
            ? [{ provider: 'cloud', id: 'pro-model', name: 'Pro Model' }]
            : [{ provider: 'sys', id: 'local-small', name: 'Local Small' }]),
          prepareCall: async (cfg) => ({
            config: cfg,
            stream: async ({ system }) => {
              seenModels.push(`${cfg.provider}/${cfg.model}`)
              const reply = system.includes('基于自身通用知识')
                ? '问题：GB/T 常用标准有什么作用？\n答案：用于规范行业检测与技术指标要求。'
                : '问题：示例标准？\n答案：GB/T 示例标准规定了通用检测方法。\n出处：W1'
              return (async function* () {
                yield { type: 'text-delta', text: reply }
              })()
            },
          }),
        }
      }
      return undefined
    },
  }

  // 1) DSH ctx.tools (.list()) 自动发现与调用验证
  assert.deepEqual(inspectDshSearchTools(mockCtx), ['web_search'])
  const toolRes = await searchWeb({ webSearchProvider: 'auto', webSearchTopK: 3 }, '请问一下GB/T标准是什么？', { ctx: mockCtx })
  assert.equal(toolRes.engine, 'dsh_tool')
  assert.equal(toolRes.hits.length, 1)
  assert.equal(toolRes.hits[0].url, 'https://std.example.org/item-1')
  assert.ok(toolQueries[0] && !toolQueries[0].includes('请问'))

  const routes = createMeetingRoutes(mockCtx, store, { getConnection: () => undefined })
  const routeMap = new Map(routes.map((r) => [r.path, r.handler]))
  const hostServer = createServer((req, res) => {
    const handler = routeMap.get(new URL(req.url || '/', 'http://127.0.0.1').pathname)
    if (!handler) {
      res.writeHead(404)
      return res.end('not found')
    }
    handler(req, res)
  })
  await new Promise((r) => hostServer.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${hostServer.address().port}/api/meeting-notes`

  try {
    const created = await (await fetch(`${base}/meetings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '大模型兜底测试' }),
    })).json()
    const id = created.meeting.id

    // 2) llm_only 模式：0 外部搜索调用，直接走指定兜底大模型 cloud/pro-model
    store.updateSettings({
      webSearchEnabled: true,
      webSearchProvider: 'llm_only',
      webSearchModel: 'cloud/pro-model',
      webSearchLlmFallback: true,
      webSearchUrl: emptyWebUrl,
    })
    const llmOnlyRes = await (await fetch(`${base}/kb/query`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ meetingId: id, query: 'GB/T 常用标准有什么作用？' }),
    })).json()
    assert.equal(emptyWebCalls, 0)
    assert.equal(llmOnlyRes.card.status, 'llm_answered')
    assert.equal(llmOnlyRes.card.model, 'cloud/pro-model')
    assert.ok(seenModels.includes('cloud/pro-model'))

    const llmTestRes = await (await fetch(`${base}/kb/test-web-search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ webSearchProvider: 'llm_only', webSearchModel: 'cloud/pro-model' }),
    })).json()
    assert.equal(llmTestRes.ok, true)
    assert.equal(llmTestRes.engine, 'llm_only')
    assert.match(llmTestRes.message, /cloud\/pro-model/)

    // 3) 外部联网空结果 + webSearchLlmFallback: true -> 自动转 llm_answered
    store.updateSettings({
      webSearchProvider: 'custom',
      webSearchUrl: emptyWebUrl,
      webSearchLlmFallback: true,
    })
    const cascadeOn = await (await fetch(`${base}/kb/query`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ meetingId: id, query: '某冷门概念的定义' }),
    })).json()
    assert.equal(emptyWebCalls, 1)
    assert.equal(cascadeOn.card.status, 'llm_answered')

    // 4) 外部联网空结果 + webSearchLlmFallback: false -> 保持 not_found
    store.updateSettings({
      webSearchProvider: 'custom',
      webSearchUrl: emptyWebUrl,
      webSearchLlmFallback: false,
    })
    const cascadeOff = await (await fetch(`${base}/kb/query`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ meetingId: id, query: '另一个冷门概念' }),
    })).json()
    assert.equal(emptyWebCalls, 2)
    assert.equal(cascadeOff.card.status, 'not_found')
  } finally {
    hostServer.close()
    emptyWebServer.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Cordis-wrapped layers.global.tools web_search discovery, output.render Markdown links, plain-text fallback, and Stage-1 miss cascade', async () => {
  let plainTextMode = false
  const rawRegistry = {
    layers: {
      global: {
        tools: new Map([
          ['web_search', {
            name: 'web_search',
            parameters: { query: { type: 'string', required: true } },
            output: {
              render: (_args, value) => [{ type: 'text', text: value.rendered }],
            },
            execute: async (args) => {
              if (plainTextMode) {
                return { rendered: `公开市场汇总：针对「${args.query}」的近期现货参考区间约每吨 6.8 至 7.2 万元人民币（仅供参考）。` }
              }
              return {
                rendered: [
                  `- [示例行情网](https://market.example.org/metal-price) 近期 99.9A% 金属品种现货参考报价约 7.0 万元/吨。`,
                ].join('\n'),
              }
            },
          }],
        ]),
      },
    },
  }
  const cordisProxy = new Proxy({}, {
    get(_target, prop) {
      if (prop === Symbol.for('cordis.original')) return rawRegistry
      return undefined
    },
  })

  const seenModels = []
  const mockCtx = {
    get(name) {
      if (name === 'tools') return cordisProxy
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'local', model: 'small' }) }
      if (name === 'llm') {
        return {
          prepareCall: async (cfg) => ({
            config: cfg,
            stream: async ({ system }) => {
              seenModels.push(`${cfg.provider}/${cfg.model}`)
              // 模拟一阶段返回「资料库中没有...未给出...」无引用句式，确认能触发二阶段联网
              const reply = system.includes('公开互联网搜索')
                ? '问题：近期金属现货价格是多少？\n答案：公开市场参考报价约 7.0 万元/吨。\n出处：W1'
                : '问题：2026年12月份某金属价格是多少？\n答案：资料库中没有2026年12月份的具体价格数据，仅包含背景说明，未给出价格。\n出处：无'
              return (async function* () {
                yield { type: 'text-delta', text: reply }
              })()
            },
          }),
        }
      }
      return undefined
    },
  }

  // 1) Cordis 代理 + layers.global.tools 发现验证 + Markdown render 解析
  assert.deepEqual(inspectDshSearchTools(mockCtx), ['web_search'])
  const mdHits = await searchWeb({ webSearchProvider: 'auto' }, '金属现货价格（语音转写为“金属哥”）？', { ctx: mockCtx })
  assert.equal(mdHits.engine, 'dsh_tool')
  assert.equal(mdHits.hits.length, 1)
  assert.equal(mdHits.hits[0].url, 'https://market.example.org/metal-price')

  // 2) 端到端一阶段漏判修复 -> 自动级联 dsh_tool -> web_answered（使用指定 webSearchModel）
  const dir = mkdtempSync(join(tmpdir(), 'dsh-meeting-cordis-tools-'))
  const store = new MeetingStore(dir)
  store.updateSettings({
    webSearchEnabled: true,
    webSearchProvider: 'auto',
    webSearchModel: 'cloud/search-summarizer',
    webSearchLlmFallback: true,
  })
  const routes = createMeetingRoutes(mockCtx, store, { getConnection: () => undefined })
  const routeMap = new Map(routes.map((r) => [r.path, r.handler]))
  const hostServer = createServer((req, res) => {
    const handler = routeMap.get(new URL(req.url || '/', 'http://127.0.0.1').pathname)
    if (!handler) {
      res.writeHead(404)
      return res.end('not found')
    }
    handler(req, res)
  })
  await new Promise((r) => hostServer.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${hostServer.address().port}/api/meeting-notes`

  try {
    const created = await (await fetch(`${base}/meetings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '价格核查会' }),
    })).json()
    const id = created.meeting.id
    await fetch(`${base}/kb/upload`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        meetingId: id,
        files: [{
          name: '背景资料.md',
          mimeType: 'text/markdown',
          contentBase64: Buffer.from('项目可行性背景说明（无现货价格数据）。', 'utf8').toString('base64'),
        }],
      }),
    })

    const res1 = await (await fetch(`${base}/kb/query`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ meetingId: id, query: '2026年12月份某金属价格是多少？' }),
    })).json()
    assert.equal(res1.card.status, 'web_answered')
    assert.equal(res1.card.model, 'cloud/search-summarizer')
    assert.equal(res1.card.citations[0].source, 'web')
    assert.equal(res1.card.citations[0].url, 'https://market.example.org/metal-price')
    assert.ok(seenModels.includes('local/small'))
    assert.ok(seenModels.includes('cloud/search-summarizer'))

    // 3) 纯文本无 URL 返回兜底 -> 依然保留并产出 web_answered
    plainTextMode = true
    const res2 = await (await fetch(`${base}/kb/query`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ meetingId: id, query: '近期现货价格区间多少？' }),
    })).json()
    assert.equal(res2.card.status, 'web_answered')
    assert.equal(res2.card.citations[0].source, 'web')
    assert.equal(res2.card.citations[0].url, undefined)
    assert.equal(res2.card.citations[0].docName, 'DSH 联网搜索结果')
  } finally {
    hostServer.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
