# nitro-ui-debugger

One debugging connection for each running [NitroUI](https://github.com/margelo/nitro-ui) app, shared by every tool. A hub inside the dev server knows which device each connection belongs to, passes requests and events between apps and tools, and carries binary data. It works in Debug builds only, on iOS Simulators and Android emulators.

The packages aren't published to npm.

## Documentation

- [Use the debugger in your app](docs/README.md): install, register the plugin, serve data from JavaScript, troubleshoot.
- [Offer your native module to the debugger](docs/THIRD_PARTY.md): the optional C interface for native module authors.
- [Write a tool for the hub](docs/PROTOCOL.md): the `/tool` endpoint, for tool authors.

## In this repository

| Folder | What's in it |
|---|---|
| [`packages/debugger`](packages/debugger) | The package an app installs: native module, JavaScript functions, plugin and hub. |
| [`packages/protocol`](packages/protocol), [`packages/link`](packages/link) | Message types and binary channels, used by the hub and by tools. |
| [`apps/example`](apps/example) | An example app, with [a sample native module](apps/example/Modules/ThirdPartySample). |
| [`docs/examples`](docs/examples) | The code shown in the docs. `bash docs/examples/run.sh` checks it. |
| [`SPEC.md`](SPEC.md) | The design. |

## Check the whole stack

`scripts/e2e.ts` builds the example app and runs it on two iOS Simulators and one Android emulator, through the real dev server and hub. It creates its own simulators and removes them, and starts an existing AVD read-only. You need Xcode, the Android SDK with an AVD, and at least 8 GB of free disk.

```sh
bun scripts/e2e.ts             # both platforms
bun scripts/e2e.ts --ios       # one platform: --ios or --android
bun scripts/e2e-release.ts     # Release builds hold no debugger; run after e2e.ts, which keeps the Debug builds it compares with
bun scripts/e2e-without-debugger.ts   # the app and the sample module run with the debugger removed
```
