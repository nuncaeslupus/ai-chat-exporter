/**
 * Base exporter with common functionality for all format exporters
 */

import type {
  IExporter,
  ExportFormat,
  ExportOptions,
  ExportResult,
  Conversation,
  MediaBlock,
  QAPair,
  StructuredContentBlock,
  StructuredConversation,
  StructuredMessage,
} from '../types';
import {
  displayName,
  getMessage,
  getMessageWithValues,
  getPlatformName,
  getRoleName as localizedRoleName,
  getUILanguage,
} from '../../shared/i18n';

/**
 * Seconds -> "M:SS", or "H:MM:SS" once it passes an hour. Format-agnostic: the
 * six exporters all read it through `mediaLabel()`.
 */
function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const mm = hours > 0 ? String(minutes).padStart(2, '0') : String(minutes);
  return `${hours > 0 ? `${hours}:` : ''}${mm}:${String(secs).padStart(2, '0')}`;
}

/**
 * Abstract base class for format-specific exporters
 */
export abstract class BaseExporter implements IExporter {
  abstract readonly format: ExportFormat;
  abstract readonly extension: string;
  abstract readonly mimeType: string;

  /**
   * Export selected Q&A pairs from a conversation
   */
  abstract export(
    conversation: Conversation,
    selectedPairs: QAPair[],
    options: ExportOptions
  ): Promise<ExportResult>;

  /**
   * Extract all image URLs from the structured conversation
   */
  protected extractImageUrls(conversation: StructuredConversation): string[] {
    const urls: string[] = [];

    for (const pair of conversation.pairs) {
      // Extract from question blocks
      this.extractImageUrlsFromBlocks(pair.question.blocks, urls);
      // Extract from answer blocks
      this.extractImageUrlsFromBlocks(pair.answer.blocks, urls);
    }

    return urls;
  }

  /**
   * Recursively extract image URLs from content blocks
   */
  private extractImageUrlsFromBlocks(blocks: StructuredContentBlock[], urls: string[]): void {
    for (const block of blocks) {
      if (block.type === 'image') {
        urls.push(block.url);
      } else if (block.type === 'blockquote') {
        this.extractImageUrlsFromBlocks(block.content, urls);
      }
    }
  }

  /**
   * Validate options for this exporter
   */
  validateOptions(options: ExportOptions): boolean {
    if (options.format !== this.format) {
      return false;
    }
    if (!options.filename || options.filename.trim() === '') {
      return false;
    }
    return true;
  }

  /**
   * Create a successful export result. `warning` is an optional locale key
   * (see `WARNING_KEYS`) for a degraded-but-successful export -- omitted
   * entirely from the result rather than set to `undefined`, so callers that
   * don't pass one see the same shape as before this parameter existed.
   */
  protected createSuccessResult(
    content: string | Blob,
    filename: string,
    warning?: string
  ): ExportResult {
    const blob = content instanceof Blob ? content : new Blob([content], { type: this.mimeType });

    return {
      success: true,
      blob,
      filename: `${filename}.${this.extension}`,
      mimeType: this.mimeType,
      ...(warning && { warning }),
    };
  }

  /**
   * Create an error export result
   */
  protected createErrorResult(error: string): ExportResult {
    return {
      success: false,
      error,
    };
  }

  /**
   * Format a timestamp for display, e.g. "2026-07-29 12:00:00".
   *
   * Local time (D-18): a reader's own clock, not UTC -- `toISOString()` used
   * to render every stamp in UTC regardless of where the reader was, so a
   * user in UTC+2 read a time two hours off from what actually happened.
   */
  protected formatTimestamp(date?: Date): string {
    if (!date) return '';
    const pad = (n: number): string => String(n).padStart(2, '0');
    const y = date.getFullYear();
    const m = pad(date.getMonth() + 1);
    const d = pad(date.getDate());
    return `${y}-${m}-${d} ${this.formatTime(date)}`;
  }

  /**
   * Time of day only, e.g. "12:00:00". Local time, like `formatTimestamp` —
   * every stamp in an export reads off one clock (the reader's own), so the
   * day separators below cut on the same boundaries the times imply.
   */
  protected formatTime(date?: Date): string {
    if (!date) return '';
    const pad = (n: number): string => String(n).padStart(2, '0');
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }

