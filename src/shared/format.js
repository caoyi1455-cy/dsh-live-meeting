/**
 * Shared formatting helpers for timestamps, SRT export, and Markdown minutes.
 */

/**
 * Format milliseconds as `MM:SS` or `HH:MM:SS`.
 * @param {number} ms
 * @returns {string}
 */
export function formatElapsed(ms) {
  const totalSec = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000))
  const hours = Math.floor(totalSec / 3600)
  const mins = Math.floor((totalSec % 3600) / 60)
  const secs = totalSec % 60
  const pad = (n) => String(n).padStart(2, '0')
  return hours > 0 ? `${pad(hours)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`
}

/**
 * Format milliseconds as SRT timestamp `HH:MM:SS,mmm`.
 * @param {number} ms
 * @returns {string}
 */
export function formatSrtTime(ms) {
  const clamped = Math.max(0, Math.floor(Number.isFinite(ms) ? ms : 0))
  const hours = Math.floor(clamped / 3600000)
  const mins = Math.floor((clamped % 3600000) / 60000)
  const secs = Math.floor((clamped % 60000) / 1000)
  const millis = clamped % 1000
  const pad = (n, len = 2) => String(n).padStart(len, '0')
  return `${pad(hours)}:${pad(mins)}:${pad(secs)},${pad(millis, 3)}`
}

/**
 * Render a meeting record as a clean Markdown document suitable for archiving or sharing.
 * @param {object} meeting
 * @returns {string}
 */
export function renderMeetingMarkdown(meeting) {
  const lines = []
  lines.push(`# ${meeting.title || 'Untitled Meeting'}`)
  lines.push('')
  lines.push(`- **Created**: ${meeting.createdAt || ''}`)
  if (meeting.endedAt) lines.push(`- **Ended**: ${meeting.endedAt}`)
  lines.push(`- **Duration**: ${formatElapsed(meeting.durationMs || 0)}`)
  lines.push(`- **Segments**: ${(meeting.segments || []).length}`)
  lines.push('')

  if (meeting.finalMinutes && meeting.finalMinutes.trim()) {
    lines.push('## AI Meeting Minutes')
    lines.push('')
    lines.push(meeting.finalMinutes.trim())
    lines.push('')
  } else if (meeting.summary) {
    const s = meeting.summary
    lines.push('## Live AI Summary')
    lines.push('')
    if (s.overview) {
      lines.push(s.overview)
      lines.push('')
    }
    if (Array.isArray(s.topics) && s.topics.length > 0) {
      lines.push('### Key Topics')
      lines.push('')
      for (const topic of s.topics) {
        lines.push(`- **${topic.title || 'Topic'}**: ${topic.detail || ''}`)
      }
      lines.push('')
    }
    if (Array.isArray(s.decisions) && s.decisions.length > 0) {
      lines.push('### Decisions & Key Facts')
      lines.push('')
      for (const item of s.decisions) {
        lines.push(`- ${item}`)
      }
      lines.push('')
    }
    if (Array.isArray(s.actionItems) && s.actionItems.length > 0) {
      lines.push('### Action Items')
      lines.push('')
      for (const item of s.actionItems) {
        const meta = [item.owner ? `@${item.owner}` : '', item.due ? `(${item.due})` : ''].filter(Boolean).join(' ')
        lines.push(`- [ ] ${item.task || ''}${meta ? ` — ${meta}` : ''}`)
      }
      lines.push('')
    }
  }

  if (Array.isArray(meeting.notes) && meeting.notes.length > 0) {
    lines.push('## Manual Notes')
    lines.push('')
    for (const note of meeting.notes) {
      lines.push(`- \`[${formatElapsed(note.offsetMs || 0)}]\` ${note.text || ''}`)
    }
    lines.push('')
  }

  if (Array.isArray(meeting.assistCards) && meeting.assistCards.length > 0) {
    lines.push('## In-Meeting Reference Q&A')
    lines.push('')
    for (const card of [...meeting.assistCards].reverse()) {
      const cites = Array.isArray(card.citations) && card.citations.length > 0
        ? card.citations.map((c) => `《${c.docName}》${c.label ? `·${c.label}` : ''}`).join(', ')
        : ''
      lines.push(`### \`[${formatElapsed(card.offsetMs || 0)}]\` ${card.question || ''}`)
      lines.push('')
      lines.push(card.answer || '')
      if (cites) {
        lines.push('')
        lines.push(`- **Sources**: ${cites}`)
      }
      lines.push('')
    }
  }

  if (Array.isArray(meeting.segments) && meeting.segments.length > 0) {
    lines.push('## Full Transcript')
    lines.push('')
    for (const seg of meeting.segments) {
      const star = seg.starred ? ' ★' : ''
      const speaker = seg.speaker ? ` **${seg.speaker}**:` : ''
      lines.push(`- \`[${formatElapsed(seg.startMs || 0)}]\`${star}${speaker} ${seg.text || ''}`)
    }
    lines.push('')
  }

  return lines.join('\n')
}

/**
 * Render a meeting transcript as standard SRT subtitles.
 * @param {object} meeting
 * @returns {string}
 */
export function renderMeetingSrt(meeting) {
  const segments = Array.isArray(meeting.segments) ? meeting.segments : []
  return segments.map((seg, idx) => {
    const start = seg.startMs || 0
    const end = Math.max(start + 500, seg.endMs || start + 2000)
    const speaker = seg.speaker ? `${seg.speaker}: ` : ''
    return `${idx + 1}\n${formatSrtTime(start)} --> ${formatSrtTime(end)}\n${speaker}${seg.text || ''}\n`
  }).join('\n')
}
