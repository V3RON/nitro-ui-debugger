declare module "vitest" {
  export { afterEach, describe, expect, it } from "bun:test";
  export const vi: typeof import("bun:test").vi & {
    waitFor<T>(callback: () => T | Promise<T>, options?: number | { timeout?: number; interval?: number }): Promise<T>;
    stubGlobal(name: string, value: unknown): void;
    unstubAllGlobals(): void;
  };
}
