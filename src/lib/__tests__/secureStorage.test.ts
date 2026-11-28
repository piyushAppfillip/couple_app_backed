import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import { createMMKV } from 'react-native-mmkv';
import { resetLogging, setLogLevel, setTransports, type LogEntry } from '../logger';
import { createAuthStorage } from '../secureStorage';

// The native modules are replaced with in-memory fakes; the real encryption is MMKV's job.
const mockFiles = new Map<string, Map<string, string>>();
jest.mock('react-native-mmkv', () => ({
  createMMKV: jest.fn((config: { id: string }) => {
    const data = mockFiles.get(config.id) ?? new Map<string, string>();
    mockFiles.set(config.id, data);
    return {
      getString: (k: string) => data.get(k),
      set: (k: string, v: string) => void data.set(k, v),
      remove: (k: string) => data.delete(k),
    };
  }),
}));
const mockKeychain = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItem: jest.fn((k: string) => mockKeychain.get(k) ?? null),
  setItem: jest.fn((k: string, v: string) => void mockKeychain.set(k, v)),
}));
jest.mock('expo-crypto', () => ({
  getRandomBytes: jest.fn(() => Uint8Array.from({ length: 16 }, (_, i) => i * 17 + 3)),
}));

let logs: LogEntry[];
beforeEach(() => {
  mockFiles.clear();
  mockKeychain.clear();
  jest.clearAllMocks();
  resetLogging();
  logs = [];
  setTransports([(e) => logs.push(e)]);
  setLogLevel('debug');
});
afterAll(() => resetLogging());

const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1MSJ9.signature-part-1234';

describe('createAuthStorage', () => {
  test('creates a 16-character encryption key once and keeps it in SecureStore', () => {
    createAuthStorage();
    const key = mockKeychain.get('twofold.auth.storage-key') as string;
    expect(key).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(createMMKV).toHaveBeenCalledWith({ id: 'twofold-auth', encryptionKey: key });
    expect(logs.map((l) => l.message)).toContain('encryption key created');
  });

  test('reuses the existing key on the next launch instead of making a new one', () => {
    createAuthStorage();
    const first = mockKeychain.get('twofold.auth.storage-key');
    (SecureStore.setItem as jest.Mock).mockClear();
    createAuthStorage();
    expect(SecureStore.setItem).not.toHaveBeenCalled();
    expect(Crypto.getRandomBytes).toHaveBeenCalledTimes(1);
    expect(mockKeychain.get('twofold.auth.storage-key')).toBe(first);
    expect(logs.map((l) => l.message)).toContain('encryption key found');
  });

  test('stores, reads, overwrites and removes values', () => {
    const storage = createAuthStorage();
    expect(storage.getItem('k')).toBeNull();
    void storage.setItem('k', 'v1');
    expect(storage.getItem('k')).toBe('v1');
    void storage.setItem('k', 'v2');
    expect(storage.getItem('k')).toBe('v2');
    void storage.removeItem('k');
    expect(storage.getItem('k')).toBeNull();
  });

  test('never writes stored values or the key into the logs', () => {
    const storage = createAuthStorage();
    void storage.setItem('sb-session', TOKEN);
    void storage.getItem('sb-session');
    const everything = JSON.stringify(logs);
    expect(everything).not.toContain(TOKEN);
    expect(everything).not.toContain(mockKeychain.get('twofold.auth.storage-key'));
  });

  test('an unreadable value behaves like "signed out" and is logged as an error', () => {
    const storage = createAuthStorage();
    const mmkv = (createMMKV as jest.Mock).mock.results[0]?.value as { getString: () => string };
    mmkv.getString = () => {
      throw new Error('decrypt failed');
    };
    expect(storage.getItem('sb-session')).toBeNull();
    expect(logs.at(-1)).toMatchObject({ level: 'error', message: 'could not read from secure storage' });
  });

  test('a failed write is logged and still reported to the caller', () => {
    const storage = createAuthStorage();
    const mmkv = (createMMKV as jest.Mock).mock.results[0]?.value as { set: () => void; remove: () => void };
    mmkv.set = () => {
      throw new Error('disk full');
    };
    mmkv.remove = () => {
      throw new Error('disk full');
    };
    expect(() => storage.setItem('k', 'v')).toThrow('disk full');
    expect(() => storage.removeItem('k')).toThrow('disk full');
    expect(logs.filter((l) => l.level === 'error').map((l) => l.message)).toEqual([
      'could not write to secure storage',
      'could not remove from secure storage',
    ]);
  });

  test('a failed write does not put the value being written into the logs', () => {
    const storage = createAuthStorage();
    const mmkv = (createMMKV as jest.Mock).mock.results[0]?.value as { set: () => void };
    mmkv.set = () => {
      throw new Error('disk full');
    };
    expect(() => storage.setItem('sb-session', 'REFRESH-TOKEN-SECRET')).toThrow();
    expect(JSON.stringify(logs)).not.toContain('REFRESH-TOKEN-SECRET');
  });

  test('if the keystore is unusable the app still starts, with a session kept in memory only', () => {
    (SecureStore.getItem as jest.Mock).mockImplementationOnce(() => {
      throw new Error('keystore locked');
    });
    const storage = createAuthStorage();
    void storage.setItem('k', 'v');
    expect(storage.getItem('k')).toBe('v');
    void storage.removeItem('k');
    expect(storage.getItem('k')).toBeNull();
    expect(createMMKV).not.toHaveBeenCalled();
    expect(logs.find((l) => l.level === 'error')?.message).toMatch(/falling back to in-memory/);
  });
});
