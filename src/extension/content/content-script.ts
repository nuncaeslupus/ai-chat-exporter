/**
 * Content script - main entry point for page injection
 * Runs on AI chatbot pages to inject export functionality
 */

import { inlineImages } from '../../core/utils/inline-images';
import { loadDetector } from '../../core/parsers/load-detector';
import { getExporter } from '../../core/exporters';
import { FilenameService } from '../../core/services/filename-service';
import { ClaudeApiService } from '../../core/services/claude-api-service';
import { EXTENSION_NAME, WARNING_KEYS, ERROR_KEYS, MESSAGE_TYPES } from '../../shared/constants';
import { applyLanguagePreference, getMessage, getUILanguage } from '../../shared/i18n';
import type { LanguagePreference } from '../../core/types/config';
import { SelectionService } from '../../core/services/selection-service';
import { StorageService } from '../../shared/storage';
import type { ClaudeApiConversationResponse, Conversation, ExportFormat } from '../../core/types';
import { platformForUrl } from '../../shared/sites';
import { escapeHtml, sanitizeHtml } from '../../core/utils/sanitize-html';
import { escapeHtmlText } from '../../core/exporters/code-highlight';
import { buildSkeleton, type DriftReport } from '../../core/drift';
import {
  isExportConversationMessage,
  isPrintConversationMessage,
  isGetConversationMessage,
  isGetDriftSkeletonMessage,
  type ExportRequest,
} from '../../shared/messages';
import { isFrameReportMessage } from '../../shared/deep-research-relay';
import { handleFrameReport, handleFrameToken } from './frame-reports';
import type { MarkdownToHtml } from '../../core/utils/markdown-to-html';
import { parseAllTurns } from './scroll-to-load';
import {
  buildProjectConversation,
  extractProjectId,
  type ClaudeProjectChat,
} from '../../core/services/claude-project-service';
import {
  buildChannelConversation,
  extractChannelId,
  pairsFromChannelMessages,
  threadTitle,
  type ChannelMessage,
  type ChannelPage,
  type ClaudeChannelThread,
} from '../../core/services/claude-channel-service';

/** From the several-chats page; answered by a module loaded only then. */
function isBulkMessage(message: unknown): boolean {
  const type = (message as { type?: unknown } | null)?.type;
  return type === MESSAGE_TYPES.LIST_CHATS || type === MESSAGE_TYPES.EXPORT_CHAT_FILE;
}

/** How long a fetched project is reused, so preview + export fetch it once. */
const PROJECT_CACHE_MS = 60_000;

/** claude.ai/code/... pages: Claude Code sessions and project transcripts. */
const CLAUDE_CODE_PAGE = 'https://claude.ai/code/';

/** How often to check whether the print document has finished loading. */
const PRINT_POLL_INTERVAL_MS = 100;

/** Give up waiting for the print document and print anyway after this long. */
const PRINT_LOAD_TIMEOUT_MS = 10_000;

/**
 * Apply the popup's per-pair selection to a freshly parsed conversation.
 * Pairs are matched by a content-derived stable id
 * (`SelectionService.assignStableIds`), so a page that changed since the popup
 * rendered cannot swap different content into the export: ids that no longer
 * exist are simply dropped. `undefined` means the popup sent no selection (the
 * keyboard shortcut / context menu, or a direct/test caller) — leave the
 * parser's own `selected` defaults untouched.
 */
function applySelection(conversation: Conversation, selectedPairIds?: string[]): Conversation {
  if (!selectedPairIds) {
    return conversation;
  }
  const selected = new Set(selectedPairIds);
  return {
    ...conversation,
    pairs: conversation.pairs.map((pair) => ({ ...pair, selected: selected.has(pair.id) })),
  };
}

/** What one read of the page gives. */
interface PageRead {
  conversation: Conversation;
  warnings?: string[] | undefined;
  /** What to tell the user about the file: a key of `WARNING_KEYS`. */
  warning?: string;
  /** Claude's own data for the chat, when it was read from there. */
  api?: ClaudeApiConversationResponse;
  /** Everything listed was ticked in a list that held only what the page showed: take it all. */
  whole?: boolean;
}

/** What the user left ticked in the popup's list; undefined when no list was shown. */
type Picked = 'all' | 'some' | undefined;

