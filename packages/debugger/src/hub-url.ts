/** The hub's device URL: the dev server's host with the hub's port (SPEC §6.3). */
export function hubURL(serverURL: string, port: number): string {
  // Parsed by hand: the agent runs before the app's imports, which are what install `URL`.
  const host = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/?#@]*@)?(\[[^\]]*\]|[^/?#:[\]]+)/i.exec(serverURL)?.[1]
  if (host === undefined) throw new Error(`not a dev server URL: ${serverURL}`)
  return `ws://${host}:${port}/device`
}
