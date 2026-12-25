/**
 * Chrome storage wrapper for extension data persistence
 */

import { STORAGE_KEYS, DEFAULT_PREFERENCES, DEFAULT_THEME, DEFAULT_LANGUAGE } from './constants';
import type { UserPreferences } from './messages';
import { isExportFormat, type ExportFormat } from '../core/types/exporter';
import {
  DEFAULT_FILENAME_PIECES,
  isLanguagePreference,
  type LanguagePreference,
  type ThemePreference,
} from '../core/types/config';

/**
 * Preferences written before `includeMetadata` and `includeTimestamps` merged.
 *
 * Read-only shape: nothing writes these any more, but stored preferences
 * outlive an update, so they keep arriving.
 */
interface LegacyMetaPreferences {
  includeMetadata?: boolean;
  includeTimestamps?: boolean;
}

/**
 * Resolve the merged flag from whatever shape storage returns.
 *
 * The header block was the user-visible half, so `includeMetadata` decides. A
 * stored `includeTimestamps` is discarded rather than OR-ed in: it controlled
 * nothing that ever rendered — no parser wrote `Message.timestamp` when it was
 * set — so honouring it would turn a preference the user never saw the effect of
 * into one that now shows a header they had switched off.
 */
function migrateShowMetaInfo(stored: Partial<UserPreferences> & LegacyMetaPreferences): boolean {
  if (typeof stored.showMetaInfo === 'boolean') return stored.showMetaInfo;
  if (typeof stored.includeMetadata === 'boolean') return stored.includeMetadata;
  return DEFAULT_PREFERENCES.showMetaInfo;
}

/**
 * The old default name, title and date, collides when a chat is exported twice
 * on one day. Saving any option stored that default, so a stored copy of it is
 * moved to the new default (with the time); a name the user changed is kept.
 */
function migrateFilename(stored: Partial<UserPreferences>): Partial<UserPreferences> {
  const OLD_TEMPLATE = '{title}_{date}';
  const pieces = stored.filenamePieces?.map((piece) => piece.type).join(',');
  if (pieces === 'title,date') return { filenamePieces: DEFAULT_FILENAME_PIECES };
  if (pieces === undefined && stored.filenameTemplate === OLD_TEMPLATE) {
    return { filenameTemplate: DEFAULT_PREFERENCES.filenameTemplate };
  }
  return {};
}

/**
 * Read a preference from `storage.local`, moving it over once if an earlier
 * build left it in `storage.sync`.
 *
 * Preferences used to live in `storage.sync`, which uploads them to the user's
 * browser account; the privacy policy says they stay on the device, so they are
 * local now. The synced copy is removed after it is copied across, so nothing
 * stays behind in the account. A failure on the sync side never blocks a read.
 */
async function readPreference(key: string): Promise<unknown> {
  const local: Record<string, unknown> = await chrome.storage.local.get(key);
  if (local[key] !== undefined) return local[key];

  let value: unknown;
  try {
    const synced: Record<string, unknown> = await chrome.storage.sync.get(key);
    value = synced[key];
    if (value === undefined) return undefined;
    await chrome.storage.local.set({ [key]: value });
    try {
      await chrome.storage.sync.remove(key);
    } catch (error) {
      // Leave no half-migration: with the local copy present the next read
      // would never come back to clear the account copy. Undo it so that read
      // migrates (and cleans up) again.
      await chrome.storage.local.remove(key).catch(() => undefined);
      throw error;
    }
  } catch (error) {
    console.error('Failed to migrate preference from sync storage:', error);
  }
  return value;
}

/**
 * Storage service for managing extension data
 */
export class StorageService {
  /**
   * Get user preferences from storage
   */
  static async getUserPreferences(): Promise<UserPreferences> {
    try {
      const stored = (await readPreference(STORAGE_KEYS.USER_PREFERENCES)) as
        (Partial<UserPreferences> & LegacyMetaPreferences) | undefined;
      if (!stored) return DEFAULT_PREFERENCES;
      // Defaults underneath, so a key added after the user's first save is
      // never undefined at runtime despite the type.
      return {
        ...DEFAULT_PREFERENCES,
        ...stored,
        ...migrateFilename(stored),
        showMetaInfo: migrateShowMetaInfo(stored),
      };
    } catch (error) {
      console.error('Failed to get user preferences:', error);
      return DEFAULT_PREFERENCES;
    }
  }

