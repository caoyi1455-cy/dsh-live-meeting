/**
 * Agent tools exposing recorded meeting notes to any DeepSeek Harness chat session.
 *
 * Uses strict JSON Schema (`type: 'object'`) required by DSH 0.3's
 * `assertToolDefinition` and `assertSupportedJsonSchema`.
 */
import { formatElapsed, renderMeetingMarkdown } from '../shared/format.js'

function renderJson(value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
}

export const MEETING_TOOL_NAMES = [
  'meeting_notes_list',
  'meeting_notes_get',
  'meeting_notes_search',
]

export const MEETING_TOOLS_GUIDANCE = [
  'The user has installed the `dsh-meeting-notes` plugin (sidebar entry: "Meeting Notes" / "会议实时记录").',
  'You can read and search recorded meeting transcripts, live AI summaries, manual notes, and final minutes via `meeting_notes_list`, `meeting_notes_get`, and `meeting_notes_search` whenever the user refers to a meeting or asks to follow up on meeting action items.',
].join(' ')

/**
 * Build DSH ToolDefinition objects backed by `MeetingStore`.
 */
export function buildMeetingTools(store) {
  return [
    {
      name: 'meeting_notes_list',
      description: 'List recorded meetings from the Meeting Notes plugin (newest first), including title, duration, segment count, and summary status.',
      parameters: {
        type: 'object',
        properties: {
          limit: { type: 'number', description: 'Maximum meetings to return (default 20, max 100).' },
        },
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: renderJson },
      async execute(args) {
        const limit = Math.min(100, Math.max(1, Number(args?.limit) || 20))
        const meetings = store.listMeetings().slice(0, limit).map((m) => ({
          ...m,
          duration: formatElapsed(m.durationMs || 0),
        }))
        return { ok: true, count: meetings.length, meetings }
      },
    },
    {
      name: 'meeting_notes_get',
      description: 'Read a recorded meeting by id, returning its structured AI summary, final minutes, manual notes, and optionally the full timestamped transcript.',
      parameters: {
        type: 'object',
        properties: {
          meetingId: { type: 'string', description: 'Meeting id from meeting_notes_list or meeting_notes_search.' },
          format: { type: 'string', enum: ['json', 'markdown'], description: 'Output format: "json" (default) or "markdown".' },
          includeTranscript: { type: 'boolean', description: 'Include full transcript segments in json mode (default true).' },
        },
        required: ['meetingId'],
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: renderJson },
      async execute(args) {
        const meeting = store.getMeeting(String(args?.meetingId || ''))
        if (!meeting) return { ok: false, error: 'Meeting not found' }
        if (args?.format === 'markdown') {
          return { ok: true, id: meeting.id, title: meeting.title, markdown: renderMeetingMarkdown(meeting) }
        }
        const includeTranscript = args?.includeTranscript !== false
        return {
          ok: true,
          meeting: {
            id: meeting.id,
            title: meeting.title,
            status: meeting.status,
            createdAt: meeting.createdAt,
            endedAt: meeting.endedAt,
            duration: formatElapsed(meeting.durationMs || 0),
            summary: meeting.summary,
            finalMinutes: meeting.finalMinutes,
            notes: meeting.notes,
            qa: meeting.qa,
            ...(includeTranscript
              ? {
                  segments: (meeting.segments || []).map((s) => ({
                    time: formatElapsed(s.startMs || 0),
                    speaker: s.speaker,
                    starred: s.starred,
                    text: s.text,
                  })),
                }
              : { segmentCount: (meeting.segments || []).length }),
          },
        }
      },
    },
    {
      name: 'meeting_notes_search',
      description: 'Full-text search across all recorded meetings (titles, transcripts, manual notes, and AI summaries).',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Keyword or phrase to search for.' },
          limit: { type: 'number', description: 'Maximum matching meetings (default 10).' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: renderJson },
      async execute(args) {
        const query = String(args?.query || '').trim()
        if (!query) return { ok: false, error: 'Query cannot be empty' }
        const hits = store.searchMeetings(query, Math.min(30, Math.max(1, Number(args?.limit) || 10)))
        return { ok: true, query, count: hits.length, hits }
      },
    },
  ]
}
