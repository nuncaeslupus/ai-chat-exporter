import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';
import { parserRegistry } from '../../../src/core/parsers';
import { PARSER_LOADERS } from '../../../src/core/parsers/load-detector';
import { CHATGPT_PARENT_ORIGINS } from '../../../src/shared/deep-research-relay';
import {
  isPlatformUrl,
  PLATFORM_HOSTS,
  SUPPORTED_PLATFORMS,
  SUPPORTED_URL_PATTERNS,
} from '../../../src/shared/sites';

/** The frame ChatGPT shows a Deep Research report in: not a site of its own. */
const REPORT_FRAME = 'https://*.web-sandbox.oaiusercontent.com/*';

interface Manifest {
  host_permissions: string[];
  content_scripts: { matches: string[] }[];
  web_accessible_resources: { matches: string[] }[];
}

const manifest = (name: string): Manifest =>
  JSON.parse(
    readFileSync(resolve(__dirname, `../../../manifests/manifest.${name}.json`), 'utf-8')
  ) as Manifest;

const sorted = (list: readonly string[]): string[] => [...list].sort();
const sites = sorted(SUPPORTED_URL_PATTERNS);

describe('the list of supported sites', () => {
  it('matches the host permissions', () => {
    expect(sorted(manifest('base').host_permissions)).toEqual(sorted([...sites, REPORT_FRAME]));
  });

  it.each([
    ['base', 'content_scripts', 1],
    ['chrome', 'web_accessible_resources', 2],
    ['firefox', 'web_accessible_resources', 2],
  ] as const)('matches manifest.%s.json %s', (name, key, count) => {
    const lists = manifest(name)
      [key].map((entry) => sorted(entry.matches))
      .filter((matches) => matches.join() !== REPORT_FRAME);
    expect(lists).toEqual(Array.from({ length: count }, () => sites));
  });

  it('has a parser and a loader for every platform', () => {
    expect(sorted([...parserRegistry.keys()])).toEqual(sorted(SUPPORTED_PLATFORMS));
    expect(sorted(Object.keys(PARSER_LOADERS))).toEqual(sorted(SUPPORTED_PLATFORMS));
  });

  it('matches the pages that may hold a Deep Research frame', () => {
    expect(sorted(CHATGPT_PARENT_ORIGINS)).toEqual(
      sorted(PLATFORM_HOSTS.chatgpt.map((host) => `https://${host}`))
    );
  });
});

describe('isPlatformUrl', () => {
  it.each([
    ['https://claude.ai/chat/1', true],
    ['https://www.claude.ai/chat/1', true],
    ['https://claude.ai.example/', false],
    ['https://example.com/?u=https://claude.ai/', false],
    ['https://chatgpt.com/', false],
    ['about:blank', false],
    ['', false],
  ])('%s is a Claude page: %s', (url, expected) => {
    expect(isPlatformUrl('claude', url)).toBe(expected);
  });
});
