/**
 * Filename Service
 * Handles filename generation from templates and sanitization
 */

import type { Conversation } from '../types/conversation';
import {
  DEFAULT_FILENAME_PIECES,
  type FilenamePiece,
  type FilenamePieceType,
  type FilenamePreferences,
  type FilenameVariables,
} from '../types/config';

/**
 * Platform display names
 */
const PLATFORM_NAMES: Record<string, string> = {
  chatgpt: 'ChatGPT',
  claude: 'Claude',
  gemini: 'Gemini',
  deepseek: 'DeepSeek',
  mistral: 'Mistral',
  grok: 'Grok',
};

/**
 * Filesystem filename byte ceiling (ext4/APFS/NTFS all cap at 255 bytes).
 */
const MAX_FILENAME_BYTES = 255;

/**
 * Bytes reserved for the extension the caller appends via addExtension()
 * (e.g. ".docx"). Longest current export extension is "docx" (4 chars);
 * this leaves margin for a few more.
 */
const EXTENSION_BYTE_RESERVE = 10;

/**
 * Byte budget for the filename stem, before the extension is appended.
 */
const MAX_STEM_BYTES = MAX_FILENAME_BYTES - EXTENSION_BYTE_RESERVE;

const byteLength = (text: string): number => new TextEncoder().encode(text).length;

/**
 * The template token each non-literal piece stands for. Pieces are rendered
 * *through* the template so every piece list inherits the same empty-part
 * collapsing, sanitisation and byte truncation the string path already has —
 * a second renderer is exactly how a preview drifts from the real download.
 */
const PIECE_TOKENS: Record<Exclude<FilenamePieceType, 'literal'>, string> = {
  platform: '{platform}',
  model: '{model}',
  title: '{title}',
  date: '{date}',
  time: '{time}',
  pairCount: '{pairCount}',
};

/**
 * Service for generating and sanitizing filenames
 */
export class FilenameService {
  /**
   * The full name a download would be saved as — the only place a filename is
   * assembled. The popup preview and the content script's export path both
   * call this, so the name on screen is the name on disk by construction.
   *
   * Preferences without `filenamePieces` take the legacy template string
   * untouched: an install that never opened the builder keeps the exact name
   * it had before this existed.
   */
  static buildFilename(
    preferences: FilenamePreferences,
    variables: FilenameVariables,
    extension: string
  ): string {
    return this.addExtension(this.buildStem(preferences, variables), extension);
  }

  /**
   * The filename without its extension. Print uses it as the document
   * `<title>`, which "Save as PDF" suggests as the file name.
   */
  static buildStem(preferences: FilenamePreferences, variables: FilenameVariables): string {
    const { filenamePieces } = preferences;
    const template =
      filenamePieces === undefined
        ? preferences.filenameTemplate
        : this.piecesToTemplate(filenamePieces);

    // Every piece removed, or every piece empty for this conversation, would
    // otherwise download a bare ".md". The default list always yields the
    // date at minimum, so it can never collapse in turn.
    return (
      this.generateFilename(template, variables) ||
      this.generateFilename(this.piecesToTemplate(DEFAULT_FILENAME_PIECES), variables)
    );
  }

  /**
   * Splice the pieces into the template grammar, `_`-separated.
   *
   * Braces are stripped from free text so a literal can never smuggle in a
   * variable of its own (`{title}` typed by hand stays the word `title`).
   */
  private static piecesToTemplate(pieces: FilenamePiece[]): string {
    return pieces
      .map((piece) =>
        piece.type === 'literal'
          ? (piece.text ?? '').replace(/[{}]/g, '')
          : PIECE_TOKENS[piece.type]
      )
      .join('_');
  }

  /**
   * Generate filename from template and variables
   */
  static generateFilename(template: string, variables: FilenameVariables): string {
    return this.sanitizeFilename(
      this.fillTemplate(template, this.withFittingTitle(template, variables))
    );
  }

  /**
   * Shorten a title that would make the name too long, so that what is cut is
   * the title and not the date and time that usually follow it.
   */
  private static withFittingTitle(
    template: string,
    variables: FilenameVariables
  ): FilenameVariables {
    const uses = template.split('{title}').length - 1;
    if (uses === 0 || byteLength(this.fillTemplate(template, variables)) <= MAX_STEM_BYTES) {
      return variables;
    }
    const title = this.sanitizeFilename(variables.title);
    const excess =
      byteLength(this.fillTemplate(template, { ...variables, title })) - MAX_STEM_BYTES;
    const room = byteLength(title) - Math.ceil(excess / uses);
    // No room at all: the rest is too long by itself, and gets cut at the end.
    if (excess <= 0 || room <= 0) return variables;
    return {
      ...variables,
      title: this.truncateToByteLength(title, room).replace(/[-.]+$/, ''),
    };
  }

