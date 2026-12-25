/**
 * Service for handling Claude API data
 * Extracts artifact content from Claude API responses
 */

import type {
  ClaudeApiConversationResponse,
  ClaudeApiRequest,
  ClaudeApiChatMessage,
  ClaudeApiContent,
  ClaudeApiFile,
  Artifact,
  Message,
  QAPair,
} from '../types';
import { isArtifactContent } from '../types';
import type { MessageResponse } from '../../shared/messages';
import { getMessage } from '../../shared/i18n';
import { uploadedImagesNote } from '../utils/notes';
import { readContent } from './claude-message-content';
import type { MarkdownToHtml } from '../utils/markdown-to-html';
import type { ClaudeChatName, ClaudeProjectSummary } from './claude-project-service';

/** The slice of Claude's `__NEXT_DATA__` blob this service reads. */
interface NextData {
  props?: {
    pageProps?: {
      organizationId?: string;
      selectedOrganization?: { uuid?: string };
    };
  };
}

const asString = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * Reads conversations from Claude's API
 */
export class ClaudeApiService {
  /**
   * Resolved organization IDs, keyed by document instance. `extractIdsFromPage`
   * runs on every export and print click in the same page session, so without
   * this the full-document HTML fallback below (step 6) would re-serialize the
   * whole page every time.
   */
  private static organizationIdCache = new WeakMap<Document, string | null>();

  /**
   * Organization id resolved via `resolveOrganizationId` (cookie or API),
   * keyed by document instance for the same session-scoping reason as
   * `organizationIdCache` above: without it, every export/print click in the
   * page session would re-read the cookie and re-hit `GET /api/organizations`.
   */
  private static apiOrganizationIdCache = new WeakMap<Document, string | null>();

  /**
   * Extract organization ID from DOM
   * Claude stores the org ID in various places in the page
   */
  static extractOrganizationId(document: Document): string | null {
    if (this.organizationIdCache.has(document)) {
      return this.organizationIdCache.get(document) ?? null;
    }

    const organizationId = this.findOrganizationId(document);
    this.organizationIdCache.set(document, organizationId);
    return organizationId;
  }

  /**
   * Checks are ordered cheapest-first. Step 6 (full-document HTML scrape) is
   * a last resort: it serializes the entire page, which is multi-MB and
   * synchronous on a long conversation, so it must only run once every
   * cheaper source below has failed.
   *
   * D-25: a live, signed-in capture showed all six of these failing —
   * `__NEXT_DATA__`, `data-organization-id`, the `/api/{uuid}/files/` image
   * pattern, and all three `organization*` regexes are simply absent from the
   * current page, and the localStorage key Claude's own bundle reads is
   * `lastActiveOrg`, not the `lastOrganizationId` step 2 checks below. This is
   * now only the last-resort fallback behind `resolveOrganizationId` (cookie,
   * then API) — kept as-is rather than pruned, in case an older/different
   * Claude UI still populates one of these. Don't re-add strategies here
   * without fresh evidence they fire on a current page.
   */
  private static findOrganizationId(document: Document): string | null {
    // Try multiple approaches to find the organization ID

    // 1. Check for next.js data
    const nextData = document.getElementById('__NEXT_DATA__');
    if (nextData?.textContent) {
      try {
        const data = JSON.parse(nextData.textContent) as NextData;

        // Navigate through potential paths where org ID might be
        if (data?.props?.pageProps?.organizationId) {
          return data.props.pageProps.organizationId;
        }
        if (data?.props?.pageProps?.selectedOrganization?.uuid) {
          return data.props.pageProps.selectedOrganization.uuid;
        }
      } catch (error) {
        console.warn('[Claude API Service] Failed to parse __NEXT_DATA__:', error);
      }
    }

    // 2. Check for org ID in localStorage (Claude might store it there)
    try {
      const storedOrgId = localStorage.getItem('lastOrganizationId');
      if (storedOrgId) {
        return storedOrgId;
      }
    } catch (error) {
      console.warn('[Claude API Service] localStorage not accessible:', error);
    }

    // 3. Check URL parameters (some Claude URLs include org ID)
    const urlParams = new URLSearchParams(window.location.search);
    const orgIdParam = urlParams.get('orgId') || urlParams.get('organizationId');
    if (orgIdParam) {
      return orgIdParam;
    }

    // 4. Check for React props in DOM elements
    const allElements = document.querySelectorAll('[data-organization-id]');
    for (const element of allElements) {
      const orgId = element.getAttribute('data-organization-id');
      if (orgId) {
        return orgId;
      }
    }

    // 5. Check for org ID in image/file URLs (Claude uses /api/{orgId}/files/... pattern)
    const images = document.querySelectorAll('img[src^="/api/"]');
    for (const img of images) {
      const src = img.getAttribute('src');
      if (src) {
        const apiMatch = /^\/api\/([a-f0-9-]{36})\//.exec(src);
        if (apiMatch?.[1]) {
          return apiMatch[1];
        }
      }
    }

    // 6. Last resort: check for organization ID in page HTML (often in script
    // tags or meta tags; Claude sends org ID in Statsig analytics). This
    // serializes the entire document, so it only runs once every cheap
    // source above has failed.
    const htmlContent = document.documentElement.innerHTML;

    const patterns = [
      /"organizationID":"([a-f0-9-]{36})"/i,
      /"organizationUUID":"([a-f0-9-]{36})"/i,
      /"organization_id":"([a-f0-9-]{36})"/i,
    ];

    for (const pattern of patterns) {
      const match = htmlContent.match(pattern);
      if (match?.[1]) {
        return match[1];
      }
    }

    console.warn('[Claude API Service] Could not find organization ID in DOM');
    return null;
  }

