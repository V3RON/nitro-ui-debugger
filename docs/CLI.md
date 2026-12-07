# Query your app from the command line

`nitro-ui-debugger` lists your running apps, calls their domains and prints their events. People can read its output, and scripts and AI agents can parse it.

You need Bun, and an app with [the debugger added](README.md) and running. A **domain** is a named group of methods and events that the app or one of its libraries serves.

Run it from your app's folder, where the package is installed:

```sh
cd apps/<your app>
bunx nitro-ui-debugger devices
```

Anywhere else, `bunx` looks for the package on npm, where it isn't published. The examples below use the domains of [`apps/example`](../apps/example).

## See what's connected

```sh
bunx nitro-ui-debugger devices
```

<!-- snippet: docs/examples/cli/devices.txt -->
```text
6d0a55112f218fb541425808390da8b02b296357  iPhone 17 Pro
  ios 27.0, iPhone, com.example.example
  simulator 3E1B6C2A-9D44-4F0B-8A57-2C6E91D0B7F3
  domains: Sample, SampleSwiftKotlin
d2a2f3a851cf2e4d4a0cc26e0530edfecf80a702  sdk_gphone64_arm64
  android 16, sdk_gphone64_arm64, com.example.example
  avd Pixel_8
  domains: Sample, SampleSwiftKotlin
```

The long number is the device key. `domains` lists each app's domains with their versions:

```sh
bunx nitro-ui-debugger domains
bunx nitro-ui-debugger domains --device Pixel_8
```

Domains registered from JavaScript appear a moment after the app does, once its JavaScript has loaded.

## Pick a device

With one app connected you don't need to. With several, pass `--device` with one of:

- a simulator UDID or an AVD name
- a device key, or enough of its start to match one device

Without it, `call` and `watch <Domain>` stop and list your choices:

<!-- snippet: docs/examples/cli/several.txt -->
```text
2 devices are connected; pick one with --device:
  6d0a55112f218fb541425808390da8b02b296357  iPhone 17 Pro (ios, simulator 3E1B6C2A-9D44-4F0B-8A57-2C6E91D0B7F3)  com.example.example
  d2a2f3a851cf2e4d4a0cc26e0530edfecf80a702  sdk_gphone64_arm64 (android, avd Pixel_8)  com.example.example
```

Two running copies of one AVD share its name; use their keys.

## Call a method

Give the method, then its params as one JSON value if it takes any:

```sh
bunx nitro-ui-debugger call SampleSwiftKotlin.ping '{"n":1}' --device Pixel_8
```

<!-- snippet: docs/examples/cli/ping.json -->
```json
{"pong":true,"echo":{"n":1}}
```

`Device.state` works on every app. For other methods, see the documentation of the library that serves the domain: the CLI can't list them.

```sh
bunx nitro-ui-debugger call Device.state
```

`call` enables the domain, sends the request and disconnects. If a domain collects data only while it's enabled, keep `watch` running for it in another terminal, then call.

A call may take 30 seconds, including saving bytes; change that with `--timeout <seconds>`. A longer timeout doesn't make the hub wait longer for the app: it gives up after 10 seconds, or 5 for a JavaScript domain.

```sh
bunx nitro-ui-debugger call SampleSwiftKotlin.blob --timeout 60
```

## Save the bytes a method returns

Some replies carry bytes, such as a screenshot or an export. The CLI saves each to a file and puts the path in the result:

```sh
bunx nitro-ui-debugger call SampleSwiftKotlin.blob --out ./blobs
```

<!-- snippet: docs/examples/cli/blob.json -->
```json
{"data":{"channel":0,"file":"/path/to/blobs/SampleSwiftKotlin.blob-1.bin","byteLength":262144},"byteLength":262144}
```

Without `--out`, files go to a new temporary folder. Existing files are never overwritten.

## Watch events

```sh
bunx nitro-ui-debugger watch SampleSwiftKotlin
```

<!-- snippet: docs/examples/cli/watch.jsonl -->
```json
{"method":"SampleSwiftKotlin.tick","params":{"seq":1},"device":"d2a2f3a851cf2e4d4a0cc26e0530edfecf80a702"}
{"method":"SampleSwiftKotlin.tick","params":{"seq":2},"device":"d2a2f3a851cf2e4d4a0cc26e0530edfecf80a702"}
```

Each event is one line of JSON. Once the domain is enabled, this goes to stderr, so a script knows when to start whatever it wants to observe:

