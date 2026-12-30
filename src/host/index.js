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

export const name = 'dsh-live-meeting'
export const inject = ['webServer']

const MOUNTED_KEY = Symbol.for('dsh-meeting-notes.host.mounted')

function safeGet(ctx, key) {
  try {
    return ctx.get(key)
  } catch {
    return undefined
  }
}

export function apply(ctx) {
  if (ctx[MOUNTED_KEY]) return
  ctx[MOUNTED_KEY] = true

  const store = new MeetingStore()

  // Optional services captured through scoped `ctx.inject` so Cordis 0.3+
  // strict service-access checks pass while keeping every service optional.
  const services = {
    connection: undefined,
    speechToText: undefined,
    llm: undefined,
    agentDefaultModel: undefined,
    workspaceRegistry: undefined,
    systemPrompt: undefined,
    tools: undefined,
  }

  const scopedLookup = {
    get(key) {
      if (services[key] !== undefined) return services[key]
      return safeGet(ctx, key)
    },
  }

  const captureOptional = (serviceName, injectList = [serviceName]) => {
    if (typeof ctx.inject !== 'function') return
    try {
      ctx.inject(injectList, (scoped) => {
        scoped.effect(() => {
          services[serviceName] = safeGet(scoped, serviceName)
          return () => {
            services[serviceName] = undefined
          }
        }, `dsh-meeting-notes: capture ${serviceName}`)
      })
    } catch {
      // Ignore if host runtime lacks scoped inject.
    }
  }

  captureOptional('connection', ['connection', 'connection.authentication'])
  captureOptional('speechToText')
  captureOptional('llm')
  captureOptional('agentDefaultModel')
  captureOptional('workspaceRegistry')
  captureOptional('systemPrompt')

  // Register optional Agent tools + lightweight system prompt announcement.
  // Isolated in try/catch so a tool schema mismatch in a future DSH version
  // never prevents the meeting-notes UI and routes from mounting.
  let disposeTools
  let disposePrompt
  const mountTools = (registryCtx = ctx) => {
    if (disposeTools) return
    try {
      const registry = safeGet(registryCtx, 'tools')
      if (!registry) return
      services.tools = registry
      if (typeof registry.register !== 'function') return
      const toolDisposers = buildMeetingTools(store).map((tool) => registry.register(tool))
      disposeTools = () => {
        for (const d of toolDisposers.splice(0)) {
          try { d() } catch {}
        }
      }
      const sp = services.systemPrompt ?? safeGet(ctx, 'systemPrompt')
      if (sp && typeof sp.section === 'function' && !disposePrompt) {
        disposePrompt = sp.section({
          name: 'plugin:meeting-notes',
          order: 65,
          text: MEETING_TOOLS_GUIDANCE,
        })
      }
    } catch (error) {
      try { ctx.logger?.warn?.('[dsh-meeting-notes] failed to register agent tools:', error) } catch {}
    }
  }

  const unmountTools = () => {
    services.tools = undefined
    try { disposePrompt?.() } catch {}
    disposePrompt = undefined
    try { disposeTools?.() } catch {}
    disposeTools = undefined
  }

  if (typeof ctx.inject === 'function') {
    try {
      ctx.inject(['tools'], (scoped) => {
        mountTools(scoped)
        return () => {
          unmountTools()
        }
      })
    } catch {
      mountTools(ctx)
    }
  } else {
    mountTools(ctx)
  }

  ctx.effect(() => {
    const routes = createMeetingRoutes(scopedLookup, store, {
      getConnection: () => services.connection ?? safeGet(ctx, 'connection'),
    })
    const routeDisposers = routes.map((r) => ctx.webServer.register(r))
    return () => {
      unmountTools()
      for (const d of routeDisposers) {
        try { d() } catch {}
      }
      delete ctx[MOUNTED_KEY]
    }
  }, 'dsh-meeting-notes: host routes')
}

export default { name, inject, apply }
