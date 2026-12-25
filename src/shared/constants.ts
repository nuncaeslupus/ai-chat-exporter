/**
 * Shared constants for the AI Chat Exporter extension
 */

import type { UserPreferences } from './messages';
import type { LanguagePreference, ThemePreference } from '../core/types/config';

export const EXTENSION_NAME = 'AI Chats Exporter and Printer';

/**
 * Storage keys
 */
export const STORAGE_KEYS = {
  USER_PREFERENCES: 'user_preferences',
  LAST_EXPORT_FORMAT: 'last_export_format',
  THEME_PREFERENCE: 'theme_preference',
  LANGUAGE_PREFERENCE: 'language_preference',
  /** Ids of the chats already exported from the several-chats page. */
  EXPORTED_CHATS: 'exported_chats',
} as const;

/**
 * Message types for extension communication
 */
export const MESSAGE_TYPES = {
  EXPORT_CONVERSATION: 'export_conversation',
  PRINT_CONVERSATION: 'print_conversation',
  GET_CONVERSATION: 'get_conversation',
  GET_DRIFT_SKELETON: 'get_drift_skeleton',
  /** Content script -> popup while a whole Claude project loads: `{done, total}` chats. */
  PROJECT_PROGRESS: 'project_progress',
  /** Popup -> content script: stop loading the project and keep what is loaded. */
  CANCEL_PROJECT_LOAD: 'cancel_project_load',
  /** Several-chats page -> content script: read the site's list of chats. */
  LIST_CHATS: 'list_chats',
  /** Several-chats page -> content script: export this chat, return the file. */
  EXPORT_CHAT_FILE: 'export_chat_file',
  /** Content script -> several-chats page: the user pressed Stop on the chat page. */
  BULK_CANCEL: 'bulk_cancel',
  UPDATE_PREFERENCES: 'update_preferences',
  SHOW_NOTIFICATION: 'show_notification',
} as const;

/**
 * Default user preferences
 */
export const DEFAULT_PREFERENCES: UserPreferences = {
  showMetaInfo: true,
  fontScale: 'normal',
  filenameTemplate: '{title}_{date}_{time}',
};

/**
 * Format the keyboard shortcut exports in before the user has ever exported
 * (afterwards it uses the last format picked). Not a stored preference: no UI
 * sets one, and the shortcut is documented as "the format you last used".
 */
export const FALLBACK_EXPORT_FORMAT = 'pdf' as const;

/**
 * Default popup theme preference. Stored separately from `UserPreferences`
 * (see `StorageService.getThemePreference`) -- it is popup-only app
 * configuration, not an export option, so it must not trip the Options row's
 * changed-from-default dot, which is derived from `DEFAULT_PREFERENCES` alone.
 */
export const DEFAULT_THEME: ThemePreference = 'auto';

/**
 * Default language. Stored under its own key for the same reason as the theme:
 * it is app configuration (the gear), not an export option, so it must not trip
 * the Options row's changed-from-default dot. `auto` is what every install had
 * before the setting existed -- the browser's own language, via chrome.i18n.
 */
export const DEFAULT_LANGUAGE: LanguagePreference = 'auto';

/**
 * Toast notification duration (ms)
 */
export const TOAST_DURATION = 3000;

/**
 * Locale keys the content script hands back (as `MessageResponse.warning`)
 * when Claude enrichment degrades an export, so the popup resolves the
 * user-facing text with `getMessage()` instead of the content script
 * hardcoding English prose.
 */
export const WARNING_KEYS = {
  /** The page's own conversation/organization id couldn't be read — reload/sign-in fixes it, not a retry. */
  IDS_MISSING: 'warningArtifactsIdsMissing',
  /** The Claude API call for enrichment data failed or returned nothing — can be a one-off network blip. */
  FETCH_FAILED: 'warningArtifactsFetchFailed',
  /** The PDF's embedded fonts can't render some script in the conversation (CJK/Arabic/Hebrew/Cyrillic/...) — those characters were replaced with a placeholder. Not retryable; DOCX/HTML render them correctly instead. */
  PDF_UNSUPPORTED_SCRIPT: 'warningPdfUnsupportedScript',
  /** A parser reported it could not read some turns' content (`ParseResult.warnings`, D-39) — the export still completes but some text may be missing or blank. Not known to clear on a retry (it's a DOM read failure, not a network one). */
  PARSER_CONTENT: 'warningParserContentUnreadable',
  /** The Claude API's human/assistant message counts do not match the pairs parsed off the page, so artifacts and timestamps could not be attached to the right turn. Not retryable by itself. */
  PAIR_MISMATCH: 'warningArtifactsPairMismatch',
  /** The page showed only part of a long Claude chat, so the popup's list was missing questions. With every question ticked the file has the whole chat, otherwise only the ticked ones. */
  LIST_INCOMPLETE: 'warningListIncomplete',
} as const;

/**
 * Warning keys whose underlying cause could plausibly clear on a second
 * attempt. The popup only offers Retry for a key in this set — never by
 * matching on the (translated) message text.
 */
export const RETRYABLE_WARNING_KEYS: ReadonlySet<string> = new Set([WARNING_KEYS.FETCH_FAILED]);

/**
 * Locale keys the content script throws (as `Error.message`, carried to the
 * popup as `MessageResponse.error`) for a genuine export/print failure —
 * same idea as `WARNING_KEYS`, but for "nothing usable came out" instead of
 * "it worked, but degraded". The popup resolves these with `getMessage()`
 * instead of showing the content script's raw (English) exception text.
 */
export const ERROR_KEYS = {
  /** No parser matched the page, or the one that did failed to produce a conversation. */
  NO_CONVERSATION: 'errorNoConversationParsed',
  /** Zero pairs survive to export/print — nothing was parsed, or the popup's selection matched nothing left on a fresh re-parse. */
  NOTHING_TO_EXPORT: 'errorNothingToExport',
  /** `window.open()` for the print preview was blocked by the browser's popup blocker. */
  PRINT_POPUP_BLOCKED: 'errorPrintPopupBlocked',
  /** One chat's file is too big to hand to the several-chats page. */
  FILE_TOO_LARGE: 'errorFileTooLarge',
  /** Another chat was opened in the tab while the several-chats page exported from it. */
  CHAT_CHANGED: 'errorChatChanged',
  /** A chat opened by the several-chats page never showed its messages. */
  CHAT_NOT_LOADED: 'errorChatNotLoaded',
  /** `getExporter(format)` returned nothing — should be unreachable from the popup's format list, kept as a defensive guard. */
  NO_EXPORTER: 'errorNoExporterForFormat',
} as const;
