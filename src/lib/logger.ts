/**
 * App-wide logging. Pure TypeScript (no React Native imports) so it works in tests and can feed
 * Sentry later through a transport.
 *
 *   const log = createLogger('auth.api');
 *   log.info('signIn: ok', { userId: shortId(id) });
 *   log.error('signIn: failed', { error });
 *
 * Rules:
 *  - Log events and ids, never content. Passwords, tokens, emails, names and anything a person
 *    wrote (answers, notes, letters, messages) must not appear in a log line.
 *  - As a safety net, context is redacted before it reaches any transport: sensitive keys are
 *    replaced, emails are masked, JWTs are removed, errors are flattened, depth and size are capped.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogEntry = {
  time: string; // ISO 8601, UTC
  level: LogLevel;
  namespace: string;
  message: string;
  context?: Record<string, unknown>;
};
export type Transport = (entry: LogEntry) => void;

export interface Logger {
  readonly namespace: string;
  debug(message: string, context?: Record<string, unknown>): void;
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
  /** `createLogger('auth').child('api')` has the namespace `auth.api`. */
  child(suffix: string): Logger;
}

const ORDER: Record<LogLevel | 'silent', number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };

// ---------------------------------------------------------------- configuration

function defaultLevel(): LogLevel | 'silent' {
  const dev = (globalThis as { __DEV__?: boolean }).__DEV__;
  if (typeof dev === 'boolean') return dev ? 'debug' : 'warn'; // React Native
  return process.env.NODE_ENV === 'test' ? 'silent' : 'info'; // tests stay quiet unless they opt in
}

let minLevel: LogLevel | 'silent' = defaultLevel();

const consoleTransport: Transport = (entry) => {
  const line = `[${entry.namespace}] ${entry.message}`;
  const args = entry.context ? [line, entry.context] : [line];
  switch (entry.level) {
    case 'debug':
      console.debug(...args);
      break;
    case 'info':
      console.info(...args);
      break;
    case 'warn':
      console.warn(...args);
      break;
    case 'error':
      console.error(...args);
      break;
  }
};

let transports: Transport[] = [consoleTransport];

export function setLogLevel(level: LogLevel | 'silent'): void {
  minLevel = level;
}
export function getLogLevel(): LogLevel | 'silent' {
  return minLevel;
}
/** Adds a destination (e.g. a Sentry breadcrumb sender). Returns a function that removes it. */
export function addTransport(transport: Transport): () => void {
  transports = [...transports, transport];
  return () => {
    transports = transports.filter((t) => t !== transport);
  };
}
/** Replaces all destinations. Mostly for tests. */
export function setTransports(next: Transport[]): void {
  transports = [...next];
}
/** Back to the default level and the console transport. */
export function resetLogging(): void {
  minLevel = defaultLevel();
  transports = [consoleTransport];
}

// ---------------------------------------------------------------- redaction

const SENSITIVE_KEY =
  /pass(word|wd)?|secret|token|authorization|jwt|cookie|nonce|verifier|credential|[-_]key$|[a-z]key$|^session$|^(text|body|note|answer|full_?name|first_?name)$/i;
const EMAIL = /([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;
const JWT = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g;

const MAX_DEPTH = 4;
const MAX_KEYS = 40;
const MAX_ITEMS = 20;
const MAX_STRING = 500;

export const REDACTED = '[redacted]';

function cleanString(value: string): string {
  const cleaned = value.replace(JWT, '[jwt]').replace(EMAIL, '$1***@$2');
  return cleaned.length > MAX_STRING ? `${cleaned.slice(0, MAX_STRING)}…[truncated]` : cleaned;
}

function serializeError(error: Error, seen: WeakSet<object>, depth: number): Record<string, unknown> {
  const e = error as Error & { code?: unknown; status?: unknown; cause?: unknown };
  const out: Record<string, unknown> = { name: e.name, message: cleanString(e.message) };
  if (typeof e.code === 'string' || typeof e.code === 'number') out.code = e.code;
  if (typeof e.status === 'number') out.status = e.status;
  if (e.cause !== undefined && depth < MAX_DEPTH) out.cause = redact(e.cause, seen, depth + 1);
  // Stack traces only while debugging: they can reveal file paths and are noisy.
  if (minLevel === 'debug' && typeof e.stack === 'string') out.stack = cleanString(e.stack);
  return out;
}

/** Returns a safe copy of any value for logging. Never throws. */
export function redact(value: unknown, seen: WeakSet<object> = new WeakSet(), depth = 0): unknown {
  try {
    if (value === null || value === undefined) return value;
    switch (typeof value) {
      case 'string':
        return cleanString(value);
      case 'number':
      case 'boolean':
        return value;
      case 'bigint':
        return value.toString();
      case 'function':
        return '[function]';
      case 'symbol':
        return value.toString();
    }
    const obj = value as object;
    if (seen.has(obj)) return '[circular]';
    seen.add(obj);
    if (obj instanceof Error) return serializeError(obj, seen, depth);
    if (obj instanceof Date) return Number.isNaN(obj.getTime()) ? 'Invalid Date' : obj.toISOString();
    if (depth >= MAX_DEPTH) return '[depth limit]';
    if (Array.isArray(obj)) {
      const items = obj.slice(0, MAX_ITEMS).map((item) => redact(item, seen, depth + 1));
      return obj.length > MAX_ITEMS ? [...items, `…${obj.length - MAX_ITEMS} more`] : items;
    }
    const out: Record<string, unknown> = {};
    const entries = Object.entries(obj as Record<string, unknown>);
    for (const [key, val] of entries.slice(0, MAX_KEYS)) {
      out[key] = SENSITIVE_KEY.test(key) ? REDACTED : redact(val, seen, depth + 1);
    }
    if (entries.length > MAX_KEYS) out['…'] = `${entries.length - MAX_KEYS} more keys`;
    return out;
  } catch {
    return '[unserializable]';
  }
}

/** First 8 characters of an id: enough to correlate log lines, not enough to identify anyone alone. */
export function shortId(id: string | null | undefined): string | undefined {
  return id ? id.slice(0, 8) : undefined;
}

// ---------------------------------------------------------------- loggers

function emit(level: LogLevel, namespace: string, message: string, context?: Record<string, unknown>): void {
  if (ORDER[level] < ORDER[minLevel]) return;
  const entry: LogEntry = {
    time: new Date().toISOString(),
    level,
    namespace,
    message: cleanString(message),
    ...(context ? { context: redact(context) as Record<string, unknown> } : {}),
  };
  for (const transport of transports) {
    try {
      transport(entry);
    } catch {
      // A broken transport must never break the app or hide a log from the others.
    }
  }
}

export function createLogger(namespace: string): Logger {
  return {
    namespace,
    debug: (message, context) => emit('debug', namespace, message, context),
    info: (message, context) => emit('info', namespace, message, context),
    warn: (message, context) => emit('warn', namespace, message, context),
    error: (message, context) => emit('error', namespace, message, context),
    child: (suffix) => createLogger(`${namespace}.${suffix}`),
  };
}
