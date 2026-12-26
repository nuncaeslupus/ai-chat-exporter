/**
 * Grok's own API, asked from the page with the user's session.
 *
 * The page does not hold everything: a diagram is only its drawing, the pages
 * an answer cites are behind a button, and the sidebar's chats carry no
 * address. Shapes probed live on grok.com, 2026-12-23. Loaded on demand.
 */

import { getMessage } from '../../shared/i18n';
import type { Conversation, Message, WebSearchResult } from '../types';
import { flattenElementText } from '../utils/dom-text';
import { diagramPlaceholder } from '../parsers/grok/selectors';

const API = 'https://grok.com/rest/app-chat/conversations';
/** The only place the session's cookies are sent for a picture. */
const PICTURES = 'https://assets.grok.com/';
const TIMEOUT_MS = 15_000;
/** Grok returns 60 at most, whatever is asked for. */
const CHATS_PER_PAGE = 60;

interface GrokResponse {
  id: string;
  parentId: string;
  fromUser: boolean;
  message: string;
  createdAt: Date | undefined;
  /** Addresses the answer cites, and the titles of the pages it looked at. */
  cited: string[];
  titles: Map<string, string>;
}

export interface GrokChatPage {
  chats: { id: string; title: string }[];
  nextPageToken: string;
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null;
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const objects = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isObject) : []);
const isWebAddress = (url: string): boolean => /^https?:\/\//.test(url) && URL.canParse(url);

async function request(path: string, body?: unknown): Promise<Json> {
  const response = await fetch(`${API}${path}`, {
    credentials: 'include',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    ...(body !== undefined && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  if (!response.ok) throw new Error(`Grok API request failed: ${response.status}`);
  const data: unknown = await response.json();
  if (!isObject(data)) throw new Error('Unexpected answer from the Grok API');
  return data;
}

function toResponse(raw: Json): GrokResponse {
  const cited: string[] = [];
  for (const card of Array.isArray(raw.cardAttachmentsJson) ? raw.cardAttachmentsJson : []) {
    try {
      const { type, url } = JSON.parse(text(card)) as Json;
      if (type === 'render_inline_citation' && isWebAddress(text(url))) cited.push(text(url));
    } catch {
      // Not a card this can read: the answer's text is still whole.
    }
  }
  const createdAt = new Date(text(raw.createTime));
  return {
    id: text(raw.responseId),
    parentId: text(raw.parentResponseId),
    fromUser: raw.sender === 'human',
    message: text(raw.message),
    createdAt: Number.isNaN(createdAt.getTime()) ? undefined : createdAt,
    cited: [...new Set(cited)],
    titles: new Map(objects(raw.webSearchResults).map((r) => [text(r.url), text(r.title)])),
  };
}

function toSources({ cited, titles }: GrokResponse): WebSearchResult | null {
  if (cited.length === 0) return null;
  return {
    query: getMessage('webSearch'),
    resultCount: cited.length,
    results: cited.map((url) => {
      const domain = new URL(url).hostname.replace(/^www\./, '');
      return { title: titles.get(url) || domain, url, domain };
    }),
  };
}

/** Put the diagrams' sources where the page only had their drawings. */
function fillDiagrams(answer: Message, markdown: string): { answer: Message; complete: boolean } {
  if (!answer.content.includes(diagramPlaceholder())) return { answer, complete: true };
  const sources = [...markdown.matchAll(/^[ \t]*```mermaid[^\n]*\n([\s\S]*?)\n[ \t]*```/gim)].map(
    (match) => match[1] ?? ''
  );
  const html = new DOMParser().parseFromString(answer.htmlContent ?? '', 'text/html');
  const blocks = [...html.querySelectorAll('code.language-mermaid')];
  if (blocks.length !== sources.length) return { answer, complete: false };
  blocks.forEach((block, i) => {
    if (block.textContent === diagramPlaceholder()) block.textContent = sources[i] ?? '';
  });
  // Read again from the page's HTML: the answer's own text may hold the placeholder too.
  const content = flattenElementText(html.body).trim();
  return { answer: { ...answer, content, htmlContent: html.body.innerHTML }, complete: true };
}

async function readPicture(src: string): Promise<string> {
  if (!src.startsWith(PICTURES)) throw new Error('Not a Grok picture');
  const response = await fetch(src, {
    credentials: 'include',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const blob = await response.blob();
  if (!response.ok || !blob.type.startsWith('image/')) throw new Error('No picture');
  return toDataUrl(blob);
}

/** An attached picture's address only works with the session, so embed it. */
async function embedAttached(question: Message): Promise<{ question: Message; complete: boolean }> {
  const media = question.metadata?.media;
  if (!media) return { question, complete: true };
  let complete = true;
  const embedded = await Promise.all(
    media.map(async (item) => {
      if (!isWebAddress(item.src)) return item;
      try {
        return { ...item, src: await readPicture(item.src) };
      } catch {
        complete = false;
        return item;
      }
    })
  );
  return {
    question: { ...question, metadata: { ...question.metadata, media: embedded } },
    complete,
  };
}

/** The same for the pictures Grok made. One from another site stays a link. */
async function embedGenerated(answer: Message): Promise<{ answer: Message; complete: boolean }> {
  const listed = answer.metadata?.images;
  const html = new DOMParser().parseFromString(answer.htmlContent ?? '', 'text/html');
  const drawn = [...html.querySelectorAll('img')].filter((img) => img.src.startsWith(PICTURES));
  const urls = new Set(
    [...drawn, ...(listed ?? [])].map(({ src }) => src).filter((src) => src.startsWith(PICTURES))
  );
  if (urls.size === 0) return { answer, complete: true };
  const read = new Map<string, string>();
  await Promise.all(
    [...urls].map((url) =>
      readPicture(url).then(
        (data) => read.set(url, data),
        () => undefined
      )
    )
  );
  drawn.forEach((img) => {
    img.src = read.get(img.src) ?? img.src;
  });
  return {
    answer: {
      ...answer,
      ...(drawn.length > 0 && { htmlContent: html.body.innerHTML }),
      ...(listed && {
        metadata: {
          ...answer.metadata,
          images: listed.map((image) => ({ ...image, src: read.get(image.src) ?? image.src })),
        },
      }),
    },
    complete: read.size === urls.size,
  };
}

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(reader.result as string);
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error('Could not read the picture'));
    };
    reader.readAsDataURL(blob);
  });
}

