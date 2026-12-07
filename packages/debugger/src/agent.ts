import { DevBundles } from 'nitro-ui-dev'
import { DebugSession } from './DebugSession.nitro'
import { hubURL } from './hub-url'
import { getDebugSession } from './session'

function attempt(failure: string, step: () => void): void {
  try {
    step()
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    globalThis.console?.warn(`[nitro-ui-debugger] ${failure}: ${reason}`)
  }
}

attempt('the debugger did not start', () => {
  getDebugSession()
  attempt('could not connect to the hub', () => {
    const { port } = JSON.parse('__NITRO_UI_DEBUGGER_CONFIG__') as { port: number }
    DebugSession.connect(hubURL(DevBundles.getServerURL(), port))
  })
})
