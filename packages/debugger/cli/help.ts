import { DEFAULT_HUB_PORT, TOOL_PATH } from 'nitro-ui-debugger-protocol'

export const DEFAULT_URL = `ws://127.0.0.1:${DEFAULT_HUB_PORT}${TOOL_PATH}`
export const DEFAULT_CALL_TIMEOUT_S = 30

const URL_AND_JSON = `  --url <url>        The hub's tool endpoint. Default ${DEFAULT_URL}
  --json             Print JSON. The default when stdout isn't a terminal.
  -h, --help         Show this help.`

const DEVICE = `  --device <device>  A device key or the start of one, a simulator UDID or an AVD name.`

const EXIT_CODES = `Exit codes:
  0  success
  1  bad command line, or a local failure such as writing a file
  2  no device, or more than one to choose from
  3  the hub is unreachable, or closed the connection
  4  the request failed
  5  timed out`

export const HELP = {
  '': `Query the apps connected to the debugger's hub.

Usage: nitro-ui-debugger <command> [options]

Commands:
  devices                      List the connected apps.
  domains                      List each app's domains and their versions.
  call <Domain.method> [json]  Send one request and print the result.
  watch [Domain...]            Print events as JSON lines until you stop it.

Options:
${URL_AND_JSON}

${EXIT_CODES}

Examples:
  nitro-ui-debugger devices
  nitro-ui-debugger call Device.state
  nitro-ui-debugger watch --help`,

  devices: `List the connected apps: key, name, platform, appId, model, OS version, simulator UDID or AVD name,
and domains.

Usage: nitro-ui-debugger devices [options]

Options:
${URL_AND_JSON}

Examples:
  nitro-ui-debugger devices
  nitro-ui-debugger devices --json`,

  domains: `List each connected app's domains and their versions.

Usage: nitro-ui-debugger domains [options]

Options:
${DEVICE} Default: every device.
${URL_AND_JSON}

Examples:
  nitro-ui-debugger domains
  nitro-ui-debugger domains --device Pixel_8`,

  call: `Send one request and print its result. The domain is enabled for the length of the call.

Usage: nitro-ui-debugger call <Domain.method> [json] [options]

  json   The params, as one JSON value.

Options:
${DEVICE}
                     Needed only when several devices are connected. Hub.* methods take none.
  --timeout <s>      Seconds the command may take, blobs included. Default ${DEFAULT_CALL_TIMEOUT_S}. The hub itself waits
                     10 s for a reply, 5 s from JavaScript.
  --out <dir>        Where to save the bytes a reply carries. Default: a new temporary folder.
${URL_AND_JSON}

In the result, each { "channel": n } becomes { "channel": n, "file": path, "byteLength": size }.

Examples:
  nitro-ui-debugger call Device.state
  nitro-ui-debugger call SampleSwiftKotlin.ping '{"n":1}' --device Pixel_8
  nitro-ui-debugger call SampleSwiftKotlin.blob --out ./blobs`,

  watch: `Enable domains on one device and print their events, one JSON object a line, until you stop it
(Ctrl-C). Without a domain, print the devices and domains that come and go.

Usage: nitro-ui-debugger watch [Domain...] [options]

Options:
${DEVICE}
                     Needed only when you name a domain and several devices are connected.
  --out <dir>        Where to save the bytes an event carries. Default: a new temporary folder.
${URL_AND_JSON}

Hub, Device and Target events need no enabling, and come from every device unless you pass --device.

Examples:
  nitro-ui-debugger watch
  nitro-ui-debugger watch SampleSwiftKotlin
  nitro-ui-debugger watch Log Target --device Pixel_8`,
} as const

export type Command = Exclude<keyof typeof HELP, ''>
