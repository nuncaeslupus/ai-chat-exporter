/**
 * StorageService tests
 *
 * lo-f096: the popup's metadata/timestamp export toggles persist through
 * StorageService.{get,set}UserPreferences — this proves the round trip
 * survives (simulating a browser restart, where only chrome.storage.local
 * carries state across sessions).
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { StorageService } from '../../../src/shared/storage';
import { DEFAULT_PREFERENCES } from '../../../src/shared/constants';

describe('StorageService export options round-trip', () => {
  beforeEach(() => {
    // vitest.setup.ts mocks chrome.storage.local.get/set as stateless stubs
    // (get always resolves {}). Swap in a real in-memory store so a
    // set() followed by get() actually round-trips, the way
    // chrome.storage.local does across a real browser restart.
    const store: Record<string, unknown> = {};
    Object.assign(chrome.storage.local, {
      get: (key: string) => Promise.resolve({ [key]: store[key] }),
      set: (items: Record<string, unknown>) => {
        Object.assign(store, items);
        return Promise.resolve();
      },
    });
  });

  it('round-trips export options', async () => {
    await StorageService.setUserPreferences({ showMetaInfo: false });
    expect((await StorageService.getUserPreferences()).showMetaInfo).toBe(false);

    await StorageService.setUserPreferences({ showMetaInfo: true });
    expect((await StorageService.getUserPreferences()).showMetaInfo).toBe(true);
  });

  it('fills keys missing from an older stored object with their defaults', async () => {
    await chrome.storage.local.set({ user_preferences: { fontScale: 'large' } });
    const prefs = await StorageService.getUserPreferences();

    expect(prefs.fontScale).toBe('large');
    expect(prefs.filenameTemplate).toBe(DEFAULT_PREFERENCES.filenameTemplate);
  });

  it('defaults showMetaInfo to true when nothing has been saved yet', async () => {
    const prefs = await StorageService.getUserPreferences();
    expect(prefs.showMetaInfo).toBe(true);
  });

  it('round-trips the text-size step', async () => {
    await StorageService.setUserPreferences({ fontScale: 'compact' });

    expect((await StorageService.getUserPreferences()).fontScale).toBe('compact');
  });

  it('defaults the text-size step to normal when nothing has been saved yet', async () => {
    expect((await StorageService.getUserPreferences()).fontScale).toBe('normal');
  });

  it('moves a stored copy of the old title_date default to the one with the time', async () => {
    await chrome.storage.local.set({ user_preferences: { filenameTemplate: '{title}_{date}' } });
    expect((await StorageService.getUserPreferences()).filenameTemplate).toBe(
      '{title}_{date}_{time}'
    );

    await chrome.storage.local.set({
      user_preferences: {
        filenameTemplate: '{title}_{date}',
        filenamePieces: [{ type: 'title' }, { type: 'date' }],
      },
    });
    expect((await StorageService.getUserPreferences()).filenamePieces).toEqual([
      { type: 'title' },
      { type: 'date' },
      { type: 'time' },
    ]);
  });

  it('keeps a file name the user changed', async () => {
    const pieces = [{ type: 'date' }, { type: 'title' }];
    await chrome.storage.local.set({
      user_preferences: { filenameTemplate: '{title}_{date}', filenamePieces: pieces },
    });
    expect((await StorageService.getUserPreferences()).filenamePieces).toEqual(pieces);
  });
});

describe('R-0: migrating to showMetaInfo', () => {
  /** Seed storage with a preferences object written by an older build. */
  function seed(stored: Record<string, unknown>): void {
    Object.assign(chrome.storage.local, {
      get: (key: string) => Promise.resolve({ [key]: stored }),
      set: () => Promise.resolve(),
    });
  }

  it('carries a stored includeMetadata forward as showMetaInfo', async () => {
    seed({ includeMetadata: false, includeTimestamps: true, fontScale: 'large' });
    const prefs = await StorageService.getUserPreferences();

    // The header block was the visible half, so it decides.
    expect(prefs.showMetaInfo).toBe(false);
    // Unrelated preferences survive the migration untouched.
    expect(prefs.fontScale).toBe('large');
  });

  it('ignores a stored includeTimestamps, which never rendered anything', async () => {
    // Honouring it would turn a preference the user never saw the effect of into
    // one that now shows a header they had switched off.
    seed({ includeMetadata: false, includeTimestamps: true });
    expect((await StorageService.getUserPreferences()).showMetaInfo).toBe(false);
  });

  it('prefers an already-migrated showMetaInfo over the legacy fields', async () => {
    seed({ showMetaInfo: false, includeMetadata: true });
    expect((await StorageService.getUserPreferences()).showMetaInfo).toBe(false);
  });

  it('falls back to the default when neither is stored', async () => {
    seed({ fontScale: 'compact' });
    expect((await StorageService.getUserPreferences()).showMetaInfo).toBe(
      DEFAULT_PREFERENCES.showMetaInfo
    );
  });
});

