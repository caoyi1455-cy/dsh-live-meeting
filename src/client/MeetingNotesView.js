/**
 * Main React UI for `dsh-meeting-notes` (zero-JSX `React.createElement` so the
 * plugin builds with zero external bundler dependencies).
 */

const WAVE_WEIGHTS = [0.35, 0.55, 0.85, 1.0, 0.72, 0.92, 0.62, 0.42, 0.78, 0.5]
const PANE_RATIOS_STORAGE_KEY = 'dsh-live-meeting.pane-ratios.v1'
const DEFAULT_PANE_RATIOS = [30, 40, 30]
const MIN_PANE_RATIO = 16

function loadSavedPaneRatios() {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_PANE_RATIOS
    const raw = localStorage.getItem(PANE_RATIOS_STORAGE_KEY)
    if (!raw) return DEFAULT_PANE_RATIOS
    const parsed = JSON.parse(raw)
    if (
      Array.isArray(parsed)
      && parsed.length === 3
      && parsed.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= MIN_PANE_RATIO && n <= 80)
    ) {
      const sum = parsed[0] + parsed[1] + parsed[2]
      if (sum > 0) {
        return parsed.map((n) => Number(((n / sum) * 100).toFixed(2)))
      }
    }
  } catch {
    // Ignore storage access errors in sandboxed webviews.
  }
  return DEFAULT_PANE_RATIOS
}

function savePaneRatios(ratios) {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(PANE_RATIOS_STORAGE_KEY, JSON.stringify(ratios))
  } catch {
    // Ignore storage quota / privacy errors.
  }
}

// Module-level recorder controller so switching DSH sidebar tabs mid-meeting
// keeps microphone capture and live transcription running seamlessly.
const liveSession = {
  meetingId: null,
  status: 'idle', // 'idle' | 'recording' | 'paused'
  recorder: null,
  elapsedMs: 0,
  level: 0,
  pendingChunks: 0,
  queue: Promise.resolve(),
  listeners: new Set(),
  emit() {
    for (const fn of this.listeners) {
      try { fn() } catch {}
    }
  },
  subscribe(fn) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  },
}

function MicIcon({ size = 14 }) {
  return h('svg', {
    width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
  },
    h('rect', { x: 5.5, y: 1.8, width: 5, height: 8, rx: 2.5 }),
    h('path', { d: 'M3.2 7.5a4.8 4.8 0 0 0 9.6 0M8 12.3v2.2M5.5 14.5h5' }),
  )
}

function SidebarToggleIcon() {
  return h('svg', {
    width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
  },
    h('circle', { cx: 8, cy: 8, r: 5.8 }),
    h('path', { d: 'M8 4.8v3.4l2.2 1.4' }),
  )
}

function MnSearchIcon() {
  return h('svg', {
    width: 13, height: 13, viewBox: '0 0 16 16', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round',
  },
    h('circle', { cx: 7, cy: 7, r: 4.5 }),
    h('path', { d: 'M10.5 10.5L13.5 13.5' }),
  )
}

function MnGlobeIcon() {
  return h('svg', {
    width: 13, height: 13, viewBox: '0 0 16 16', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round',
  },
    h('circle', { cx: 8, cy: 8, r: 5.6 }),
    h('path', { d: 'M2.6 8h10.8M8 2.4c1.6 1.7 1.6 9.5 0 11.2M8 2.4c-1.6 1.7-1.6 9.5 0 11.2' }),
  )
}

function MnWaveIcon() {
  return h('svg', {
    width: 13, height: 13, viewBox: '0 0 16 16', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round',
  },
    h('path', { d: 'M3 6.5v3M6 4v8M9 5.5v5M12 6.8v2.4' }),
  )
}

function MnModelSparkIcon() {
  return h('svg', {
    width: 13, height: 13, viewBox: '0 0 24 24', fill: 'currentColor',
    style: { color: 'var(--dmn-indigo)' },
  },
    h('path', { d: 'M12 3l1.7 5.2a3 3 0 0 0 2.1 2.1L21 12l-5.2 1.7a3 3 0 0 0-2.1 2.1L12 21l-1.7-5.2a3 3 0 0 0-2.1-2.1L3 12l5.2-1.7a3 3 0 0 0 2.1-2.1L12 3z' }),
  )
}

