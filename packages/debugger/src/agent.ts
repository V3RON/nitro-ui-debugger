// The JS agent (SPEC §6.3). `nitro-ui-debugger/plugin` imports it at the top of the app's entry, in
// development only, so it runs once in every JS runtime, before the app's own code.
import { DevBundles } from 'nitro-ui-dev'
import { DebugSession } from './DebugSession.nitro'
import { hubURL } from './hub-url'
import { getDebugSession } from './session'

/** A debugger must never keep the app from starting. */
function attempt(failure: string, step: () => void): void {
  try {
    step()
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    // Optional: the app has not imported anything that sets up globals yet.
    globalThis.console?.warn(`[nitro-ui-debugger] ${failure}: ${reason}`)
  }
}

attempt('the debugger did not start', () => {
  // Creating the session is what tells tools that a runtime started.
  getDebugSession()
  // Without a URL from here, native code still has the one it saved last time (§6.1).
  attempt('could not connect to the hub', () => {
    // The plugin replaces this string literal with the JSON config as it bundles this file.
    const { port } = JSON.parse('__NITRO_UI_DEBUGGER_CONFIG__') as { port: number }
    DebugSession.connect(hubURL(DevBundles.getServerURL(), port))
  })
  // JS domains of the debugger are registered here. v1 has none until T9 adds them.
})
