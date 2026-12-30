/**
 * 独立中栏「会议助手」主角面板（对照 Nano Banana 视觉稿精修）。
 * - 冰蓝渐变顶栏 + 纯 CSS iOS 滑动开关 + 彩色文件类型图标胶囊
 * - 三态「问 → 答」浮卡（翠绿有据答案 / 中性灰「资料库没有该资料」/ 靛蓝流式输出）
 * - 出处与复制/记入笔记合并进柔和底栏，底部悬浮感纸飞机输入栏
 */

function kbFormatSize(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n}B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`
  return `${(n / (1024 * 1024)).toFixed(1)}MB`
}

function kbFormatExt(doc) {
  const ext = String(doc?.ext || '').replace(/^\./, '')
  if (ext) return ext.slice(0, 4).toUpperCase()
  const name = String(doc?.name || '')
  const dot = name.lastIndexOf('.')
  return dot >= 0 ? name.slice(dot + 1, dot + 5).toUpperCase() : 'DOC'
}

function kbExtColorClass(doc) {
  const ext = kbFormatExt(doc).toLowerCase()
  if (ext === 'pdf') return 'pdf'
  if (ext === 'xlsx' || ext === 'xls' || ext === 'csv') return 'xlsx'
  if (ext === 'docx' || ext === 'doc') return 'docx'
  if (ext === 'pptx' || ext === 'ppt') return 'pptx'
  return 'other'
}

function kbFormatLatency(ms) {
  const n = Number(ms)
  if (!Number.isFinite(n) || n <= 0) return ''
  return n < 1000 ? `${Math.round(n)}ms` : `${(n / 1000).toFixed(1)}s`
}

function kbReadFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result || '')
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'))
    reader.readAsDataURL(file)
  })
}

function KbSparkleIcon() {
  return h('svg', {
    width: 17, height: 17, viewBox: '0 0 24 24', fill: 'currentColor',
  },
    h('path', { d: 'M12 2.5l1.9 5.8a4 4 0 0 0 2.6 2.6l5.8 1.9-5.8 1.9a4 4 0 0 0-2.6 2.6L12 23l-1.9-5.7a4 4 0 0 0-2.6-2.6L1.7 12.8l5.8-1.9a4 4 0 0 0 2.6-2.6L12 2.5z' }),
  )
}

function KbPlusIcon() {
  return h('svg', {
    width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round',
  },
    h('path', { d: 'M8 3.2v9.6M3.2 8h9.6' }),
  )
}

function KbDocIcon() {
  return h('svg', {
    width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
  },
    h('path', { d: 'M4 2.2h5.2L12.5 5.5v8.3H4z' }),
    h('path', { d: 'M9 2.2v3.5h3.5' }),
  )
}

function KbPackIcon() {
  return h('svg', {
    width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
  },
    h('path', { d: 'M2.2 5.2h11.6l-.8 8H3z' }),
    h('path', { d: 'M5.5 5.2V3.8a2.5 2.5 0 0 1 5 0v1.4' }),
  )
}

function KbSendIcon() {
  return h('svg', {
    width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round',
  },
    h('path', { d: 'M22 2L11 13' }),
    h('path', { d: 'M22 2l-7 20-4-9-9-4 20-7z' }),
  )
}

function KbCloudIcon() {
  return h('svg', {
    width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
  },
    h('path', { d: 'M4.2 12.2h8a2.6 2.6 0 0 0 .4-5.16 3.8 3.8 0 0 0-7.26-.88A2.8 2.8 0 0 0 4.2 12.2z' }),
  )
}

function KbWebIcon() {
  return h('svg', {
    width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round',
  },
    h('circle', { cx: 8, cy: 8, r: 5.6 }),
    h('path', { d: 'M2.6 8h10.8M8 2.4c1.6 1.7 1.6 9.5 0 11.2M8 2.4c-1.6 1.7-1.6 9.5 0 11.2' }),
  )
}

export function KbAssistantPane({
  activeMeeting,
  setActiveMeeting,
  settings,
  onOpenSettings,
  packs,
  setPacks,
  selectedModel,
  assistBusy,
  setAssistBusy,
  isRecording,
  showBanner,
}) {
  const [docsOpen, setDocsOpen] = useState(false)
  const [packsOpen, setPacksOpen] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [queryDraft, setQueryDraft] = useState('')
  const [expandedCites, setExpandedCites] = useState({})
  const [copiedCardId, setCopiedCardId] = useState(null)

  const [packName, setPackName] = useState('')
  const [packBusy, setPackBusy] = useState(false)
  const [editingPackId, setEditingPackId] = useState(null)
  const [editingPackName, setEditingPackName] = useState('')

  const fileInputRef = useRef(null)

  const kbDocs = activeMeeting?.kbDocs || []
  const assistCards = activeMeeting?.assistCards || []
  const autoEnabled = activeMeeting ? activeMeeting.kbAssistEnabled !== false : true
  const enabledRemoteSources = Array.isArray(settings?.remoteKbSources) && settings.remoteKbSources.length > 0
    ? settings.remoteKbSources.filter((s) => s && s.enabled !== false && String(s.url || '').trim())
    : (settings?.remoteKbEnabled && String(settings?.remoteKbUrl || '').trim()
        ? [{ id: 'rkb_default', name: t('kb.remoteConnected'), url: settings.remoteKbUrl }]
        : [])
  const remoteKbConfigured = enabledRemoteSources.length > 0
  const remoteKbMeetingOn = remoteKbConfigured && (!activeMeeting || activeMeeting.remoteKbEnabled !== false)
  const remoteKbCountLabel = enabledRemoteSources.length > 1
    ? `${t('kb.remoteConnected')} (${enabledRemoteSources.length})`
    : t('kb.remoteConnected')
  const remoteKbHoverTitle = enabledRemoteSources.length > 0
    ? `${t('kb.remoteToggleHint')}：${enabledRemoteSources.map((s) => s.name || s.url).join('、')}`
    : t('kb.remoteToggleHint')
  const webSearchConfigured = Boolean(settings?.webSearchEnabled)
  const webSearchMeetingOn = webSearchConfigured && (!activeMeeting || activeMeeting.webSearchEnabled !== false)
  const hasAnySource = kbDocs.length > 0 || remoteKbMeetingOn || webSearchMeetingOn
  const showUploadArea = docsOpen || (!remoteKbMeetingOn && !webSearchMeetingOn && kbDocs.length === 0)

  const statusMeta = useMemo(() => {
    if (assistBusy) return { cls: 'checking', label: t('kb.statusChecking') }
    if (!activeMeeting || !hasAnySource) return { cls: '', label: t('kb.statusEmpty') }
    if (!autoEnabled) return { cls: '', label: t('kb.statusPaused') }
    return { cls: isRecording ? 'listening' : '', label: t('kb.statusIdle') }
  }, [assistBusy, activeMeeting, hasAnySource, autoEnabled, isRecording])

  const handleToggleRemoteKb = async () => {
    if (!remoteKbConfigured) {
      if (typeof onOpenSettings === 'function') onOpenSettings()
      return
    }
    if (!activeMeeting) return
    try {
      const res = await meetingApi.updateMeeting({
        id: activeMeeting.id,
        remoteKbEnabled: !(activeMeeting.remoteKbEnabled !== false),
      })
      setActiveMeeting(res.meeting)
    } catch (err) {
      showBanner('error', err.message || String(err))
    }
  }

  const handleToggleWebSearch = async () => {
    if (!webSearchConfigured) {
      if (typeof onOpenSettings === 'function') onOpenSettings()
      return
    }
    if (!activeMeeting) return
    try {
      const res = await meetingApi.updateMeeting({
        id: activeMeeting.id,
        webSearchEnabled: !(activeMeeting.webSearchEnabled !== false),
      })
      setActiveMeeting(res.meeting)
    } catch (err) {
      showBanner('error', err.message || String(err))
    }
  }

  const handleToggleAuto = async (checked) => {
    if (!activeMeeting) return
    try {
      const res = await meetingApi.updateMeeting({
        id: activeMeeting.id,
        kbAssistEnabled: checked,
      })
      setActiveMeeting(res.meeting)
    } catch (err) {
      showBanner('error', err.message || String(err))
    }
  }

  const handleUploadFiles = async (fileList) => {
    if (!activeMeeting) {
      showBanner('info', t('kb.noMeeting'))
      return
    }
    const list = Array.from(fileList || []).filter(Boolean)
    if (list.length === 0) return
    setUploading(true)
    try {
      const payload = []
      for (const f of list) {
        const contentBase64 = await kbReadFileAsBase64(f)
        payload.push({
          name: f.name,
          mimeType: f.type || '',
          contentBase64,
        })
      }
      const res = await meetingApi.uploadKbFiles(activeMeeting.id, payload)
      if (res.meeting) setActiveMeeting(res.meeting)
      const okCount = (res.results || []).filter((r) => r.ok).length
      const fails = (res.results || []).filter((r) => !r.ok)
      const scanned = (res.results || []).filter((r) => r.ok && r.doc?.scannedLikely)
      if (fails.length > 0) {
        showBanner('error', `${fails.map((x) => `${x.name}: ${x.error}`).join('；')}`, 10000)
      } else if (scanned.length > 0) {
        showBanner('info', `${scanned.map((x) => x.name).join('、')}：${scanned[0].doc.warning}`, 9000)
      } else if (okCount > 0) {
        showBanner('info', `已极速建库 ${okCount} 份资料`, 3000)
        setDocsOpen(false)
      }
    } catch (err) {
      showBanner('error', err.message || String(err), 9000)
    } finally {
      setUploading(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const handleDeleteDoc = async (docId) => {
    if (!activeMeeting) return
    try {
      const res = await meetingApi.deleteKbDoc(activeMeeting.id, docId)
      setActiveMeeting(res.meeting)
    } catch (err) {
      showBanner('error', err.message || String(err))
    }
  }

  const handleClearDocs = async () => {
    if (!activeMeeting || kbDocs.length === 0) return
    if (typeof window !== 'undefined' && !window.confirm(t('kb.clearConfirm'))) return
    try {
      const res = await meetingApi.clearKbDocs(activeMeeting.id)
      setActiveMeeting(res.meeting)
    } catch (err) {
      showBanner('error', err.message || String(err))
    }
  }

  const handleManualQuery = async () => {
    if (!activeMeeting || assistBusy) return
    const q = queryDraft.trim()
    if (!q) return
    setAssistBusy(true)
    setQueryDraft('')
    try {
      const res = await meetingApi.queryKb(activeMeeting.id, {
        query: q,
        offsetMs: activeMeeting.durationMs || 0,
        model: selectedModel || undefined,
      })
      if (res.meeting) setActiveMeeting(res.meeting)
    } catch (err) {
      showBanner('error', err.message || String(err))
    } finally {
      setAssistBusy(false)
    }
  }

  const handleCopyCard = async (card) => {
    try {
      await navigator.clipboard.writeText(card.answer || '')
      setCopiedCardId(card.id)
      setTimeout(() => setCopiedCardId((cur) => (cur === card.id ? null : cur)), 1600)
    } catch {
      // Clipboard blocked
    }
  }

  const handlePinNote = async (card) => {
    if (!activeMeeting) return
    try {
      const res = await meetingApi.mutateAssistCard(activeMeeting.id, card.id, 'pin-note')
      if (res.meeting) setActiveMeeting(res.meeting)
      showBanner('info', t('assist.pinned'), 2200)
    } catch (err) {
      showBanner('error', err.message || String(err))
    }
  }

  const handleDismissCard = async (cardId) => {
    if (!activeMeeting) return
    try {
      const res = await meetingApi.mutateAssistCard(activeMeeting.id, cardId, 'delete')
      if (res.meeting) setActiveMeeting(res.meeting)
    } catch (err) {
      showBanner('error', err.message || String(err))
    }
  }

  const handleSavePack = async () => {
    if (!activeMeeting || kbDocs.length === 0 || packBusy) return
    const clean = packName.trim()
    if (!clean) return
    setPackBusy(true)
    try {
      const res = await meetingApi.mutateKbPack({
        action: 'save-from-meeting',
        meetingId: activeMeeting.id,
        name: clean,
      })
      if (Array.isArray(res.packs)) setPacks(res.packs)
      setPackName('')
      showBanner('info', `${t('packs.savedMsg')}${res.pack?.name || clean}`, 3000)
    } catch (err) {
      showBanner('error', err.message || String(err))
    } finally {
      setPackBusy(false)
    }
  }

  const handleLoadPack = async (packId) => {
    if (!activeMeeting || packBusy) return
    setPackBusy(true)
    try {
      const res = await meetingApi.mutateKbPack({
        action: 'apply-to-meeting',
        meetingId: activeMeeting.id,
        packId,
      })
      if (res.meeting) setActiveMeeting(res.meeting)
      showBanner('info', `${t('packs.loadedMsg')}${res.addedCount ?? 0}`, 3000)
      setDocsOpen(false)
    } catch (err) {
      showBanner('error', err.message || String(err))
    } finally {
      setPackBusy(false)
    }
  }

  const handleRenamePack = async (packId) => {
    const clean = editingPackName.trim()
    if (!clean) {
      setEditingPackId(null)
      return
    }
    try {
      const res = await meetingApi.mutateKbPack({
        action: 'rename',
        packId,
        name: clean,
      })
      if (Array.isArray(res.packs)) setPacks(res.packs)
    } catch (err) {
      showBanner('error', err.message || String(err))
    } finally {
      setEditingPackId(null)
    }
  }

  const handleDeletePack = async (packId) => {
    if (typeof window !== 'undefined' && !window.confirm(t('packs.deleteConfirm'))) return
    try {
      const res = await meetingApi.mutateKbPack({ action: 'delete', packId })
      if (Array.isArray(res.packs)) setPacks(res.packs)
    } catch (err) {
      showBanner('error', err.message || String(err))
    }
  }

  const toggleCite = (key) => {
    setExpandedCites((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  return h('div', { className: 'dmn-pane', style: { flex: 1, border: 'none', borderRadius: 0, boxShadow: 'none', background: 'transparent' } },
    h('input', {
      ref: fileInputRef,
      type: 'file',
      multiple: true,
      accept: '.txt,.md,.markdown,.csv,.tsv,.json,.yaml,.yml,.log,.xml,.html,.htm,.docx,.xlsx,.pptx,.pdf',
      style: { display: 'none' },
      onChange: (e) => void handleUploadFiles(e.target.files),
    }),

    // 冰蓝渐变主角顶栏
    h('div', { className: 'dmn-hero-head' },
      h('div', { className: 'dmn-hero-id' },
        h('span', { className: 'dmn-hero-icon' }, h(KbSparkleIcon)),
        h('div', null,
          h('div', { className: 'dmn-hero-title' }, t('assist.title')),
          h('div', { className: 'dmn-hero-sub' },
            h('label', { className: 'dmn-toggle-wrap' },
              h('input', {
                className: 'dmn-toggle-input',
                type: 'checkbox',
                disabled: !activeMeeting,
                checked: autoEnabled,
                onChange: (e) => void handleToggleAuto(e.target.checked),
              }),
              h('span', { className: 'dmn-toggle-track' }, h('span', { className: 'dmn-toggle-knob' })),
              h('span', null, t('kb.autoToggle')),
            ),
            h('span', { className: `dmn-kb-status${statusMeta.cls ? ` ${statusMeta.cls}` : ''}` },
              h('span', { className: `dmn-kb-status-dot${statusMeta.cls ? ` ${statusMeta.cls}` : ''}` }),
              statusMeta.label,
            ),
          ),
        ),
      ),
      h('div', { className: 'dmn-hero-actions' },
        h('button', {
          className: 'dmn-hero-btn',
          disabled: !activeMeeting || uploading,
          onClick: () => fileInputRef.current?.click(),
        }, h(KbPlusIcon), uploading ? t('kb.uploading') : t('kb.uploadQuick')),
        h('button', {
          className: 'dmn-hero-btn',
          onClick: () => setDocsOpen((v) => !v),
        }, h(KbDocIcon), `${t('kb.docsToggle')} ${kbDocs.length}`),
        h('button', {
          className: 'dmn-hero-btn',
          onClick: () => setPacksOpen((v) => !v),
        }, h(KbPackIcon), `${t('packs.manageBtn')}${packs.length > 0 ? ` ${packs.length}` : ''}`),
      ),
    ),

    // 常驻资料包抽屉
    packsOpen
      ? h('div', { className: 'dmn-pack-drawer' },
          h('div', { className: 'dmn-kb-section-title' }, t('packs.drawerTitle')),
          activeMeeting && kbDocs.length > 0
            ? h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
                h('input', {
                  className: 'dmn-input',
                  style: { flex: 1, minWidth: '140px' },
                  value: packName,
                  placeholder: t('packs.namePlaceholder'),
                  onChange: (e) => setPackName(e.target.value),
                }),
                h('button', {
                  className: 'dmn-btn dmn-btn-primary dmn-btn-sm',
                  disabled: packBusy || !packName.trim(),
                  onClick: () => void handleSavePack(),
                }, t('packs.saveAction')),
              )
            : null,
          packs.length === 0
            ? h('div', { style: { fontSize: '11.5px', color: 'var(--dmn-text-3)' } }, t('packs.empty'))
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px', maxHeight: '130px', overflowY: 'auto' } },
                packs.map((pk) =>
                  h('div', { key: pk.id, className: 'dmn-pack-item' },
                    h('div', { style: { flex: 1, minWidth: 0 } },
                      editingPackId === pk.id
                        ? h('input', {
                            className: 'dmn-input',
                            style: { width: '100%', padding: '2px 6px' },
                            autoFocus: true,
                            value: editingPackName,
                            placeholder: t('packs.renamePlaceholder'),
                            onChange: (e) => setEditingPackName(e.target.value),
                            onBlur: () => void handleRenamePack(pk.id),
                            onKeyDown: (e) => { if (e.key === 'Enter') e.currentTarget.blur() },
                          })
                        : h('div', { className: 'dmn-kb-doc-name' }, pk.name),
                      h('div', { className: 'dmn-kb-doc-meta' },
                        h('span', null, `${pk.docCount} 份`),
                        h('span', null, `${pk.totalChars || 0} ${t('kb.chars')}`),
                      ),
                    ),
                    h('button', {
                      className: 'dmn-btn dmn-btn-primary dmn-btn-sm',
                      disabled: !activeMeeting || packBusy,
                      onClick: () => void handleLoadPack(pk.id),
                    }, t('packs.loadBtn')),
                    h('button', {
                      className: 'dmn-btn dmn-btn-ghost dmn-btn-sm',
                      title: t('packs.renameBtn'),
                      onClick: () => {
                        setEditingPackId(pk.id)
                        setEditingPackName(pk.name || '')
                      },
                    }, '✎'),
                    h('button', {
                      className: 'dmn-btn dmn-btn-ghost dmn-btn-sm',
                      title: 'Delete',
                      onClick: () => void handleDeletePack(pk.id),
                    }, '×'),
                  ),
                ),
              ),
        )
      : null,

    // 彩色文件类型胶囊条 / 展开态管理区
    h('div', {
      className: 'dmn-kb-section',
      onDragOver: (e) => {
        e.preventDefault()
        setDragging(true)
      },
      onDragLeave: () => setDragging(false),
      onDrop: (e) => {
        e.preventDefault()
        setDragging(false)
        void handleUploadFiles(e.dataTransfer?.files)
      },
    },
      !showUploadArea
        ? h('div', { className: 'dmn-kb-pill-row' },
            remoteKbConfigured
              ? h('button', {
                  className: `dmn-remote-pill${remoteKbMeetingOn ? '' : ' off'}`,
                  title: remoteKbHoverTitle,
                  onClick: () => void handleToggleRemoteKb(),
                },
                  h('span', { className: 'dmn-remote-dot' }),
                  h(KbCloudIcon),
                  remoteKbMeetingOn ? remoteKbCountLabel : t('kb.remoteOff'),
                )
              : h('button', {
                  className: 'dmn-remote-pill setup',
                  title: t('settings.remoteKbTitle'),
                  onClick: () => typeof onOpenSettings === 'function' && onOpenSettings(),
                },
                  h(KbCloudIcon),
                  t('kb.remoteSetup'),
                ),
            webSearchConfigured
              ? h('button', {
                  className: `dmn-web-pill${webSearchMeetingOn ? '' : ' off'}`,
                  title: t('kb.webToggleHint'),
                  onClick: () => void handleToggleWebSearch(),
                },
                  h(KbWebIcon),
                  webSearchMeetingOn ? t('kb.webOn') : t('kb.webOff'),
                )
              : h('button', {
                  className: 'dmn-web-pill setup',
                  title: t('settings.webSearchTitle'),
                  onClick: () => typeof onOpenSettings === 'function' && onOpenSettings(),
                },
                  h(KbWebIcon),
                  t('kb.webSetup'),
                ),
            kbDocs.map((doc) =>
              h('button', {
                key: doc.id,
                className: 'dmn-file-pill',
                title: doc.warning || `${doc.name} · ${kbFormatSize(doc.sizeBytes)}`,
                onClick: () => setDocsOpen(true),
              },
                h('span', { className: `dmn-ext-tag ${kbExtColorClass(doc)}` }, kbFormatExt(doc)),
                h('span', { className: 'dmn-file-pill-name' }, doc.scannedLikely ? `⚠ ${doc.name}` : doc.name),
              ),
            ),
          )
        : h(Fragment, null,
            h('div', { className: 'dmn-kb-section-head' },
              h('span', { className: 'dmn-kb-section-title' }, `${t('kb.docsTitle')} (${kbDocs.length})`),
              h('div', { style: { marginLeft: 'auto', display: 'flex', gap: '5px', alignItems: 'center', flexWrap: 'wrap' } },
                remoteKbConfigured
                  ? h('button', {
                      className: `dmn-remote-pill${remoteKbMeetingOn ? '' : ' off'}`,
                      title: remoteKbHoverTitle,
                      onClick: () => void handleToggleRemoteKb(),
                    },
                      h('span', { className: 'dmn-remote-dot' }),
                      remoteKbMeetingOn ? remoteKbCountLabel : t('kb.remoteOff'),
                    )
                  : h('button', {
                      className: 'dmn-remote-pill setup',
                      title: t('settings.remoteKbTitle'),
                      onClick: () => typeof onOpenSettings === 'function' && onOpenSettings(),
                    },
                      h(KbCloudIcon),
                      t('kb.remoteSetup'),
                    ),
                webSearchConfigured
                  ? h('button', {
                      className: `dmn-web-pill${webSearchMeetingOn ? '' : ' off'}`,
                      title: t('kb.webToggleHint'),
                      onClick: () => void handleToggleWebSearch(),
                    },
                      h(KbWebIcon),
                      webSearchMeetingOn ? t('kb.webOn') : t('kb.webOff'),
                    )
                  : h('button', {
                      className: 'dmn-web-pill setup',
                      title: t('settings.webSearchTitle'),
                      onClick: () => typeof onOpenSettings === 'function' && onOpenSettings(),
                    },
                      h(KbWebIcon),
                      t('kb.webSetup'),
                    ),
                activeMeeting && kbDocs.length > 0
                  ? h('button', {
                      className: 'dmn-btn dmn-btn-sm',
                      onClick: () => {
                        setPacksOpen(true)
                        if (!packName && activeMeeting?.title) setPackName(`${activeMeeting.title}资料包`)
                      },
                    }, t('packs.saveBtn'))
                  : null,
                activeMeeting && kbDocs.length > 0
                  ? h('button', {
                      className: 'dmn-btn dmn-btn-sm',
                      onClick: () => void handleClearDocs(),
                    }, t('kb.clearBtn'))
                  : null,
                (kbDocs.length > 0 || remoteKbMeetingOn || webSearchMeetingOn)
                  ? h('button', {
                      className: 'dmn-btn dmn-btn-ghost dmn-btn-sm',
                      onClick: () => setDocsOpen(false),
                    }, t('kb.collapse'))
                  : null,
              ),
            ),
            h('div', {
              className: `dmn-dropzone${dragging ? ' dragging' : ''}`,
              onClick: () => !uploading && fileInputRef.current?.click(),
            }, uploading ? t('kb.uploading') : t('kb.dropHint')),
            kbDocs.length === 0
              ? h('div', { style: { fontSize: '11.5px', color: 'var(--dmn-text-3)', lineHeight: 1.6 } },
                  activeMeeting ? t('kb.noDocs') : t('kb.noMeeting'),
                )
              : h('div', { className: 'dmn-kb-doc-list' },
                  kbDocs.map((doc) =>
                    h('div', { key: doc.id, className: 'dmn-kb-doc' },
                      h('span', { className: `dmn-ext-tag ${kbExtColorClass(doc)}`, style: { marginTop: '2px' } }, kbFormatExt(doc)),
                      h('div', { className: 'dmn-kb-doc-body' },
                        h('div', { className: 'dmn-kb-doc-name', title: doc.name }, doc.name),
                        h('div', { className: 'dmn-kb-doc-meta' },
                          h('span', null, kbFormatSize(doc.sizeBytes)),
                          h('span', null, '·'),
                          h('span', null, `${doc.charCount || 0} ${t('kb.chars')}`),
                          h('span', null, '·'),
                          h('span', null, `${doc.chunkCount || 0} ${t('kb.chunks')}`),
                          h('span', { className: 'dmn-badge' },
                            doc.source === 'remote' ? t('kb.sourceRemote') : t('kb.sourceLocal'),
                          ),
                        ),
                        doc.warning
                          ? h('div', { className: 'dmn-kb-warn' }, doc.warning)
                          : null,
                      ),
                      h('button', {
                        className: 'dmn-btn dmn-btn-ghost dmn-btn-sm',
                        title: 'Delete',
                        onClick: () => void handleDeleteDoc(doc.id),
                      }, '×'),
                    ),
                  ),
                ),
          ),
    ),

    // 三态问答卡片流（每检测出一个问题立即列出 → 紧接出答 / 资料库没有该资料）
    h('div', { className: 'dmn-scroll', style: { background: 'var(--dmn-surface-subtle)' } },
      assistCards.length === 0
        ? h('div', { className: 'dmn-empty' }, t('assist.empty'))
        : assistCards.map((card) => {
            const isSearching = card.status === 'searching'
            const isNotFound = card.status === 'not_found'
            const isWebAnswered = card.status === 'web_answered'
            const isLlmAnswered = card.status === 'llm_answered'
            const latencyLabel = kbFormatLatency(card.latencyMs)
            const cardCls = `dmn-assist-card${isSearching ? ' searching' : isNotFound ? ' not-found' : isWebAnswered ? ' web-answered' : isLlmAnswered ? ' llm-answered' : ''}`
            const hasCites = !isSearching && !isNotFound && Array.isArray(card.citations) && card.citations.length > 0
            return h('div', { key: card.id, className: cardCls },
              h('div', { className: 'dmn-assist-head' },
                h('span', null, formatElapsed(card.offsetMs || 0)),
                h('span', null, '·'),
                h('span', null, card.mode === 'manual' ? t('assist.manualBadge') : t('assist.autoBadge')),
                !isSearching && latencyLabel
                  ? h(Fragment, null, h('span', null, '·'), h('span', null, latencyLabel))
                  : null,
                card.speaker ? h('span', { className: 'dmn-seg-speaker', style: { marginLeft: '2px' } }, card.speaker) : null,
                h('button', {
                  className: 'dmn-assist-card-del',
                  title: t('assist.dismiss'),
                  onClick: () => void handleDismissCard(card.id),
                }, '×'),
              ),

              isWebAnswered
                ? h('div', { className: 'dmn-web-fallback-banner' },
                    h(KbWebIcon),
                    t('kb.webBanner'),
                  )
                : isLlmAnswered
                  ? h('div', { className: 'dmn-llm-fallback-banner' },
                      h(KbSparkleIcon),
                      t('kb.llmBanner'),
                    )
                  : null,

              h('div', { className: 'dmn-qa-row' },
                h('span', { className: 'dmn-qa-badge-q' }, t('assist.qTag')),
                h('div', { className: 'dmn-assist-q' }, card.question),
              ),

              h('div', { className: 'dmn-qa-row' },
                h('span', { className: `dmn-qa-badge-a${isNotFound ? ' muted' : isWebAnswered ? ' web' : isLlmAnswered ? ' llm' : ''}` },
                  isWebAnswered ? t('kb.webTagShort') : isLlmAnswered ? t('kb.llmTagShort') : t('assist.aTag'),
                ),
                h('div', { className: `dmn-assist-a${isSearching ? ' searching' : isNotFound ? ' not-found' : isWebAnswered ? ' web' : isLlmAnswered ? ' llm' : ''}` },
                  isSearching
                    ? (card.answer
                        ? h(Fragment, null, card.answer, h('span', { className: 'dmn-streaming-cursor' }))
                        : h(Fragment, null, t('kb.searching'), h('span', { className: 'dmn-streaming-cursor' })))
                    : (isNotFound ? (card.answer || t('kb.notFound')) : card.answer),
                ),
              ),

              !isSearching && !isNotFound
                ? h('div', { className: 'dmn-cite-bar' },
                    h('div', { className: 'dmn-cite-top' },
                      h('div', { className: 'dmn-cite-links' },
                        hasCites
                          ? card.citations.map((cite, idx) => {
                              const key = `${card.id}_${cite.chunkId || cite.url || idx}`
                              const open = Boolean(expandedCites[key])
                              const isWebCite = cite.source === 'web'
                              return h('div', { key },
                                h('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' } },
                                  h('button', {
                                    className: 'dmn-cite-btn',
                                    title: open ? t('kb.collapse') : t('kb.expand'),
                                    onClick: () => toggleCite(key),
                                  },
                                    h('span', { style: { color: 'var(--dmn-text-3)', fontSize: '10px' } }, open ? '▾' : '▸'),
                                    isWebCite
                                      ? h('span', { className: 'dmn-ext-tag web' }, t('kb.webTag'))
                                      : cite.source === 'remote_kb'
                                        ? h('span', { className: 'dmn-ext-tag remote' }, cite.sourceName || t('kb.remoteTag'))
                                        : null,
                                  ),
                                  isWebCite && cite.url
                                    ? h('a', {
                                        className: 'dmn-cite-link',
                                        href: cite.url,
                                        target: '_blank',
                                        rel: 'noopener noreferrer',
                                        title: t('kb.webOpenLink'),
                                        style: { fontSize: '11.5px', fontWeight: 600 },
                                      }, `${cite.docName || cite.url}${cite.label ? ` · ${cite.label}` : ''} ↗`)
                                    : h('button', {
                                        className: 'dmn-cite-btn',
                                        onClick: () => toggleCite(key),
                                      }, isWebCite
                                        ? `${cite.docName || t('kb.webTag')}${cite.label ? ` · ${cite.label}` : ''}`
                                        : `《${cite.docName}》${cite.label ? ` · ${cite.label}` : ''}`),
                                ),
                                open && cite.excerpt
                                  ? h('div', { className: 'dmn-cite-excerpt' }, cite.excerpt)
                                  : null,
                              )
                            })
                          : isLlmAnswered
                            ? h('span', { style: { fontSize: '11.5px', color: '#4338CA', fontWeight: 600 } },
                                `${t('kb.llmModelPrefix')}${card.model || 'LLM'}`,
                              )
                            : h('span', { style: { fontSize: '11.5px', color: 'var(--dmn-text-3)' } }, t('assist.medConf')),
                      ),
                      h('div', { className: 'dmn-cite-ops' },
                        h('button', {
                          className: 'dmn-inline-op',
                          onClick: () => void handleCopyCard(card),
                        }, copiedCardId === card.id ? t('assist.copied') : t('assist.copy')),
                        h('span', { className: 'dmn-op-sep' }),
                        h('button', {
                          className: 'dmn-inline-op',
                          disabled: Boolean(card.pinnedNoteId),
                          onClick: () => void handlePinNote(card),
                        }, card.pinnedNoteId ? t('assist.pinned') : t('assist.pinNote')),
                      ),
                    ),
                  )
                : null,
            )
          }),
    ),

    // 底部悬浮感圆角输入框 + 蓝色纸飞机按钮
    h('div', { className: 'dmn-float-composer' },
      h('div', { className: 'dmn-float-box' },
        h('textarea', {
          rows: 1,
          disabled: !activeMeeting || assistBusy,
          value: queryDraft,
          placeholder: t('assist.queryPlaceholder'),
          onChange: (e) => setQueryDraft(e.target.value),
          onKeyDown: (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              void handleManualQuery()
            }
          },
        }),
        h('button', {
          className: 'dmn-send-btn',
          title: t('assist.queryBtn'),
          disabled: !activeMeeting || assistBusy || !queryDraft.trim(),
          onClick: () => void handleManualQuery(),
        }, h(KbSendIcon)),
      ),
    ),
  )
}
