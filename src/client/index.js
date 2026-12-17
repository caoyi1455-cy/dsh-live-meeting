/**
 * Client Cordis entry for `dsh-meeting-notes`.
 *
 * Registers an official-style sidebar entry (`sidebar.panellist`) and main
 * panel (`main`) via `ctx.slots.inject`, never throwing during shell boot.
 */

const PLUGIN_NAME = 'dsh-meeting-notes'
const MEETING_NOTES_PANEL_ID = 'meeting-notes'
const PANEL_ORDER = 25

export const inject = ['slots']

function MeetingNotesPanelIcon({ size = 16 }) {
  return h('svg', {
    'data-dsh-panel-entry': MEETING_NOTES_PANEL_ID,
    viewBox: '0 0 16 16',
    width: size,
    height: size,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: '1.35',
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
  },
    h('rect', { x: '5.5', y: '2', width: '5', height: '7.5', rx: '2.5' }),
    h('path', { d: 'M3.2 7.5a4.8 4.8 0 0 0 9.6 0M8 12.3V14M5.6 14h4.8' }),
  )
}

export function apply(ctx) {
  try {
    setLocaleResolver(() => {
      try {
        const loc = ctx.get('locale')
        if (typeof loc?.current === 'string') return loc.current
        if (typeof loc?.language === 'string') return loc.language
        if (typeof loc?.getLanguage === 'function') return loc.getLanguage()
      } catch {}
      return ''
    })
  } catch {}

  const slots = ctx.slots
  if (!slots || typeof slots.inject !== 'function' || typeof slots.register !== 'function') {
    return
  }

  ctx.effect(() => {
    const disposers = []
    try {
      disposers.push(
        slots.inject('sidebar.panellist', () =>
          slots.register(
            {
              name: 'sidebar.panellist',
              id: MEETING_NOTES_PANEL_ID,
              order: PANEL_ORDER,
              label: () => t('entry.label'),
            },
            MeetingNotesPanelIcon,
          ),
        ),
      )

      disposers.push(
        slots.inject('main', () =>
          slots.register(
            {
              name: 'main',
              key: MEETING_NOTES_PANEL_ID,
            },
            MeetingNotesView,
          ),
        ),
      )
    } catch (error) {
      console.error('[dsh-meeting-notes] failed to register panel:', error)
    }

    return () => {
      for (const dispose of disposers.splice(0)) {
        try { dispose() } catch {}
      }
    }
  }, 'dsh-meeting-notes: client panel')
}