  /**
   * A calendar day in the export locale and the reader's local time zone,
   * e.g. "29 jul 2026" / "Jul 29, 2026".
   */
  protected formatDay(date: Date): string {
    return date.toLocaleDateString(getUILanguage(), {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  }

  /**
   * Format a per-message timestamp suffix to append after a role label,
   * e.g. " (12:00)". The date is deliberately absent: with timestamps on,
   * the day is announced once by a day separator (see `daySeparator`) instead
   * of being repeated on every message. No seconds either (CONSIST-1): they
   * are noise at this scale, per the same reasoning md (R-4) and txt (R-5)
   * already applied to their own per-message stamps. Returns '' when
   * timestamps are disabled or the message has no timestamp, so callers can
   * always append the result directly without a separate presence check.
   */
  protected formatTimestampSuffix(date: Date | undefined, showMetaInfo: boolean): string {
    if (!showMetaInfo) return '';
    const formatted = this.formatTime(date).slice(0, 5);
    return formatted ? ` (${formatted})` : '';
  }

  /**
   * First and last message instants across the exported pairs, or null when no
   * message carries a timestamp. json reports these raw; every other format
   * renders `formatDateRange` instead.
   */
  protected dateBounds(
    pairs: readonly { question: { timestamp?: Date }; answer: { timestamp?: Date } }[]
  ): { from: Date; to: Date } | null {
    const times = pairs
      .flatMap((pair) => [pair.question.timestamp, pair.answer.timestamp])
      .filter((date): date is Date => date instanceof Date)
      .map((date) => date.getTime());
    if (times.length === 0) return null;

    return { from: new Date(Math.min(...times)), to: new Date(Math.max(...times)) };
  }

  /**
   * The conversation's date range for the export header: a single day when it
   * all happened on one, otherwise "first – last". '' when no message carries a
   * timestamp, so callers can drop the whole line.
   */
  protected formatDateRange(
    pairs: readonly { question: { timestamp?: Date }; answer: { timestamp?: Date } }[]
  ): string {
    const bounds = this.dateBounds(pairs);
    if (!bounds) return '';

    const first = this.formatDay(bounds.from);
    const last = this.formatDay(bounds.to);
    return first === last ? first : `${first} – ${last}`;
  }

  /**
   * Day-separator emitter, one per export.
   *
   * Returns a function that yields "— 29 jul 2026 —" the first time a message
   * lands on a new day and '' otherwise. The very first day gets one only when
   * `pairs` span several days: a single-day conversation gets no separator at
   * all, while a multi-day one would otherwise leave its first turns undated.
   * Feed it every message in render order; each exporter then only decides
   * how to draw the line, not when to draw it.
   */
  protected daySeparator(
    showMetaInfo: boolean,
    pairs: readonly { question: { timestamp?: Date }; answer: { timestamp?: Date } }[] = []
  ): (date?: Date) => string {
    const bounds = this.dateBounds(pairs);
    const datesFirstDay = !!bounds && this.formatDay(bounds.from) !== this.formatDay(bounds.to);
    let lastDay: string | null = null;
    return (date?: Date): string => {
      if (!showMetaInfo || !date) return '';
      // Local calendar day, matching `formatDay`/`formatTimestamp` below.
      const day = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
      if (day === lastDay) return '';
      const isFirstDay = lastDay === null;
      lastDay = day;
      return isFirstDay && !datesFirstDay ? '' : `— ${this.formatDay(date)} —`;
    };
  }

  /**
   * Label for a playable media block, e.g. "Video: Lighthouse timelapse (2:14)".
   * Callers wrap it per format ("[...]", a markdown link, an <a>), so appending
   * the duration here is what puts it in every format at once.
   */
  protected mediaLabel(block: MediaBlock): string {
    const kind = getMessage(block.kind === 'video' ? 'mediaKindVideo' : 'mediaKindAudio');
    const label = block.alt ? `${kind}: ${block.alt}` : kind;
    // A 0/absent duration says nothing; only render a real one.
    return block.duration ? `${label} (${formatDuration(block.duration)})` : label;
  }

  /**
   * Format platform name for display
   */
  protected formatPlatformName(platform: string): string {
    return getPlatformName(platform);
  }

  /**
   * Get metadata field label
   */
  protected getMetadataLabel(
    field: 'platform' | 'model' | 'exported' | 'url' | 'dateRange'
  ): string {
    const keyMap = {
      platform: 'metadataFieldPlatform',
      model: 'metadataFieldModel',
      exported: 'metadataFieldExported',
      url: 'metadataFieldURL',
      dateRange: 'metadataFieldDateRange',
    };
    return getMessage(keyMap[field]);
  }

  /**
   * Get role name for display
   */
  protected getRoleName(role: string, platform?: string): string {
    // If platform is specified, try to get platform-specific assistant name
    if (role === 'assistant' && platform) {
      const key = `role${displayName(platform)}`;
      const message = getMessage(key);
      if (message !== key) return message;
    }

    // Fallback to generic role name
    return localizedRoleName(role);
  }

  /**
   * Whether a side of a pair has anything to render.
   *
   * ChatGPT's scheduled tasks are a single assistant turn with no question
   * anywhere on the page, so the parser pairs the answer with an empty
   * question rather than dropping the turn. Every human-readable exporter
   * checks this before emitting a role label, or such an export opens with a
   * "User" heading and nothing under it. JSON is exempt: an empty question is
   * honest data there.
   */
  protected hasContent(message: StructuredMessage): boolean {
    return message.blocks.length > 0;
  }

  /**
   * "Artifacts" section heading, shared by every human-readable exporter.
   */
  protected artifactsSectionLabel(): string {
    return getMessage('exportSectionArtifacts');
  }

  /**
   * "Type" field label used next to an artifact's `typeLabel`.
   */
  protected artifactTypeFieldLabel(): string {
    return getMessage('exportArtifactType');
  }

  /**
   * "Web Search Results" section heading (html/pdf, which render it separately
   * from the per-search query heading).
   */
  protected webSearchSectionLabel(): string {
    return getMessage('exportSectionWebSearchResults');
  }

  /**
   * Fallback heading text for a web search with no query, e.g. "References".
   */
  protected sourcesFallbackLabel(): string {
    return getMessage('exportSourcesFallback');
  }

  /**
   * "Sources — <query>" heading (md/txt/docx, which combine the section label
   * and the query into one line).
   */
  protected sourcesSectionLabel(query?: string): string {
    return `${getMessage('exportSectionSources')} — ${query || this.sourcesFallbackLabel()}`;
  }

  /**
   * "$1 results found" for a web search result count.
   */
  protected searchResultCountLabel(count: number): string {
    return getMessageWithValues('exportSearchResultCount', count);
  }
}
