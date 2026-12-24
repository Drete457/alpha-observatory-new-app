/**
 * Central application logger — the ONLY module allowed to touch console.*
 * (ESLint no-console enforces this everywhere else).
 *
 * - Structured JSON lines in production (machine-parseable, one event per line);
 *   human-readable prefixed lines in development.
 * - Errors are ALWAYS emitted (never swallowed) with message + stack serialized;
 *   `debug` is silenced in production.
 * - Client-safe (no node imports): shared schemas may import it for warnings.
 * - warn/error go to stderr, info/debug to stdout — stream semantics preserved.
 */

type Level = 'debug' | 'info' | 'warn' | 'error'

const isProduction = process.env.NODE_ENV === 'production'

function serialize(value: unknown): unknown {
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack }
  }
  return value
}

function emit(level: Level, message: string, data: unknown[]): void {
  if (level === 'debug' && isProduction) return
  const extra = data.map(serialize)
  if (isProduction) {
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      level,
      message,
      ...(extra.length > 0 ? { data: extra.length === 1 ? extra[0] : extra } : {}),
    })
    if (level === 'error' || level === 'warn') console.error(line)
    else console.log(line)
    return
  }
  const prefix = `[${new Date().toISOString()}] ${level.toUpperCase().padEnd(5)}`
  if (level === 'error' || level === 'warn') console.error(prefix, message, ...extra)
  else console.log(prefix, message, ...extra)
}

export const logger = {
  debug: (message: string, ...data: unknown[]) => emit('debug', message, data),
  info: (message: string, ...data: unknown[]) => emit('info', message, data),
  warn: (message: string, ...data: unknown[]) => emit('warn', message, data),
  error: (message: string, ...data: unknown[]) => emit('error', message, data),
}