  /**
   * `lastActiveOrg=<uuid>`, read straight off `document.cookie`. Verified
   * against the live service: the cookie is present on a signed-in page and
   * its value is a bare uuid, no prefix or encoding. Tried first: it is
   * same-origin, synchronous, needs no extra host permission and no network
   * round trip, and — unlike every other source here — it names the *active*
   * organization outright instead of requiring a pick among several.
   *
   * The value is still URI-decoded and searched for a uuid substring rather
   * than assumed to equal the whole cookie value — cheap insurance so a
   * future format change degrades to the API fallback instead of building a
   * broken conversation-API URL.
   */
  private static readonly UUID_PATTERN =
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

  private static readOrganizationIdFromCookie(document: Document): string | null {
    const match = /(?:^|;\s*)lastActiveOrg=([^;]+)/.exec(document.cookie);
    if (!match?.[1]) {
      return null;
    }
    const value = decodeURIComponent(match[1]);
    return this.UUID_PATTERN.exec(value)?.[0] ?? null;
  }

  /**
   * Resolve the organization ID from the `lastActiveOrg` cookie, then
   * `GET /api/organizations` (proxied through the background worker, which
   * already holds the claude.ai session cookies for the existing
   * conversation-data fetch), instead of scraping the page. Falls back to the
   * DOM scrape (`findOrganizationId`) when neither resolves — strictly
   * additive, so a page where scraping still works is unaffected.
   *
   * Cached per document/session once the API has answered (even with no match),
   * so a successful lookup costs at most one cookie read + one network call per
   * page session. A failed call is retried on the next export.
   *
   * The API response shape is unverified against the live service from this
   * environment. Confirmed live: `uuid` (string) is the conversation-API
   * organization id; `id` is a *number*, not a uuid, and is never used for
   * this. `parseOrganizations` tolerates a bare array or
   * `{ organizations: [...] }` / `{ data: [...] }`.
   */
  private static async resolveOrganizationId(document: Document): Promise<string | null> {
    if (this.apiOrganizationIdCache.has(document)) {
      return this.apiOrganizationIdCache.get(document) ?? null;
    }

    const cookieOrganizationId = this.readOrganizationIdFromCookie(document);
    if (cookieOrganizationId) {
      this.apiOrganizationIdCache.set(document, cookieOrganizationId);
      return cookieOrganizationId;
    }

    let resolved: string | null = null;
    // Only an answer is cached, never a failure: one service-worker restart or
    // network blip must not disable API resolution until the page reloads.
    let answered = false;
    try {
      const response = await chrome.runtime.sendMessage<unknown, MessageResponse<unknown>>({
        type: 'fetch_claude_organizations',
      });

      if (response.success && response.data) {
        resolved = this.pickOrganizationId(this.parseOrganizations(response.data), document);
        answered = true;
      }
    } catch (error) {
      console.warn('[Claude API Service] Failed to fetch organizations from API:', error);
    }

    if (answered) this.apiOrganizationIdCache.set(document, resolved);
    return resolved;
  }

