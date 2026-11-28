import type { FieldErrors } from './errors';

/** Each validator returns an i18n key for the problem, or null when the value is fine. */
export const MIN_PASSWORD_LENGTH = 8; // "At least 8 characters" on the sign-up screen
// Supabase hashes passwords with bcrypt, which ignores everything past 72 bytes.
export const MAX_PASSWORD_LENGTH = 72;
export const MAX_NAME_LENGTH = 60;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateName(name: string): string | null {
  const n = name.trim();
  if (n.length === 0) return 'auth.validation.name_required';
  if (n.length > MAX_NAME_LENGTH) return 'auth.validation.name_too_long';
  return null;
}

export function validateEmail(email: string): string | null {
  const e = email.trim();
  if (e.length === 0) return 'auth.validation.email_required';
  if (e.length > 254 || !EMAIL.test(e)) return 'auth.validation.email_invalid';
  return null;
}

export function validatePassword(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return 'auth.validation.password_too_short';
  if (password.length > MAX_PASSWORD_LENGTH) return 'auth.validation.password_too_long';
  return null;
}

export function validateSignUp(input: { name: string; email: string; password: string }): FieldErrors {
  const errors: FieldErrors = {};
  const name = validateName(input.name);
  const email = validateEmail(input.email);
  const password = validatePassword(input.password);
  if (name) errors.name = name;
  if (email) errors.email = email;
  if (password) errors.password = password;
  return errors;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
