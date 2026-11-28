import { resetLogging, setLogLevel, setTransports, type LogEntry } from '../../../lib/logger';
import { toAuthError } from '../errors';

let logs: LogEntry[];
beforeEach(() => {
  resetLogging();
  logs = [];
  setTransports([(e) => logs.push(e)]);
  setLogLevel('debug');
});
afterAll(() => resetLogging());

describe('unmapped Supabase codes are logged', () => {
  test('a code Supabase added that we do not know yet produces one warning', () => {
    expect(toAuthError({ code: 'brand_new_code', status: 400, name: 'AuthApiError' }).code).toBe('unknown');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      level: 'warn',
      namespace: 'auth.errors',
      context: { supabaseCode: 'brand_new_code', status: 400, name: 'AuthApiError' },
    });
  });

  test('known codes and plain network failures stay quiet', () => {
    toAuthError({ code: 'invalid_credentials', status: 400 });
    toAuthError({ name: 'AuthRetryableFetchError', status: 0 });
    toAuthError(new TypeError('Network request failed'));
    expect(logs).toHaveLength(0);
  });
});
