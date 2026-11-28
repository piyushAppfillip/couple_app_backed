import {
  addTransport,
  createLogger,
  getLogLevel,
  redact,
  REDACTED,
  resetLogging,
  setLogLevel,
  setTransports,
  shortId,
  type LogEntry,
} from '../logger';

let entries: LogEntry[];
beforeEach(() => {
  resetLogging();
  entries = [];
  setTransports([(e) => entries.push(e)]);
  setLogLevel('debug');
});
afterEach(() => {
  resetLogging();
  jest.restoreAllMocks();
});

describe('levels', () => {
  test('drops entries below the minimum level', () => {
    setLogLevel('warn');
    const log = createLogger('t');
    log.debug('d');
    log.info('i');
    log.warn('w');
    log.error('e');
    expect(entries.map((e) => e.level)).toEqual(['warn', 'error']);
  });

  test('silent drops everything', () => {
    setLogLevel('silent');
    createLogger('t').error('boom');
    expect(entries).toHaveLength(0);
  });

  test('defaults to silent under test so test output stays clean', () => {
    resetLogging();
    expect(getLogLevel()).toBe('silent');
  });
});

describe('entries', () => {
  test('carry time, level, namespace and message', () => {
    createLogger('auth.api').info('signIn: ok', { durationMs: 12 });
    expect(entries).toHaveLength(1);
    const e = entries[0] as LogEntry;
    expect(e).toMatchObject({ level: 'info', namespace: 'auth.api', message: 'signIn: ok', context: { durationMs: 12 } });
    expect(new Date(e.time).toISOString()).toBe(e.time);
  });

  test('context is omitted when none is given', () => {
    createLogger('t').info('plain');
    expect(entries[0]).not.toHaveProperty('context');
  });

  test('child loggers extend the namespace', () => {
    const child = createLogger('auth').child('api');
    expect(child.namespace).toBe('auth.api');
    child.warn('x');
    expect(entries[0]?.namespace).toBe('auth.api');
  });
});