export function MeetingNotesView() {
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [meetings, setMeetings] = useState([])
  const [meetingSearch, setMeetingSearch] = useState('')
  const [activeMeeting, setActiveMeeting] = useState(null)
  const [settings, setSettings] = useState({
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
    remoteKbAuthHeader: 'Authorization',
    remoteKbMode: 'hybrid',
    remoteKbTopK: 5,
    remoteKbPriority: 'merge',
    remoteKbHasKey: false,
    remoteKbApiKeyHint: '',
    webSearchEnabled: false,
    webSearchProvider: 'auto',
    webSearchUrl: '',
    webSearchTopK: 4,
    webSearchModel: '',
    webSearchLlmFallback: true,
    webSearchHasKey: false,
    webSearchApiKeyHint: '',
    remoteParserEnabled: false,
    remoteParserUrl: '',
    remoteParserAuthHeader: 'Authorization',
    remoteParserMode: 'fallback',
    remoteParserFormat: 'multipart',
    remoteParserHasKey: false,
    remoteParserApiKeyHint: '',
  })
  const [packs, setPacks] = useState([])
  const [stt, setStt] = useState({ available: false, providers: [], selection: null })
  const [defaultModel, setDefaultModel] = useState(null)
  const [modelGroups, setModelGroups] = useState([])
  const [selectedModel, setSelectedModel] = useState('')

  // Controls
  const [mics, setMics] = useState([])
  const [selectedMic, setSelectedMic] = useState('')
  const [selectedSttProvider, setSelectedSttProvider] = useState('auto')
  const [selectedLang, setSelectedLang] = useState('auto')
  const [speakerTag, setSpeakerTag] = useState('')
  const [exportOpen, setExportOpen] = useState(false)

  // Live recorder mirror
  const [recState, setRecState] = useState({
    meetingId: liveSession.meetingId,
    status: liveSession.status,
    elapsedMs: liveSession.elapsedMs,
    level: liveSession.level,
    pendingChunks: liveSession.pendingChunks,
  })

  // Transcript UI state
  const [segFilter, setSegFilter] = useState('')
  const [starredOnly, setStarredOnly] = useState(false)
  const [editingSegId, setEditingSegId] = useState(null)
  const [editingSegText, setEditingSegText] = useState('')
  const [editingSpeakerSegId, setEditingSpeakerSegId] = useState(null)
  const [editingSpeakerText, setEditingSpeakerText] = useState('')

  // Right pane tabs & state (Meeting Assistant is now a standalone center pane)
  const [rightTab, setRightTab] = useState('summary') // 'summary' | 'notes' | 'ask' | 'settings'
  const [summaryView, setSummaryView] = useState('live') // 'live' | 'minutes'
  const [summaryBusy, setSummaryBusy] = useState(false)
  const [minutesBusy, setMinutesBusy] = useState(false)
  const [minutesReviseDraft, setMinutesReviseDraft] = useState('')
  const [editingMinutes, setEditingMinutes] = useState(false)
  const [editingMinutesText, setEditingMinutesText] = useState('')
  const [copiedFlag, setCopiedFlag] = useState(false)

  const [assistBusy, setAssistBusy] = useState(false)

  const [noteDraft, setNoteDraft] = useState('')
  const [askDraft, setAskDraft] = useState('')
  const [askBusy, setAskBusy] = useState(false)

  const [settingsDraft, setSettingsDraft] = useState(null)
  const [settingsSavedMsg, setSettingsSavedMsg] = useState('')
  const [hostOutdated, setHostOutdated] = useState(false)
  const [remoteKbKeyDrafts, setRemoteKbKeyDrafts] = useState({})
  const [remoteKbTestBusyMap, setRemoteKbTestBusyMap] = useState({})
  const [remoteKbTestMsgMap, setRemoteKbTestMsgMap] = useState({})
  const [webSearchKeyDraft, setWebSearchKeyDraft] = useState('')
  const [webSearchTestBusy, setWebSearchTestBusy] = useState(false)
  const [webSearchTestMsg, setWebSearchTestMsg] = useState(null)
  const [remoteKeyDraft, setRemoteKeyDraft] = useState('')
  const [remoteTestBusy, setRemoteTestBusy] = useState(false)
  const [remoteTestMsg, setRemoteTestMsg] = useState(null) // { ok: boolean, text: string }

  const [banner, setBanner] = useState(null) // { kind: 'error' | 'info', text: string }
  const [titleDraft, setTitleDraft] = useState('')
  const [paneRatios, setPaneRatios] = useState(loadSavedPaneRatios)
  const [draggingSplitter, setDraggingSplitter] = useState(null) // null | 0 | 1

  const bodyRef = useRef(null)
  const transcriptScrollRef = useRef(null)
  const activeIdRef = useRef(null)
  const speakerTagRef = useRef(speakerTag)
  const sttProviderRef = useRef(selectedSttProvider)
  const langRef = useRef(selectedLang)

  const startSplitDrag = useCallback((splitterIndex, ev) => {
    if (!ev || ev.button !== 0 || !bodyRef.current) return
    ev.preventDefault()
    const startX = ev.clientX
    const startRatios = [...paneRatios]
    const totalWidth = Math.max(300, bodyRef.current.clientWidth - 48) // Subtract 24px padding + 2x12px splitters
    let latestRatios = startRatios

    setDraggingSplitter(splitterIndex)
    const prevUserSelect = typeof document !== 'undefined' ? document.body.style.userSelect : ''
    const prevCursor = typeof document !== 'undefined' ? document.body.style.cursor : ''
    if (typeof document !== 'undefined') {
      document.body.style.userSelect = 'none'
      document.body.style.cursor = 'col-resize'
    }

    const onMove = (moveEv) => {
      const dxPct = ((moveEv.clientX - startX) / totalWidth) * 100
      const pairSum = startRatios[splitterIndex] + startRatios[splitterIndex + 1]
      const minLeft = MIN_PANE_RATIO
      const maxLeft = Math.max(MIN_PANE_RATIO, pairSum - MIN_PANE_RATIO)
      const nextLeft = Math.min(maxLeft, Math.max(minLeft, startRatios[splitterIndex] + dxPct))
      const nextRight = pairSum - nextLeft
      latestRatios = [...startRatios]
      latestRatios[splitterIndex] = Number(nextLeft.toFixed(2))
      latestRatios[splitterIndex + 1] = Number(nextRight.toFixed(2))
      setPaneRatios(latestRatios)
    }

    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      setDraggingSplitter(null)
      if (typeof document !== 'undefined') {
        document.body.style.userSelect = prevUserSelect
        document.body.style.cursor = prevCursor
      }
      savePaneRatios(latestRatios)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }, [paneRatios])

  const resetPaneRatios = useCallback(() => {
    setPaneRatios(DEFAULT_PANE_RATIOS)
    savePaneRatios(DEFAULT_PANE_RATIOS)
  }, [])

  activeIdRef.current = activeMeeting?.id || null
  speakerTagRef.current = speakerTag
  sttProviderRef.current = selectedSttProvider
  langRef.current = selectedLang

  const showBanner = useCallback((kind, text, autoClearMs = 6000) => {
    setBanner({ kind, text })
    if (autoClearMs > 0) {
      setTimeout(() => {
        setBanner((cur) => (cur && cur.text === text ? null : cur))
      }, autoClearMs)
    }
  }, [])

  const loadMeetingDetail = useCallback(async (id) => {
    try {
      const res = await meetingApi.getMeeting(id)
      setActiveMeeting(res.meeting)
      setTitleDraft(res.meeting.title || '')
      if (res.meeting.finalMinutes && !res.meeting.summary) {
        setSummaryView('minutes')
      }
    } catch (err) {
      showBanner('error', err.message || String(err))
    }
  }, [showBanner])

  const loadBootstrap = useCallback(async () => {
    try {
      const data = await meetingApi.bootstrap()
      setMeetings(data.meetings || [])
      setSettings(data.settings || {})
      setSettingsDraft(data.settings || {})
      setHostOutdated(!data.capabilities?.multiRemoteKb && !Array.isArray(data.settings?.remoteKbSources))
      setPacks(Array.isArray(data.packs) ? data.packs : [])
      setStt(data.stt || { available: false, providers: [], selection: null })
      setDefaultModel(data.defaultModel || null)
      setModelGroups(Array.isArray(data.models) ? data.models : [])
      if (data.settings?.language) setSelectedLang(data.settings.language)
      if (typeof data.settings?.model === 'string') setSelectedModel(data.settings.model)

      const targetId = liveSession.meetingId || activeIdRef.current || (data.meetings && data.meetings[0]?.id)
      if (targetId) {
        await loadMeetingDetail(targetId)
      }
    } catch (err) {
      showBanner('error', err.message || String(err), 0)
    }
  }, [loadMeetingDetail, showBanner])

  useEffect(() => {
    ensureStylesInjected()
    void loadBootstrap()
    void listMicrophones().then(setMics)

    const unsubRec = liveSession.subscribe(() => {
      setRecState({
        meetingId: liveSession.meetingId,
        status: liveSession.status,
        elapsedMs: liveSession.elapsedMs,
        level: liveSession.level,
        pendingChunks: liveSession.pendingChunks,
      })
    })

    const unsubSse = meetingApi.subscribeEvents((ev) => {
      if (!ev || typeof ev !== 'object') return
      if (ev.type === 'summary-started' && ev.meetingId === activeIdRef.current) {
        setSummaryBusy(true)
        return
      }
      if (ev.type === 'summary-error' && ev.meetingId === activeIdRef.current) {
        setSummaryBusy(false)
        if (ev.error) showBanner('error', ev.error)
        return
      }
      if (ev.type === 'summary-updated' && ev.meetingId === activeIdRef.current) {
        setSummaryBusy(false)
        void loadMeetingDetail(ev.meetingId)
      }
      if (ev.type === 'minutes-updated' && ev.meetingId === activeIdRef.current) {
        setMinutesBusy(false)
        void loadMeetingDetail(ev.meetingId)
      }
      if (ev.type === 'segment-added' && ev.meetingId === activeIdRef.current) {
        void loadMeetingDetail(ev.meetingId)
      }
      if (ev.type === 'kb-updated' && ev.meetingId === activeIdRef.current) {
        void loadMeetingDetail(ev.meetingId)
      }
      if (ev.type === 'assist-started' && ev.meetingId === activeIdRef.current) {
        setAssistBusy(true)
        return
      }
      if (ev.type === 'assist-idle' && ev.meetingId === activeIdRef.current) {
        setAssistBusy(false)
        return
      }
      if (ev.type === 'assist-error' && ev.meetingId === activeIdRef.current) {
        setAssistBusy(false)
        if (ev.error) showBanner('error', ev.error)
        return
      }
      if (ev.type === 'assist-added' && ev.meetingId === activeIdRef.current) {
        if (ev.card) {
          setActiveMeeting((cur) => {
            if (!cur || cur.id !== ev.meetingId) return cur
            const exists = (cur.assistCards || []).some((c) => c.id === ev.card.id)
            if (exists) return cur
            return { ...cur, assistCards: [ev.card, ...(cur.assistCards || [])] }
          })
        } else {
          void loadMeetingDetail(ev.meetingId)
        }
        return
      }
      if (ev.type === 'assist-delta' && ev.meetingId === activeIdRef.current) {
        setActiveMeeting((cur) => {
          if (!cur || cur.id !== ev.meetingId) return cur
          const cards = (cur.assistCards || []).map((c) => (
            c.id === ev.cardId
              ? {
                  ...c,
                  ...(ev.question ? { question: ev.question } : {}),
                  ...(typeof ev.answer === 'string' ? { answer: ev.answer } : {}),
                  ...(Number.isFinite(ev.latencyMs) ? { latencyMs: ev.latencyMs } : {}),
                }
              : c
          ))
          return { ...cur, assistCards: cards }
        })
        return
      }
      if (ev.type === 'assist-updated' && ev.meetingId === activeIdRef.current) {
        if (ev.card) {
          setActiveMeeting((cur) => {
            if (!cur || cur.id !== ev.meetingId) return cur
            const cards = (cur.assistCards || []).map((c) => (c.id === ev.card.id ? ev.card : c))
            return { ...cur, assistCards: cards }
          })
        } else if (ev.deletedCardId) {
          setActiveMeeting((cur) => {
            if (!cur || cur.id !== ev.meetingId) return cur
            return { ...cur, assistCards: (cur.assistCards || []).filter((c) => c.id !== ev.deletedCardId) }
          })
        } else {
          void loadMeetingDetail(ev.meetingId)
        }
        return
      }
      if (ev.type === 'packs-updated' && Array.isArray(ev.packs)) {
        setPacks(ev.packs)
        return
      }
      if (ev.type === 'meeting-created' || ev.type === 'meeting-updated' || ev.type === 'meeting-deleted' || ev.type === 'segment-added' || ev.type === 'summary-updated' || ev.type === 'kb-updated') {
        void meetingApi.bootstrap().then((d) => {
          setMeetings(d.meetings || [])
          if (d.stt) setStt(d.stt)
          if (Array.isArray(d.packs)) setPacks(d.packs)
          if (d.defaultModel !== undefined) setDefaultModel(d.defaultModel)
          if (Array.isArray(d.models)) setModelGroups(d.models)
        }).catch(() => {})
      }
    })

    return () => {
      unsubRec()
      unsubSse()
    }
  }, [loadBootstrap, loadMeetingDetail, showBanner])

  // Keep newest live transcript at top when scrolled near top
  useEffect(() => {
    const el = transcriptScrollRef.current
    if (!el) return
    if (el.scrollTop < 120) {
      el.scrollTop = 0
    }
  }, [activeMeeting?.segments?.length])

  const handleNewMeeting = async () => {
    if (liveSession.status === 'recording') {
      showBanner('info', t('controls.recording'))
      return
    }
    try {
      const res = await meetingApi.createMeeting({ language: selectedLang })
      setActiveMeeting(res.meeting)
      setTitleDraft(res.meeting.title)
      setSummaryView('live')
      const boot = await meetingApi.bootstrap()
      setMeetings(boot.meetings || [])
    } catch (err) {
      showBanner('error', err.message || String(err))
    }
  }

  const handleDeleteMeeting = async (id, ev) => {
    ev.stopPropagation()
    if (liveSession.meetingId === id && liveSession.status !== 'idle') {
      await handleStopRecording()
    }
    if (typeof window !== 'undefined' && !window.confirm(t('sidebar.deleteConfirm'))) return
    try {
      await meetingApi.deleteMeeting(id)
      const nextList = meetings.filter((m) => m.id !== id)
      setMeetings(nextList)
      if (activeMeeting?.id === id) {
        if (nextList[0]) {
          await loadMeetingDetail(nextList[0].id)
        } else {
          setActiveMeeting(null)
          setTitleDraft('')
        }
      }
    } catch (err) {
      showBanner('error', err.message || String(err))
    }
  }

  const handleTitleBlur = async () => {
    if (!activeMeeting) return
    const clean = titleDraft.trim()
    if (!clean || clean === activeMeeting.title) {
      setTitleDraft(activeMeeting.title)
      return
    }
    try {
      const res = await meetingApi.updateMeeting({ id: activeMeeting.id, title: clean })
      setActiveMeeting(res.meeting)
    } catch (err) {
      showBanner('error', err.message || String(err))
    }
  }

  const enqueueChunkUpload = (meetingId, chunk) => {
    liveSession.pendingChunks += 1
    liveSession.emit()
    liveSession.queue = liveSession.queue.then(async () => {
      try {
        const res = await meetingApi.transcribeChunk({
          meetingId,
          audioBase64: chunk.audioBase64,
          startMs: chunk.startMs,
          endMs: chunk.endMs,
          speaker: speakerTagRef.current,
          providerId: sttProviderRef.current,
          language: langRef.current,
        })
        if (!res.skipped && res.meeting && activeIdRef.current === meetingId) {
          setActiveMeeting(res.meeting)
        }
      } catch (err) {
        showBanner('error', err.message || String(err), 9000)
      } finally {
        liveSession.pendingChunks = Math.max(0, liveSession.pendingChunks - 1)
        liveSession.emit()
      }
    })
  }

  const handleStartRecording = async ({ continueCurrent = true } = {}) => {
    let target = activeMeeting
    if (!target || !continueCurrent) {
      try {
        const created = await meetingApi.createMeeting({ language: selectedLang })
        target = created.meeting
        setActiveMeeting(target)
        setTitleDraft(target.title)
        setSummaryView('live')
      } catch (err) {
        showBanner('error', err.message || String(err))
        return
      }
    }

    if (liveSession.recorder) {
      await liveSession.recorder.stop()
      liveSession.recorder = null
    }

    const meetingId = target.id
    const recorder = new LiveMicRecorder({
      deviceId: selectedMic,
      initialOffsetMs: target.durationMs || 0,
      onLevel: (level, elapsedMs) => {
        liveSession.level = level
        liveSession.elapsedMs = elapsedMs
        liveSession.emit()
      },
      onChunk: (chunk) => {
        enqueueChunkUpload(meetingId, chunk)
      },
      onError: (err) => {
        showBanner('error', err.message || String(err))
      },
    })

    try {
      await recorder.start()
      void listMicrophones().then(setMics)
      liveSession.meetingId = meetingId
      liveSession.recorder = recorder
      liveSession.status = 'recording'
      liveSession.elapsedMs = target.durationMs || 0
      liveSession.emit()
      const updated = await meetingApi.updateMeeting({ id: meetingId, status: 'recording' })
      setActiveMeeting(updated.meeting)
    } catch (err) {
      if (err.message === 'MIC_DENIED') {
        showBanner('error', t('error.micDenied'), 10000)
      } else if (err.message === 'MIC_UNAVAILABLE') {
        showBanner('error', t('error.micUnavailable'), 10000)
      } else {
        showBanner('error', err.message || String(err), 10000)
      }
    }
  }

  const handlePauseRecording = async () => {
    if (!liveSession.recorder) return
    liveSession.recorder.pause()
    liveSession.status = 'paused'
    liveSession.emit()
    if (liveSession.meetingId) {
      const updated = await meetingApi.updateMeeting({
        id: liveSession.meetingId,
        status: 'paused',
        durationMs: liveSession.elapsedMs,
      }).catch(() => null)
      if (updated?.meeting && activeIdRef.current === liveSession.meetingId) {
        setActiveMeeting(updated.meeting)
      }
    }
  }

  const handleResumeRecording = async () => {
    if (!liveSession.recorder) {
      await handleStartRecording({ continueCurrent: true })
      return
    }
    try {
      await liveSession.recorder.resume()
      liveSession.status = 'recording'
      liveSession.emit()
      if (liveSession.meetingId) {
        const updated = await meetingApi.updateMeeting({
          id: liveSession.meetingId,
          status: 'recording',
        }).catch(() => null)
        if (updated?.meeting && activeIdRef.current === liveSession.meetingId) {
          setActiveMeeting(updated.meeting)
        }
      }
    } catch {
      // 若系统休眠等导致原音轨失效，自动无缝重建录音器续录当前会议
      await handleStartRecording({ continueCurrent: true })
    }
  }

  const handleStopRecording = async () => {
    const mid = liveSession.meetingId
    const finalMs = liveSession.elapsedMs
    if (liveSession.recorder) {
      await liveSession.recorder.stop()
      liveSession.recorder = null
    }
    liveSession.status = 'idle'
    liveSession.meetingId = null
    liveSession.level = 0
    liveSession.emit()
    if (mid) {
      try {
        const updated = await meetingApi.updateMeeting({
          id: mid,
          status: 'completed',
          durationMs: finalMs,
        })
        if (activeIdRef.current === mid) setActiveMeeting(updated.meeting)
      } catch (err) {
        showBanner('error', err.message || String(err))
      }
    }
  }

  const handlePrepareStt = async (providerId) => {
    try {
      const res = await meetingApi.prepareStt(providerId)
      if (res.stt) setStt(res.stt)
      showBanner('info', `${providerId}: ${t('controls.preparing')}`)
    } catch (err) {
      showBanner('error', err.message || String(err))
    }
  }

  const handleSelectModel = async (nextModel) => {
    setSelectedModel(nextModel)
    try {
      const res = await meetingApi.updateSettings({ model: nextModel })
      if (res.settings) {
        setSettings(res.settings)
        setSettingsDraft(res.settings)
      }
    } catch (err) {
      showBanner('error', err.message || String(err))
    }
  }

  const handleRefreshSummary = async () => {
    if (!activeMeeting || summaryBusy) return
    setSummaryBusy(true)
    try {
      const res = await meetingApi.refreshSummary(activeMeeting.id, selectedModel)
      setActiveMeeting(res.meeting)
      setSummaryView('live')
    } catch (err) {
      showBanner('error', err.message || String(err))
    } finally {
      setSummaryBusy(false)
    }
  }

  const handleGenerateMinutes = async () => {
    if (!activeMeeting || minutesBusy) return
    setMinutesBusy(true)
    setEditingMinutes(false)
    try {
      const res = await meetingApi.generateMinutes(activeMeeting.id, selectedModel)
      setActiveMeeting(res.meeting)
      setSummaryView('minutes')
    } catch (err) {
      showBanner('error', err.message || String(err))
    } finally {
      setMinutesBusy(false)
    }
  }

  const handleReviseMinutes = async (presetInstruction) => {
    if (!activeMeeting || minutesBusy) return
    const instruction = (typeof presetInstruction === 'string' ? presetInstruction : minutesReviseDraft).trim()
    if (!instruction) return
    setMinutesBusy(true)
    setEditingMinutes(false)
    if (typeof presetInstruction !== 'string') setMinutesReviseDraft('')
    try {
      const res = await meetingApi.reviseMinutes(activeMeeting.id, instruction, selectedModel)
      setActiveMeeting(res.meeting)
      setSummaryView('minutes')
    } catch (err) {
      showBanner('error', err.message || String(err))
    } finally {
      setMinutesBusy(false)
    }
  }

  const handleSaveManualMinutes = async () => {
    if (!activeMeeting) return
    try {
      const res = await meetingApi.saveMinutes(activeMeeting.id, { minutes: editingMinutesText })
      setActiveMeeting(res.meeting)
      setEditingMinutes(false)
    } catch (err) {
      showBanner('error', err.message || String(err))
    }
  }

  const handleUndoMinutes = async () => {
    if (!activeMeeting || !activeMeeting.previousFinalMinutes) return
    try {
      const res = await meetingApi.saveMinutes(activeMeeting.id, { action: 'undo' })
      setActiveMeeting(res.meeting)
      setEditingMinutes(false)
    } catch (err) {
      showBanner('error', err.message || String(err))
    }
  }

  const handleAddNote = async () => {
    if (!activeMeeting) return
    const clean = noteDraft.trim()
    if (!clean) return
    const offsetMs = recState.meetingId === activeMeeting.id ? recState.elapsedMs : (activeMeeting.durationMs || 0)
    try {
      const res = await meetingApi.mutateNote({
        meetingId: activeMeeting.id,
        text: clean,
        offsetMs,
      })
      setActiveMeeting(res.meeting)
      setNoteDraft('')
    } catch (err) {
      showBanner('error', err.message || String(err))
    }
  }

  const handleAsk = async (presetQuestion) => {
    if (!activeMeeting || askBusy) return
    const q = (typeof presetQuestion === 'string' ? presetQuestion : askDraft).trim()
    if (!q) return
    setAskBusy(true)
    if (typeof presetQuestion !== 'string') setAskDraft('')
    try {
      const res = await meetingApi.askMeeting(activeMeeting.id, q, selectedModel)
      setActiveMeeting(res.meeting)
    } catch (err) {
      showBanner('error', err.message || String(err))
    } finally {
      setAskBusy(false)
    }
  }

  const getDraftRemoteSources = (draft) => {
    if (Array.isArray(draft?.remoteKbSources)) {
      return draft.remoteKbSources
    }
    if (typeof draft?.remoteKbUrl === 'string' && draft.remoteKbUrl.trim()) {
      return [{
        id: 'rkb_default',
        name: '远程知识库 1',
        enabled: Boolean(draft.remoteKbEnabled),
        url: draft.remoteKbUrl.trim(),
        authHeader: draft.remoteKbAuthHeader || 'Authorization',
        mode: draft.remoteKbMode || 'hybrid',
        topK: draft.remoteKbTopK ?? 5,
        hasKey: Boolean(draft.remoteKbHasKey),
        apiKeyHint: draft.remoteKbApiKeyHint || '',
      }]
    }
    return []
  }

  const handleSaveSettings = async (extraPatch = {}, overrideSources = null) => {
    if (!settingsDraft) return
    try {
      const baseSources = overrideSources !== null ? overrideSources : getDraftRemoteSources(settingsDraft)
      const serializedSources = baseSources.map((src) => {
        const keyDraft = (remoteKbKeyDrafts[src.id] || '').trim()
        return {
          id: src.id,
          name: src.name,
          enabled: src.enabled !== false,
          url: src.url || '',
          authHeader: src.authHeader || 'Authorization',
          mode: src.mode || 'hybrid',
          topK: Number(src.topK) || 5,
          ...(src.clearApiKey === true
            ? { clearApiKey: true }
            : (keyDraft ? { apiKey: keyDraft } : {})),
        }
      })
      const payload = {
        ...settingsDraft,
        remoteKbSources: serializedSources,
        ...(webSearchKeyDraft.trim() ? { webSearchApiKey: webSearchKeyDraft.trim() } : {}),
        ...(remoteKeyDraft.trim() ? { remoteParserApiKey: remoteKeyDraft.trim() } : {}),
        ...extraPatch,
      }
      const res = await meetingApi.updateSettings(payload)
      if (!Array.isArray(res.settings?.remoteKbSources)) {
        // 旧后端宿主未重启，忽略了 remoteKbSources —— 绝不覆盖当前表单以免抹掉用户填写的第 2 个库
        setHostOutdated(true)
        showBanner('error', t('settings.hostOutdatedWarn'), 0)
        return
      }
      setHostOutdated(false)
      setSettings(res.settings)
      setSettingsDraft(res.settings)
      setRemoteKbKeyDrafts({})
      setWebSearchKeyDraft('')
      setRemoteKeyDraft('')
      setSettingsSavedMsg(t('settings.saved'))
      setTimeout(() => setSettingsSavedMsg(''), 2500)
    } catch (err) {
      showBanner('error', err.message || String(err))
    }
  }

  const handleAddRemoteKbSource = () => {
    const draft = settingsDraft || settings
    const list = getDraftRemoteSources(draft)
    if (list.length >= 6) return
    const nextIdx = list.length + 1
    const newItem = {
      id: `rkb_${Date.now().toString(36)}_${nextIdx}`,
      name: `远程知识库 ${nextIdx}`,
      enabled: true,
      url: '',
      authHeader: 'Authorization',
      mode: 'hybrid',
      topK: 5,
      hasKey: false,
      apiKeyHint: '',
    }
    setSettingsDraft({ ...draft, remoteKbSources: [...list, newItem] })
  }

  const handleUpdateRemoteKbSource = (id, patch) => {
    const draft = settingsDraft || settings
    const list = getDraftRemoteSources(draft).map((s) => (s.id === id ? { ...s, ...patch } : s))
    setSettingsDraft({ ...draft, remoteKbSources: list })
  }

  const handleDeleteRemoteKbSource = (id) => {
    const draft = settingsDraft || settings
    const list = getDraftRemoteSources(draft).filter((s) => s.id !== id)
    setSettingsDraft({ ...draft, remoteKbSources: list })
    setRemoteKbKeyDrafts((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  const handleClearRemoteKbSourceKey = (id) => {
    const draft = settingsDraft || settings
    const list = getDraftRemoteSources(draft).map((s) => (s.id === id ? { ...s, clearApiKey: true } : s))
    void handleSaveSettings({}, list)
  }

  const handleTestRemoteKbSource = async (src) => {
    if (!src || remoteKbTestBusyMap[src.id]) return
    setRemoteKbTestBusyMap((prev) => ({ ...prev, [src.id]: true }))
    setRemoteKbTestMsgMap((prev) => ({ ...prev, [src.id]: null }))
    try {
      const keyDraft = (remoteKbKeyDrafts[src.id] || '').trim()
      const res = await meetingApi.testRemoteKb({
        sourceId: src.id,
        remoteKbUrl: src.url || '',
        remoteKbAuthHeader: src.authHeader || 'Authorization',
        remoteKbMode: src.mode || 'hybrid',
        ...(keyDraft ? { remoteKbApiKey: keyDraft } : {}),
      })
      setRemoteKbTestMsgMap((prev) => ({
        ...prev,
        [src.id]: { ok: Boolean(res.ok), text: res.message || (res.ok ? 'OK' : 'Error') },
      }))
    } catch (err) {
      setRemoteKbTestMsgMap((prev) => ({
        ...prev,
        [src.id]: { ok: false, text: err.message || String(err) },
      }))
    } finally {
      setRemoteKbTestBusyMap((prev) => ({ ...prev, [src.id]: false }))
    }
  }

  const handleTestWebSearch = async () => {
    if (webSearchTestBusy) return
    setWebSearchTestBusy(true)
    setWebSearchTestMsg(null)
    try {
      const draft = settingsDraft || settings
      const res = await meetingApi.testWebSearch({
        webSearchProvider: draft.webSearchProvider || 'auto',
        webSearchUrl: draft.webSearchUrl || '',
        webSearchTopK: draft.webSearchTopK ?? 4,
        webSearchModel: draft.webSearchModel || '',
        webSearchLlmFallback: draft.webSearchLlmFallback !== false,
        ...(webSearchKeyDraft.trim() ? { webSearchApiKey: webSearchKeyDraft.trim() } : {}),
      })
      const msg = res.message || (res.ok ? 'OK' : 'Error')
      if (!res.ok && /404|not found/i.test(msg)) {
        setHostOutdated(true)
        setWebSearchTestMsg({ ok: false, text: t('settings.hostOutdatedWarn') })
      } else {
        setWebSearchTestMsg({ ok: Boolean(res.ok), text: msg })
      }
    } catch (err) {
      const msg = err.message || String(err)
      if (/404|not found/i.test(msg)) {
        setHostOutdated(true)
        setWebSearchTestMsg({ ok: false, text: t('settings.hostOutdatedWarn') })
      } else {
        setWebSearchTestMsg({ ok: false, text: msg })
      }
    } finally {
      setWebSearchTestBusy(false)
    }
  }

  const handleTestRemoteParser = async () => {
    if (remoteTestBusy) return
    setRemoteTestBusy(true)
    setRemoteTestMsg(null)
    try {
      const draft = settingsDraft || settings
      const res = await meetingApi.testRemoteParser({
        remoteParserUrl: draft.remoteParserUrl || '',
        remoteParserAuthHeader: draft.remoteParserAuthHeader || 'Authorization',
        ...(remoteKeyDraft.trim() ? { remoteParserApiKey: remoteKeyDraft.trim() } : {}),
      })
      setRemoteTestMsg({ ok: Boolean(res.ok), text: res.message || (res.ok ? 'OK' : 'Error') })
    } catch (err) {
      setRemoteTestMsg({ ok: false, text: err.message || String(err) })
    } finally {
      setRemoteTestBusy(false)
    }
  }

  const handleLookupSegment = async (seg) => {
    if (!activeMeeting || assistBusy) return
    setAssistBusy(true)
    try {
      const res = await meetingApi.queryKb(activeMeeting.id, {
        query: seg.text,
        offsetMs: seg.startMs || 0,
        speaker: seg.speaker || '',
        model: selectedModel || undefined,
      })
      if (res.meeting) setActiveMeeting(res.meeting)
    } catch (err) {
      showBanner('error', err.message || String(err))
    } finally {
      setAssistBusy(false)
    }
  }

  const handleReapplyGlossary = async () => {
    if (!activeMeeting) return
    try {
      if (settingsDraft) {
        const saved = await meetingApi.updateSettings(settingsDraft)
        setSettings(saved.settings)
      }
      const res = await meetingApi.reapplyGlossary(activeMeeting.id)
      setActiveMeeting(res.meeting)
      showBanner('info', `${t('settings.reapplied')}${res.changed}`)
    } catch (err) {
      showBanner('error', err.message || String(err))
    }
  }

  const handleSaveToWorkspace = async () => {
    if (!activeMeeting) return
    setExportOpen(false)
    try {
      const res = await meetingApi.saveToWorkspace(activeMeeting.id)
      showBanner('info', `${t('controls.savedTo')}${res.path}`, 8000)
    } catch (err) {
      showBanner('error', err.message || String(err))
    }
  }

  const handleCopySummary = async () => {
    if (!activeMeeting) return
    const text = summaryView === 'minutes' && activeMeeting.finalMinutes
      ? activeMeeting.finalMinutes
      : renderMeetingMarkdown(activeMeeting)
    try {
      await navigator.clipboard.writeText(text)
      setCopiedFlag(true)
      setTimeout(() => setCopiedFlag(false), 1800)
    } catch {
      // Clipboard blocked.
    }
  }

  const isThisRecording = recState.meetingId && activeMeeting && recState.meetingId === activeMeeting.id && recState.status === 'recording'
  const isThisPaused = recState.meetingId && activeMeeting && recState.meetingId === activeMeeting.id && recState.status === 'paused'
  const displayElapsedMs = (isThisRecording || isThisPaused) ? recState.elapsedMs : (activeMeeting?.durationMs || 0)

  const filteredMeetings = useMemo(() => {
    const q = meetingSearch.trim().toLowerCase()
    if (!q) return meetings
    return meetings.filter((m) =>
      (m.title || '').toLowerCase().includes(q) || (m.preview || '').toLowerCase().includes(q),
    )
  }, [meetings, meetingSearch])

  const filteredSegments = useMemo(() => {
    const segs = activeMeeting?.segments || []
    const q = segFilter.trim().toLowerCase()
    const filtered = segs.filter((s) => {
      if (starredOnly && !s.starred) return false
      if (!q) return true
      return (s.text || '').toLowerCase().includes(q) || (s.speaker || '').toLowerCase().includes(q)
    })
    return [...filtered].reverse()
  }, [activeMeeting?.segments, segFilter, starredOnly])

  const unpreparedProvider = useMemo(() => {
    if (!stt?.providers) return null
    if (selectedSttProvider !== 'auto') {
      const p = stt.providers.find((x) => x.id === selectedSttProvider)
      return p && p.preparation?.phase === 'unprepared' ? p : null
    }
    const anyReady = stt.providers.some((p) => ['ready', 'standby', 'waking'].includes(p.preparation?.phase))
    if (anyReady) return null
    return stt.providers.find((p) => p.preparation?.phase === 'unprepared') || null
  }, [stt, selectedSttProvider])

  // --- Render helpers ---
  const renderSidebar = () => h('aside', { className: `dmn-sidebar${sidebarOpen ? '' : ' collapsed'}` },
    h('div', { className: 'dmn-sidebar-head' },
      h('div', { className: 'dmn-sidebar-title-row' },
        h('span', { className: 'dmn-sidebar-title' }, t('sidebar.meetings')),
        h('button', { className: 'dmn-btn dmn-btn-primary dmn-btn-sm', onClick: handleNewMeeting }, `+ ${t('sidebar.new')}`),
      ),
      h('input', {
        className: 'dmn-input',
        type: 'search',
        value: meetingSearch,
        onChange: (e) => setMeetingSearch(e.target.value),
        placeholder: t('sidebar.search'),
      }),
    ),
    h('div', { className: 'dmn-meeting-list' },
      filteredMeetings.length === 0
        ? h('div', { className: 'dmn-empty' }, t('sidebar.empty'))
        : filteredMeetings.map((m) =>
            h('div', {
              key: m.id,
              className: `dmn-meeting-item${activeMeeting?.id === m.id ? ' active' : ''}`,
              onClick: () => void loadMeetingDetail(m.id),
            },
              h('div', { className: 'dmn-meeting-item-title' },
                recState.meetingId === m.id && recState.status === 'recording' ? `● ${m.title}` : m.title,
              ),
              h('div', { className: 'dmn-meeting-item-meta' },
                h('span', null, formatElapsed(m.durationMs || 0)),
                h('span', null, '·'),
                h('span', null, `${m.segmentCount || 0} ${t('sidebar.segments')}`),
                m.hasFinalMinutes ? h('span', null, '· MD') : null,
              ),
              h('button', {
                className: 'dmn-meeting-item-del',
                title: 'Delete',
                onClick: (ev) => void handleDeleteMeeting(m.id, ev),
              }, '×'),
            ),
          ),
    ),
  )

  const renderTopbar = () => h('header', { className: 'dmn-topbar' },
    // Row 1: compact history toggle, quick new, bold title, centered pill rec-dock, export
    h('div', { className: 'dmn-topbar-main' },
      h('button', {
        className: `dmn-btn dmn-btn-pill dmn-btn-sm${sidebarOpen ? ' dmn-btn-primary' : ''}`,
        title: t('sidebar.meetings'),
        onClick: () => setSidebarOpen((v) => !v),
      },
        h(SidebarToggleIcon),
        t('sidebar.toggle'),
        h('span', { className: 'dmn-btn-count' }, meetings.length),
      ),
      h('button', {
        className: 'dmn-btn dmn-btn-pill dmn-btn-sm',
        title: t('sidebar.new'),
        onClick: () => void handleNewMeeting(),
      }, `+ ${t('sidebar.new')}`),
      h('input', {
        className: 'dmn-title-input',
        value: titleDraft,
        disabled: !activeMeeting,
        placeholder: t('app.title'),
        onChange: (e) => setTitleDraft(e.target.value),
        onBlur: () => void handleTitleBlur(),
        onKeyDown: (e) => { if (e.key === 'Enter') e.currentTarget.blur() },
      }),

      // Unified pill recording dock (pause, resume, and continue-current-meeting supported)
      h('div', { className: `dmn-rec-dock${isThisRecording ? ' recording' : ((isThisPaused || activeMeeting?.status === 'paused') ? ' paused' : '')}` },
        isThisRecording
          ? h(Fragment, null,
              h('span', { className: 'dmn-rec-state recording' },
                h('span', { className: 'dmn-dot' }),
                h('span', null, t('controls.recording')),
              ),
              h('span', { className: 'dmn-rec-timer' }, formatElapsed(displayElapsedMs)),
              h('div', { className: 'dmn-wave recording', 'aria-hidden': 'true' },
                WAVE_WEIGHTS.map((w, idx) =>
                  h('span', {
                    key: idx,
                    className: 'dmn-wave-bar',
                    style: { height: `${Math.max(3, Math.round(4 + recState.level * 14 * w))}px` },
                  }),
                ),
              ),
              h('button', {
                className: 'dmn-btn dmn-btn-pause-soft dmn-btn-sm',
                onClick: () => void handlePauseRecording(),
              }, `⏸ ${t('controls.pause')}`),
              h('button', {
                className: 'dmn-btn dmn-btn-stop-soft dmn-btn-sm',
                onClick: () => void handleStopRecording(),
              }, t('controls.stop')),
            )
          : (isThisPaused || activeMeeting?.status === 'paused')
            ? h(Fragment, null,
                h('span', { className: 'dmn-rec-state paused' },
                  h('span', { className: 'dmn-dot' }),
                  h('span', null, t('controls.paused')),
                ),
                h('span', { className: 'dmn-rec-timer' }, formatElapsed(displayElapsedMs)),
                h('button', {
                  className: 'dmn-btn dmn-btn-primary dmn-btn-pill dmn-btn-sm',
                  disabled: recState.status === 'recording' && recState.meetingId !== activeMeeting?.id,
                  onClick: () => void handleResumeRecording(),
                }, `▶ ${t('controls.resume')}`),
                isThisPaused
                  ? h('button', {
                      className: 'dmn-btn dmn-btn-stop-soft dmn-btn-sm',
                      onClick: () => void handleStopRecording(),
                    }, t('controls.stop'))
                  : null,
              )
            : activeMeeting?.status === 'completed'
              ? h(Fragment, null,
                  h('span', { className: 'dmn-rec-state' },
                    h('span', { className: 'dmn-dot', style: { color: '#94A3B8' } }),
                    h('span', null, t('controls.completed')),
                  ),
                  h('span', { className: 'dmn-rec-timer' }, formatElapsed(displayElapsedMs)),
                  h('button', {
                    className: 'dmn-btn dmn-btn-primary dmn-btn-pill dmn-btn-sm',
                    disabled: recState.status === 'recording' && recState.meetingId !== activeMeeting?.id,
                    onClick: () => void handleStartRecording({ continueCurrent: true }),
                  }, `▶ ${t('controls.continueMeeting')}`),
                )
              : h(Fragment, null,
                  h('span', { className: 'dmn-rec-state' },
                    h('span', { className: 'dmn-dot', style: { color: '#94A3B8' } }),
                    h('span', { className: 'dmn-rec-timer' }, formatElapsed(displayElapsedMs)),
                  ),
                  h('button', {
                    className: 'dmn-btn dmn-btn-record',
                    disabled: recState.status === 'recording' && recState.meetingId !== activeMeeting?.id,
                    onClick: () => void handleStartRecording({ continueCurrent: true }),
                  }, h(MicIcon, { size: 13 }), t('controls.start')),
                ),
      ),

      // Export dropdown
      activeMeeting
        ? h('div', { className: 'dmn-dropdown-wrap' },
            h('button', {
              className: 'dmn-btn dmn-btn-sm',
              onClick: () => setExportOpen((v) => !v),
            }, `${t('controls.export')} ▾`),
            exportOpen
              ? h('div', { className: 'dmn-dropdown', onMouseLeave: () => setExportOpen(false) },
                  h('a', {
                    className: 'dmn-dropdown-item',
                    style: { textDecoration: 'none' },
                    href: meetingApi.exportUrl(activeMeeting.id, 'md'),
                    download: `${activeMeeting.title || 'meeting'}.md`,
                    onClick: () => setExportOpen(false),
                  }, t('controls.exportMd')),
                  h('a', {
                    className: 'dmn-dropdown-item',
                    style: { textDecoration: 'none' },
                    href: meetingApi.exportUrl(activeMeeting.id, 'srt'),
                    download: `${activeMeeting.title || 'meeting'}.srt`,
                    onClick: () => setExportOpen(false),
                  }, t('controls.exportSrt')),
                  activeMeeting.hasAudio
                    ? h('a', {
                        className: 'dmn-dropdown-item',
                        style: { textDecoration: 'none' },
                        href: meetingApi.exportUrl(activeMeeting.id, 'wav'),
                        download: `${activeMeeting.title || 'meeting'}.wav`,
                        onClick: () => setExportOpen(false),
                      }, t('controls.exportWav'))
                    : null,
                  h('button', {
                    className: 'dmn-dropdown-item',
                    onClick: () => void handleSaveToWorkspace(),
                  }, t('controls.saveWorkspace')),
                )
              : null,
          )
        : null,
    ),

    // Row 2: low-weight micro-pill selector bar
    h('div', { className: 'dmn-topbar-meta' },
      h('label', { className: 'dmn-pill-select' },
        h(MicIcon, { size: 12 }),
        h('select', {
          value: selectedMic,
          disabled: isThisRecording,
          onChange: (e) => setSelectedMic(e.target.value),
        },
          h('option', { value: '' }, t('controls.micDefault')),
          mics.map((mic) => h('option', { key: mic.deviceId, value: mic.deviceId }, mic.label)),
        ),
      ),

      h('label', { className: 'dmn-pill-select' },
        h(MnWaveIcon),
        h('select', {
          value: selectedSttProvider,
          onChange: (e) => setSelectedSttProvider(e.target.value),
        },
          h('option', { value: 'auto' }, stt.available ? t('controls.sttAuto') : t('controls.sttMissing')),
          (stt.providers || []).map((p) =>
            h('option', { key: p.id, value: p.id }, `${p.name} (${p.preparation?.phase || 'unknown'})`),
          ),
        ),
      ),

      unpreparedProvider
        ? h('button', {
            className: 'dmn-btn dmn-btn-sm',
            onClick: () => void handlePrepareStt(unpreparedProvider.id),
          }, t('controls.prepareStt'))
        : null,

      h('label', { className: 'dmn-pill-select' },
        h(MnGlobeIcon),
        h('select', {
          value: selectedLang,
          onChange: (e) => setSelectedLang(e.target.value),
        },
          h('option', { value: 'auto' }, t('controls.langAuto')),
          h('option', { value: 'zh' }, t('controls.langZh')),
          h('option', { value: 'en' }, t('controls.langEn')),
        ),
      ),

      h('label', { className: 'dmn-pill-select', style: { marginLeft: 'auto' } },
        h(MnModelSparkIcon),
        h('select', {
          title: `${t('controls.modelBadge')}: ${selectedModel || defaultModel || t('controls.noModel')}`,
          value: selectedModel,
          onChange: (e) => void handleSelectModel(e.target.value),
        },
          h('option', { value: '' },
            `${t('controls.modelFollowSystem')}${defaultModel ? ` (${defaultModel})` : ''}`,
          ),
          modelGroups.map((group) =>
            h('optgroup', { key: group.providerId, label: group.providerName },
              group.models.map((m) =>
                h('option', { key: m.route, value: m.route },
                  m.name !== m.id ? `${m.name} (${m.id})` : m.route,
                ),
              ),
            ),
          ),
          selectedModel && !modelGroups.some((g) => g.models.some((m) => m.route === selectedModel))
            ? h('option', { value: selectedModel }, selectedModel)
            : null,
        ),
      ),
    ),
  )

  const renderTranscriptPane = () => h('section', { className: 'dmn-pane' },
    h('div', { className: 'dmn-pane-head' },
      h('div', { className: 'dmn-pane-head-row' },
        h('span', { className: 'dmn-pane-title' }, t('transcript.title')),
        h('input', {
          className: 'dmn-input',
          style: { marginLeft: 'auto', width: '124px', padding: '3px 8px', fontSize: '11.5px', borderColor: 'var(--dmn-border)' },
          value: speakerTag,
          onChange: (e) => setSpeakerTag(e.target.value),
          placeholder: t('transcript.speakerPlaceholder'),
        }),
      ),
      h('div', { className: 'dmn-pane-head-row' },
        h('div', { className: 'dmn-search-wrap' },
          h('span', { className: 'dmn-search-icon' }, h(MnSearchIcon)),
          h('input', {
            className: 'dmn-input dmn-search-input',
            type: 'search',
            value: segFilter,
            onChange: (e) => setSegFilter(e.target.value),
            placeholder: t('transcript.search'),
          }),
        ),
        h('button', {
          className: `dmn-star-pill${starredOnly ? ' active' : ''}`,
          onClick: () => setStarredOnly((v) => !v),
        }, `★ ${t('transcript.starredOnly')}`),
      ),
    ),

    h('div', { className: 'dmn-scroll', ref: transcriptScrollRef },
      !activeMeeting || filteredSegments.length === 0
        ? h('div', { className: 'dmn-empty' },
            isThisRecording ? t('transcript.emptyRecording') : t('transcript.emptyIdle'),
          )
        : filteredSegments.map((seg) =>
            h('div', { key: seg.id, className: `dmn-seg${seg.starred ? ' starred' : ''}` },
              h('div', { className: 'dmn-seg-meta' },
                h('span', { className: 'dmn-seg-time' }, formatElapsed(seg.startMs || 0)),
                editingSpeakerSegId === seg.id
                  ? h('input', {
                      className: 'dmn-input',
                      style: { padding: '1px 6px', width: '110px', fontSize: '11px' },
                      autoFocus: true,
                      value: editingSpeakerText,
                      onChange: (e) => setEditingSpeakerText(e.target.value),
                      onBlur: async () => {
                        setEditingSpeakerSegId(null)
                        const res = await meetingApi.updateSegment({
                          meetingId: activeMeeting.id,
                          segmentId: seg.id,
                          speaker: editingSpeakerText,
                        }).catch(() => null)
                        if (res?.meeting) setActiveMeeting(res.meeting)
                      },
                      onKeyDown: (e) => { if (e.key === 'Enter') e.currentTarget.blur() },
                    })
                  : h('span', {
                      className: 'dmn-seg-speaker',
                      title: t('transcript.editSpeaker'),
                      onClick: () => {
                        setEditingSpeakerSegId(seg.id)
                        setEditingSpeakerText(seg.speaker || '')
                      },
                    }, seg.speaker || `+ ${t('transcript.editSpeaker')}`),
                h('span', { className: 'dmn-seg-actions' },
                  h('button', {
                    className: 'dmn-btn dmn-btn-sm',
                    title: t('transcript.lookupKb'),
                    disabled: assistBusy,
                    onClick: () => void handleLookupSegment(seg),
                  }, t('transcript.lookupKb')),
                  h('button', {
                    className: 'dmn-btn dmn-btn-sm',
                    title: t('transcript.star'),
                    onClick: async () => {
                      const res = await meetingApi.updateSegment({
                        meetingId: activeMeeting.id,
                        segmentId: seg.id,
                        starred: !seg.starred,
                      }).catch(() => null)
                      if (res?.meeting) setActiveMeeting(res.meeting)
                    },
                  }, seg.starred ? '★' : '☆'),
                  h('button', {
                    className: 'dmn-btn dmn-btn-sm',
                    title: 'Delete',
                    onClick: async () => {
                      const res = await meetingApi.updateSegment({
                        meetingId: activeMeeting.id,
                        segmentId: seg.id,
                        action: 'delete',
                      }).catch(() => null)
                      if (res?.meeting) setActiveMeeting(res.meeting)
                    },
                  }, '×'),
                ),
              ),
              editingSegId === seg.id
                ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                    h('textarea', {
                      className: 'dmn-textarea',
                      rows: 2,
                      autoFocus: true,
                      value: editingSegText,
                      onChange: (e) => setEditingSegText(e.target.value),
                    }),
                    h('div', { style: { display: 'flex', gap: '6px' } },
                      h('button', {
                        className: 'dmn-btn dmn-btn-primary dmn-btn-sm',
                        onClick: async () => {
                          const res = await meetingApi.updateSegment({
                            meetingId: activeMeeting.id,
                            segmentId: seg.id,
                            text: editingSegText,
                          }).catch(() => null)
                          if (res?.meeting) setActiveMeeting(res.meeting)
                          setEditingSegId(null)
                        },
                      }, t('transcript.save')),
                      h('button', {
                        className: 'dmn-btn dmn-btn-sm',
                        onClick: () => setEditingSegId(null),
                      }, t('transcript.cancel')),
                    ),
                  )
                : h('div', {
                    className: 'dmn-seg-text',
                    title: t('transcript.clickEdit'),
                    onClick: () => {
                      setEditingSegId(seg.id)
                      setEditingSegText(seg.text || '')
                    },
                  }, seg.text),
            ),
          ),
    ),

    h('div', { className: 'dmn-seg-footer' },
      h('span', { style: { display: 'inline-flex', alignItems: 'center' } },
        recState.pendingChunks > 0
          ? `${t('transcript.transcribing')} ${recState.pendingChunks} ${t('transcript.chunks')}`
          : h(Fragment, null,
              h('span', { className: 'dmn-live-dot' }),
              `${(activeMeeting?.segments || []).length} ${t('sidebar.segments')} · ${isThisRecording ? t('transcript.listeningFooter') : t('controls.idle')}`,
            ),
      ),
      activeMeeting?.summaryModel
        ? h('span', null, `${t('summary.updatedAt')} ${new Date(activeMeeting.summaryUpdatedAt).toLocaleTimeString()}`)
        : null,
    ),
  )

  const renderSummaryTab = () => {
    const s = activeMeeting?.summary
    return h('div', { className: 'dmn-pane', style: { flex: 1, border: 'none', borderRadius: 0, boxShadow: 'none', background: 'transparent' } },
      h('div', { className: 'dmn-pane-toolbar' },
        h('button', {
          className: `dmn-btn dmn-btn-ghost dmn-btn-sm${summaryView === 'live' ? ' dmn-btn-primary' : ''}`,
          style: summaryView === 'live' ? { background: 'var(--dmn-indigo-soft)', color: 'var(--dmn-indigo)' } : undefined,
          onClick: () => setSummaryView('live'),
        }, t('summary.viewLive')),
        h('button', {
          className: `dmn-btn dmn-btn-ghost dmn-btn-sm${summaryView === 'minutes' ? ' dmn-btn-primary' : ''}`,
          style: summaryView === 'minutes' ? { background: 'var(--dmn-indigo-soft)', color: 'var(--dmn-indigo)' } : undefined,
          onClick: () => setSummaryView('minutes'),
        }, t('summary.viewMinutes')),
        h('div', { style: { marginLeft: 'auto', display: 'flex', gap: '2px', flexWrap: 'wrap' } },
          h('button', {
            className: 'dmn-btn dmn-btn-ghost dmn-btn-sm',
            disabled: !activeMeeting || summaryBusy || !(activeMeeting.segments || []).length,
            onClick: () => void handleRefreshSummary(),
          }, summaryBusy ? t('summary.refreshing') : `↻ ${t('summary.refresh')}`),
          h('button', {
            className: 'dmn-btn dmn-btn-ghost dmn-btn-sm',
            disabled: !activeMeeting || minutesBusy || (!(activeMeeting.segments || []).length && !(activeMeeting.notes || []).length),
            onClick: () => void handleGenerateMinutes(),
          }, minutesBusy ? t('summary.generatingMinutes') : `✦ ${t('summary.genMinutes')}`),
          summaryView === 'minutes' && activeMeeting?.finalMinutes && !editingMinutes
            ? h('button', {
                className: 'dmn-btn dmn-btn-ghost dmn-btn-sm',
                onClick: () => {
                  setEditingMinutesText(activeMeeting.finalMinutes || '')
                  setEditingMinutes(true)
                },
              }, t('minutes.edit'))
            : null,
          summaryView === 'minutes' && activeMeeting?.previousFinalMinutes
            ? h('button', {
                className: 'dmn-btn dmn-btn-ghost dmn-btn-sm',
                disabled: minutesBusy,
                onClick: () => void handleUndoMinutes(),
              }, t('minutes.undo'))
            : null,
          h('button', {
            className: 'dmn-btn dmn-btn-ghost dmn-btn-sm',
            disabled: !activeMeeting,
            onClick: () => void handleCopySummary(),
          }, copiedFlag ? t('summary.copied') : t('summary.copy')),
        ),
      ),
      h('div', { className: 'dmn-scroll' },
        summaryView === 'minutes'
          ? (editingMinutes
              ? h('div', { className: 'dmn-card', style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
                  h('textarea', {
                    className: 'dmn-textarea',
                    style: { width: '100%', minHeight: '320px', fontFamily: 'var(--ds-font-family-code, monospace)' },
                    value: editingMinutesText,
                    onChange: (e) => setEditingMinutesText(e.target.value),
                  }),
                  h('div', { style: { display: 'flex', gap: '6px' } },
                    h('button', { className: 'dmn-btn dmn-btn-primary dmn-btn-sm', onClick: () => void handleSaveManualMinutes() }, t('transcript.save')),
                    h('button', { className: 'dmn-btn dmn-btn-sm', onClick: () => setEditingMinutes(false) }, t('transcript.cancel')),
                  ),
                )
              : (activeMeeting?.finalMinutes
                  ? h(Fragment, null,
                      h('div', { className: 'dmn-chips' },
                        ['minutes.chip1', 'minutes.chip2', 'minutes.chip3', 'minutes.chip4'].map((k) =>
                          h('button', {
                            key: k,
                            className: 'dmn-chip',
                            disabled: minutesBusy,
                            onClick: () => void handleReviseMinutes(t(k)),
                          }, t(k)),
                        ),
                      ),
                      h('div', { className: 'dmn-card' },
                        h('pre', { className: 'dmn-pre' }, activeMeeting.finalMinutes),
                      ),
                    )
                  : h('div', { className: 'dmn-empty' }, t('summary.empty'))))
          : (!s
              ? h('div', { className: 'dmn-empty' }, t('summary.empty'))
              : h(Fragment, null,
                  s.overview
                    ? h('div', { className: 'dmn-card' },
                        h('div', { className: 'dmn-card-title' }, t('summary.overview')),
                        h('div', { style: { whiteSpace: 'pre-wrap' } }, s.overview),
                      )
                    : null,
                  Array.isArray(s.topics) && s.topics.length > 0
                    ? h('div', { className: 'dmn-card' },
                        h('div', { className: 'dmn-card-title' }, t('summary.topics')),
                        s.topics.map((tp, i) =>
                          h('div', { key: i, className: 'dmn-topic' },
                            h('div', { className: 'dmn-topic-head' },
                              tp.timestamp ? h('span', { className: 'dmn-seg-time' }, tp.timestamp) : null,
                              h('span', null, tp.title),
                            ),
                            tp.detail ? h('div', { className: 'dmn-topic-detail' }, tp.detail) : null,
                          ),
                        ),
                      )
                    : null,
                  Array.isArray(s.decisions) && s.decisions.length > 0
                    ? h('div', { className: 'dmn-card' },
                        h('div', { className: 'dmn-card-title' }, t('summary.decisions')),
                        h('ul', { className: 'dmn-list' },
                          s.decisions.map((d, i) => h('li', { key: i }, d)),
                        ),
                      )
                    : null,
                  Array.isArray(s.actionItems) && s.actionItems.length > 0
                    ? h('div', { className: 'dmn-card' },
                        h('div', { className: 'dmn-card-title' }, t('summary.actions')),
                        h('ul', { className: 'dmn-action-list' },
                          s.actionItems.map((item, i) =>
                            h('li', { key: i, className: 'dmn-action-item' },
                              h('span', { className: 'dmn-action-check' }),
                              h('span', null,
                                item.task,
                                item.owner ? h('span', { className: 'dmn-badge', style: { marginLeft: '6px' } }, item.owner) : null,
                                item.due ? h('span', { className: 'dmn-badge', style: { marginLeft: '4px' } }, item.due) : null,
                              ),
                            ),
                          ),
                        ),
                      )
                    : null,
                )),
      ),
      summaryView === 'minutes' && activeMeeting && !editingMinutes
        ? h('div', { className: 'dmn-composer' },
            h('textarea', {
              className: 'dmn-textarea',
              rows: 2,
              disabled: minutesBusy || (!(activeMeeting.segments || []).length && !(activeMeeting.notes || []).length),
              value: minutesReviseDraft,
              placeholder: t('minutes.revisePlaceholder'),
              onChange: (e) => setMinutesReviseDraft(e.target.value),
              onKeyDown: (e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  void handleReviseMinutes()
                }
              },
            }),
            h('button', {
              className: 'dmn-btn dmn-btn-primary',
              disabled: minutesBusy || !minutesReviseDraft.trim(),
              onClick: () => void handleReviseMinutes(),
            }, minutesBusy ? t('minutes.revising') : t('minutes.reviseSend')),
          )
        : null,
    )
  }

  const renderNotesTab = () => h('div', { className: 'dmn-pane', style: { flex: 1, border: 'none', borderRadius: 0, boxShadow: 'none', background: 'transparent' } },
    h('div', { className: 'dmn-scroll' },
      !activeMeeting || (activeMeeting.notes || []).length === 0
        ? h('div', { className: 'dmn-empty' }, t('notes.empty'))
        : [...(activeMeeting.notes || [])].reverse().map((note) =>
            h('div', { key: note.id, className: 'dmn-card' },
              h('div', { className: 'dmn-seg-meta' },
                h('span', { className: 'dmn-seg-time' }, formatElapsed(note.offsetMs || 0)),
                h('button', {
                  className: 'dmn-btn dmn-btn-sm',
                  style: { marginLeft: 'auto' },
                  onClick: async () => {
                    const res = await meetingApi.mutateNote({
                      meetingId: activeMeeting.id,
                      noteId: note.id,
                      action: 'delete',
                    }).catch(() => null)
                    if (res?.meeting) setActiveMeeting(res.meeting)
                  },
                }, '×'),
              ),
              h('div', { style: { whiteSpace: 'pre-wrap' } }, note.text),
            ),
          ),
    ),
    h('div', { className: 'dmn-composer' },
      h('textarea', {
        className: 'dmn-textarea',
        rows: 2,
        disabled: !activeMeeting,
        value: noteDraft,
        placeholder: t('notes.placeholder'),
        onChange: (e) => setNoteDraft(e.target.value),
        onKeyDown: (e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            void handleAddNote()
          }
        },
      }),
      h('button', {
        className: 'dmn-btn dmn-btn-primary',
        disabled: !activeMeeting || !noteDraft.trim(),
        onClick: () => void handleAddNote(),
      }, t('notes.add')),
    ),
  )

  const renderAskTab = () => h('div', { className: 'dmn-pane', style: { flex: 1, border: 'none', borderRadius: 0, boxShadow: 'none', background: 'transparent' } },
    h('div', { className: 'dmn-scroll' },
      h('div', { className: 'dmn-chips' },
        ['ask.chip1', 'ask.chip2', 'ask.chip3', 'ask.chip4'].map((k) =>
          h('button', {
            key: k,
            className: 'dmn-chip',
            disabled: !activeMeeting || askBusy,
            onClick: () => void handleAsk(t(k)),
          }, t(k)),
        ),
      ),
      !activeMeeting || (activeMeeting.qa || []).length === 0
        ? h('div', { className: 'dmn-empty' }, t('ask.empty'))
        : [...(activeMeeting.qa || [])].reverse().map((item) =>
            h('div', { key: item.id, className: 'dmn-card' },
              h('div', { className: 'dmn-qa-q' }, `Q: ${item.question}`),
              h('div', { className: 'dmn-qa-a' }, item.answer),
            ),
          ),
    ),
    h('div', { className: 'dmn-composer' },
      h('textarea', {
        className: 'dmn-textarea',
        rows: 2,
        disabled: !activeMeeting || askBusy,
        value: askDraft,
        placeholder: t('ask.placeholder'),
        onChange: (e) => setAskDraft(e.target.value),
        onKeyDown: (e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            void handleAsk()
          }
        },
      }),
      h('button', {
        className: 'dmn-btn dmn-btn-primary',
        disabled: !activeMeeting || askBusy || !askDraft.trim(),
        onClick: () => void handleAsk(),
      }, askBusy ? t('ask.thinking') : t('ask.send')),
    ),
  )

  const renderSettingsTab = () => {
    const draft = settingsDraft || settings
    const remoteSources = getDraftRemoteSources(draft)
    const savedSources = getDraftRemoteSources(settings)
    const savedEnabledCount = savedSources.filter((s) => s && s.enabled !== false && String(s.url || '').trim()).length
    const savedCountLabel = t('settings.remoteKbSavedCount')
      .replace('{saved}', String(savedSources.length))
      .replace('{enabled}', String(savedEnabledCount))
    const hasUnsavedRemoteChange = JSON.stringify(remoteSources.map((s) => ({
      id: s.id, name: s.name, enabled: s.enabled !== false, url: s.url || '', authHeader: s.authHeader || 'Authorization', mode: s.mode || 'hybrid', topK: Number(s.topK) || 5,
    }))) !== JSON.stringify(savedSources.map((s) => ({
      id: s.id, name: s.name, enabled: s.enabled !== false, url: s.url || '', authHeader: s.authHeader || 'Authorization', mode: s.mode || 'hybrid', topK: Number(s.topK) || 5,
    }))) || Object.values(remoteKbKeyDrafts).some((v) => String(v || '').trim().length > 0)
    const webProvider = draft.webSearchProvider || 'auto'
    const isLlmOnlyWeb = webProvider === 'llm_only'
    const isZeroConfigWeb = webProvider === 'auto' || webProvider === 'builtin_open' || isLlmOnlyWeb
    const isOfficialApiWeb = webProvider === 'bocha' || webProvider === 'tavily' || webProvider === 'serper'
    return h('div', { className: 'dmn-scroll' },
      hostOutdated
        ? h('div', {
            className: 'dmn-card',
            style: {
              borderColor: 'rgba(245, 158, 11, 0.55)',
              background: 'rgba(245, 158, 11, 0.1)',
              color: '#92400E',
              fontSize: '12px',
              lineHeight: 1.55,
              fontWeight: 500,
            },
          }, `⚠ ${t('settings.hostOutdatedWarn')}`)
        : null,
      h('div', { className: 'dmn-card', style: { display: 'flex', flexDirection: 'column', gap: '9px', borderColor: 'rgba(2, 132, 199, 0.25)' } },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
            h('div', { className: 'dmn-card-title', style: { color: '#0369A1', marginBottom: 0 } }, t('settings.remoteKbTitle')),
            h('span', { className: 'dmn-badge', style: { background: 'rgba(2, 132, 199, 0.1)', color: '#0369A1' } }, savedCountLabel),
          ),
          h('button', {
            className: 'dmn-btn dmn-btn-sm',
            disabled: remoteSources.length >= 6,
            onClick: handleAddRemoteKbSource,
          }, `+ ${t('settings.remoteKbAdd')}`),
        ),
        hasUnsavedRemoteChange
          ? h('div', { style: { fontSize: '11px', color: '#B45309', fontWeight: 500 } }, `● ${t('settings.unsavedHint')}`)
          : null,
        h('p', { style: { margin: 0, fontSize: '11.5px', color: 'var(--dmn-text-2)', lineHeight: 1.55 } },
          t('settings.remoteKbHint'),
        ),
        remoteSources.length === 0
          ? h('div', { style: { fontSize: '11.5px', color: 'var(--dmn-text-3)', padding: '6px 0' } }, t('settings.remoteKbEmpty'))
          : remoteSources.map((src, idx) => {
              const testBusy = Boolean(remoteKbTestBusyMap[src.id])
              const testMsg = remoteKbTestMsgMap[src.id]
              return h('div', { key: src.id || idx, className: 'dmn-rkb-item' },
                h('div', { className: 'dmn-rkb-item-head' },
                  h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px', cursor: 'pointer', fontWeight: 500, fontSize: '11.5px' } },
                    h('input', {
                      type: 'checkbox',
                      checked: src.enabled !== false,
                      onChange: (e) => handleUpdateRemoteKbSource(src.id, { enabled: e.target.checked }),
                    }),
                    h('span', null, t('settings.remoteKbItemEnable')),
                  ),
                  h('input', {
                    className: 'dmn-input',
                    style: { flex: 1, minWidth: '110px', padding: '4px 8px', fontWeight: 600 },
                    value: src.name || '',
                    placeholder: t('settings.remoteKbNamePlaceholder'),
                    onChange: (e) => handleUpdateRemoteKbSource(src.id, { name: e.target.value }),
                  }),
                  h('button', {
                    className: 'dmn-btn dmn-btn-ghost dmn-btn-sm',
                    style: { color: '#dc2626' },
                    onClick: () => handleDeleteRemoteKbSource(src.id),
                  }, t('settings.remoteKbDelete')),
                ),
                h('label', { style: { display: 'flex', flexDirection: 'column', gap: '3px' } },
                  h('span', { style: { fontSize: '11px', color: 'var(--dmn-text-2)' } }, t('settings.remoteKbUrl')),
                  h('input', {
                    className: 'dmn-input',
                    type: 'url',
                    value: src.url || '',
                    placeholder: t('settings.remoteKbUrlPlaceholder'),
                    onChange: (e) => handleUpdateRemoteKbSource(src.id, { url: e.target.value }),
                  }),
                ),
                h('label', { style: { display: 'flex', flexDirection: 'column', gap: '3px' } },
                  h('span', { style: { fontSize: '11px', color: 'var(--dmn-text-2)' } },
                    `${t('settings.remoteKbApiKey')}${src.hasKey ? `（${t('settings.remoteParserKeySaved')}${src.apiKeyHint}）` : ''}`,
                  ),
                  h('div', { style: { display: 'flex', gap: '6px' } },
                    h('input', {
                      className: 'dmn-input',
                      style: { flex: 1 },
                      type: 'password',
                      autoComplete: 'off',
                      value: remoteKbKeyDrafts[src.id] || '',
                      placeholder: src.hasKey ? t('settings.remoteParserKeyKeep') : 'sk-...',
                      onChange: (e) => setRemoteKbKeyDrafts((prev) => ({ ...prev, [src.id]: e.target.value })),
                    }),
                    src.hasKey
                      ? h('button', {
                          className: 'dmn-btn dmn-btn-sm',
                          onClick: () => handleClearRemoteKbSourceKey(src.id),
                        }, t('settings.remoteParserClearKey'))
                      : null,
                  ),
                ),
                h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 78px 1fr', gap: '6px' } },
                  h('label', { style: { display: 'flex', flexDirection: 'column', gap: '3px' } },
                    h('span', { style: { fontSize: '11px', color: 'var(--dmn-text-2)' } }, t('settings.remoteKbAuthHeader')),
                    h('input', {
                      className: 'dmn-input',
                      value: src.authHeader || 'Authorization',
                      onChange: (e) => handleUpdateRemoteKbSource(src.id, { authHeader: e.target.value }),
                    }),
                  ),
                  h('label', { style: { display: 'flex', flexDirection: 'column', gap: '3px' } },
                    h('span', { style: { fontSize: '11px', color: 'var(--dmn-text-2)' } }, 'Top-K'),
                    h('input', {
                      className: 'dmn-input',
                      type: 'number',
                      min: 1,
                      max: 15,
                      value: src.topK ?? 5,
                      onChange: (e) => handleUpdateRemoteKbSource(src.id, { topK: Number(e.target.value) || 5 }),
                    }),
                  ),
                  h('label', { style: { display: 'flex', flexDirection: 'column', gap: '3px' } },
                    h('span', { style: { fontSize: '11px', color: 'var(--dmn-text-2)' } }, t('settings.remoteKbMode')),
                    h('select', {
                      className: 'dmn-select',
                      value: src.mode || 'hybrid',
                      onChange: (e) => handleUpdateRemoteKbSource(src.id, { mode: e.target.value }),
                    },
                      h('option', { value: 'hybrid' }, 'hybrid'),
                      h('option', { value: 'vector' }, 'vector'),
                      h('option', { value: 'keyword' }, 'keyword'),
                    ),
                  ),
                ),
                h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
                  h('button', {
                    className: 'dmn-btn dmn-btn-sm',
                    disabled: testBusy || !src.url,
                    onClick: () => void handleTestRemoteKbSource(src),
                  }, testBusy ? t('settings.remoteKbTesting') : t('settings.remoteKbTest')),
                  testMsg
                    ? h('span', {
                        style: {
                          fontSize: '11px',
                          color: testMsg.ok ? '#15803d' : '#dc2626',
                        },
                      }, testMsg.text)
                    : null,
                ),
              )
            }),
        h('label', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
          h('span', { style: { fontSize: '11.5px', color: 'var(--dmn-text-2)' } }, t('settings.remoteKbPriority')),
          h('select', {
            className: 'dmn-select',
            value: draft.remoteKbPriority || 'merge',
            onChange: (e) => setSettingsDraft({ ...draft, remoteKbPriority: e.target.value }),
          },
            h('option', { value: 'merge' }, t('settings.remoteKbPriorityMerge')),
            h('option', { value: 'local_first' }, t('settings.remoteKbPriorityLocalFirst')),
            h('option', { value: 'remote_only' }, t('settings.remoteKbPriorityRemoteOnly')),
          ),
        ),
        h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', paddingTop: '2px' } },
          h('button', {
            className: 'dmn-btn dmn-btn-primary dmn-btn-sm',
            onClick: () => void handleSaveSettings(),
          }, t('settings.save')),
          settingsSavedMsg ? h('span', { style: { fontSize: '11.5px', color: '#16a34a' } }, settingsSavedMsg) : null,
        ),
      ),

      h('div', { className: 'dmn-card', style: { display: 'flex', flexDirection: 'column', gap: '9px', borderColor: 'rgba(14, 165, 233, 0.28)' } },
        h('div', { className: 'dmn-card-title', style: { color: '#0284C7', marginBottom: '2px' } }, t('settings.webSearchTitle')),
        h('p', { style: { margin: 0, fontSize: '11.5px', color: 'var(--dmn-text-2)', lineHeight: 1.55 } },
          t('settings.webSearchHint'),
        ),
        h('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontWeight: 500 } },
          h('input', {
            type: 'checkbox',
            checked: Boolean(draft.webSearchEnabled),
            onChange: (e) => setSettingsDraft({ ...draft, webSearchEnabled: e.target.checked }),
          }),
          h('span', null, t('settings.webSearchEnable')),
        ),
        h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 84px', gap: '8px' } },
          h('label', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
            h('span', { style: { fontSize: '11.5px', color: 'var(--dmn-text-2)' } }, t('settings.webSearchProvider')),
            h('select', {
              className: 'dmn-select',
              value: webProvider,
              onChange: (e) => setSettingsDraft({ ...draft, webSearchProvider: e.target.value }),
            },
              h('option', { value: 'auto' }, t('settings.webSearchProviderAuto')),
              h('option', { value: 'llm_only' }, t('settings.webSearchProviderLlmOnly')),
              h('option', { value: 'bocha' }, t('settings.webSearchProviderBocha')),
              h('option', { value: 'tavily' }, t('settings.webSearchProviderTavily')),
              h('option', { value: 'serper' }, t('settings.webSearchProviderSerper')),
              h('option', { value: 'searxng' }, t('settings.webSearchProviderSearxng')),
              h('option', { value: 'custom' }, t('settings.webSearchProviderCustom')),
              h('option', { value: 'builtin_open' }, t('settings.webSearchProviderBuiltinOpen')),
            ),
          ),
          h('label', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
            h('span', { style: { fontSize: '11.5px', color: 'var(--dmn-text-2)' } }, t('settings.webSearchTopK')),
            h('input', {
              className: 'dmn-input',
              type: 'number',
              min: 1,
              max: 10,
              disabled: isLlmOnlyWeb,
              value: draft.webSearchTopK ?? 4,
              onChange: (e) => setSettingsDraft({ ...draft, webSearchTopK: Number(e.target.value) || 4 }),
            }),
          ),
        ),
        h('label', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
          h('span', { style: { fontSize: '11.5px', color: 'var(--dmn-text-2)' } }, t('settings.webSearchModel')),
          h('select', {
            className: 'dmn-select',
            value: draft.webSearchModel || '',
            onChange: (e) => setSettingsDraft({ ...draft, webSearchModel: e.target.value }),
          },
            h('option', { value: '' },
              `${t('settings.webSearchModelFollow')}${(selectedModel || defaultModel) ? ` (${selectedModel || defaultModel})` : ''}`,
            ),
            modelGroups.map((group) =>
              h('optgroup', { key: group.providerId, label: group.providerName },
                group.models.map((m) =>
                  h('option', { key: m.route, value: m.route },
                    m.name !== m.id ? `${m.name} (${m.id})` : m.route,
                  ),
                ),
              ),
            ),
            draft.webSearchModel && !modelGroups.some((g) => g.models.some((m) => m.route === draft.webSearchModel))
              ? h('option', { value: draft.webSearchModel }, draft.webSearchModel)
              : null,
          ),
        ),
        !isLlmOnlyWeb
          ? h('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '12px' } },
              h('input', {
                type: 'checkbox',
                checked: draft.webSearchLlmFallback !== false,
                onChange: (e) => setSettingsDraft({ ...draft, webSearchLlmFallback: e.target.checked }),
              }),
              h('span', null, t('settings.webSearchLlmFallback')),
            )
          : null,
        isZeroConfigWeb
          ? h('div', {
              style: {
                padding: '8px 10px',
                borderRadius: '8px',
                background: isLlmOnlyWeb ? 'rgba(99, 102, 241, 0.08)' : 'rgba(14, 165, 233, 0.08)',
                border: isLlmOnlyWeb ? '1px solid rgba(99, 102, 241, 0.25)' : '1px solid rgba(14, 165, 233, 0.24)',
                fontSize: '11.5px',
                color: isLlmOnlyWeb ? '#4338CA' : '#0369A1',
                lineHeight: 1.55,
              },
            }, isLlmOnlyWeb ? t('settings.webSearchLlmOnlyHint') : t('settings.webSearchZeroConfigHint'))
          : h(Fragment, null,
              h('label', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                h('span', { style: { fontSize: '11.5px', color: 'var(--dmn-text-2)' } },
                  isOfficialApiWeb ? t('settings.webSearchUrlOptional') : t('settings.webSearchUrl'),
                ),
                h('input', {
                  className: 'dmn-input',
                  type: 'url',
                  value: draft.webSearchUrl || '',
                  placeholder: t('settings.webSearchUrlPlaceholder'),
                  onChange: (e) => setSettingsDraft({ ...draft, webSearchUrl: e.target.value }),
                }),
              ),
              h('label', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                h('span', { style: { fontSize: '11.5px', color: 'var(--dmn-text-2)' } },
                  `${t('settings.webSearchApiKey')}${draft.webSearchHasKey ? `（${t('settings.remoteParserKeySaved')}${draft.webSearchApiKeyHint}）` : ''}`,
                ),
                h('div', { style: { display: 'flex', gap: '6px' } },
                  h('input', {
                    className: 'dmn-input',
                    style: { flex: 1 },
                    type: 'password',
                    autoComplete: 'off',
                    value: webSearchKeyDraft,
                    placeholder: draft.webSearchHasKey ? t('settings.remoteParserKeyKeep') : 'sk-...',
                    onChange: (e) => setWebSearchKeyDraft(e.target.value),
                  }),
                  draft.webSearchHasKey
                    ? h('button', {
                        className: 'dmn-btn dmn-btn-sm',
                        onClick: () => void handleSaveSettings({ clearWebSearchApiKey: true }),
                      }, t('settings.remoteParserClearKey'))
                    : null,
                ),
              ),
            ),
        h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', paddingTop: '2px' } },
          h('button', {
            className: 'dmn-btn dmn-btn-primary dmn-btn-sm',
            onClick: () => void handleSaveSettings(),
          }, t('settings.save')),
          h('button', {
            className: 'dmn-btn dmn-btn-sm',
            disabled: webSearchTestBusy,
            onClick: () => void handleTestWebSearch(),
          }, webSearchTestBusy ? t('settings.webSearchTesting') : t('settings.webSearchTest')),
          webSearchTestMsg
            ? h('span', {
                style: {
                  fontSize: '11.5px',
                  color: webSearchTestMsg.ok ? '#15803d' : '#dc2626',
                },
              }, webSearchTestMsg.text)
            : null,
        ),
      ),

      h('div', { className: 'dmn-card' },
        h('div', { className: 'dmn-card-title' }, t('settings.glossaryTitle')),
        h('p', { style: { margin: '0 0 8px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary, #57606a)' } },
          t('settings.glossaryHint'),
        ),
        h('textarea', {
          className: 'dmn-textarea',
          style: { width: '100%', minHeight: '140px', fontFamily: 'var(--ds-font-family-code, monospace)' },
          value: draft.glossaryText || '',
          placeholder: t('settings.glossaryPlaceholder'),
          onChange: (e) => setSettingsDraft({ ...draft, glossaryText: e.target.value }),
        }),
        h('div', { style: { display: 'flex', gap: '8px', marginTop: '10px', flexWrap: 'wrap', alignItems: 'center' } },
          h('button', { className: 'dmn-btn dmn-btn-primary dmn-btn-sm', onClick: () => void handleSaveSettings() }, t('settings.save')),
          h('button', {
            className: 'dmn-btn dmn-btn-sm',
            disabled: !activeMeeting,
            onClick: () => void handleReapplyGlossary(),
          }, t('settings.reapply')),
          settingsSavedMsg ? h('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-state-success-primary, #16a34a)' } }, settingsSavedMsg) : null,
        ),
      ),

      h('div', { className: 'dmn-card', style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
        h('label', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' } },
          h('span', null, t('settings.autoSummarySec')),
          h('input', {
            className: 'dmn-input',
            type: 'number',
            min: 15,
            max: 600,
            style: { width: '84px' },
            value: draft.autoSummaryIntervalSec ?? 60,
            onChange: (e) => setSettingsDraft({ ...draft, autoSummaryIntervalSec: Number(e.target.value) || 60 }),
          }),
        ),
        h('label', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' } },
          h('span', null, t('settings.autoSummaryMinSeg')),
          h('input', {
            className: 'dmn-input',
            type: 'number',
            min: 1,
            max: 30,
            style: { width: '84px' },
            value: draft.autoSummaryMinNewSegments ?? 4,
            onChange: (e) => setSettingsDraft({ ...draft, autoSummaryMinNewSegments: Number(e.target.value) || 4 }),
          }),
        ),
        h('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' } },
          h('input', {
            type: 'checkbox',
            checked: draft.saveAudio !== false,
            onChange: (e) => setSettingsDraft({ ...draft, saveAudio: e.target.checked }),
          }),
          h('span', null, t('settings.saveAudio')),
        ),
        h('div', null,
          h('button', { className: 'dmn-btn dmn-btn-primary dmn-btn-sm', onClick: () => void handleSaveSettings() }, t('settings.save')),
        ),
      ),

      h('div', { className: 'dmn-card', style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
        h('div', { className: 'dmn-card-title' }, t('settings.kbTitle')),
        h('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' } },
          h('input', {
            type: 'checkbox',
            checked: draft.autoKbAssist !== false,
            onChange: (e) => setSettingsDraft({ ...draft, autoKbAssist: e.target.checked }),
          }),
          h('span', null, t('settings.kbAutoDefault')),
        ),
        h('label', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' } },
          h('span', null, t('settings.kbCooldownSec')),
          h('input', {
            className: 'dmn-input',
            type: 'number',
            min: 1,
            max: 120,
            style: { width: '84px' },
            value: draft.kbAssistCooldownSec ?? 2,
            onChange: (e) => setSettingsDraft({ ...draft, kbAssistCooldownSec: Number(e.target.value) || 2 }),
          }),
        ),
        h('label', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
          h('span', { style: { fontSize: '11.5px', color: 'var(--dmn-text-2)' } }, t('settings.kbSensitivity')),
          h('select', {
            className: 'dmn-select',
            value: draft.kbAssistSensitivity || 'proactive',
            onChange: (e) => setSettingsDraft({ ...draft, kbAssistSensitivity: e.target.value }),
          },
            h('option', { value: 'proactive' }, t('settings.kbSensitivityProactive')),
            h('option', { value: 'balanced' }, t('settings.kbSensitivityBalanced')),
          ),
        ),

        h('div', { style: { borderTop: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,0.16))', paddingTop: '10px' } },
          h('div', { style: { fontWeight: 600, fontSize: '12px', marginBottom: '4px' } }, t('settings.remoteParserTitle')),
          h('p', { style: { margin: '0 0 8px', fontSize: '11.5px', color: 'var(--dsw-alias-label-secondary, #57606a)' } },
            t('settings.remoteParserHint'),
          ),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
            h('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' } },
              h('input', {
                type: 'checkbox',
                checked: Boolean(draft.remoteParserEnabled),
                onChange: (e) => setSettingsDraft({ ...draft, remoteParserEnabled: e.target.checked }),
              }),
              h('span', null, t('settings.remoteParserEnable')),
            ),
            h('label', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
              h('span', { style: { fontSize: '11.5px', color: 'var(--dsw-alias-label-secondary, #57606a)' } }, t('settings.remoteParserUrl')),
              h('input', {
                className: 'dmn-input',
                type: 'url',
                value: draft.remoteParserUrl || '',
                placeholder: t('settings.remoteParserUrlPlaceholder'),
                onChange: (e) => setSettingsDraft({ ...draft, remoteParserUrl: e.target.value }),
              }),
            ),
            h('label', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
              h('span', { style: { fontSize: '11.5px', color: 'var(--dsw-alias-label-secondary, #57606a)' } },
                `${t('settings.remoteParserApiKey')}${draft.remoteParserHasKey ? `（${t('settings.remoteParserKeySaved')}${draft.remoteParserApiKeyHint}）` : ''}`,
              ),
              h('div', { style: { display: 'flex', gap: '6px' } },
                h('input', {
                  className: 'dmn-input',
                  style: { flex: 1 },
                  type: 'password',
                  autoComplete: 'off',
                  value: remoteKeyDraft,
                  placeholder: draft.remoteParserHasKey ? t('settings.remoteParserKeyKeep') : 'sk-...',
                  onChange: (e) => setRemoteKeyDraft(e.target.value),
                }),
                draft.remoteParserHasKey
                  ? h('button', {
                      className: 'dmn-btn dmn-btn-sm',
                      onClick: () => void handleSaveSettings({ clearRemoteParserApiKey: true }),
                    }, t('settings.remoteParserClearKey'))
                  : null,
              ),
            ),
            h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' } },
              h('label', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                h('span', { style: { fontSize: '11.5px', color: 'var(--dsw-alias-label-secondary, #57606a)' } }, t('settings.remoteParserAuthHeader')),
                h('input', {
                  className: 'dmn-input',
                  value: draft.remoteParserAuthHeader || 'Authorization',
                  onChange: (e) => setSettingsDraft({ ...draft, remoteParserAuthHeader: e.target.value }),
                }),
              ),
              h('label', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                h('span', { style: { fontSize: '11.5px', color: 'var(--dsw-alias-label-secondary, #57606a)' } }, t('settings.remoteParserFormat')),
                h('select', {
                  className: 'dmn-select',
                  value: draft.remoteParserFormat || 'multipart',
                  onChange: (e) => setSettingsDraft({ ...draft, remoteParserFormat: e.target.value }),
                },
                  h('option', { value: 'multipart' }, t('settings.remoteParserFormatMultipart')),
                  h('option', { value: 'json' }, t('settings.remoteParserFormatJson')),
                ),
              ),
            ),
            h('label', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
              h('span', { style: { fontSize: '11.5px', color: 'var(--dsw-alias-label-secondary, #57606a)' } }, t('settings.remoteParserMode')),
              h('select', {
                className: 'dmn-select',
                value: draft.remoteParserMode || 'fallback',
                onChange: (e) => setSettingsDraft({ ...draft, remoteParserMode: e.target.value }),
              },
                h('option', { value: 'fallback' }, t('settings.remoteParserModeFallback')),
                h('option', { value: 'always' }, t('settings.remoteParserModeAlways')),
              ),
            ),
            h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
              h('button', {
                className: 'dmn-btn dmn-btn-primary dmn-btn-sm',
                onClick: () => void handleSaveSettings(),
              }, t('settings.save')),
              h('button', {
                className: 'dmn-btn dmn-btn-sm',
                disabled: remoteTestBusy || !draft.remoteParserUrl,
                onClick: () => void handleTestRemoteParser(),
              }, remoteTestBusy ? t('settings.remoteParserTesting') : t('settings.remoteParserTest')),
              remoteTestMsg
                ? h('span', {
                    style: {
                      fontSize: '11.5px',
                      color: remoteTestMsg.ok
                        ? 'var(--dsw-alias-state-success-primary, #16a34a)'
                        : 'var(--dsw-alias-state-error-primary, #dc2626)',
                    },
                  }, remoteTestMsg.text)
                : null,
            ),
          ),
        ),
      ),
    )
  }

  return h('div', { className: 'dmn-root', 'data-dsh-plugin': 'meeting-notes' },
    renderSidebar(),
    h('main', { className: 'dmn-main' },
      renderTopbar(),
      banner
        ? h('div', { className: `dmn-banner ${banner.kind}` },
            h('span', null, banner.text),
            h('button', { className: 'dmn-btn dmn-btn-sm', onClick: () => setBanner(null) }, '×'),
          )
        : null,
      h('div', {
        ref: bodyRef,
        className: 'dmn-body',
        style: {
          '--dmn-c1': `${paneRatios[0]}fr`,
          '--dmn-c2': `${paneRatios[1]}fr`,
          '--dmn-c3': `${paneRatios[2]}fr`,
        },
      },
        renderTranscriptPane(),
        h('div', {
          className: `dmn-splitter${draggingSplitter === 0 ? ' dragging' : ''}`,
          role: 'separator',
          'aria-orientation': 'vertical',
          title: t('layout.resizeHint'),
          onPointerDown: (ev) => startSplitDrag(0, ev),
          onDoubleClick: resetPaneRatios,
        }, h('span', { className: 'dmn-splitter-bar' })),
        h('section', { className: 'dmn-pane dmn-pane-assistant', 'data-dsh-panel': 'meeting-assistant' },
          h(KbAssistantPane, {
            activeMeeting,
            setActiveMeeting,
            settings,
            onOpenSettings: () => setRightTab('settings'),
            packs,
            setPacks,
            selectedModel,
            assistBusy,
            setAssistBusy,
            isRecording: Boolean(isThisRecording),
            showBanner,
          }),
        ),
        h('div', {
          className: `dmn-splitter${draggingSplitter === 1 ? ' dragging' : ''}`,
          role: 'separator',
          'aria-orientation': 'vertical',
          title: t('layout.resizeHint'),
          onPointerDown: (ev) => startSplitDrag(1, ev),
          onDoubleClick: resetPaneRatios,
        }, h('span', { className: 'dmn-splitter-bar' })),
        h('section', { className: 'dmn-pane dmn-pane-right' },
          h('div', { className: 'dmn-pane-head', style: { borderBottom: 'none', paddingBottom: '8px' } },
            h('span', { className: 'dmn-pane-title' }, t('right.title')),
          ),
          h('div', { className: 'dmn-seg-tabs-wrap' },
            h('div', { className: 'dmn-seg-tabs' },
              [
                ['summary', t('tab.summary'), 0],
                ['notes', t('tab.notes'), (activeMeeting?.notes || []).length],
                ['ask', t('tab.ask'), 0],
                ['settings', t('tab.settings'), 0],
              ].map(([id, label, count]) =>
                h('button', {
                  key: id,
                  className: `dmn-seg-tab${rightTab === id ? ' active' : ''}`,
                  onClick: () => setRightTab(id),
                },
                  label,
                  count > 0 ? h('span', { style: { opacity: 0.65, fontSize: '10.5px' } }, count) : null,
                ),
              ),
            ),
          ),
          rightTab === 'summary' ? renderSummaryTab()
            : rightTab === 'notes' ? renderNotesTab()
              : rightTab === 'ask' ? renderAskTab()
                : renderSettingsTab(),
        ),
      ),
    ),
  )
}