/** Loaded on demand: `marked` is only needed for text that comes from an API. */
async function markdownRenderer(): Promise<MarkdownToHtml> {
  const { loadMarkdownToSafeHtml } = await import('../../core/utils/markdown-to-html');
  return loadMarkdownToSafeHtml();
}

/**
 * Main content script controller
 */
class ContentScript {
  private conversation: Conversation | null = null;
  private projectCache: {
    url: string;
    /** When the load finished; Infinity until then, so a second reader joins it. */
    at: number;
    /** Stops this load, and no later one. */
    stop: AbortController;
    /** The fetched project, still without labels: `null` when it failed. */
    load: Promise<(() => PageRead) | null>;
    /** The last conversation built from it, and the language of its labels. */
    built?: { language: LanguagePreference; read: PageRead };
  } | null = null;
  /** The last work done in a language; the next waits for it. See `inLanguage`. */
  private reading: Promise<unknown> = Promise.resolve();
  /** The address the popup's last list was made at, and Claude's data for it, if any. */
  private listed: { url: string; api: ClaudeApiConversationResponse | undefined } | null = null;
  /** Drift from the most recent parse. Content-free; see `src/core/drift`. */
  private drift: DriftReport | undefined;

  /** The popup's Stop: the current project load keeps the chats it already has. */
  cancelProjectLoad(): void {
    this.projectCache?.stop.abort();
  }

  /**
   * Parse on demand (GET_CONVERSATION from the popup). Nothing parses at page
   * load: the content script only listens until someone asks. Resolves with
   * the language of the list, which the popup sends back with its selection.
   */
  async initialize(): Promise<LanguagePreference> {
    const language = await StorageService.getLanguagePreference();
    // Always re-parse for ChatGPT since it's a dynamic SPA
    const url = window.location.href;
    const parsed = await this.readPage(language);
    this.listed = { url, api: parsed?.api };
    if (!parsed) {
      // The page no longer has a readable conversation (SPA navigation to a
      // settings/projects view): drop the previous chat, or GET_CONVERSATION
      // would keep answering with it.
      this.conversation = null;
      return language;
    }

    this.conversation = parsed.conversation;
    return language;
  }

  /**
   * Run `work` with `language` loaded. `auto` leaves chrome.i18n in charge, and
   * so does a bundle that cannot be read. The parsers write notes of their own
   * into the text, such as "[Uploaded images: ...]", and the exporters their
   * labels. One at a time, because the loaded language is shared and reading a
   * page or making a file can take seconds. Never call it from inside `work`.
   */
  inLanguage<T>(language: LanguagePreference, work: () => T | Promise<T>): Promise<T> {
    const done = this.reading.then(async () => {
      await applyLanguagePreference(language);
      return work();
    });
    this.reading = done.catch(() => undefined);
    return done;
  }

  /** Read the page in one language. */
  private readPage(language: LanguagePreference, picked?: Picked): Promise<PageRead | null> {
    const url = window.location.href;
    const projectId = extractProjectId(url);
    const channelId = extractChannelId(url);
    if (!projectId && !channelId) {
      return platformForUrl(url) === 'claude' && !url.startsWith(CLAUDE_CODE_PAGE)
        ? this.readClaudeChat(url, language, picked)
        : this.inLanguage(language, () => this.parseConversation());
    }
    return this.readProject(url, language, (stop) =>
      projectId
        ? this.loadClaudeProject(projectId, url, stop)
        : this.loadClaudeChannel(channelId ?? '', url, stop)
    );
  }

  /**
   * A Claude chat, from Claude's own API: the page mounts only a few turns of a
   * long one. The page is the fallback, and the user is told, because it holds
   * neither artifact contents nor message dates.
   *
   * The two word a question differently, and a picked question is found again
   * by its text. So an export reads from where the popup's list came from.
   */
  private async readClaudeChat(
    url: string,
    language: LanguagePreference,
    picked: Picked
  ): Promise<PageRead | null> {
    const list = picked && this.listed?.url === url ? this.listed : null;
    const listedFromPage = list !== null && !list.api;
    // Its unticked questions could not be told apart in the API's answer.
    const pageOnly = listedFromPage && picked === 'some';

    const fetched = pageOnly ? WARNING_KEYS.IDS_MISSING : await this.fetchClaudeChat(url);
    // When Claude does not answer now, what it answered for the list still holds.
    const api = typeof fetched === 'string' ? list?.api : fetched;
    const fromApi = api && (await this.buildClaudeChat(url, language, api));
    if (fromApi) return { ...fromApi, ...(listedFromPage && { whole: true }) };

    const read = await this.inLanguage(language, () => this.parseConversation());
    const warning = typeof fetched === 'string' ? fetched : WARNING_KEYS.FETCH_FAILED;
    return read && { ...read, warning };
  }