describe('redaction', () => {
  test.each([
    'password', 'newPassword', 'access_token', 'refresh_token', 'idToken', 'Authorization',
    'apiKey', 'service_role_key', 'jwt', 'cookie', 'nonce', 'code_verifier', 'session',
    'text', 'body', 'note', 'answer', 'fullName', 'first_name',
  ])('replaces the value of "%s"', (key) => {
    expect(redact({ [key]: 'sensitive-value' })).toEqual({ [key]: REDACTED });
  });

  test('keeps harmless keys', () => {
    expect(redact({ userId: 'abc', durationMs: 4, code: 'invalid_credentials' })).toEqual({
      userId: 'abc', durationMs: 4, code: 'invalid_credentials',
    });
  });

  test('redacts nested objects and arrays', () => {
    expect(redact({ a: { b: [{ password: 'x', ok: 1 }] } })).toEqual({ a: { b: [{ password: REDACTED, ok: 1 }] } });
  });

  test('masks email addresses wherever they appear', () => {
    expect(redact('login failed for maya@example.com today')).toBe('login failed for m***@example.com today');
    expect(redact({ email: 'maya@example.com', list: ['a.b+c@sub.example.co.uk'] })).toEqual({
      email: 'm***@example.com', list: ['a***@sub.example.co.uk'],
    });
  });

  test('removes JWTs from strings', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop';
    expect(redact(`Bearer ${jwt}`)).toBe('Bearer [jwt]');
  });

  test('flattens Errors, keeping code and status but not the stack by default', () => {
    setLogLevel('info');
    const err = Object.assign(new Error('failed for maya@example.com'), { code: 'invalid_credentials', status: 400 });
    expect(redact(err)).toEqual({
      name: 'Error', message: 'failed for m***@example.com', code: 'invalid_credentials', status: 400,
    });
  });

  test('includes the stack only at debug level', () => {
    setLogLevel('debug');
    expect(redact(new Error('x'))).toHaveProperty('stack');
    setLogLevel('info');
    expect(redact(new Error('x'))).not.toHaveProperty('stack');
  });

  test('follows an error cause chain', () => {
    setLogLevel('info');
    const err = new Error('outer', { cause: Object.assign(new Error('inner'), { code: 'x' }) });
    expect(redact(err)).toMatchObject({ message: 'outer', cause: { message: 'inner', code: 'x' } });
  });

  test('survives circular references', () => {
    const a: Record<string, unknown> = { name: 'a' };
    a.self = a;
    expect(redact(a)).toEqual({ name: 'a', self: '[circular]' });
  });

  test('caps depth, string length, array length and key count', () => {
    expect(JSON.stringify(redact({ a: { b: { c: { d: { e: { f: 1 } } } } } }))).toContain('[depth limit]');
    expect((redact('x'.repeat(2000)) as string).endsWith('…[truncated]')).toBe(true);
    expect(redact(Array.from({ length: 50 }, (_, i) => i))).toHaveLength(21);
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`k${i}`, i]));
    expect(Object.keys(redact(many) as object)).toHaveLength(41);
  });

  test('handles odd values without throwing', () => {
    expect(redact(undefined)).toBeUndefined();
    expect(redact(null)).toBeNull();
    expect(redact(10n)).toBe('10');
    expect(redact(() => 1)).toBe('[function]');
    expect(redact(new Date('2026-11-21T00:00:00Z'))).toBe('2026-11-21T00:00:00.000Z');
    expect(redact(new Date('nope'))).toBe('Invalid Date');
    const hostile = new Proxy({}, { ownKeys: () => { throw new Error('no'); } });
    expect(redact(hostile)).toBe('[unserializable]');
  });

  test('applies to everything that reaches a transport, including the message', () => {
    createLogger('t').error('failed for maya@example.com', { password: 'hunter2', error: new Error('x') });
    const e = entries[0] as LogEntry;
    expect(e.message).toBe('failed for m***@example.com');
    expect(e.context?.password).toBe(REDACTED);
  });
});

describe('transports', () => {
  test('a throwing transport does not break the others or the caller', () => {
    const seen: string[] = [];
    setTransports([
      () => { throw new Error('transport down'); },
      (e) => seen.push(e.message),
    ]);
    expect(() => createLogger('t').info('hello')).not.toThrow();
    expect(seen).toEqual(['hello']);
  });

  test('addTransport returns a remover', () => {
    const seen: string[] = [];
    const remove = addTransport((e) => seen.push(e.message));
    createLogger('t').info('one');
    remove();
    createLogger('t').info('two');
    expect(seen).toEqual(['one']);
  });

  test('the default transport writes to the matching console method', () => {
    resetLogging();
    setLogLevel('debug');
    const spies = {
      debug: jest.spyOn(console, 'debug').mockImplementation(() => undefined),
      info: jest.spyOn(console, 'info').mockImplementation(() => undefined),
      warn: jest.spyOn(console, 'warn').mockImplementation(() => undefined),
      error: jest.spyOn(console, 'error').mockImplementation(() => undefined),
    };
    const log = createLogger('ns');
    log.debug('d');
    log.info('i', { a: 1 });
    log.warn('w');
    log.error('e');
    expect(spies.debug).toHaveBeenCalledWith('[ns] d');
    expect(spies.info).toHaveBeenCalledWith('[ns] i', { a: 1 });
    expect(spies.warn).toHaveBeenCalledWith('[ns] w');
    expect(spies.error).toHaveBeenCalledWith('[ns] e');
  });
});

describe('shortId', () => {
  test('keeps the first 8 characters', () => {
    expect(shortId('123e4567-e89b-12d3-a456-426614174000')).toBe('123e4567');
    expect(shortId(undefined)).toBeUndefined();
    expect(shortId(null)).toBeUndefined();
    expect(shortId('')).toBeUndefined();
  });
});
