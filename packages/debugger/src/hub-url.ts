export function hubURL(serverURL: string, port: number): string {
  const host = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/?#@]*@)?(\[[^\]]*\]|[^/?#:[\]]+)/i.exec(serverURL)?.[1]
  if (host === undefined) throw new Error(`not a dev server URL: ${serverURL}`)
  return `ws://${host}:${port}/device`
}