  /** Null when the answer holds something this code cannot read. */
  private async buildClaudeChat(
    url: string,
    language: LanguagePreference,
    api: ClaudeApiConversationResponse
  ): Promise<PageRead | null> {
    const parser = (await loadDetector())();
    const toHtml = await markdownRenderer();
    return this.inLanguage(language, () => {
      try {
        const model = parser?.getModel() ?? api.model;
        const conversation: Conversation = {
          id: api.uuid,
          title: api.name || parser?.getTitle() || getMessage('defaultConversationTitle', 'Claude'),
          platform: 'claude',
          pairs: SelectionService.assignStableIds(ClaudeApiService.pairsFromApi(api, toHtml)),
          url,
          exportedAt: new Date(),
          ...(model && { model }),
        };
        this.drift = undefined;
        return { conversation, api };
      } catch (error) {
        console.warn(`[${EXTENSION_NAME}] Failed to build the chat from Claude's API:`, error);
        return null;
      }
    });
  }

  /** The chat as Claude's API has it, or the warning that says why not. */
  private async fetchClaudeChat(url: string): Promise<ClaudeApiConversationResponse | string> {
    try {
      const ids = await ClaudeApiService.extractIdsFromPage(url, document);
      if (!ids) return WARNING_KEYS.IDS_MISSING;
      const api = await ClaudeApiService.fetchConversationData(ids);
      return api && ClaudeApiService.isReadable(api) ? api : WARNING_KEYS.FETCH_FAILED;
    } catch (error) {
      console.warn(`[${EXTENSION_NAME}] Failed to read the chat from Claude's API:`, error);
      return WARNING_KEYS.FETCH_FAILED;
    }
  }

  /**
   * A whole project, fetched once for the list and its export. Only building
   * the conversation waits its turn in `inLanguage`: the fetch can take
   * minutes, and another chat opened meanwhile must still be readable.
   */
  private async readProject(
    url: string,
    language: LanguagePreference,
    fetchProject: (stop: AbortSignal) => Promise<(() => PageRead) | null>
  ): Promise<PageRead | null> {
    let cache = this.projectCache;
    if (cache?.url !== url || Date.now() - cache.at > PROJECT_CACHE_MS) {
      const stop = new AbortController();
      cache = { url, at: Infinity, stop, load: fetchProject(stop.signal) };
      this.projectCache = cache;
    }
    const project = cache;
    let build: (() => PageRead) | null = null;
    try {
      build = await project.load;
    } finally {
      // A failed fetch must not be served from the cache on the next try.
      if (!build && this.projectCache === project) this.projectCache = null;
    }
    if (!build) return null;
    if (project.at === Infinity) project.at = Date.now();
    const buildProject = build;
    return this.inLanguage(language, () => {
      this.drift = undefined;
      if (project.built?.language !== language) {
        project.built = { language, read: buildProject() };
      }
      return project.built.read;
    });
  }

  /**
   * Parse the conversation off the live page and return it directly, without
   * touching instance state (`this.conversation`).
   *
   * `handleExport`/`handlePrint` each call this to get their own local
   * snapshot rather than sharing `this.conversation` — a double-click on
   * Export, or Export firing while a Print is mid-flight, runs two of these
   * pipelines concurrently, and instance state shared between them would let
   * one overwrite the other's in-flight conversation (lo-08b0). `warnings`
   * (D-39) rides along the same return value for the same reason — a second
   * instance field would reintroduce that race for parser warnings instead.
   */
  private async parseConversation(): Promise<PageRead | null> {
    const parser = (await loadDetector())();
    if (!parser) {
      this.drift = undefined;
      return null;
    }

    const parseResult = await parseAllTurns(parser);
    this.drift = parseResult.drift;
    if (!parseResult.success || !parseResult.conversation) {
      console.error(`[${EXTENSION_NAME}] Failed to parse conversation:`, parseResult.error);
      return null;
    }

    return {
      conversation: {
        ...parseResult.conversation,
        pairs: SelectionService.assignStableIds(parseResult.conversation.pairs),
      },
      warnings: parseResult.warnings,
    };
  }