/**
 * Whether the export has each question of its branch, up to the last one, once,
 * and no answer the API has is missing from it.
 */
function hasEveryQuestion(conversation: Conversation, byId: Map<string, GrokResponse>): boolean {
  const exported = new Set(conversation.pairs.map((pair) => pair.question.id));
  if (exported.size !== conversation.pairs.length) return false;
  const last = conversation.pairs[conversation.pairs.length - 1];
  let current = byId.get(last?.question.id ?? '');
  if (!last || !current) return false;
  const ends = [last.question.id, last.answer.id];
  if ([...byId.values()].some((r) => r.fromUser && ends.includes(r.parentId))) return false;
  const everyAnswer = conversation.pairs.every(
    ({ question, answer }) =>
      byId.has(answer.id) ||
      (!answer.content && ![...byId.values()].some((r) => r.parentId === question.id))
  );
  if (!everyAnswer) return false;
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    if (current.fromUser && !exported.has(current.id)) return false;
    seen.add(current.id);
    current = byId.get(current.parentId);
  }
  return true;
}

export const GrokApiService = {
  /** `grok.com/c/<id>`, or a project's `?chat=<id>`. */
  conversationIdFrom(url: string): string | null {
    const { pathname, searchParams } = new URL(url);
    const id = /^\/c\/([\w-]+)/.exec(pathname)?.[1] ?? searchParams.get('chat');
    return id && /^[\w-]+$/.test(id) ? id : null;
  },

  /** `complete` is false when the API left out a message it had listed. */
  async fetchResponses(
    conversationId: string
  ): Promise<{ responses: GrokResponse[]; complete: boolean }> {
    const nodes = await request(`/${conversationId}/response-node`);
    if (!Array.isArray(nodes.responseNodes)) throw new Error('Unexpected Grok chat');
    const responseIds = objects(nodes.responseNodes).map((node) => text(node.responseId));
    const loaded = await request(`/${conversationId}/load-responses`, { responseIds });
    if (!Array.isArray(loaded.responses)) throw new Error('Unexpected Grok chat');
    const responses = objects(loaded.responses).map(toResponse);
    const ids = new Set(responses.map(({ id }) => id));
    return { responses, complete: responseIds.every((id) => ids.has(id)) };
  },

  /**
   * Add what the page lacks. `complete` is false when something the export
   * should have is missing from it.
   */
  async enrich(
    conversation: Conversation
  ): Promise<{ conversation: Conversation; complete: boolean }> {
    let byId = new Map<string, GrokResponse>();
    let complete = true;
    const conversationId = this.conversationIdFrom(conversation.url);
    // Without an id this is a page like a shared chat, which the API does not serve.
    if (conversationId) {
      try {
        const loaded = await this.fetchResponses(conversationId);
        byId = new Map(loaded.responses.map((response) => [response.id, response]));
        complete = loaded.complete && hasEveryQuestion(conversation, byId);
      } catch {
        complete = false;
      }
    }

    const pairs = await Promise.all(
      conversation.pairs.map(async (pair) => {
        const asked = byId.get(pair.question.id);
        const answered = byId.get(pair.answer.id);
        const [attached, generated] = await Promise.all([
          embedAttached(pair.question),
          embedGenerated(pair.answer),
        ]);
        const diagrams = fillDiagrams(generated.answer, answered?.message ?? '');
        complete &&= attached.complete && generated.complete && diagrams.complete;
        const sources = answered && toSources(answered);
        return {
          ...pair,
          question: {
            ...attached.question,
            ...(asked?.createdAt && { timestamp: asked.createdAt }),
          },
          answer: {
            ...diagrams.answer,
            ...(answered?.createdAt && { timestamp: answered.createdAt }),
            ...(sources && {
              metadata: { ...diagrams.answer.metadata, webSearches: [sources] },
            }),
          },
        };
      })
    );
    return { conversation: { ...conversation, pairs }, complete };
  },

  /** One page of the account's chats, newest first. */
  async fetchChatPage(pageToken: string): Promise<GrokChatPage> {
    const params = new URLSearchParams({ pageSize: String(CHATS_PER_PAGE) });
    if (pageToken) params.set('pageToken', pageToken);
    const data = await request(`?${params.toString()}`);
    // Read as "no more chats", an answer of another shape would cut the list short.
    const { conversations, nextPageToken } = data;
    const chats = objects(conversations).map((chat) => ({
      id: text(chat.conversationId),
      title: text(chat.title),
    }));
    if (
      !Array.isArray(conversations) ||
      chats.length !== conversations.length ||
      chats.some(({ id }) => !id) ||
      typeof (nextPageToken ?? '') !== 'string'
    ) {
      throw new Error('Unexpected Grok chat list');
    }
    return { chats, nextPageToken: text(nextPageToken) };
  },
};
