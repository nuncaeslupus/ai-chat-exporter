/**
 * Rating ask: the right store per browser, never on the first export, and
 * never again once rated or dismissed twice.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  CHROME_REVIEW_URL,
  EDGE_LISTING_URL,
  FIREFOX_REVIEW_URL,
  RATE_PROMPT_KEY,
  RATE_PROMPT_SNOOZE_MS,
  RATE_PROMPT_THRESHOLD,
  dismissRatePrompt,
  finishRatePrompt,
  getRatePromptState,
  recordSuccessfulExport,
  reviewUrl,
  shouldShowRatePrompt,
} from '../../../src/shared/rating';

let store: Record<string, unknown>;

beforeEach(() => {
  store = {};
  Object.assign(chrome.storage.local, {
    get: (key: string) => Promise.resolve(key in store ? { [key]: store[key] } : {}),
    set: (items: Record<string, unknown>) => {
      Object.assign(store, items);
      return Promise.resolve();
    },
  });
});

describe('reviewUrl', () => {
  it('sends Firefox users to addons.mozilla.org', () => {
    expect(reviewUrl('moz-extension://abc/')).toBe(FIREFOX_REVIEW_URL);
  });

  it('sends Chrome and other Chromium users to the Chrome Web Store', () => {
    expect(reviewUrl('chrome-extension://abc/')).toBe(CHROME_REVIEW_URL);
  });

  it('sends Edge users to the store they installed from', () => {
    const edge = 'Mozilla/5.0 Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0';
    expect(reviewUrl('chrome-extension://abc/popup/popup.html', edge)).toBe(
      `${EDGE_LISTING_URL}abc`
    );
    const chromeId = CHROME_REVIEW_URL.split('/').at(-2) ?? '';
    expect(reviewUrl(`chrome-extension://${chromeId}/popup/popup.html`, edge)).toBe(
      CHROME_REVIEW_URL
    );
  });

  it('points at the review pages of the published listings', () => {
    expect(CHROME_REVIEW_URL).toMatch(
      /^https:\/\/chromewebstore\.google\.com\/detail\/.+\/reviews$/
    );
    expect(FIREFOX_REVIEW_URL).toMatch(/^https:\/\/addons\.mozilla\.org\/.+\/reviews\/$/);
  });
});

describe('rate prompt state', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('stays hidden on a fresh install', async () => {
    expect(shouldShowRatePrompt(await getRatePromptState())).toBe(false);
  });

  it(`shows after ${String(RATE_PROMPT_THRESHOLD)} successful exports`, async () => {
    for (let i = 1; i < RATE_PROMPT_THRESHOLD; i++) await recordSuccessfulExport();
    expect(shouldShowRatePrompt(await getRatePromptState())).toBe(false);
    await recordSuccessfulExport();
    expect(shouldShowRatePrompt(await getRatePromptState())).toBe(true);
  });

  it('asks once more two weeks after the first dismissal, and never after the second', async () => {
    vi.useFakeTimers();
    for (let i = 0; i < RATE_PROMPT_THRESHOLD; i++) await recordSuccessfulExport();
    await dismissRatePrompt();
    await recordSuccessfulExport();
    vi.advanceTimersByTime(RATE_PROMPT_SNOOZE_MS - 1);
    expect(shouldShowRatePrompt(await getRatePromptState())).toBe(false);
    vi.advanceTimersByTime(1);
    expect(shouldShowRatePrompt(await getRatePromptState())).toBe(true);
    await dismissRatePrompt();
    vi.advanceTimersByTime(10 * RATE_PROMPT_SNOOZE_MS);
    expect(shouldShowRatePrompt(await getRatePromptState())).toBe(false);
  });

  it('counts two dismissals in a row as one', async () => {
    await dismissRatePrompt();
    await dismissRatePrompt();
    expect((await getRatePromptState()).done).toBe(false);
  });

  it('never asks on the first export', () => {
    expect(RATE_PROMPT_THRESHOLD).toBeGreaterThan(1);
  });

  it('never shows again once rated', async () => {
    for (let i = 0; i < RATE_PROMPT_THRESHOLD; i++) await recordSuccessfulExport();
    await finishRatePrompt();
    await recordSuccessfulExport();
    expect(shouldShowRatePrompt(await getRatePromptState())).toBe(false);
    expect(store[RATE_PROMPT_KEY]).toMatchObject({ done: true });
  });

  it('treats unreadable storage as "do not ask"', async () => {
    Object.assign(chrome.storage.local, { get: () => Promise.reject(new Error('boom')) });
    expect(shouldShowRatePrompt(await getRatePromptState())).toBe(false);
  });
});

describe('popup markup', () => {
  const html = readFileSync(resolve(__dirname, '../../../src/extension/popup/popup.html'), 'utf-8');
  document.body.innerHTML = html.replace(/[\s\S]*<body>/, '').replace(/<\/body>[\s\S]*/, '');

  it('keeps the rating ask hidden by default, on the Saved screen', () => {
    const rateLine = document.getElementById('rate-line');
    expect(rateLine?.hidden).toBe(true);
    expect(rateLine?.closest('#state-saved')).not.toBeNull();
  });

  it('has a quiet Rate link on the main screen and one in the gear view', () => {
    expect(document.querySelector('.footer-line a[data-rate-link]')).not.toBeNull();
    expect(document.querySelector('#view-settings a[data-rate-link]')).not.toBeNull();
    expect(document.querySelector('#rate-line a[data-rate-link]')).not.toBeNull();
  });
});
