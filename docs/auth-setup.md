# Authentication: how it works and what to configure

Authentication is **Supabase Auth**. Our code in `src/features/auth/` is a typed layer over it.

## Tokens

| Token | What it is | Lifetime | Where it lives |
|---|---|---|---|
| **Access token** | A signed JWT. Sent with every request; the database reads the user id from it (`auth.uid()`), which is what the access rules key on. | 1 hour (configurable) | Memory + encrypted storage |
| **Refresh token** | Opaque, **single-use**. Swapped for a new access token *and* a new refresh token. | Until used or revoked | Encrypted storage only |

- The client refreshes automatically shortly before the access token expires, and only while the app is in the foreground (`src/lib/supabase.ts`).
- Storage: an encrypted MMKV file; the encryption key sits in SecureStore (iOS Keychain / Android Keystore). Tokens are never stored in clear text (`src/lib/secureStorage.ts`).
- If a refresh token is used twice or revoked, Supabase rejects it and the person must log in again (`session_expired` -> route guard sends them to sign-up/log-in).

## Flows implemented (`authApi`)

| Call | Supabase endpoint behind it |
|---|---|
| `signUp` | `POST /auth/v1/signup` (name + 18+ confirmation go in user metadata; a database trigger creates `profiles`) |
| `signIn` | `POST /auth/v1/token?grant_type=password` |
| `signInWithProvider` (Apple, Google) | `POST /auth/v1/token?grant_type=id_token` |
| `refreshSession` | `POST /auth/v1/token?grant_type=refresh_token` |
| `signOut('local' \| 'global' \| 'others')` | `POST /auth/v1/logout` |
| `requestPasswordReset` / `updatePassword` | `POST /auth/v1/recover`, `PUT /auth/v1/user` |
| `resendConfirmation` | `POST /auth/v1/resend` |
| `handleAuthLink` | Opens email links (PKCE `?code=` or `#access_token=` styles) |
| `deleteAccount` | Edge Function `delete-account` |

Route guard: `useAuthState()` + `routeFor()` -> no session: sign-up; session without `couple_id`: pairing; otherwise tabs.

## Configure in the Supabase dashboard (once the project exists)

Authentication -> **Sign In / Providers**
- Email: enabled. **Minimum password length: 8** (matches the sign-up screen).
- Apple and Google: enable and add their client IDs (needs the Apple Developer and Google Cloud accounts).
- Decide on "Confirm email". On (recommended): `signUp` returns no session until the link is opened.

Authentication -> **URL Configuration**
- Redirect URLs: add the app's deep link, e.g. `twofold://auth/callback` (final scheme depends on the app name decision).

Authentication -> **Sessions / JWT**
- JWT expiry: 3600 s (default).
- Refresh token rotation: **on**, with a short reuse interval (default 10 s).
- Optional: time-box or inactivity-timeout sessions (Pro plan feature).

Authentication -> **Rate limits / Attack protection**
- Keep the defaults; consider CAPTCHA on sign-up before launch.

Authentication -> **Emails**
- The built-in sender is heavily rate-limited. Connect an SMTP provider before launch, and translate the templates.

## Security notes

- The anon key in the app is public by design. **The service role key must never be in the app.** It exists only inside Edge Functions.
- `signIn` returns the same `invalid_credentials` for a wrong password and an unknown email, and password reset always succeeds for a well-formed address, so nobody can probe which emails have accounts.
- Edge Functions verify the caller from their token (`auth.getUser()`), never from an id in the request body.
