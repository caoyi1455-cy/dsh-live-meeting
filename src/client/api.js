/**
 * Same-origin document-relative API client for the Host `/api/meeting-notes/*` routes.
 *
 * Uses document-relative paths (`api/meeting-notes/...`, no leading slash) so
 * both DSH Desktop (`dsh-app://`) and sub-path web deployments (`<base href="./">`)
 * resolve cleanly.
 */

const CLIENT_API_PREFIX = 'api/meeting-notes'

async function requestJson(subPath, options = {}) {
  const res = await fetch(`${CLIENT_API_PREFIX}${subPath}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...options,
    headers: {
      accept: 'application/json',
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  })
  const text = await res.text()
  let data
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    throw new Error(`HTTP ${res.status}: ${text.slice(0, 160)}`)
  }
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `Request failed (${res.status})`)
  }
  return data
}

export const meetingApi = {
  bootstrap() {
    return requestJson('/bootstrap')
  },
  createMeeting(payload = {}) {
    return requestJson('/meetings', { method: 'POST', body: JSON.stringify(payload) })
  },
  getMeeting(id) {
    return requestJson(`/meetings/detail?id=${encodeURIComponent(id)}`)
  },
  updateMeeting(payload) {
    return requestJson('/meetings/update', { method: 'POST', body: JSON.stringify(payload) })
  },
  deleteMeeting(id) {
    return requestJson('/meetings/delete', { method: 'POST', body: JSON.stringify({ id }) })
  },
  updateSegment(payload) {
    return requestJson('/segments/update', { method: 'POST', body: JSON.stringify(payload) })
  },
  mutateNote(payload) {
    return requestJson('/notes', { method: 'POST', body: JSON.stringify(payload) })
  },
  transcribeChunk(payload) {
    return requestJson('/transcribe', { method: 'POST', body: JSON.stringify(payload) })
  },
  prepareStt(providerId) {
    return requestJson('/stt/prepare', { method: 'POST', body: JSON.stringify({ providerId }) })
  },
  refreshSummary(meetingId, model) {
    return requestJson('/summary', { method: 'POST', body: JSON.stringify({ meetingId, ...(model ? { model } : {}) }) })
  },
  generateMinutes(meetingId, model) {
    return requestJson('/minutes', { method: 'POST', body: JSON.stringify({ meetingId, ...(model ? { model } : {}) }) })
  },
  reviseMinutes(meetingId, instruction, model) {
    return requestJson('/minutes/revise', {
      method: 'POST',
      body: JSON.stringify({ meetingId, instruction, ...(model ? { model } : {}) }),
    })
  },
  saveMinutes(meetingId, payload) {
    return requestJson('/minutes/save', {
      method: 'POST',
      body: JSON.stringify({ meetingId, ...payload }),
    })
  },
  askMeeting(meetingId, question, model) {
    return requestJson('/ask', { method: 'POST', body: JSON.stringify({ meetingId, question, ...(model ? { model } : {}) }) })
  },
  uploadKbFiles(meetingId, files) {
    return requestJson('/kb/upload', { method: 'POST', body: JSON.stringify({ meetingId, files }) })
  },
  deleteKbDoc(meetingId, docId) {
    return requestJson('/kb/delete', { method: 'POST', body: JSON.stringify({ meetingId, docId }) })
  },
  clearKbDocs(meetingId) {
    return requestJson('/kb/delete', { method: 'POST', body: JSON.stringify({ meetingId, action: 'clear' }) })
  },
  queryKb(meetingId, payload) {
    return requestJson('/kb/query', { method: 'POST', body: JSON.stringify({ meetingId, ...payload }) })
  },
  mutateAssistCard(meetingId, cardId, action) {
    return requestJson('/kb/assist/mutate', { method: 'POST', body: JSON.stringify({ meetingId, cardId, action }) })
  },
  async testRemoteKb(payload) {
    const res = await fetch(`${CLIENT_API_PREFIX}/kb/test-remote-kb`, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload || {}),
    })
    const text = await res.text()
    try {
      return text ? JSON.parse(text) : { ok: false, message: `HTTP ${res.status}` }
    } catch {
      return { ok: false, message: `HTTP ${res.status}: ${text.slice(0, 120)}` }
    }
  },
  async testWebSearch(payload) {
    const res = await fetch(`${CLIENT_API_PREFIX}/kb/test-web-search`, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload || {}),
    })
    const text = await res.text()
    try {
      return text ? JSON.parse(text) : { ok: false, message: `HTTP ${res.status}` }
    } catch {
      return { ok: false, message: `HTTP ${res.status}: ${text.slice(0, 120)}` }
    }
  },
  async testRemoteParser(payload) {
    const res = await fetch(`${CLIENT_API_PREFIX}/kb/test-remote-parser`, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload || {}),
    })
    const text = await res.text()
    try {
      return text ? JSON.parse(text) : { ok: false, message: `HTTP ${res.status}` }
    } catch {
      return { ok: false, message: `HTTP ${res.status}: ${text.slice(0, 120)}` }
    }
  },
  listKbPacks() {
    return requestJson('/kb/packs')
  },
  mutateKbPack(payload) {
    return requestJson('/kb/packs', { method: 'POST', body: JSON.stringify(payload) })
  },
  updateSettings(patch) {
    return requestJson('/settings', { method: 'POST', body: JSON.stringify(patch) })
  },
  reapplyGlossary(meetingId) {
    return requestJson('/glossary/reapply', { method: 'POST', body: JSON.stringify({ meetingId }) })
  },
  saveToWorkspace(meetingId) {
    return requestJson('/save-file', { method: 'POST', body: JSON.stringify({ meetingId }) })
  },
  exportUrl(meetingId, format) {
    return `${CLIENT_API_PREFIX}/export?id=${encodeURIComponent(meetingId)}&format=${encodeURIComponent(format)}`
  },
  subscribeEvents(onEvent) {
    if (typeof EventSource === 'undefined') return () => {}
    const es = new EventSource(`${CLIENT_API_PREFIX}/events`)
    es.onmessage = (ev) => {
      try {
        onEvent(JSON.parse(ev.data))
      } catch {
        // Ignore malformed frame.
      }
    }
    return () => {
      es.close()
    }
  },
}