  /** One entry of the (unverified) `GET /api/organizations` response this service reads. */
  private static parseOrganizations(
    data: unknown
  ): { uuid: string; parentOrganizationUuid: string | null }[] {
    const list = Array.isArray(data)
      ? data
      : ((data as { organizations?: unknown; data?: unknown } | null)?.organizations ??
        (data as { organizations?: unknown; data?: unknown } | null)?.data);

    if (!Array.isArray(list)) {
      return [];
    }

    const organizations: { uuid: string; parentOrganizationUuid: string | null }[] = [];
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') {
        continue;
      }
      // Confirmed live: `uuid` is the string id this service needs; `id` is a
      // number and would build an invalid API URL, so it is never accepted
      // as a substitute.
      const uuid = (entry as { uuid?: unknown }).uuid;
      if (typeof uuid !== 'string' || !uuid) {
        continue;
      }
      const parentUuid = (entry as { parent_organization_uuid?: unknown }).parent_organization_uuid;
      organizations.push({
        uuid,
        parentOrganizationUuid: typeof parentUuid === 'string' && parentUuid ? parentUuid : null,
      });
    }
    return organizations;
  }

  /**
   * A Team/Enterprise account can genuinely belong to several organizations
   * (confirmed live: this is not a hypothetical edge case), and nothing in
   * the response is a documented "this one is active" flag. So, in order:
   *
   * 1. Prefer whichever candidate the DOM scrape independently agrees with
   *    — a real signal already computed for the fallback path.
   * 2. Otherwise prefer a top-level organization (no `parent_organization_uuid`)
   *    over a sub-organization, on the reasoning that a sub-org is more
   *    likely a team workspace than the account being exported from. This is
   *    unverified — the field's exact semantics have not been confirmed —
   *    and used only when it narrows the field to exactly one candidate.
   * 3. Otherwise fall back to the first entry and say so with a warning,
   *    rather than silently guessing.
   */
  private static pickOrganizationId(
    organizations: { uuid: string; parentOrganizationUuid: string | null }[],
    document: Document
  ): string | null {
    if (organizations.length === 0) {
      return null;
    }
    if (organizations.length === 1) {
      return organizations[0]?.uuid ?? null;
    }

    const domOrganizationId = this.findOrganizationId(document);
    if (domOrganizationId && organizations.some((org) => org.uuid === domOrganizationId)) {
      return domOrganizationId;
    }

    const rootOrganizations = organizations.filter((org) => !org.parentOrganizationUuid);
    if (rootOrganizations.length === 1) {
      return rootOrganizations[0]?.uuid ?? null;
    }

    console.warn(
      '[Claude API Service] Multiple organizations returned and none could be disambiguated; using the first.'
    );
    return organizations[0]?.uuid ?? null;
  }

  /**
   * Extract conversation ID and organization ID from Claude page
   */
  static async extractIdsFromPage(
    url: string,
    document: Document
  ): Promise<ClaudeApiRequest | null> {
    try {
      const urlObj = new URL(url);

      // Example URL: https://claude.ai/chat/00000000-0000-4000-8000-000000000000
      const pathMatch = /\/chat\/([a-f0-9-]+)/.exec(urlObj.pathname);
      if (!pathMatch?.[1]) {
        console.warn('[Claude API Service] Could not extract conversation ID from URL:', url);
        return null;
      }

      const conversationId = pathMatch[1];
      const organizationId =
        (await this.resolveOrganizationId(document)) ?? this.extractOrganizationId(document);

      if (!organizationId) {
        console.warn(
          '[Claude API Service] Organization ID not found. The chat will be read from the page.'
        );
        return null;
      }

      return { organizationId, conversationId };
    } catch (error) {
      console.error('[Claude API Service] Error extracting IDs:', error);
      return null;
    }
  }

  /** The organization id for API calls from this page, however it resolves. */
  static async organizationIdFor(document: Document): Promise<string | null> {
    return (await this.resolveOrganizationId(document)) ?? this.extractOrganizationId(document);
  }

  /** Every pair of a conversation, on the branch the user last viewed. */
  static pairsFromApi(apiData: ClaudeApiConversationResponse, toHtml: MarkdownToHtml): QAPair[] {
    return this.buildPairs(this.activeBranch(apiData).chat_messages, toHtml);
  }

  /**
   * Whether the response holds the whole chat. The API has sent some chats
   * without their questions (seen live 2026-12-18): the page is better then.
   */
  static isReadable(apiData: ClaudeApiConversationResponse): boolean {
    const messages = this.activeBranch(apiData).chat_messages;
    return messages[0]?.sender === 'human' && messages.some(({ sender }) => sender === 'assistant');
  }

  /**
   * One read of a new-style project (channel): its name, or a page of its
   * main timeline, thread roots or one thread. See `handleClaudeChannelFetch`.
   */
  static async fetchChannel(request: {
    channelId: string;
    threadId?: string;
    cursor?: string;
    name?: boolean;
    roots?: boolean;
  }): Promise<unknown> {
    try {
      const response = await chrome.runtime.sendMessage<unknown, MessageResponse>({
        type: 'fetch_claude_channel',
        data: request,
      });
      return response.success ? response.data : null;
    } catch (error) {
      console.error('[Claude API Service] Error fetching channel:', error);
      return null;
    }
  }

  /** A classic project's name, instructions, chat list and file names. */
  static async fetchProject(request: {
    organizationId: string;
    projectId: string;
  }): Promise<ClaudeProjectSummary | null> {
    try {
      const response = await chrome.runtime.sendMessage<
        unknown,
        MessageResponse<ClaudeProjectSummary>
      >({ type: 'fetch_claude_project', data: request });
      return response.success && response.data ? response.data : null;
    } catch (error) {
      console.error('[Claude API Service] Error fetching project:', error);
      return null;
    }
  }

  /** One page of the account's chats, from the `offset`th on; null when the read failed. */
  static async fetchChatPage(request: {
    organizationId: string;
    offset: number;
  }): Promise<ClaudeChatName[] | null> {
    try {
      const response = await chrome.runtime.sendMessage<unknown, MessageResponse<ClaudeChatName[]>>(
        { type: 'fetch_claude_chats', data: request }
      );
      return response.success && response.data ? response.data : null;
    } catch (error) {
      console.error('[Claude API Service] Error fetching the chat list:', error);
      return null;
    }
  }

  /**
   * Fetch conversation data from Claude API via background script
   */
  static async fetchConversationData(
    request: ClaudeApiRequest
  ): Promise<ClaudeApiConversationResponse | null> {
    try {
      const response = await chrome.runtime.sendMessage<
        unknown,
        MessageResponse<ClaudeApiConversationResponse>
      >({
        type: 'fetch_claude_api_data',
        data: request,
      });

      if (!response.success || !response.data) {
        console.error('[Claude API Service] Failed to fetch data:', response.error);
        return null;
      }

      return response.data;
    } catch (error) {
      console.error('[Claude API Service] Error fetching conversation data:', error);
      return null;
    }
  }

  /** The artifacts written in one message, with their contents. */
  private static extractArtifacts(message: ClaudeApiChatMessage): Artifact[] {
    const artifacts: Artifact[] = [];

    // Look for artifact tool use in content
    for (const content of message.content || []) {
      if (isArtifactContent(content)) {
        const input = content.input;
        // Not every call that carries contents says of what kind.
        const mime = asString(input.type);

        // Map Claude API artifact type to our artifact type
        // The chain below ends in an `else`, so every path assigns before
        // this is read -- an initializer here is dead (ESLint 10's
        // `no-useless-assignment`).
        let type: string;
        let language: string | undefined;

        if (mime.includes('svg')) {
          type = 'image';
          language = 'svg';
        } else if (mime.includes('html')) {
          // Pure HTML files
          if (input.language === 'react' || mime.includes('vnd.ant.react')) {
            // React/JSX artifacts
            type = 'react';
            language = 'tsx';
          } else {
            // Plain HTML
            type = 'react'; // Keep type as 'react' for backwards compatibility
            language = 'html';
          }
        } else if (mime.includes('vnd.ant.react')) {
          type = 'react';
          language = 'tsx';
        } else if (mime.includes('markdown')) {
          type = 'document';
          language = 'markdown';
        } else if (input.language === 'mermaid') {
          type = 'diagram';
          language = 'mermaid';
        } else {
          type = 'code';
          language = input.language;
        }

        artifacts.push({
          type,
          title: asString(input.title) || getMessage('untitledArtifact'),
          ...(language && { language }),
          content: input.content,
          typeLabel: this.getTypeLabelFromType(type),
        });
      }
    }

    return artifacts;
  }

  /**
   * Get a human-readable type label from artifact type
   */
  private static getTypeLabelFromType(type: string): string {
    const keyMap: Record<string, string> = {
      image: 'artifactTypeImage',
      react: 'artifactTypeReact',
      document: 'artifactTypeDocument',
      diagram: 'artifactTypeDiagram',
      code: 'artifactTypeCode',
    };

    return getMessage(keyMap[type] ?? 'artifactTypeGeneric');
  }

  /** An API `created_at` as a Date, or undefined when it is absent or unparseable. */
  private static parseApiTime(iso?: string): Date | undefined {
    if (!iso) return undefined;
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? undefined : date;
  }

  /** Build a `Message` from the API's own: several for one long reply (see `buildPairs`). */
  private static buildMessage(
    apiMessages: ClaudeApiChatMessage[],
    role: 'user' | 'assistant',
    toHtml: MarkdownToHtml
  ): Message {
    const first = apiMessages[0];
    const timestamp = this.parseApiTime(first?.created_at);
    const files = apiMessages.flatMap((message) => message.files ?? []);
    const images = files.flatMap((file) => this.imageOf(file) ?? []);
    const attachments = apiMessages.flatMap((message) => message.attachments ?? []);
    const names = [...files.filter((file) => !this.imageOf(file)), ...attachments]
      .map((file) => file.file_name ?? '')
      .filter(Boolean);
    // `text` is the documented field, but it was empty on every message of two
    // live surveys (2026-07-31, 2026-12-25): the words are in the blocks.
    const blocks = apiMessages.flatMap((message): ClaudeApiContent[] => [
      ...(message.text ? [{ type: 'text' as const, text: message.text }] : []),
      ...(message.content ?? []).filter((block) => !message.text || block.type !== 'text'),
    ]);
    const { markdown, plain, webSearches } = readContent(blocks, names);
    // A long paste becomes an attachment without a name: these are the user's words too.
    const pasted = attachments
      .filter((file) => !file.file_name)
      .map((file) => file.extracted_content ?? '');
    const withPastes = (text: string): string => [text, ...pasted].filter(Boolean).join('\n\n');
    const text = withPastes(markdown);
    const artifacts = apiMessages.flatMap((message) => this.extractArtifacts(message));

    const metadata = {
      ...(images.length > 0 && { images }),
      ...(artifacts.length > 0 && { artifacts }),
      ...(webSearches.length > 0 && { webSearches }),
    };
    return {
      id: first?.uuid ?? '',
      role,
      content: withPastes(plain) || (images.length > 0 ? uploadedImagesNote(images) : ''),
      // The API sends markdown source; without HTML, exporters print it as is.
      ...(text && { htmlContent: toHtml(text, { breaks: role === 'user' }) }),
      ...(timestamp && { timestamp }),
      ...(Object.keys(metadata).length > 0 && { metadata }),
    };
  }

  /** A picture of a message, or null for any other file. */
  private static imageOf(
    file: ClaudeApiFile
  ): { src: string; alt?: string; width?: number; height?: number } | null {
    if (file.file_kind !== 'image' || !file.preview_url?.startsWith('/')) return null;
    const { image_width: width, image_height: height } = file.preview_asset ?? {};
    return {
      src: new URL(file.preview_url, 'https://claude.ai').href,
      ...(file.file_name && { alt: file.file_name }),
      ...(width && { width }),
      ...(height && { height }),
    };
  }

  /**
   * Walk the messages in order, pairing each question with the reply after it.
   * Never zip two lists by position: senders do not strictly alternate (seen in
   * 36% of the chats of one survey), and that puts answers under the wrong question.
   */
  private static buildPairs(messages: ClaudeApiChatMessage[], toHtml: MarkdownToHtml): QAPair[] {
    const turns: { human: ClaudeApiChatMessage; replies: ClaudeApiChatMessage[] }[] = [];
    for (const message of messages) {
      const turn = turns.at(-1);
      if (message.sender === 'human') {
        turns.push({ human: message, replies: [] });
      } else if (
        turn &&
        // The page shows a reply that goes on in further messages as one. Without
        // the link to the one before, it is another version of the same reply.
        (turn.replies.length === 0 || message.parent_message_uuid === turn.replies.at(-1)?.uuid)
      ) {
        turn.replies.push(message);
      }
    }
    // A last question without a reply yet is a turn in progress.
    if (turns.at(-1)?.replies.length === 0) turns.pop();

    return turns.map(({ human, replies }, index) => {
      const id = replies[0]?.uuid ?? `${human.uuid}-unanswered`;
      return {
        id,
        index,
        question: this.buildMessage([human], 'user', toHtml),
        answer:
          replies.length > 0
            ? this.buildMessage(replies, 'assistant', toHtml)
            : { id, role: 'assistant', content: '' },
        selected: true,
      };
    });
  }

  /**
   * Restrict a `tree=True` response to the branch the page is showing: walk
   * from `current_leaf_message_uuid` up through `parent_message_uuid`. The DOM
   * only ever holds that branch, so counting every branch's messages (an
   * edited prompt, a regenerated answer) made the positional match fail.
   * Without a usable leaf or parent links the response is returned as-is.
   */
  private static activeBranch(
    apiData: ClaudeApiConversationResponse
  ): ClaudeApiConversationResponse {
    const leaf = apiData.current_leaf_message_uuid;
    if (!leaf) return apiData;
    const byUuid = new Map(apiData.chat_messages.map((m) => [m.uuid, m]));
    const branch: ClaudeApiChatMessage[] = [];
    const seen = new Set<string>();
    let current = byUuid.get(leaf);
    while (current && !seen.has(current.uuid)) {
      seen.add(current.uuid);
      branch.push(current);
      current = current.parent_message_uuid ? byUuid.get(current.parent_message_uuid) : undefined;
    }
    // A leaf with no parent links yields a one-message "branch": that is not a
    // branch, it is missing data, so leave the response untouched.
    if (branch.length === 0 || (branch.length === 1 && apiData.chat_messages.length > 1)) {
      return apiData;
    }
    return { ...apiData, chat_messages: branch.reverse() };
  }
}
