// Q1: is src/link extractable? Run: bun q1-extract.ts
//  1. checks extracted/ is byte-identical to the simlock export where it claims to be (if EXPORT is reachable)
//  2. runtime proof: copies ONLY the 4 link source files (no ports/ dir at all) to a temp dir,
//     bundles them for the browser target, and moves 1 MiB through two links over an inline pair
//  3. type-checks the link core with tsc (DOM lib, no node types) and with bun types
//  4. runs the 5 copied simlock test files with `bun test` (needs bunfig preload shim)
import { $ } from "bun";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const here = import.meta.dir;
const X = join(here, "extracted");
const EXPORT =
  process.env.SIMLOCK_EXPORT ??
  "/private/tmp/claude-501/-Users-aitwar--t3-scratch-2026-12-07-see-margelo-nitro-ui-it-a751f684/3fdad3c5-e0ed-41ba-87b4-92c16571ba52/scratchpad/pitlane";

// 1. verbatim check
const VERBATIM = [
  "src/link/envelope.ts", "src/link/channel.ts", "src/link/scheduler.ts", "src/link/index.ts",
  "src/link/testing.ts", "src/link/AGENTS.md", "src/link/link-lanes.test.ts", "src/link/link-messages.test.ts",
  "src/link/link-portable.test.ts", "src/link/link-rules.test.ts", "src/ports/clock/clock.ts", "src/ports/clock/index.ts",
];
const EDITED = ["src/link/link-channels.test.ts"]; // one test body changed for bun:test (see README)
console.log("== 1. extracted files vs export");
if (existsSync(EXPORT)) {
  for (const f of [...VERBATIM, ...EDITED]) {
    const same = readFileSync(join(X, f)).equals(readFileSync(join(EXPORT, f)));
    console.log(`${same ? "identical" : "DIFFERS  "} ${f}${EDITED.includes(f) ? " (expected to differ)" : ""}`);
  }
} else console.log(`export not found at ${EXPORT}; skipped`);
console.log("spike-written ports (types + test-only memory pair):", readdirSync(join(X, "src/ports"), { recursive: true }).filter((p) => String(p).endsWith(".ts")).join(", "));

// 2. runtime with only the 4 link files
console.log("\n== 2. runtime with only envelope.ts, channel.ts, scheduler.ts, index.ts (no ports/ on disk)");
mkdirSync(join(here, ".tmp"), { recursive: true });
const tmp = mkdtempSync(join(here, ".tmp", "link-only-"));
for (const f of ["envelope.ts", "channel.ts", "scheduler.ts", "index.ts"]) cpSync(join(X, "src/link", f), join(tmp, "link", f));
console.log("dir:", tmp, "->", readdirSync(tmp, { recursive: true }).join(", "));
const built = await Bun.build({ entrypoints: [join(tmp, "link/index.ts")], target: "browser" });
console.log(`Bun.build target=browser: success=${built.success}, outputs=${built.outputs.length}, bytes=${built.outputs[0] ? (await built.outputs[0].text()).length : 0}`);
const mod = await import(join(tmp, "link/index.ts"));
// a minimal inline transport pair (no ports code)
function pair() {
  const mk = () => ({ text: new Set<(s: string) => void>(), bin: new Set<(b: Uint8Array) => void>(), peer: undefined as any });
  const a = mk(), b = mk();
  a.peer = b; b.peer = a;
  const conn = (me: any) => ({
    closed: false, unsentBytes: 0,
    onData: (l: any) => (me.text.add(l), () => me.text.delete(l)),
    onBinary: (l: any) => (me.bin.add(l), () => me.bin.delete(l)),
    onClose: () => () => {}, onError: () => () => {}, onSent: () => () => {},
    write: async (s: string) => queueMicrotask(() => me.peer.text.forEach((l: any) => l(s))),
    writeBinary: async (x: Uint8Array) => queueMicrotask(() => me.peer.bin.forEach((l: any) => l(x))),
    close: async () => {},
  });
  return [conn(a), conn(b)];
}
const clock = { now: () => Date.now(), setTimer: (ms: number, cb: () => void) => setTimeout(cb, ms), cancel: (h: any) => clearTimeout(h) };
const logger = { debug() {}, info() {}, warn: (m: string) => console.log("warn", m), error: (m: string) => console.log("error", m), child() { return logger; } };
const [wt, gt] = pair();
const worker = mod.createLink(wt, { clock, end: "worker", logger });
const gateway = mod.createLink(gt, { clock, end: "gateway", logger });
const ch = await worker.openChannel({ signal: new AbortController().signal });
await worker.write(JSON.stringify({ channels: [ch.id] }));
const id = await new Promise<string>((r) => gateway.onData((t: string) => r(JSON.parse(t).channels[0])));
const acc = gateway.acceptChannel(id);
const big = new Uint8Array(1024 * 1024);
for (let i = 0; i < 16; i++) crypto.getRandomValues(big.subarray(i * 65536, (i + 1) * 65536));
const reading = new Response(acc.readable).arrayBuffer();
void acc.writable.close();
const w = ch.writable.getWriter();
await w.write(big);
await w.close();
const got = new Uint8Array(await reading);
console.log(`1 MiB worker->gateway over the 4-file link: ${got.length === big.length && got.every((v, i) => v === big[i]) ? "intact" : "CORRUPT"}`);

rmSync(tmp, { recursive: true, force: true });

// 3. typecheck
console.log("\n== 3. tsc");
const tsc = join(here, "node_modules/.bin/tsc");
const core = await $`${tsc} -p ${join(X, "tsconfig.json")}`.nothrow().quiet();
console.log(`tsc (lib ES2023+DOM, types: []) exit ${core.exitCode}\n${core.stdout.toString().trim()}`);
const withBun = await $`${tsc} -p ${join(X, "tsconfig.json")} --types bun`.nothrow().quiet();
console.log(`tsc (+ bun types) exit ${withBun.exitCode} ${withBun.stdout.toString().trim()}`);

// 4. the copied simlock tests
console.log("\n== 4. bun test (5 copied simlock test files)");
const t = await $`bun test --timeout 30000 src/link`.cwd(X).nothrow().quiet();
const out = t.stdout.toString() + t.stderr.toString();
console.log(out.split("\n").filter((l) => /^\(fail\)| pass$| fail$|^Ran |expect\(\) calls/.test(l)).join("\n"));
