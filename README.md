# nitro-ui-debugger

### The universal debugger backend for NitroUI libraries

[![MIT licence][license-badge]][license]

NitroUI libraries shouldn't each ship their own debug server. nitro-ui-debugger gives
every running app one native connection to a hub inside `nitro-ui start`. Libraries plug
into it to expose what they know (requests, storage, state, timings) and any tool
(a DevTools panel, a CLI, an AI agent) reads it through the same hub. Debug builds only.

## Features

- **One backend for every library:** register a domain, answer requests, emit events. No sockets, ports or servers in your library.
- **From JavaScript or native code:** a small JS API, or an optional C interface for native modules that keeps working when the debugger isn't installed.
- **Always connected:** the connection is native. It survives reloads, reconnects on its own and, after the first launch, opens before JavaScript starts.
- **Many devices, no confusion:** each device gets its own id, so tools always know which app they're talking to.
- **Binary data built in:** send screenshots, dumps or files over channels with flow control, next to JSON.
- **Any tool can connect:** a plain WebSocket protocol with typed messages.
- **Nothing in production:** native code compiles out and the debugger adds nothing to Release bundles.

## Compatibility

| nitro-ui-debugger | NitroUI | nitro-core |
|---|---|---|
| unreleased | 0.4.0 | 1.0.0-alpha.nightly.137 |

Nothing is on npm yet; use it from this repository.

## Documentation

- [Add the debugger to your app](docs/README.md)
- [Make your library debuggable](docs/THIRD_PARTY.md)
- [Query your app from the command line](docs/CLI.md)
- [Build a tool](docs/PROTOCOL.md)

Working on the debugger itself? See [Contributing](CONTRIBUTING.md).

## Made by @V3RON

An open source project by [@V3RON](https://github.com/V3RON), free to use under the [MIT licence](LICENSE). If it helps you, a star helps it. 🌟

[license-badge]: https://img.shields.io/badge/license-MIT-blue?style=for-the-badge
[license]: ./LICENSE
