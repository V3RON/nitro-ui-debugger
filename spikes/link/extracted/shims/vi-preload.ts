// SPIKE SHIM (bun test preload, see bunfig.toml). `bun test` resolves `import ... from "vitest"` to
// bun:test itself, so the test files stay byte-identical to simlock's and this preload adds the
// three `vi` helpers they use that bun:test 1.3.14 lacks: waitFor, stubGlobal, unstubAllGlobals.
import { vi } from "bun:test";

const stubbed = new Map<string, PropertyDescriptor | undefined>();

async function waitFor<T>(callback: () => T | Promise<T>, options: { timeout?: number; interval?: number } | number = {}): Promise<T> {
  const { timeout = 1000, interval = 50 } = typeof options === "number" ? { timeout: options } : options;
  const deadline = Date.now() + timeout;
  for (;;) {
    try {
      return await callback();
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await new Promise((r) => setTimeout(r, interval));
    }
  }
}

function stubGlobal(name: string, value: unknown): void {
  if (!stubbed.has(name)) stubbed.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { configurable: true, enumerable: true, value, writable: true });
}

function unstubAllGlobals(): void {
  for (const [name, descriptor] of stubbed) {
    if (descriptor === undefined) delete (globalThis as Record<string, unknown>)[name];
    else Object.defineProperty(globalThis, name, descriptor);
  }
  stubbed.clear();
}

Object.assign(vi as object, { waitFor, stubGlobal, unstubAllGlobals });
