import {
  normalizeEmail,
  validateEmail,
  validateName,
  validatePassword,
  validateSignUp,
} from '../validation';

describe('validation', () => {
  test('password: at least 8 characters, at most 72', () => {
    expect(validatePassword('1234567')).toBe('auth.validation.password_too_short');
    expect(validatePassword('12345678')).toBeNull();
    expect(validatePassword('a'.repeat(72))).toBeNull();
    expect(validatePassword('a'.repeat(73))).toBe('auth.validation.password_too_long');
  });

  test('email', () => {
    expect(validateEmail('')).toBe('auth.validation.email_required');
    expect(validateEmail('  ')).toBe('auth.validation.email_required');
    expect(validateEmail('maya@')).toBe('auth.validation.email_invalid');
    expect(validateEmail('maya example.com')).toBe('auth.validation.email_invalid');
    expect(validateEmail(' maya@example.com ')).toBeNull();
  });

  test('name accepts any script and rejects empty or very long', () => {
    expect(validateName('')).toBe('auth.validation.name_required');
    expect(validateName('   ')).toBe('auth.validation.name_required');
    expect(validateName('माया')).toBeNull();
    expect(validateName('日本語の名前')).toBeNull();
    expect(validateName('x'.repeat(61))).toBe('auth.validation.name_too_long');
  });

  test('validateSignUp reports every bad field at once', () => {
    expect(validateSignUp({ name: '', email: 'nope', password: 'short' })).toEqual({
      name: 'auth.validation.name_required',
      email: 'auth.validation.email_invalid',
      password: 'auth.validation.password_too_short',
    });
    expect(validateSignUp({ name: 'Maya', email: 'maya@example.com', password: 'longenough' })).toEqual({});
  });

  test('normalizeEmail trims and lower-cases', () => {
    expect(normalizeEmail('  Maya@Example.COM ')).toBe('maya@example.com');
  });
});
