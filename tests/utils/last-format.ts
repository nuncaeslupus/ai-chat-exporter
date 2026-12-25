import { vi } from 'vitest';
import { STORAGE_KEYS } from '../../src/shared/constants';

/** Make `chrome.storage.local` start with this last-used format and remember later writes. */
export function mockStoredFormat(format?: string): Record<string, unknown> {
  const store: Record<string, unknown> = {
    ...(format !== undefined && { [STORAGE_KEYS.LAST_EXPORT_FORMAT]: format }),
  };
  Object.assign(chrome.storage.local, {
    get: vi.fn((key: string) => Promise.resolve(key in store ? { [key]: store[key] } : {})),
    set: vi.fn((items: Record<string, unknown>) => {
      Object.assign(store, items);
      return Promise.resolve();
    }),
  });
  return store;
}