  /**
   * Fetch a whole classic Claude project; the result builds the conversation
   * from it, in the language loaded at that moment. It comes from the API:
   * the project page itself holds no turns to parse. A chat that fails to
   * load is left out and reported as a warning rather than failing the rest.
   */
  private async loadClaudeProject(
    projectId: string,
    url: string,
    stop: AbortSignal
  ): Promise<(() => PageRead) | null> {
    const organizationId = await ClaudeApiService.organizationIdFor(document);
    if (!organizationId) return null;
    const summary = await ClaudeApiService.fetchProject({ organizationId, projectId });
    if (!summary) return null;
    const toHtml = await markdownRenderer();

    const loaded: {
      name: string;
      data: Parameters<typeof ClaudeApiService.pairsFromApi>[0] | null;
    }[] = [];
    const warnings: string[] = [];
    // ponytail: one chat at a time, to stay a polite client of claude.ai; a
    // small concurrency pool is the upgrade if large projects feel slow.
    for (const [done, chat] of summary.chats.entries()) {
      if (stop.aborted) {
        // Nothing loaded: not kept, so opening the popup again starts over.
        if (done === 0) return null;
        // Kept in the cache like a full load, so Export uses what is loaded
        // instead of fetching everything again; the warning marks it partial.
        warnings.push(`Stopped after ${done} of ${summary.chats.length} chats`);
        break;
      }
      // The popup shows "chat N of M"; nobody listening (popup closed) is fine.
      chrome.runtime
        .sendMessage({ type: MESSAGE_TYPES.PROJECT_PROGRESS, done, total: summary.chats.length })
        ?.catch(() => undefined);
      const data = await ClaudeApiService.fetchConversationData({
        organizationId,
        conversationId: chat.uuid,
      });
      loaded.push({ name: chat.name, data });
    }

    return () => {
      const chats: ClaudeProjectChat[] = [];
      const unread: string[] = [];
      for (const { name, data } of loaded) {
        const pairs = data ? ClaudeApiService.pairsFromApi(data, toHtml) : [];
        if (pairs.length > 0) {
          chats.push({ name, pairs });
        } else {
          // A failed fetch, or a chat the API returns without its questions
          // (seen live 2026-12-18 on chats created after the hub rebuild).
          unread.push(`A chat in this project could not be read`);
        }
      }
      return this.projectRead(buildProjectConversation(summary, chats, url), [
        ...unread,
        ...warnings,
      ]);
    };
  }

  private projectRead(conversation: Conversation, warnings: string[]): PageRead {
    return {
      conversation: {
        ...conversation,
        pairs: SelectionService.assignStableIds(conversation.pairs),
      },
      ...(warnings.length > 0 && { warnings }),
    };
  }

