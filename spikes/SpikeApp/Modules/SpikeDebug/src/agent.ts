// Injected into app.js by the plugin. One instance per JS runtime.
import { DevBundles } from 'nitro-ui-dev'
import { Application } from 'nitro-ui-renderer/hybrids'
import { DebugSession } from './DebugSession.nitro'

// The plugin replaces the placeholder string with the JSON config when it bundles this file.
const config: { port: number; reloads: number; reloadAfterMs: number } = JSON.parse('__SPIKE_DEBUG_CONFIG__')

const session = new DebugSession()
// Keep it alive for the runtime's lifetime; its native destructor marks the runtime's end.
;(globalThis as Record<string, unknown>).__spikeDebugSession = session

const serverURL = DevBundles.getServerURL()
const host = new URL(serverURL).hostname
DebugSession.connect(`ws://${host}:${config.port}/device`)

session.registerDomain('JsDomain', (method, params) => {
  const parsed = JSON.parse(params)
  if (method === 'JsDomain.block') {
    // Simulates stuck JS: the JS thread (the main thread in NitroUI) is busy for `ms`.
    const until = Date.now() + parsed.ms
    while (Date.now() < until) {}
  }
  return JSON.stringify({ method, params: parsed, generation: session.generation, at: Date.now() })
})

const blob = new Uint8Array(256 * 1024)
for (let i = 0; i < blob.length; i++) blob[i] = (i * 7) & 255
session.sendBlob(blob.buffer)

console.log(`[spike-agent] generation=${session.generation} server=${serverURL}`)

if (session.generation < config.reloads) {
  setTimeout(() => {
    console.log(`[spike-agent] reloading from generation ${session.generation}`)
    DevBundles.openAfterRestart(serverURL, false)
    Application.reloadRuntime()
  }, config.reloadAfterMs)
}
