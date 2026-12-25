/**
 * Turn a chat that was read from a site into a file. It needs nothing from the
 * site, so the chat page and the extension's own pages all use it.
 */

import { getExporter } from '../core/exporters';
import { FilenameService } from '../core/services/filename-service';
import type { Conversation, ExportFormat, QAPair } from '../core/types';
import { ERROR_KEYS } from '../shared/constants';
import { StorageService } from '../shared/storage';

/** One chat, read and ready to become a file. */
export interface ReadChat {
  conversation: Conversation;
  /** The part of it that goes into the file. */
  pairs: QAPair[];
  /** What to tell the user about the file: a key of `WARNING_KEYS`. */
  warning?: string;
}

export interface BuiltFile {
  blob: Blob;
  /** The file name without its extension: also the title of a printed page. */
  stem: string;
  filename: string;
  warning?: string;
}

/** Throws a locale key. The caller chooses the language (`applyLanguagePreference`). */
export async function buildFile(
  { conversation, pairs, warning: readWarning }: ReadChat,
  format: ExportFormat,
  failureKey = 'statusExportFailed'
): Promise<BuiltFile> {
  const exporter = await getExporter(format);
  if (!exporter) throw new Error(ERROR_KEYS.NO_EXPORTER);

  const prefs = await StorageService.getUserPreferences();
  const exported = await exporter.export(conversation, pairs, {
    format,
    filename: '',
    showMetaInfo: prefs.showMetaInfo,
    fontScale: prefs.fontScale,
  });
  if (!exported.success || !exported.blob) throw new Error(exported.error || failureKey);

  // A warning of the exporter (a PDF font that lacks a script) says more about
  // the file than one from reading the page.
  const warning = exported.warning ?? readWarning;
  // The same call the popup's preview makes, so the name it showed is the one used.
  const variables = FilenameService.getVariablesFromConversation(conversation);
  return {
    blob: exported.blob,
    stem: FilenameService.buildStem(prefs, variables),
    filename: FilenameService.buildFilename(prefs, variables, exporter.extension),
    ...(warning && { warning }),
  };
}