  /**
   * Save user preferences to storage
   */
  static async setUserPreferences(preferences: Partial<UserPreferences>): Promise<void> {
    try {
      const current = await this.getUserPreferences();
      const updated = { ...current, ...preferences };
      await chrome.storage.local.set({
        [STORAGE_KEYS.USER_PREFERENCES]: updated,
      });
    } catch (error) {
      console.error('Failed to save user preferences:', error);
      throw error;
    }
  }

  /**
   * Get the popup's theme preference (light/dark/auto).
   *
   * Stored under its own key rather than folded into `UserPreferences`: it is
   * popup-only app configuration (the gear), not an export option, so it must
   * never affect the Options row's changed-from-default dot -- that dot is
   * derived from `DEFAULT_PREFERENCES` alone (see popup.ts's `updateOptionsDot`).
   */
  static async getThemePreference(): Promise<ThemePreference> {
    try {
      return (
        ((await readPreference(STORAGE_KEYS.THEME_PREFERENCE)) as ThemePreference | undefined) ??
        DEFAULT_THEME
      );
    } catch (error) {
      console.error('Failed to get theme preference:', error);
      return DEFAULT_THEME;
    }
  }

  /**
   * Save the popup's theme preference.
   */
  static async setThemePreference(theme: ThemePreference): Promise<void> {
    try {
      await chrome.storage.local.set({
        [STORAGE_KEYS.THEME_PREFERENCE]: theme,
      });
    } catch (error) {
      console.error('Failed to save theme preference:', error);
      throw error;
    }
  }

  /**
   * Get the language everything the extension writes comes out in.
   *
   * Read by the popup (its own screens) and by the content script (which is
   * where the exporters run, so it decides the language of the exported file).
   * Stored beside the theme rather than in `UserPreferences`, and for the same
   * reason -- see `getThemePreference`.
   *
   * A stored value naming a locale this build no longer ships falls back to
   * `auto`: preferences outlive an update, so a bundle
   * that has been dropped must not leave the extension asking for a file that
   * isn't there.
   */
  static async getLanguagePreference(): Promise<LanguagePreference> {
    try {
      const stored = await readPreference(STORAGE_KEYS.LANGUAGE_PREFERENCE);
      return typeof stored === 'string' && isLanguagePreference(stored) ? stored : DEFAULT_LANGUAGE;
    } catch (error) {
      console.error('Failed to get language preference:', error);
      return DEFAULT_LANGUAGE;
    }
  }

  /**
   * Save the language preference.
   */
  static async setLanguagePreference(language: LanguagePreference): Promise<void> {
    try {
      await chrome.storage.local.set({
        [STORAGE_KEYS.LANGUAGE_PREFERENCE]: language,
      });
    } catch (error) {
      console.error('Failed to save language preference:', error);
      throw error;
    }
  }

  /**
   * The format last picked in the popup or used for an export, if any
   */
  static async getLastExportFormat(): Promise<ExportFormat | null> {
    try {
      const result: Record<string, unknown> = await chrome.storage.local.get(
        STORAGE_KEYS.LAST_EXPORT_FORMAT
      );
      const format = result[STORAGE_KEYS.LAST_EXPORT_FORMAT];
      return isExportFormat(format) ? format : null;
    } catch (error) {
      console.error('Failed to get last export format:', error);
      return null;
    }
  }

  /**
   * Save last used export format
   */
  static async setLastExportFormat(format: ExportFormat): Promise<void> {
    try {
      await chrome.storage.local.set({
        [STORAGE_KEYS.LAST_EXPORT_FORMAT]: format,
      });
    } catch (error) {
      console.error('Failed to save last export format:', error);
    }
  }

  /** Keys (`platform:id`) of the chats already exported from the several-chats page. */
  static async getExportedChats(): Promise<Set<string>> {
    try {
      const result: Record<string, unknown> = await chrome.storage.local.get(
        STORAGE_KEYS.EXPORTED_CHATS
      );
      const stored = result[STORAGE_KEYS.EXPORTED_CHATS];
      return new Set(Array.isArray(stored) ? (stored as string[]) : []);
    } catch (error) {
      console.error('Failed to get exported chats:', error);
      return new Set();
    }
  }

  static async addExportedChats(keys: string[]): Promise<void> {
    try {
      const all = await this.getExportedChats();
      for (const key of keys) {
        // To the end: exported again counts as new.
        all.delete(key);
        all.add(key);
      }
      // The newest 10,000 are plenty, and keep the list far below the quota.
      await chrome.storage.local.set({ [STORAGE_KEYS.EXPORTED_CHATS]: [...all].slice(-10_000) });
    } catch (error) {
      console.error('Failed to save exported chats:', error);
    }
  }
}
