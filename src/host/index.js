/**
 * Host Cordis entry for `dsh-meeting-notes`.
 *
 * Mounts REST + SSE endpoints under `/api/meeting-notes/*`, bridges DSH's
 * built-in `speechToText` and system-default `llm` (`agentDefaultModel`), and
 * registers optional Agent tools so chat sessions can inspect recorded meetings.
 */
import { createMeetingRoutes } from './routes.js'
import { MeetingStore } from './store.js'
import { buildMeetingTools, MEETING_TOOLS_GUIDANCE } from './tools.js'

export const name = 'dsh-meeting-notes'
export const inject = ['webServer']

const MOUNTED_KEY = Symbol.for('dsh-meeting-notes.host.mounted')

function resolveConnection(ctx) {
  try {
    const conn = ctx.get('connection')
    if (conn && (typeof conn.admit === 'function' || typeof conn.requestRejection === 'function')) {
      return conn
    }
  } catch {
    // Optional service.
  }
  return undefined
}

function resolveToolRegistry(ctx) {
  try {
    const tools = ctx.get('tools')
    if (tools && typeof tools.register === 'function') return tools
  } catch {
    // Optional service.
  }
  return undefined
}

export function apply(ctx) {
  if (ctx[MOUNTED_KEY]) return
  ctx[MOUNTED_KEY] = true

  const store = new MeetingStore()
  let admittedConnection

  // Capture `connection` + `connection.authentication` in a scoped child so
  // DSH 0.3+ `connection.admit(req)` works cleanly on Desktop (`dsh-app://`).
  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection', 'connection.authentication'], (scoped) => {
      scoped.effect(() => {
        admittedConnection = resolveConnection(scoped)
        return () => {
          admittedConnection = undefined
        }
      }, 'dsh-meeting-notes: connection trust')
    })
  }

  // Register optional Agent tools + lightweight system prompt announcement
  let disposeTools
  let disposePrompt
  const mountTools = () => {
    if (disposeTools) return
    const registry = resolveToolRegistry(ctx)
    if (!registry) return
    const toolDisposers = buildMeetingTools(store).map((tool) => registry.register(tool))
    disposeTools = () => {
      for (const d of toolDisposers.splice(0)) d()
    }
    try {
      const sp = ctx.get('systemPrompt')
      if (sp && typeof sp.section === 'function' && !disposePrompt) {
        disposePrompt = sp.section({
          name: 'plugin:meeting-notes',
          order: 65,
          text: MEETING_TOOLS_GUIDANCE,
        })
      }
    } catch {
      // Optional systemPrompt service.
    }
  }
  const unmountTools = () => {
    disposePrompt?.()
    disposePrompt = undefined
    disposeTools?.()
    disposeTools = undefined
  }

  mountTools()
  if (typeof ctx.inject === 'function') {
    ctx.inject(['tools'], () => {
      mountTools()
      return () => {
        unmountTools()
      }
    })
  }

  ctx.effect(() => {
    const routes = createMeetingRoutes(ctx, store, {
      getConnection: () => admittedConnection ?? resolveConnection(ctx),
    })
    const routeDisposers = routes.map((r) => ctx.webServer.register(r))
    return () => {
      unmountTools()
      for (const d of routeDisposers) d()
      delete ctx[MOUNTED_KEY]
    }
  }, 'dsh-meeting-notes: host routes')
}

export default { name, inject, apply }
