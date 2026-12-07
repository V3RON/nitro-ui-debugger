/** `adb reverse` of the hub port for every Android device, following `adb track-devices` (§7.3). */

import type { Clock, Logger, TimerHandle } from 'nitro-ui-debugger-link'

export interface AdbRunner {
  /** Runs `adb <args>` to completion. */
  run(args: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }>
  /** Runs `adb track-devices`. `onUpdate` fires on every change of the device list, `onExit` when it ends. */
  track(onUpdate: () => void, onExit: () => void): { stop(): void }
}

const RESTART_DELAY_MS = 5_000

/** The adb on PATH, as NitroUI's CLI finds it; undefined without one. */
export function systemAdb(path: string | null = Bun.which('adb')): AdbRunner | undefined {
  if (path === null) return undefined
  return {
    async run(args) {
      const child = Bun.spawn([path, ...args], { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' })
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ])
      return { exitCode, stdout, stderr }
    },
    track(onUpdate, onExit) {
      const child = Bun.spawn([path, 'track-devices'], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' })
      child.unref()
      const kill = () => child.kill()
      process.on('exit', kill)
      let stopped = false
      void (async () => {
        try {
          for await (const _chunk of child.stdout) if (!stopped) onUpdate()
          await child.exited
        } catch {
          // A broken pipe ends the tracking like an exit does.
        } finally {
          process.off('exit', kill)
          if (!stopped) onExit()
        }
      })()
      return {
        stop() {
          stopped = true
          kill()
        },
      }
    },
  }
}

/** Serials `adb devices` lists as ready. */
export function parseDevices(output: string): string[] {
  return output.split('\n').flatMap((line) => {
    const [serial, state] = line.trim().split(/\s+/)
    return serial !== undefined && state === 'device' ? [serial] : []
  })
}

export function reverseForDevices(adb: AdbRunner, port: number, logger: Logger, clock: Clock): { stop(): void } {
  let stopped = false
  let tracking: { stop(): void } | undefined
  let restart: TimerHandle | undefined
  let syncing = false
  let dirty = false
  let failing = false
  /** serials already reported, so each is logged once per appearance */
  let reported = new Set<string>()

  const reportFailure = (message: string) => {
    if (!failing) logger.warn(message)
    else logger.debug(message)
    failing = true
  }

  // The list is read with `adb devices` instead of from the tracker's output, whose framing varies.
  // Reversing again is harmless, so every device is reversed on every change.
  const sync = async () => {
    dirty = true
    if (syncing) return
    syncing = true
    while (dirty && !stopped) {
      dirty = false
      try {
        const listed = await adb.run(['devices'])
        if (listed.exitCode !== 0) {
          reportFailure(`adb devices failed: ${listed.stderr.trim()}`)
          continue
        }
        const serials = parseDevices(listed.stdout)
        const next = new Set<string>()
        for (const serial of serials) {
          if (stopped) break
          const result = await adb.run(['-s', serial, 'reverse', `tcp:${port}`, `tcp:${port}`])
          if (result.exitCode !== 0) {
            logger.warn(`adb reverse tcp:${port} failed for ${serial}: ${result.stderr.trim()}`)
            continue
          }
          if (!reported.has(serial)) logger.info(`adb reverse tcp:${port} for ${serial}`)
          next.add(serial)
        }
        reported = next
        failing = false
      } catch (error) {
        reportFailure(`adb failed: ${String(error)}`)
      }
    }
    syncing = false
  }

  const follow = () => {
    restart = undefined
    try {
      tracking = adb.track(
        () => void sync(),
        () => {
          if (stopped) return
          reportFailure(`adb track-devices ended; restarting every ${RESTART_DELAY_MS / 1000} s`)
          restart = clock.setTimer(RESTART_DELAY_MS, follow)
        },
      )
    } catch (error) {
      reportFailure(`cannot run adb track-devices: ${String(error)}`)
      restart = clock.setTimer(RESTART_DELAY_MS, follow)
    }
  }
  follow()

  return {
    stop() {
      stopped = true
      if (restart !== undefined) clock.cancel(restart)
      tracking?.stop()
    },
  }
}
