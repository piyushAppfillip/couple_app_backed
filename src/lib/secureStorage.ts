import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { createMMKV } from 'react-native-mmkv';
import type { SupportedStorage } from '@supabase/supabase-js';
import { createLogger } from './logger';

const log = createLogger('storage');

/**
 * Where the login session (access token + refresh token) is kept on the device.
 *
 * The session is too large for the keychain directly (iOS Keychain / Android Keystore values are
 * size-limited), so it goes in an encrypted MMKV file, and only the encryption key lives in
 * SecureStore (Keychain on iOS, Keystore-backed on Android). Tokens are never written in clear text.
 *
 * Logging records events only (key created, read failed, fallback). Stored values and key names'
 * contents are never logged: the values are tokens.
 */
const KEY_NAME = 'twofold.auth.storage-key';
// MMKV accepts keys of up to 16 bytes: 16 characters drawn from a 64-symbol alphabet = 96 bits.
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function getOrCreateEncryptionKey(): string {
  const existing = SecureStore.getItem(KEY_NAME);
  if (existing) {
    log.debug('encryption key found');
    return existing;
  }
  const bytes = Crypto.getRandomBytes(16);
  let key = '';
  for (const b of bytes) key += ALPHABET[b & 63];
  SecureStore.setItem(KEY_NAME, key);
  log.info('encryption key created');
  return key;
}

/** Last resort if the device keystore is unusable: the session lives in memory only. */
function createMemoryStorage(): SupportedStorage {
  const memory = new Map<string, string>();
  return {
    getItem: (key) => memory.get(key) ?? null,
    setItem: (key, value) => {
      memory.set(key, value);
    },
    removeItem: (key) => {
      memory.delete(key);
    },
  };
}

export function createAuthStorage(): SupportedStorage {
  let store: ReturnType<typeof createMMKV>;
  try {
    store = createMMKV({ id: 'twofold-auth', encryptionKey: getOrCreateEncryptionKey() });
  } catch (error) {
    // Better to keep the app usable (the person signs in again next launch) than to crash at start-up.
    log.error('secure storage unavailable: falling back to in-memory session (will not persist)', { error });
    return createMemoryStorage();
  }

  return {
    getItem: (key) => {
      try {
        return store.getString(key) ?? null;
      } catch (error) {
        // Unreadable data behaves like "no session": the person signs in again.
        log.error('could not read from secure storage', { error });
        return null;
      }
    },
    setItem: (key, value) => {
      try {
        store.set(key, value);
      } catch (error) {
        log.error('could not write to secure storage', { error });
        throw error;
      }
    },
    removeItem: (key) => {
      try {
        store.remove(key);
      } catch (error) {
        log.error('could not remove from secure storage', { error });
        throw error;
      }
    },
  };
}

export const authStorage: SupportedStorage = createAuthStorage();
