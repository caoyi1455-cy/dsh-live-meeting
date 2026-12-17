import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import vm from 'node:vm'

import { applyGlossary, parseGlossaryRules } from '../src/shared/glossary.js'
import { formatElapsed, formatSrtTime, renderMeetingMarkdown, renderMeetingSrt } from '../src/shared/format.js'
import { encodeWav16k, resampleTo16k } from '../src/client/audio.js'
import { MeetingStore } from '../src/host/store.js'
import { isMeaningfulTranscript, transcribeAudioChunk, validateCanonicalWave } from '../src/host/stt.js'
import { askAboutMeeting, generateFinalMinutes, generateLiveSummary, listAvailableModels, parseSummaryJson, reviseFinalMinutes } from '../src/host/llm.js'
import { createMeetingRoutes } from '../src/host/routes.js'
import { buildMeetingTools } from '../src/host/tools.js'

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
          assert.equal(entry.id, 'dsh-meeting-notes')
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
})