  /**
   * A new-style project (claude.ai/code/project/chan_...): its main chat, then
   * every thread, read from the API one thread at a time with the same
   * progress and Stop as a classic project.
   */
  private async loadClaudeChannel(
    channelId: string,
    url: string,
    stop: AbortSignal
  ): Promise<(() => PageRead) | null> {
    // Every page of one list; null when any page fails.
    const readAll = async (
      request: Omit<Parameters<typeof ClaudeApiService.fetchChannel>[0], 'channelId'>
    ): Promise<ChannelMessage[] | null> => {
      const messages: ChannelMessage[] = [];
      let cursor: string | undefined;
      // ponytail: 50 pages of 200 is 10,000 messages; past that the list is cut.
      for (let page = 0; page < 50; page += 1) {
        const result = (await ClaudeApiService.fetchChannel({
          channelId,
          ...request,
          ...(cursor && { cursor }),
        })) as ChannelPage | null;
        if (!result) return null;
        messages.push(...result.messages);
        cursor = result.nextCursor;
        if (!cursor) break;
      }
      return messages;
    };

    const [info, main, roots, toHtml] = await Promise.all([
      ClaudeApiService.fetchChannel({ channelId, name: true }) as Promise<{ name: string } | null>,
      readAll({}),
      readAll({ roots: true }),
      markdownRenderer(),
    ]);
    if (!main) return null;

    const warnings: string[] = [];
    const loaded: { root: ChannelMessage; index: number; messages: ChannelMessage[] }[] = [];
    const ordered = [...(roots ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    if (!roots) warnings.push('The threads of this project could not be read');
    for (const [done, root] of ordered.entries()) {
      if (stop.aborted) {
        warnings.push(`Stopped after ${done} of ${ordered.length} threads`);
        break;
      }
      chrome.runtime
        .sendMessage({ type: MESSAGE_TYPES.PROJECT_PROGRESS, done, total: ordered.length })
        ?.catch(() => undefined);
      const messages = await readAll({ threadId: root.id });
      if (messages) {
        loaded.push({ root, index: done, messages });
      } else {
        warnings.push('A thread in this project could not be read');
      }
    }

    return () => {
      const threads: ClaudeChannelThread[] = loaded.map(({ root, index, messages }) => ({
        title: threadTitle(root, index),
        pairs: pairsFromChannelMessages(messages, toHtml),
      }));
      return this.projectRead(
        buildChannelConversation(
          info?.name ?? '',
          pairsFromChannelMessages(main, toHtml),
          threads,
          url
        ),
        warnings
      );
    };
  }

  /**
   * Export the conversation.
   *
   * Resolves with a user-facing warning when the export completed but is
   * degraded (see `WARNING_KEYS`), or `undefined` when it is
   * complete. Failures throw.
   */
  async handleExport(request: ExportRequest): Promise<string | undefined> {
    try {
      const { result, conversation, prefs, exporter, warning } = await this.runExportPipeline(
        request,
        'statusExportFailed'
      );

      // Generate filename — the same call the popup's preview makes, so the
      // name it showed is the name that lands on disk.
      const filename = FilenameService.buildFilename(
        prefs,
        FilenameService.getVariablesFromConversation(conversation),
        exporter.extension
      );

      // Download file
      this.downloadFile(result.blob, filename);

      // Save last used format
      await StorageService.setLastExportFormat(request.format);

      return warning;
    } catch (error) {
      console.error(`[${EXTENSION_NAME}] Export failed:`, error);
      throw error;
    }
  }

  /**
   * The read → select → exporter sequence shared by
   * `handleExport` and `handlePrint`, so a fix to warning precedence or the
   * selection guard is made once. Throws locale error keys; the callers own
   * logging and cleanup.
   */
  async runExportPipeline(
    { format, selectedPairIds, allPairsSelected, listLanguage }: ExportRequest,
    failureKey: string,
    /** The title in the site's own chat list, where the page's may still be a generic one. */
    title?: string
  ): Promise<{
    result: { blob: Blob };
    conversation: Conversation;
    prefs: Awaited<ReturnType<typeof StorageService.getUserPreferences>>;
    exporter: NonNullable<Awaited<ReturnType<typeof getExporter>>>;
    warning: string | undefined;
  }> {
    // Re-parse conversation to get latest content (ChatGPT is dynamic SPA).
    // Operate on a local snapshot, not `this.conversation` — a concurrent
    // export/print call must never see or clobber this call's data (lo-08b0).
    // A picked question is found again by its text, and that text can hold a
    // translated note. So read the page in the language the list was made in,
    // even when the setting changed since.
    const language = listLanguage ?? (await StorageService.getLanguagePreference());
    const picked = selectedPairIds && (allPairsSelected ? 'all' : 'some');
    const parsed = await this.readPage(language, picked);

    if (!parsed) {
      console.error(`[${EXTENSION_NAME}] No conversation available`);
      // A locale key, not prose: the popup resolves it with getMessage() so
      // a DOM-drift parse failure is reported as a failure, not silently
      // as `{success: true}` (the caller's catch turns this throw into
      // `{success: false, error}`).
      throw new Error(ERROR_KEYS.NO_CONVERSATION);
    }

    // Stamped now, not at parse time: the file name carries the time, and a
    // cached project parse would otherwise name two exports alike.
    let conversation = {
      ...applySelection(parsed.conversation, parsed.whole ? undefined : selectedPairIds),
      ...(title && { title }),
      exportedAt: new Date(),
    };

    // D-39: a parser-reported read failure is the lowest-priority warning —
    // enrichment and the format-level warning below describe the file more
    // specifically and take precedence if they also fire (see the `??`
    // fallbacks below, which preserve this instead of clobbering it).
    let warning: string | undefined =
      parsed.warning ?? (parsed.warnings?.length ? WARNING_KEYS.PARSER_CONTENT : undefined);

    if (parsed.whole && conversation.pairs.length > (selectedPairIds?.length ?? 0)) {
      warning = WARNING_KEYS.LIST_INCOMPLETE;
    }

    // Check if we have any pairs to export
    if (conversation.pairs.length === 0) {
      throw new Error(ERROR_KEYS.NOTHING_TO_EXPORT);
    }

    // Grok keeps cited pages, diagram sources and times off the page.
    if (conversation.platform === 'grok') {
      const { GrokApiService } = await import('../../core/services/grok-api-service');
      const chat = conversation;
      // In the page's language: it finds a diagram by its translated note.
      const enrichment = await this.inLanguage(language, () => GrokApiService.enrich(chat));
      conversation = enrichment.conversation;
      if (!enrichment.complete) warning = WARNING_KEYS.PARSER_CONTENT;
    }

    // Only the pairs the user left selected in the popup go into the export.
    const pairsToExport = SelectionService.getSelectedPairs(conversation.pairs);
    if (pairsToExport.length === 0) {
      // The popup's selection matched nothing on this fresh re-parse (pairs
      // shifted, or the page changed) — an empty file is a failure, not a
      // degraded success.
      throw new Error(ERROR_KEYS.NOTHING_TO_EXPORT);
    }

    // Get exporter for format
    const exporter = await getExporter(format);
    if (!exporter) {
      throw new Error(ERROR_KEYS.NO_EXPORTER);
    }

    // Get export options from preferences
    const prefs = await StorageService.getUserPreferences();
    const readyPairs = await inlineImages(pairsToExport, format);
    // The exporters run here, so this is what decides the language of the
    // file itself — role names, section headings, dates. Applied per call
    // rather than once at injection: a content script outlives the setting
    // being changed in the popup, and the next export must follow it.
    const exported = await this.inLanguage(await StorageService.getLanguagePreference(), () =>
      exporter.export(conversation, readyPairs, {
        format,
        filename: '',
        showMetaInfo: prefs.showMetaInfo,
        fontScale: prefs.fontScale,
      })
    );

    if (!exported.success || !exported.blob) {
      throw new Error(exported.error || failureKey);
    }
    // A format-level warning (e.g. PDF's fonts can't render this script)
    // takes priority over an enrichment one — it describes the file that's
    // actually about to land on disk / be printed.
    warning = exported.warning ?? warning;

    return { result: { blob: exported.blob }, conversation, prefs, exporter, warning };
  }

  private downloadFile(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  async handlePrint(request: ExportRequest): Promise<string | undefined> {
    const { format } = request;
    // Open the print window synchronously, before any `await` — opening it
    // after the re-parse/API/export awaits below loses the user-gesture
    // context and gets popup-blocked.
    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      throw new Error(ERROR_KEYS.PRINT_POPUP_BLOCKED);
    }
    printWindow.document.write(`<p>${escapeHtml(getMessage('printPreparing'))}</p>`);

    try {
      const { result, conversation, prefs, warning } = await this.runExportPipeline(
        request,
        'statusPrintFailed'
      );
      // "Save as PDF" suggests the print document's <title> as the file name,
      // so it gets the same name the download would have (minus extension).
      const printTitle = FilenameService.buildStem(
        prefs,
        FilenameService.getVariablesFromConversation(conversation)
      );

      // For MD format, convert to clean GitHub-style HTML for printing.
      // Awaited (not a fire-and-forget FileReader callback) so a failure here
      // — a bad blob, or `renderMarkdownToCleanHtml`'s dynamic import/render
      // throwing — propagates to the catch below instead of becoming an
      // unhandled rejection after `{success: true}` has already been sent.
      if (format === 'md') {
        const markdown = await result.blob.text();
        const cleanHtml = await this.renderMarkdownToCleanHtml(markdown, printTitle);
        await this.printBlob(
          printWindow,
          new Blob([cleanHtml], { type: 'text/html' }),
          'html',
          printTitle
        );
      } else {
        // Fill the already-open window and trigger print
        await this.printBlob(printWindow, result.blob, format, printTitle);
      }

      return warning;
    } catch (error) {
      console.error(`[${EXTENSION_NAME}] Print failed:`, error);
      printWindow.close();
      throw error;
    }
  }

  private async printBlob(
    printWindow: Window,
    blob: Blob,
    format: ExportFormat,
    printTitle: string
  ): Promise<void> {
    // PDF is already a printable document, named by the PDF viewer (the one
    // format the filename setting cannot reach).
    if (format === 'pdf') {
      this.navigateAndPrint(printWindow, blob);
      return;
    }
    const text = await blob.text();
    const printHtml =
      format === 'html'
        ? text.replace(/<title>[\s\S]*?<\/title>/, () => `<title>${escapeHtml(printTitle)}</title>`)
        : // Text formats (TXT, JSON) get wrapped in a minimal document first.
          this.wrapInPrintHtml(text, printTitle);
    // The blob: URL shares the chat provider's origin, so strip scripts and
    // event handlers before it is ever navigated to.
    const { sanitizePrintHtml } = await import('./print-sanitize');
    const safeHtml = await sanitizePrintHtml(printHtml);
    this.navigateAndPrint(printWindow, new Blob([safeHtml], { type: 'text/html' }));
  }

  /**
   * Point the pre-opened window at `blob` and raise the print dialog once the
   * document is actually on screen.
   *
   * Polls instead of listening for `load`: navigating a window replaces its
   * inner Window object, so a listener registered on `printWindow` *before*
   * `location.href` is assigned is thrown away with the old Window and never
   * fires. (Verified in Chrome: the blob document loads and `readyState`
   * reaches 'complete', but the listener does not run — which is why the
   * print dialog never appeared.) Reading `printWindow.document` through the
   * WindowProxy on each tick always resolves to the current document.
   */
  private navigateAndPrint(printWindow: Window, blob: Blob): void {
    const url = URL.createObjectURL(blob);
    printWindow.location.href = url;

    const deadline = Date.now() + PRINT_LOAD_TIMEOUT_MS;
    const poll = setInterval(() => {
      let loaded = false;
      try {
        loaded =
          printWindow.location.href === url && printWindow.document.readyState === 'complete';
      } catch {
        // A cross-origin document would make these reads throw; fall through
        // to the deadline rather than throwing on every tick forever.
      }
      // ponytail: print on timeout too — a slow document still beats no
      // dialog, which is what the old fixed 500ms delay effectively assumed.
      if (!loaded && Date.now() < deadline) {
        return;
      }
      clearInterval(poll);
      if (!printWindow.closed) {
        printWindow.print();
      }
      URL.revokeObjectURL(url);
    }, PRINT_POLL_INTERVAL_MS);
  }

  private wrapInPrintHtml(content: string, printTitle: string): string {
    const escapedContent = escapeHtmlText(content);

    return `<!DOCTYPE html>
<html lang="${escapeHtml(getUILanguage())}">
<head>
  <meta charset="UTF-8">
  <title>${escapeHtml(printTitle)}</title>
  <style>
    body {
      font-family: 'Courier New', monospace;
      font-size: 12px;
      line-height: 1.6;
      margin: 2cm;
      white-space: pre-wrap;
      word-wrap: break-word;
    }
    @media print {
      body {
        margin: 0;
      }
    }
  </style>
</head>
<body>${escapedContent}</body>
</html>`;
  }

  /**
   * Render markdown to clean, GitHub-style HTML for printing
   * Uses marked.js library for proper markdown parsing
   */
  private async renderMarkdownToCleanHtml(markdown: string, title: string): Promise<string> {
    // DEAD-1: this used to also dynamically import all of highlight.js
    // (~950 KB / 194 languages) to emit `hljs-*` spans, but the style block
    // below never defined any `.hljs` rule, so every highlighted token
    // rendered identically to plain escaped text anyway. Escaping the code
    // text directly produces the same visible output for a fraction of the
    // weight.
    const [{ Marked }, { requireDoubleTildeStrikethrough }, { MARKDOWN_PRINT_CSS }] =
      await Promise.all([
        import('marked'),
        import('../../core/utils/markdown-options'),
        import('./print-styles'),
      ]);

    // An instance of its own: `use` on the shared `marked` adds up with every print.
    const marked = new Marked({ gfm: true, breaks: false });
    requireDoubleTildeStrikethrough(marked);
    marked.use({
      renderer: {
        code({ text, lang }) {
          // `tabindex="0"` (A11Y-1/#216): a scrollable code block with no
          // focusable target is unreachable by keyboard (WCAG 2.1.1).
          return `<pre tabindex="0"><code class="language-${lang ?? 'plaintext'}">${escapeHtmlText(text)}</code></pre>`;
        },
      },
    });

    // Parse markdown to HTML
    const htmlContent = await marked.parse(markdown);

    return `<!DOCTYPE html>
<html lang="${escapeHtml(getUILanguage())}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
  <style>
${MARKDOWN_PRINT_CSS}
  </style>
</head>
<body>
  <div class="markdown-body">
${sanitizeHtml(htmlContent)}
  </div>
</body>
</html>`;
  }

  getConversation(): Conversation | null {
    return this.conversation;
  }

  getDrift(): DriftReport | undefined {
    return this.drift;
  }
}

window.addEventListener('message', handleFrameToken);

// Initialize content script
const contentScript = new ContentScript();

// Set up message listener for communication with popup
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (isFrameReportMessage(message)) {
    handleFrameReport(message);
    return false;
  }
  void (async () => {
    try {
      if (isGetConversationMessage(message)) {
        // Re-parse conversation to get latest content
        const language = await contentScript.initialize();
        const conversation = contentScript.getConversation();
        const drift = contentScript.getDrift();
        sendResponse({
          success: true,
          // The popup only reads title/meta/pair text and never sends this
          // conversation back (export/print re-parse the page for their own
          // snapshot) -- htmlContent is the largest field per message and
          // pure dead weight across the messaging boundary here.
          data: conversation && {
            ...conversation,
            pairs: conversation.pairs.map((pair) => ({
              ...pair,
              question: { ...pair.question, htmlContent: undefined },
              answer: { ...pair.answer, htmlContent: undefined },
            })),
          },
          language,
          ...(drift && { drift }),
        });
      } else if (isGetDriftSkeletonMessage(message)) {
        // Built here and only here: the popup has no access to the page DOM,
        // and building it lazily means a user who never opens the report view
        // never has one in memory.
        const parser = (await loadDetector())();
        const container = parser
          ? document.querySelector(parser.selectors.conversationContainer)
          : null;
        // Falling back to <body> is deliberate: when canParse() is false, the
        // container selector is exactly what we know least about.
        const root = container ?? document.body;
        sendResponse({
          success: true,
          skeleton: buildSkeleton(root),
          origin: window.location.origin,
        });
      } else if (
        (message as { type?: unknown } | null)?.type === MESSAGE_TYPES.CANCEL_PROJECT_LOAD
      ) {
        contentScript.cancelProjectLoad();
        sendResponse({ success: true });
      } else if (isBulkMessage(message)) {
        const { answerBulkMessage } = await import('./bulk-handler');
        // The list can hold default titles; an export sets its own language.
        await contentScript.inLanguage(
          await StorageService.getLanguagePreference(),
          () => undefined
        );
        sendResponse(
          await answerBulkMessage(message, await loadDetector(), (format, title) =>
            contentScript.runExportPipeline({ format }, 'statusExportFailed', title)
          )
        );
      } else if (isExportConversationMessage(message)) {
        const warning = await contentScript.handleExport(message);
        sendResponse({
          success: true,
          ...(warning && { warning }),
        });
      } else if (isPrintConversationMessage(message)) {
        const warning = await contentScript.handlePrint(message);
        sendResponse({
          success: true,
          ...(warning && { warning }),
        });
      } else {
        sendResponse({
          success: false,
          error: `Unknown message type: ${String((message as { type?: unknown }).type)}`,
        });
      }
    } catch (error) {
      sendResponse({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  })();

  // Return true to indicate we'll send a response asynchronously
  return true;
});