  private static fillTemplate(template: string, variables: FilenameVariables): string {
    let filename = template;

    // Replace all variables. Function replacers, because a scraped title is
    // data: as a replacement *string* its "$&" / "$$" would be expanded.
    filename = filename.replace(/{platform}/g, () => variables.platform);
    filename = filename.replace(/{title}/g, () => variables.title);
    filename = filename.replace(/{date}/g, () => variables.date);
    filename = filename.replace(/{time}/g, () => variables.time);
    filename = filename.replace(/{datetime}/g, () => variables.datetime);
    filename = filename.replace(/{pairCount}/g, () => variables.pairCount ?? '');

    // Handle optional model - remove if not present
    if (variables.model) {
      const model = variables.model;
      filename = filename.replace(/{model}/g, () => model);
    } else {
      filename = filename.replace(/_{model}/g, '');
      filename = filename.replace(/{model}_/g, '');
      filename = filename.replace(/{model}/g, '');
    }

    // Clean up empty parts (e.g., "_{date}" when title is empty)
    filename = filename.replace(/^_+|_+$/g, ''); // Remove leading/trailing underscores
    filename = filename.replace(/_+/g, '_'); // Collapse multiple underscores

    return filename;
  }

  /**
   * Sanitize filename by removing forbidden characters and applying rules
   */
  static sanitizeFilename(filename: string): string {
    // Remove forbidden characters: / \ : * ? " < > |
    // Also control characters and bidi/format overrides (U+202E would
    // reorder the visible name).
    let sanitized = filename.replace(
      // eslint-disable-next-line no-control-regex
      /[/\\:*?"<>|\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g,
      ''
    );

    // Replace spaces with hyphens
    sanitized = sanitized.replace(/\s+/g, '-');

    // Remove multiple consecutive hyphens
    sanitized = sanitized.replace(/-+/g, '-');

    // Trim leading/trailing hyphens and trailing dots (Windows drops them)
    sanitized = sanitized.replace(/^-+|[-.]+$/g, '');

    // Windows device names are unusable as a file stem, with any extension
    // eslint-disable-next-line security/detect-unsafe-regex -- no quantified group repeats; the single optional `(\..*)?` is anchored, so matching is linear
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(sanitized)) {
      sanitized = `_${sanitized}`;
    }

    // Truncate to the byte budget (filesystem limits are in bytes, not
    // UTF-16 code units — a 200-char CJK title is ~600 bytes).
    if (byteLength(sanitized) > MAX_STEM_BYTES) {
      sanitized = this.truncateToByteLength(sanitized, MAX_STEM_BYTES);
      // Trim trailing hyphen if truncation created one
      sanitized = sanitized.replace(/-+$/, '');
    }

    return sanitized;
  }

  /**
   * Truncate a string so its UTF-8 encoding fits within maxBytes, cutting
   * only on code-point boundaries (never splits a surrogate pair into a
   * lone/invalid one). A multi-code-point grapheme cluster (e.g. a
   * combining mark, or an emoji ZWJ sequence) can still be split at its
   * boundary — that's a display quirk, not data corruption, and out of
   * scope here (would need Intl.Segmenter for full correctness).
   */
  private static truncateToByteLength(str: string, maxBytes: number): string {
    const encoder = new TextEncoder();
    let result = '';
    let used = 0;
    for (const codePoint of str) {
      const codePointBytes = encoder.encode(codePoint).length;
      if (used + codePointBytes > maxBytes) break;
      result += codePoint;
      used += codePointBytes;
    }
    return result;
  }

  /**
   * Get filename variables from conversation
   */
  static getVariablesFromConversation(conversation: Conversation): FilenameVariables {
    // Re-wrap rather than trust the field: the popup reads the conversation
    // back over chrome.tabs.sendMessage, which JSON-serialises a Date to a
    // string, and a string has no getFullYear(). `new Date(aDate)` is a
    // no-op copy, so the content-script path is unaffected.
    const date = conversation.exportedAt ? new Date(conversation.exportedAt) : new Date();

    const variables: FilenameVariables = {
      platform: PLATFORM_NAMES[conversation.platform] || conversation.platform,
      title: conversation.title,
      date: this.formatDate(date),
      time: this.formatTime(date),
      datetime: this.formatDateTime(date),
      pairCount: String(conversation.pairs.length),
    };

    // Only include model if it exists
    if (conversation.model) {
      variables.model = conversation.model;
    }

    return variables;
  }

  /**
   * Append the extension to a stem. The stem is never stripped: it is built
   * from a conversation title, so a '.' in it ("Fix main.py error") is part of
   * the name, not an old extension.
   */
  static addExtension(filename: string, extension: string): string {
    const ext = extension.startsWith('.') ? extension.substring(1) : extension;
    return `${filename}.${ext}`;
  }

  /**
   * Format date as YYYY-MM-DD
   */
  private static formatDate(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  /**
   * Format time as HH-MM
   */
  private static formatTime(date: Date): string {
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    return `${hours}-${minutes}`;
  }

  /**
   * Format datetime as YYYY-MM-DD_HH-MM
   */
  private static formatDateTime(date: Date): string {
    return `${this.formatDate(date)}_${this.formatTime(date)}`;
  }
}
