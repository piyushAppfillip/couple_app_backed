# Logging

One logger for the whole app: `src/lib/logger.ts`.

```ts
import { createLogger, shortId } from '@/lib/logger';
const log = createLogger('dates.api');          // namespace = module
log.info('createEvent: ok', { userId: shortId(id), durationMs: 41 });
log.warn('createEvent: failed', { code: 'validation_failed' });
log.error('createEvent: failed', { error });    // pass the Error itself; it is flattened safely
```

## Levels

| Level | Use for | Default |
|---|---|---|
| `debug` | Start of a call, state transitions, routine token refreshes | on in development |
| `info` | A call succeeded, sign-in/out, something created | development only |
| `warn` | Expected failures: wrong password, offline, expired link, validation | on in production |
| `error` | Faults: unexpected exceptions, storage failures | on in production |

Tests are silent unless a test turns logging on.

## What must never be logged

Passwords, tokens, email addresses, names, or anything a person wrote (answers, notes, letters,
messages, journal text). Log **events and ids**: `shortId(userId)` (first 8 characters), codes, counts,
durations. Never log a whole URL (deep links carry tokens), a whole session, or a request body.

The logger redacts as a safety net, not as permission: keys such as `password`, `token`, `secret`,
`authorization`, `*_key`, `session`, `text`, `body`, `note`, `answer`; emails are masked (`m***@example.com`);
JWTs are removed; errors are flattened; depth, size and string length are capped. A key it does not know
(for example `value`) is **not** redacted, so do not put secrets under unusual names.

Logging can never break the app: failures while building context or inside a transport are swallowed.

## Sending logs somewhere (Sentry, PostHog)

```ts
import { addTransport } from '@/lib/logger';
addTransport((entry) => {
  if (entry.level === 'error') Sentry.captureMessage(entry.message, { extra: entry.context });
  else Sentry.addBreadcrumb({ category: entry.namespace, level: entry.level, message: entry.message, data: entry.context });
});
```

Entries reaching a transport are already redacted.

## Edge Functions

Deno functions write one JSON line per event (`console.log(JSON.stringify({...}))`) with a `requestId`,
visible in the Supabase dashboard under Edge Functions > Logs. Same rules: ids and error codes only.