describe('P-4: the gear view theme preference', () => {
  beforeEach(() => {
    // A real in-memory store per test -- the previous describe block leaves
    // chrome.storage.local.set as a no-op (its last seed() stub), which would
    // make every write here silently vanish.
    const store: Record<string, unknown> = {};
    Object.assign(chrome.storage.local, {
      get: (key: string) => Promise.resolve({ [key]: store[key] }),
      set: (items: Record<string, unknown>) => {
        Object.assign(store, items);
        return Promise.resolve();
      },
    });
  });

  it('round-trips light/dark/auto', async () => {
    await StorageService.setThemePreference('dark');
    expect(await StorageService.getThemePreference()).toBe('dark');

    await StorageService.setThemePreference('light');
    expect(await StorageService.getThemePreference()).toBe('light');
  });

  it('defaults to auto when nothing has been saved yet', async () => {
    expect(await StorageService.getThemePreference()).toBe('auto');
  });

  it('is stored under its own key, separate from user_preferences', async () => {
    await StorageService.setThemePreference('dark');

    expect((await chrome.storage.local.get('theme_preference')).theme_preference).toBe('dark');
    expect((await chrome.storage.local.get('user_preferences')).user_preferences).toBeUndefined();
  });
});

describe('preferences live in storage.local (the privacy policy says they stay on the device)', () => {
  function memoryArea(initial: Record<string, unknown> = {}) {
    const store: Record<string, unknown> = { ...initial };
    return {
      store,
      get: (key: string) => Promise.resolve(key in store ? { [key]: store[key] } : {}),
      set: (items: Record<string, unknown>) => {
        Object.assign(store, items);
        return Promise.resolve();
      },
      remove: (key: string) => {
        delete store[key];
        return Promise.resolve();
      },
    };
  }

  it('moves preferences an earlier build synced into local, and clears the synced copy', async () => {
    const local = memoryArea();
    const sync = memoryArea({
      user_preferences: { fontScale: 'large', showMetaInfo: false },
      theme_preference: 'dark',
      language_preference: 'es',
    });
    Object.assign(chrome.storage.local, local);
    Object.assign(chrome.storage.sync, sync);

    expect((await StorageService.getUserPreferences()).fontScale).toBe('large');
    expect(await StorageService.getThemePreference()).toBe('dark');
    expect(await StorageService.getLanguagePreference()).toBe('es');

    expect(local.store.user_preferences).toMatchObject({ fontScale: 'large' });
    expect(sync.store).toEqual({});
  });

  it('retries the cleanup of the synced copy when removing it failed once', async () => {
    const local = memoryArea();
    const sync = memoryArea({ theme_preference: 'dark' });
    const realRemove = sync.remove;
    let failures = 1;
    sync.remove = (key: string) =>
      failures-- > 0 ? Promise.reject(new Error('offline')) : realRemove(key);
    Object.assign(chrome.storage.local, local);
    Object.assign(chrome.storage.sync, sync);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(await StorageService.getThemePreference()).toBe('dark');
    expect(sync.store.theme_preference).toBe('dark');

    expect(await StorageService.getThemePreference()).toBe('dark');
    expect(sync.store).toEqual({});
  });

  it('never writes a preference to storage.sync', async () => {
    const local = memoryArea();
    const sync = memoryArea();
    Object.assign(chrome.storage.local, local);
    Object.assign(chrome.storage.sync, sync);

    await StorageService.setUserPreferences({ fontScale: 'compact' });
    await StorageService.setThemePreference('light');
    await StorageService.setLanguagePreference('fr');

    expect(Object.keys(sync.store)).toEqual([]);
    expect(Object.keys(local.store).sort()).toEqual([
      'language_preference',
      'theme_preference',
      'user_preferences',
    ]);
  });

  it('still reads the local value when the sync area is unavailable', async () => {
    const local = memoryArea({ theme_preference: 'dark' });
    Object.assign(chrome.storage.local, local);
    Object.assign(chrome.storage.sync, {
      get: () => Promise.reject(new Error('sync disabled')),
    });

    expect(await StorageService.getThemePreference()).toBe('dark');
  });
});

describe('chats exported from the several-chats page', () => {
  it('counts a chat exported again as new, so it is not the first one dropped', async () => {
    const old = Array.from({ length: 10_000 }, (_, i) => `chatgpt:${i}`);
    const local = { exported_chats: old };
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(() => Promise.resolve({ ...local })),
          set: vi.fn((values: typeof local) => Promise.resolve(Object.assign(local, values))),
        },
      },
    });
    await StorageService.addExportedChats(['chatgpt:0', 'chatgpt:new']);
    expect(local.exported_chats).toHaveLength(10_000);
    expect(local.exported_chats.slice(-2)).toEqual(['chatgpt:0', 'chatgpt:new']);
    expect(local.exported_chats).not.toContain('chatgpt:1');
    vi.unstubAllGlobals();
  });
});
