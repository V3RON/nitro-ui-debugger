import type { Clock, TimerHandle } from 'nitro-ui-debugger-link'

/** Real time, with timers that never keep the process alive (§7.1). */
export const unrefClock: Clock = {
  now: () => Date.now(),
  setTimer: (delayMs, callback) => setTimeout(callback, delayMs).unref() as unknown as TimerHandle,
  cancel: (handle) => clearTimeout(handle as unknown as ReturnType<typeof setTimeout>),
}
