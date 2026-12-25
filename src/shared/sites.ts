/**
 * The supported chat sites, and the only place in `src/` that lists their
 * hosts. The manifests are static JSON and repeat them:
 * `tests/unit/shared/sites.test.ts` fails when any copy disagrees.
 */

import type { Platform } from '../core/types';

/** Hosts each platform is served from, the current one first (the popup links to it). */
export const PLATFORM_HOSTS = {
  chatgpt: ['chatgpt.com', 'chat.openai.com'],
  claude: ['claude.ai'],
  gemini: ['gemini.google.com'],
  deepseek: ['chat.deepseek.com'],
  grok: ['grok.com'],
} as const satisfies Record<Platform, readonly [string, ...string[]]>;

export const SUPPORTED_PLATFORMS = Object.keys(PLATFORM_HOSTS) as Platform[];

export const SUPPORTED_HOSTS: string[] = Object.values(PLATFORM_HOSTS).flat();

/** The hosts as extension match patterns, as the manifests spell them. */
export const SUPPORTED_URL_PATTERNS = SUPPORTED_HOSTS.map((host) => `https://${host}/*`);

/** The platform served at exactly this address, or null. */
export function platformForUrl(url: string | undefined): Platform | null {
  if (!url) return null;
  try {
    const { hostname } = new URL(url);
    return (
      SUPPORTED_PLATFORMS.find((id) =>
        (PLATFORM_HOSTS[id] as readonly string[]).includes(hostname)
      ) ?? null
    );
  } catch {
    return null;
  }
}

/** Whether a page address belongs to the platform, with or without `www.`. */
export function isPlatformUrl(platform: Platform, url: string): boolean {
  return platformForUrl(url.replace(/^(https?:\/\/)www\./, '$1')) === platform;
}
