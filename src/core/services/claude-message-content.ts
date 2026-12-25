/**
 * What one message of Claude's chat API says, as markdown.
 *
 * The page draws file cards, picture galleries, message drafts and published
 * artifacts from tool calls: no text block mentions them. Block shapes measured
 * on 40 live chats, 2026-12-25.
 */

import type {
  ClaudeApiCitation,
  ClaudeApiContent,
  ClaudeApiToolResultContent,
  ClaudeApiToolUseContent,
  WebSearchResult,
} from '../types';
import { getMessage } from '../../shared/i18n';

/** Names that hold markdown characters must read as typed. */
export function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_[\]<>~|$]/g, '\\$&').replace(/\s+/g, ' ');
}

function link(label: string, url: string): string {
  if (!/^https?:\/\//i.test(url)) return escapeMarkdown(label);
  return `[${escapeMarkdown(label)}](<${url.replace(/[<>\s]/g, encodeURIComponent)}>)`;
}

const asText = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The items of a tool's result, as loose records: each tool has its own. */
function itemsOf(result: ClaudeApiToolResultContent | undefined): Record<string, unknown>[] {
  if (!Array.isArray(result?.content)) return [];
  return (result.content as unknown[]).filter(
    (item): item is Record<string, unknown> => typeof item === 'object' && item !== null
  );
}

/** Markdown that a link put in the middle of the line would break: code, tables, links, formulas. */
const FRAGILE_LINE = /^(?: {4}|\t)|[`|$\\<]|\]\(|:\/\//;

/**
 * Where a link for a passage that ends at `end` can go: after the word, or
 * undefined where it would break the markdown around it.
 */
function placeForLink(text: string, end: number): number | undefined {
  let at = text.slice(0, Math.max(end, 0)).trimEnd().length;
  if (at > 0)
    at += /^(?:[\p{L}\p{N}\p{M}\p{Cs}]|[.,](?=\d))*/u.exec(text.slice(at))?.[0].length ?? 0;
  const before = text.slice(0, at);
  const lineEnd = text.indexOf('\n', at);
  const line = text.slice(before.lastIndexOf('\n') + 1, lineEnd < 0 ? undefined : lineEnd);
  const inFence = (before.match(/^\s*(?:```|~~~)/gm)?.length ?? 0) % 2 === 1;
  return inFence || FRAGILE_LINE.test(line) || /^\s*[-=]+\s*$/.test(line) ? undefined : at;
}

/** The text with a link to the source after each passage that cites one, as the page shows it. */
function withCitations(text: string, citations: ClaudeApiCitation[] | null | undefined): string {
  const links = new Map<number | undefined, Set<string>>();
  for (const { url, title, end_index, metadata } of citations ?? []) {
    if (!url || typeof end_index !== 'number') continue;
    const at = placeForLink(text, end_index);
    const label = metadata?.site_name || metadata?.site_domain || title || url;
    links.set(at, (links.get(at) ?? new Set()).add(link(label, url)));
  }
  const listed = (found: Set<string>): string => `(${[...found].join(', ')})`;
  const atEnd = links.get(undefined);
  let cited = text;
  for (const [at, found] of [...links].sort(([a = 0], [b = 0]) => b - a)) {
    if (at !== undefined) cited = `${cited.slice(0, at)} ${listed(found)}${cited.slice(at)}`;
  }
  return atEnd ? `${cited}\n\n${listed(atEnd)}` : cited;
}

function webSearch(
  query: string,
  result: ClaudeApiToolResultContent | undefined
): WebSearchResult | null {
  if (!query) return null;
  const results = itemsOf(result)
    .filter((item) => item.type === 'knowledge' && item.is_missing !== true && asText(item.url))
    .map((item) => {
      const site = (item.metadata ?? {}) as Record<string, unknown>;
      const domain = asText(site.site_domain);
      return {
        title: asText(item.title) || asText(item.url),
        url: asText(item.url),
        ...(domain && { domain }),
      };
    });
  return { query, ...(results.length > 0 && { resultCount: results.length, results }) };
}

/** Pictures found on the web: a link to the page each one is on. */
function gallery(result: ClaudeApiToolResultContent | undefined): string {
  return itemsOf(result)
    .filter((item) => item.type === 'image_gallery' && Array.isArray(item.images))
    .flatMap((item) => item.images as Record<string, unknown>[])
    .map((image) => {
      const url = asText(image.page_url) || asText(image.url);
      return `- ${link(asText(image.title) || asText(image.source) || url, url)}`;
    })
    .join('\n');
}

/** The versions of a message Claude drafted, which only the call itself holds. */
function drafts(input: Record<string, unknown>): string {
  if (!Array.isArray(input.variants)) return '';
  return (input.variants as Record<string, unknown>[])
    .map(({ label, subject, body }) =>
      [label, subject]
        .map(asText)
        .filter(Boolean)
        .map((line) => `**${escapeMarkdown(line)}**`)
        .concat(asText(body))
        .filter(Boolean)
        .join('\n\n')
    )
    .join('\n\n');
}

const ARTIFACT_URL = /https:\/\/claude\.ai\/[\w/-]*artifacts?\/[\w/-]+/;

function publishedArtifact(result: ClaudeApiToolResultContent | undefined): string {
  const url = itemsOf(result)
    .map((item) => ARTIFACT_URL.exec(asText(item.text))?.[0])
    .find(Boolean);
  return url ? link(getMessage('artifactTypeGeneric'), url) : '';
}

export interface MessageContent {
  markdown: string;
  /** The same, with file names as they are: what a reader of the raw text sees. */
  plain: string;
  webSearches: WebSearchResult[];
}

/** Everything in the blocks that the page shows, in order. `fileNames` are the message's own files. */
export function readContent(blocks: ClaudeApiContent[], fileNames: string[]): MessageContent {
  const results = new Map<string, ClaudeApiToolResultContent>();
  for (const block of blocks) {
    if (block.type === 'tool_result' && block.tool_use_id) results.set(block.tool_use_id, block);
  }

  const parts: string[] = [];
  const webSearches: WebSearchResult[] = [];
  const files = new Set(fileNames);

  const readTool = ({ id, name, input }: ClaudeApiToolUseContent): void => {
    // By id: a result can carry another name than its call.
    const result = id ? results.get(id) : undefined;
    const fields = (input ?? {}) as Record<string, unknown>;
    if (name === 'web_search' || name === 'WebSearch') {
      const search = webSearch(asText(fields.query), result);
      if (search) webSearches.push(search);
    } else if (name === 'message_compose_v1') {
      parts.push(drafts(fields));
    } else if (name.endsWith('publish_files') && !result?.is_error) {
      const artifact = publishedArtifact(result);
      if (!parts.includes(artifact)) parts.push(artifact);
    }
    parts.push(gallery(result));
    for (const { path } of result?.file_deliveries ?? []) {
      const file = path?.split('/').pop();
      if (file) files.add(file);
    }
  };

  for (const block of blocks) {
    if (block.type === 'text') parts.push(withCitations(asText(block.text), block.citations));
    else if (block.type === 'tool_use' && !block.hidden_in_chat) readTool(block);
  }

  const names = [...files];
  const withNote = (note: string[]): string =>
    [...parts, note.length > 0 ? getMessage('attachedFiles', note.join(', ')) : '']
      .filter((part) => part.trim())
      .join('\n\n');
  return { markdown: withNote(names.map(escapeMarkdown)), plain: withNote(names), webSearches };
}