```text
watching SampleSwiftKotlin on d2a2f3a851cf2e4d4a0cc26e0530edfecf80a702
```

`watch` runs until you press Ctrl-C, and keeps going when the app restarts. You can name several domains.

Without a domain, it prints apps connecting and leaving, their domains and their reloads (the `Hub`, `Device` and `Target` events), from every device:

```sh
bunx nitro-ui-debugger watch
bunx nitro-ui-debugger watch Target --device Pixel_8
```

## Use it from a script or an agent

When stdout isn't a terminal, or with `--json`, a command prints one JSON value on one line. `watch` prints one per event. Errors and notes go to stderr.

```sh
bunx nitro-ui-debugger devices --json
```

`devices` prints an array. `simulatorUdid` and `avdName` appear only on simulators and emulators. Shown here on several lines:

<!-- snippet: docs/examples/cli/devices.json -->
```json
[
  {
    "deviceKey": "6d0a55112f218fb541425808390da8b02b296357",
    "name": "iPhone 17 Pro",
    "platform": "ios",
    "appId": "com.example.example",
    "model": "iPhone",
    "osVersion": "27.0",
    "simulatorUdid": "3E1B6C2A-9D44-4F0B-8A57-2C6E91D0B7F3",
    "domains": [{ "name": "Sample", "version": 1 }, { "name": "SampleSwiftKotlin", "version": 1 }]
  },
  {
    "deviceKey": "d2a2f3a851cf2e4d4a0cc26e0530edfecf80a702",
    "name": "sdk_gphone64_arm64",
    "platform": "android",
    "appId": "com.example.example",
    "model": "sdk_gphone64_arm64",
    "osVersion": "16",
    "avdName": "Pixel_8",
    "domains": [{ "name": "Sample", "version": 1 }, { "name": "SampleSwiftKotlin", "version": 1 }]
  }
]
```

`domains` prints the same, with only `deviceKey`, `name` and `domains`:

<!-- snippet: docs/examples/cli/domains.json -->
```json
[
  {
    "deviceKey": "6d0a55112f218fb541425808390da8b02b296357",
    "name": "iPhone 17 Pro",
    "domains": [{ "name": "Sample", "version": 1 }, { "name": "SampleSwiftKotlin", "version": 1 }]
  },
  {
    "deviceKey": "d2a2f3a851cf2e4d4a0cc26e0530edfecf80a702",
    "name": "sdk_gphone64_arm64",
    "domains": [{ "name": "Sample", "version": 1 }, { "name": "SampleSwiftKotlin", "version": 1 }]
  }
]
```

`call` prints the method's result, or `null` if it has none. `watch` prints `method`, `params` if the event has any, and `device`. In both, `{ "channel": 0 }` becomes `{ "channel": 0, "file": …, "byteLength": … }`.

## When a command fails

The reason is on stderr, and the exit code says what kind of failure it was.

| Exit code | Meaning | What to do |
|---|---|---|
| 0 | Success. `watch` also ends with 0 when you stop it. | |
| 1 | A bad command line, or a local failure such as an unwritable `--out`. | Check `--help`. |
| 2 | No device, or more than one to choose from. | Open the app, or pass `--device`. |
| 3 | The hub is unreachable, or closed the connection. | Start `bunx nitro-ui start` and open the app: the hub starts when the app first loads. If you changed the plugin's `port`, pass `--url`. |
| 4 | The request failed. stderr shows `code: message`. | See below. |
| 5 | Timed out. | Check that the app isn't paused or busy. |

For exit code 4, the usual codes are:

- `TargetUnavailable`: the app has no such domain, or went away before replying. Check `domains`.
- `MethodNotFound`: the domain has no such method.
- `InvalidParams`: the method rejected your params.
- `Internal`: the method failed.

If your app never shows up, see [Troubleshooting](README.md#troubleshooting).

## Options

| Option | Commands | What it does |
|---|---|---|
| `--url <url>` | all | The hub's address. Default `ws://127.0.0.1:9230/tool`. |
| `--json` | all | Prints JSON on a terminal too. |
| `--device <device>` | `domains`, `call`, `watch` | Which app. |
| `--timeout <seconds>` | `call` | How long the call may take. Default 30. |
| `--out <dir>` | `call`, `watch` | Where to save bytes. |
| `-h`, `--help` | all | Help, with examples. |

To write your own tool instead, see [Build a tool](PROTOCOL.md).
