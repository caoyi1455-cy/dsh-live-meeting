/**
 * Main React UI for `dsh-meeting-notes` (zero-JSX `React.createElement` so the
 * plugin builds with zero external bundler dependencies).
 */

const WAVE_WEIGHTS = [0.35, 0.55, 0.85, 1.0, 0.72, 0.92, 0.62, 0.42, 0.78, 0.5]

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
    width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round',
  },
    h('rect', { x: 2, y: 2.5, width: 12, height: 11, rx: 1.8 }),
    h('path', { d: 'M6 2.5v11' }),
  )
}

export function MeetingNotesView() {
  const [sidebarOpen, setSidebarOpen] = useState(true)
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
  })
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

  // Right pane tabs & state
  const [rightTab, setRightTab] = useState('summary') // 'summary' | 'notes' | 'ask' | 'settings'
  const [summaryView, setSummaryView] = useState('live') // 'live' | 'minutes'
  const [summaryBusy, setSummaryBusy] = useState(false)
  const [minutesBusy, setMinutesBusy] = useState(false)
  const [minutesReviseDraft, setMinutesReviseDraft] = useState('')
  const [editingMinutes, setEditingMinutes] = useState(false)
  const [editingMinutesText, setEditingMinutesText] = useState('')
  const [copiedFlag, setCopiedFlag] = useState(false)

  const [noteDraft, setNoteDraft] = useState('')
  const [askDraft, setAskDraft] = useState('')
  const [askBusy, setAskBusy] = useState(false)

  const [settingsDraft, setSettingsDraft] = useState(null)
  const [settingsSavedMsg, setSettingsSavedMsg] = useState('')

  const [banner, setBanner] = useState(null) // { kind: 'error' | 'info', text: string }
  const [titleDraft, setTitleDraft] = useState('')

  const transcriptScrollRef = useRef(null)
  const activeIdRef = useRef(null)
  const speakerTagRef = useRef(speakerTag)
  const sttProviderRef = useRef(selectedSttProvider)
  const langRef = useRef(selectedLang)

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
      if (ev.type === 'meeting-created' || ev.type === 'meeting-updated' || ev.type === 'meeting-deleted' || ev.type === 'segment-added' || ev.type === 'summary-updated') {
        void meetingApi.bootstrap().then((d) => {
          setMeetings(d.meetings || [])
          if (d.stt) setStt(d.stt)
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

  // Auto-scroll transcript to bottom when new segments arrive
  useEffect(() => {
    const el = transcriptScrollRef.current
    if (!el) return
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 140
    if (nearBottom) {
      el.scrollTop = el.scrollHeight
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

  const handleStartRecording = async () => {
    let target = activeMeeting
    if (!target || target.status === 'completed') {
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
    if (!liveSession.recorder) return
    liveSession.recorder.resume()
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

  const handleSaveSettings = async () => {
    if (!settingsDraft) return
    try {
      const res = await meetingApi.updateSettings(settingsDraft)
      setSettings(res.settings)
      setSettingsDraft(res.settings)
      setSettingsSavedMsg(t('settings.saved'))
      setTimeout(() => setSettingsSavedMsg(''), 2500)
    } catch (err) {
      showBanner('error', err.message || String(err))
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
    return segs.filter((s) => {
      if (starredOnly && !s.starred) return false
      if (!q) return true
      return (s.text || '').toLowerCase().includes(q) || (s.speaker || '').toLowerCase().includes(q)
    })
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
    // Row 1: sidebar toggle, meeting title, record controls, timer, waveform, export
    h('div', { className: 'dmn-topbar-row' },
      h('button', {
        className: 'dmn-btn dmn-btn-icon',
        title: t('sidebar.meetings'),
        onClick: () => setSidebarOpen((v) => !v),
      }, h(SidebarToggleIcon)),
      h('input', {
        className: 'dmn-title-input',
        value: titleDraft,
        disabled: !activeMeeting,
        placeholder: t('app.title'),
        onChange: (e) => setTitleDraft(e.target.value),
        onBlur: () => void handleTitleBlur(),
        onKeyDown: (e) => { if (e.key === 'Enter') e.currentTarget.blur() },
      }),

      // Recording controls
      !isThisRecording && !isThisPaused
        ? h('button', {
            className: 'dmn-btn dmn-btn-record',
            disabled: recState.status === 'recording' && recState.meetingId !== activeMeeting?.id,
            onClick: () => void handleStartRecording(),
          }, h(MicIcon), t('controls.start'))
        : h(Fragment, null,
            isThisRecording
              ? h('button', { className: 'dmn-btn', onClick: () => void handlePauseRecording() }, t('controls.pause'))
              : h('button', { className: 'dmn-btn dmn-btn-primary', onClick: () => void handleResumeRecording() }, t('controls.resume')),
            h('button', { className: 'dmn-btn dmn-btn-record', onClick: () => void handleStopRecording() }, t('controls.stop')),
          ),

      // Status pill + elapsed timer + live waveform
      h('span', { className: `dmn-status-pill${isThisRecording ? ' recording' : ''}` },
        h('span', { className: 'dmn-dot' }),
        h('span', null,
          isThisRecording
            ? t('controls.recording')
            : isThisPaused
              ? t('controls.paused')
              : activeMeeting?.status === 'completed'
                ? t('controls.completed')
                : t('controls.idle'),
        ),
        h('span', { style: { fontFamily: 'var(--ds-font-family-code, monospace)' } }, formatElapsed(displayElapsedMs)),
      ),

      isThisRecording
        ? h('div', { className: 'dmn-wave recording', 'aria-hidden': 'true' },
            WAVE_WEIGHTS.map((w, idx) =>
              h('span', {
                key: idx,
                className: 'dmn-wave-bar',
                style: { height: `${Math.max(3, Math.round(4 + recState.level * 14 * w))}px` },
              }),
            ),
          )
        : null,

      // Export dropdown
      activeMeeting
        ? h('div', { className: 'dmn-dropdown-wrap' },
            h('button', {
              className: 'dmn-btn',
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

    // Row 2: microphone selector, STT selector, language, system default LLM badge
    h('div', { className: 'dmn-topbar-row' },
      h('select', {
        className: 'dmn-select',
        value: selectedMic,
        disabled: isThisRecording,
        onChange: (e) => setSelectedMic(e.target.value),
      },
        h('option', { value: '' }, t('controls.micDefault')),
        mics.map((mic) => h('option', { key: mic.deviceId, value: mic.deviceId }, mic.label)),
      ),

      h('select', {
        className: 'dmn-select',
        value: selectedSttProvider,
        onChange: (e) => setSelectedSttProvider(e.target.value),
      },
        h('option', { value: 'auto' }, stt.available ? t('controls.sttAuto') : t('controls.sttMissing')),
        (stt.providers || []).map((p) =>
          h('option', { key: p.id, value: p.id }, `${p.name} (${p.preparation?.phase || 'unknown'})`),
        ),
      ),

      unpreparedProvider
        ? h('button', {
            className: 'dmn-btn dmn-btn-sm',
            onClick: () => void handlePrepareStt(unpreparedProvider.id),
          }, t('controls.prepareStt'))
        : null,

      h('select', {
        className: 'dmn-select',
        value: selectedLang,
        onChange: (e) => setSelectedLang(e.target.value),
      },
        h('option', { value: 'auto' }, t('controls.langAuto')),
        h('option', { value: 'zh' }, t('controls.langZh')),
        h('option', { value: 'en' }, t('controls.langEn')),
      ),

      h('select', {
        className: 'dmn-select',
        style: { marginLeft: 'auto', maxWidth: '280px' },
        title: `${t('controls.modelBadge')}: ${selectedModel || defaultModel || t('controls.noModel')}`,
        value: selectedModel,
        onChange: (e) => void handleSelectModel(e.target.value),
      },
        h('option', { value: '' },
          `${t('controls.modelBadge')}: ${t('controls.modelFollowSystem')}${defaultModel ? ` (${defaultModel})` : ''}`,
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
  )

  const renderTranscriptPane = () => h('section', { className: 'dmn-pane dmn-pane-left' },
    h('div', { className: 'dmn-pane-head' },
      h('span', { className: 'dmn-pane-title' }, t('transcript.title')),
      h('input', {
        className: 'dmn-input',
        style: { width: '130px' },
        value: speakerTag,
        onChange: (e) => setSpeakerTag(e.target.value),
        placeholder: t('transcript.speakerPlaceholder'),
      }),
      h('input', {
        className: 'dmn-input',
        style: { flex: 1, minWidth: '110px' },
        type: 'search',
        value: segFilter,
        onChange: (e) => setSegFilter(e.target.value),
        placeholder: t('transcript.search'),
      }),
      h('button', {
        className: `dmn-btn dmn-btn-sm${starredOnly ? ' dmn-btn-primary' : ''}`,
        onClick: () => setStarredOnly((v) => !v),
      }, `★ ${t('transcript.starredOnly')}`),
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
      h('span', null,
        recState.pendingChunks > 0
          ? `${t('transcript.transcribing')} ${recState.pendingChunks} ${t('transcript.chunks')}`
          : `${(activeMeeting?.segments || []).length} ${t('sidebar.segments')}`,
      ),
      activeMeeting?.summaryModel
        ? h('span', null, `${t('summary.updatedAt')}: ${new Date(activeMeeting.summaryUpdatedAt).toLocaleTimeString()}`)
        : null,
    ),
  )

  const renderSummaryTab = () => {
    const s = activeMeeting?.summary
    return h('div', { className: 'dmn-pane', style: { flex: 1 } },
      h('div', { className: 'dmn-pane-head' },
        h('button', {
          className: `dmn-btn dmn-btn-sm${summaryView === 'live' ? ' dmn-btn-primary' : ''}`,
          onClick: () => setSummaryView('live'),
        }, t('summary.viewLive')),
        h('button', {
          className: `dmn-btn dmn-btn-sm${summaryView === 'minutes' ? ' dmn-btn-primary' : ''}`,
          onClick: () => setSummaryView('minutes'),
        }, t('summary.viewMinutes')),
        h('div', { style: { marginLeft: 'auto', display: 'flex', gap: '6px' } },
          h('button', {
            className: 'dmn-btn dmn-btn-sm',
            disabled: !activeMeeting || summaryBusy || !(activeMeeting.segments || []).length,
            onClick: () => void handleRefreshSummary(),
          }, summaryBusy ? t('summary.refreshing') : t('summary.refresh')),
          h('button', {
            className: 'dmn-btn dmn-btn-primary dmn-btn-sm',
            disabled: !activeMeeting || minutesBusy || (!(activeMeeting.segments || []).length && !(activeMeeting.notes || []).length),
            onClick: () => void handleGenerateMinutes(),
          }, minutesBusy ? t('summary.generatingMinutes') : t('summary.genMinutes')),
          summaryView === 'minutes' && activeMeeting?.finalMinutes && !editingMinutes
            ? h('button', {
                className: 'dmn-btn dmn-btn-sm',
                onClick: () => {
                  setEditingMinutesText(activeMeeting.finalMinutes || '')
                  setEditingMinutes(true)
                },
              }, t('minutes.edit'))
            : null,
          summaryView === 'minutes' && activeMeeting?.previousFinalMinutes
            ? h('button', {
                className: 'dmn-btn dmn-btn-sm',
                disabled: minutesBusy,
                onClick: () => void handleUndoMinutes(),
              }, t('minutes.undo'))
            : null,
          h('button', {
            className: 'dmn-btn dmn-btn-sm',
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
                        h('ul', { className: 'dmn-list' },
                          s.actionItems.map((item, i) =>
                            h('li', { key: i },
                              item.task,
                              item.owner ? h('span', { className: 'dmn-badge', style: { marginLeft: '6px' } }, `@${item.owner}`) : null,
                              item.due ? h('span', { className: 'dmn-badge', style: { marginLeft: '4px' } }, item.due) : null,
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

  const renderNotesTab = () => h('div', { className: 'dmn-pane', style: { flex: 1 } },
    h('div', { className: 'dmn-scroll' },
      !activeMeeting || (activeMeeting.notes || []).length === 0
        ? h('div', { className: 'dmn-empty' }, t('notes.empty'))
        : (activeMeeting.notes || []).map((note) =>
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

  const renderAskTab = () => h('div', { className: 'dmn-pane', style: { flex: 1 } },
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
        : (activeMeeting.qa || []).map((item) =>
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
    return h('div', { className: 'dmn-scroll' },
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
      h('div', { className: 'dmn-body' },
        renderTranscriptPane(),
        h('section', { className: 'dmn-pane' },
          h('div', { className: 'dmn-tabs' },
            [
              ['summary', t('tab.summary')],
              ['notes', `${t('tab.notes')}${activeMeeting?.notes?.length ? ` (${activeMeeting.notes.length})` : ''}`],
              ['ask', t('tab.ask')],
              ['settings', t('tab.settings')],
            ].map(([id, label]) =>
              h('button', {
                key: id,
                className: `dmn-tab${rightTab === id ? ' active' : ''}`,
                onClick: () => setRightTab(id),
              }, label),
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
