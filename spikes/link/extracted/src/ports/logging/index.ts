// SPIKE-TRIMMED from simlock e2a48daa src/ports/logging/logger.ts lines 18-24 (Logger interface only; logger.ts itself uses node:fs).
export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
  child(module: string): Logger;
}
