# Contributing

Run `bun install` at the repository root first (Bun 1.3.14).

## Repository layout

| Folder | What's in it |
|---|---|
| [`packages/debugger`](packages/debugger) | The package an app installs: native module, JavaScript functions, plugin and hub. |
| [`packages/protocol`](packages/protocol), [`packages/link`](packages/link) | Message types and binary channels, used by the hub and by tools. |
| [`apps/example`](apps/example) | An example app, with [a sample native module](apps/example/Modules/ThirdPartySample). |
| [`docs/examples`](docs/examples) | The code shown in the docs. |
| [`scripts`](scripts) | End-to-end checks. |

## Checks on your machine

No simulator or emulator needed. The last two need `clang`.

```sh
bun test packages
bash packages/debugger/scripts/test-cpp.sh   # the C++ core, with sanitizers
bash docs/examples/run.sh                    # doc snippets, links and examples
```

To type-check a package, use its own TypeScript 5.9.3. `bunx tsc` at the root is 7.0.2.

```sh
packages/link/node_modules/.bin/tsc --noEmit -p packages/link
```

## End-to-end checks

These build the example app and run it on iOS Simulators and an Android emulator. You need Xcode, the Android SDK with an AVD (`Pixel_8`, or pass `--avd <name>`), free ports 8081 and 9230, and 8 GB of free disk. The scripts create and delete their own simulators, and start the AVD read-only.

```sh
bun scripts/e2e.ts                    # the whole stack: two simulators and one emulator
bun scripts/e2e-release.ts            # Release builds hold no debugger; run after e2e.ts
bun scripts/e2e-without-debugger.ts   # the app and the sample module run without the debugger
```

Add `--ios` or `--android` to run one platform.

`e2e-without-debugger.ts` edits `apps/example` and `bun.lock` while it runs, then restores them. If you kill it, copies of the originals are in `apps/example/.nitro/e2e/without-debugger`.

To check one device by hand, see the [device check](packages/debugger/test/device/README.md).
