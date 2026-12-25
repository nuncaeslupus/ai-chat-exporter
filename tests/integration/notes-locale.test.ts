/**
 * The notes parsers write into a chat ("[Uploaded images: ...]", a default
 * title) follow the language the user chose, like the exporters' own labels.
 */
import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { ChatGPTParser } from '../../src/core/parsers/chatgpt/parser';
import { ClaudeParser } from '../../src/core/parsers/claude/parser';
import { DeepSeekParser } from '../../src/core/parsers/deepseek/parser';
import { GeminiParser } from '../../src/core/parsers/gemini/parser';
import { GrokParser } from '../../src/core/parsers/grok/parser';
import { StructuredMarkdownExporter } from '../../src/core/exporters/structured-md-exporter';
import {
  buildChannelConversation,
  threadTitle,
} from '../../src/core/services/claude-channel-service';
import { buildProjectConversation } from '../../src/core/services/claude-project-service';
import { imageNote, uploadedImagesNote } from '../../src/core/utils/notes';
import type { QAPair } from '../../src/core/types';
import { useLocaleMessages } from '../utils/locale-messages';

const FIXTURES = 'tests/fixtures/dom-snapshots';
const PROVIDERS = {
  chatgpt: { Parser: ChatGPTParser, url: 'https://chatgpt.com/c/fixture' },
  claude: { Parser: ClaudeParser, url: 'https://claude.ai/chat/fixture' },
  gemini: { Parser: GeminiParser, url: 'https://gemini.google.com/app/fixture' },
  deepseek: { Parser: DeepSeekParser, url: 'https://chat.deepseek.com/a/chat/s/fixture' },
  grok: { Parser: GrokParser, url: 'https://grok.com/c/fixture' },
};
const ENGLISH =
  /\[Web Search|Found \d+ results|\[?Uploaded images|Untitled Artifact|(ChatGPT|Claude|Gemini|DeepSeek|Grok) Conversation|Canvas Content|\[Generated Image\]|\[Image\b|rendered in an embedded|Attached (picture|file)|Attached: |live preview on Gemini|\(\w+ mode\)|\[Diagram\]/i;

/** Everything a parse produced, plus the file made from it. */
async function output(provider: keyof typeof PROVIDERS, file: string): Promise<string> {
  const { Parser, url } = PROVIDERS[provider];
  const html = readFileSync(join(FIXTURES, provider, file), 'utf8');
  const { conversation } = new Parser(new JSDOM(html, { url }).window.document).parse();
  if (!conversation) return '';
  const { blob } = await new StructuredMarkdownExporter().export(conversation, conversation.pairs, {
    format: 'md',
    filename: 'x',
    showMetaInfo: true,
  });
  const text = await new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(reader.result as string);
    };
    reader.readAsText(blob!);
  });
  return `${JSON.stringify(conversation)}\n${text}`;
}

describe('notes written by the parsers follow the chosen language (#445)', () => {
  const cases = (Object.keys(PROVIDERS) as (keyof typeof PROVIDERS)[]).flatMap((provider) =>
    readdirSync(join(FIXTURES, provider))
      .filter((file) => file.endsWith('.html'))
      .map((file) => [provider, file] as const)
  );

  it('leaves no English note in any fixture read in Spanish', async () => {
    let inEnglish = 0;
    for (const [provider, file] of cases) {
      useLocaleMessages('en');
      if (ENGLISH.test(await output(provider, file))) inEnglish += 1;
      useLocaleMessages('es');
      expect(ENGLISH.exec(await output(provider, file))?.[0], `${provider}/${file}`).toBe(
        undefined
      );
    }
    // The fixtures do hold such notes, so the check above can fail.
    expect(inEnglish).toBeGreaterThan(3);
  });

  it('writes the notes no fixture holds in Spanish too', async () => {
    useLocaleMessages('es');
    const pair = (content: string): QAPair => ({
      id: content,
      index: 0,
      question: { id: 'q', role: 'user', content },
      answer: { id: 'a', role: 'assistant', content: 'A' },
      selected: true,
    });
    const project = buildProjectConversation(
      { name: 'P', instructions: 'Breve.', chats: [], files: ['a.pdf'] },
      [
        { name: '', pairs: [pair('uno')] },
        { name: '', pairs: [pair('dos')] },
      ],
      'https://claude.ai/project/x'
    );
    expect(project.pairs.map((p) => p.section)).toEqual([
      'Instrucciones del proyecto',
      'Índice',
      'Chat 1',
      'Chat 2',
    ]);
    expect(project.pairs[0]?.answer.content).toContain('Archivos de conocimiento:');

    const channel = buildChannelConversation(
      'P',
      [pair('uno')],
      [{ title: threadTitle(undefined, 2), pairs: [pair('dos')] }],
      'https://claude.ai/code/project/x'
    );
    expect(channel.pairs.map((p) => p.section)).toEqual(['Índice', 'Chat principal', 'Hilo 3']);

    expect(imageNote()).toBe('[Imagen]');
    expect(uploadedImagesNote([{ alt: 'gato' }, {}])).toBe('[Imágenes subidas: gato, Imagen]');
  });
});
