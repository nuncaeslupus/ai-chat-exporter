#!/usr/bin/env node
/**
 * Edge Add-ons listing, every language: fills the description, search terms and video,
 * replaces the logo, promo tiles and screenshots, saves each language as a draft and
 * reads it back. The Edge API cannot edit listings, so this drives a signed-in Chrome
 * over CDP. It never presses "Publish" and never ticks a declaration.
 *
 * Not shipped code. Usage, from the repository root:
 *
 *   1. google-chrome --user-data-dir=$HOME/.config/cws-listing-profile --remote-debugging-port=9222 \
 *        https://partner.microsoft.com/en-us/dashboard/microsoftedge/<product GUID>/listings
 *      and sign in there by hand.
 *   2. node scripts/edge-listing.mjs [lang ...]
 *        [--text docs/store-listings/chrome-description]  <locale>.txt
 *        [--shots docs/store-listings/screenshots]         <locale>/*.jpg|png, sorted; else en/
 *        [--logo docs/store-listings/edge/logo-300.png]
 *        [--small demo/build/store/promo-small-440x280.png]
 *        [--large demo/build/store/promo-marquee-1400x560.png]
 *        [--video https://youtu.be/RX6NbUGjPqo]
 *      lang defaults to every <locale>.txt. The search terms come from docs/store/edge.md.
 *
 * Edge stores and deletes pictures at once, before "Save draft": if a language fails half
 * way, run it again. Each run works in its own tab, so several can run side by side with
 * different languages. A language missing from the uploaded package fails on its own; the
 * others still run.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { createRequire } from 'node:module';

// Playwright comes from the environment, not the project's dependencies
// (e.g. NODE_PATH=$(npm root -g) after `npm i -g playwright-core`).
const req = createRequire(import.meta.url);
let pw;
try {
  pw = req('playwright');
} catch {
  pw = req('playwright-core');
}
const { chromium } = pw;
const ROOT = resolve(import.meta.dirname, '..');

const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv.splice(i, 2)[1] : def;
};
const file = (name, def) => resolve(ROOT, opt(name, def));
const TEXT = file('text', 'docs/store-listings/chrome-description');
const SHOTS = file('shots', 'docs/store-listings/screenshots');
const LOGO = file('logo', 'docs/store-listings/edge/logo-300.png');
const SMALL = file('small', 'demo/build/store/promo-small-440x280.png');
const LARGE = file('large', 'demo/build/store/promo-marquee-1400x560.png');
const VIDEO = opt('video', 'https://youtu.be/RX6NbUGjPqo');
for (const f of [LOGO, SMALL, LARGE]) if (!existsSync(f)) throw new Error(`No such file: ${f}`);
const all = readdirSync(TEXT)
  .filter((f) => f.endsWith('.txt'))
  .map((f) => f.slice(0, -4));
const langs = argv.length ? argv : all;

const TERMS = readFileSync(join(ROOT, 'docs/store/edge.md'), 'utf8')
  .match(/## Search terms[^\n]*\n+```\n([^`]+)\n```/)[1]
  .split('\n');
const shots = (lang) => {
  const d = join(SHOTS, existsSync(join(SHOTS, lang)) ? lang : 'en');
  return readdirSync(d)
    .filter((f) => /\.(jpe?g|png)$/i.test(f))
    .sort()
    .map((f) => join(d, f));
};
const description = (lang) => readFileSync(join(TEXT, `${lang}.txt`), 'utf8').trim();
// The dashboard's own names: "Dutch", "Portuguese (Brazil)", "Chinese (Taiwan)".
const names = new Intl.DisplayNames('en', { type: 'language', languageDisplay: 'standard' });
const nameOf = (lang) => names.of(lang.replace('_', '-'));

const browser = await chromium.connectOverCDP('http://localhost:9222');
const context = browser.contexts()[0];
const PRODUCT = /^https:\/\/partner\.microsoft\.com\/[^?#]*\/microsoftedge\/[0-9a-f-]{36}\//;
const url = context
  .pages()
  .map((p) => p.url().match(PRODUCT)?.[0])
  .find(Boolean);
if (!url) throw new Error('No tab of the Edge extension open in the debug Chrome');
const page = await context.newPage();
page.setDefaultTimeout(20000);

// Dispatched clicks: a real one waits for frames, which a covered window does not draw.
const press = (locator) => locator.dispatchEvent('click');
const descriptionBox = page.locator('textarea[title^="Description"]');
const videoBox = page.locator('input[title="YouTube video URL"]');
const images = page.locator('img[src*="blob.core.windows.net"]');
const terms = page.locator('a[aria-label^="Delete Search term"], a[title^="Delete Search term"]');

async function until(what, test, tries = 120) {
  for (let t = 0; t < tries; t++) {
    if (await test()) return;
    await page.waitForTimeout(500);
  }
  throw new Error(`timed out: ${what}`);
}
const waitImages = (n) => until(`${n} images`, async () => (await images.count()) === n);

async function open(lang) {
  await page.goto(`${url}listings`);
  const edit = page.locator(`button[aria-label="Edit ${nameOf(lang)} language details page"]`);
  await edit.waitFor({ state: 'attached' });
  await page.waitForTimeout(1000);
  await press(edit);
  await descriptionBox.waitFor({ state: 'attached' });
  await page.waitForTimeout(4000); // the saved pictures and terms arrive after the form
}

// A single-picture slot has its file input only while it is empty.
const before = (id) => page.locator(`xpath=//*[@id="${id}"]/preceding::input[@type="file"][1]`);
const screenshotInput = page.locator(
  'xpath=//*[@id="add_screenshot_button"]/following::input[@type="file"][1]'
);

async function replaceImages(lang) {
  for (let n = await images.count(); n > 0; n--) {
    await press(page.locator('button[aria-label^="Delete"]:has(.win-icon-Delete)').first());
    const dialog = page.locator('mat-dialog-container').filter({ hasText: /^\s*Delete/ });
    await press(dialog.getByText('Confirm', { exact: true }).last());
    await dialog.waitFor({ state: 'detached' });
    await waitImages(n - 1);
  }
  const files = [
    [before('add_logo_button'), LOGO],
    [before('add_Small_tile_button'), SMALL],
    [before('add_Large_tile_button'), LARGE],
    ...shots(lang).map((f) => [screenshotInput, f]),
  ];
  for (const [i, [input, f]] of files.entries()) {
    await input.setInputFiles(f);
    await waitImages(i + 1);
  }
}

async function replaceTerms() {
  for (let n = await terms.count(); n > 0; n--) {
    await press(terms.first());
    await until('search term removed', async () => (await terms.count()) === n - 1);
  }
  for (const [i, term] of TERMS.entries()) {
    await page.locator('#last-search-item').fill(term);
    await press(page.getByText('Add Term').last());
    await until('search term added', async () => (await terms.count()) === i + 1);
  }
}

async function check(lang) {
  await open(lang);
  const want = [LOGO, SMALL, ...shots(lang), LARGE].map((f) => basename(f));
  await waitImages(want.length);
  const alts = await images.evaluateAll((e) => e.map((x) => x.alt));
  const saved = await terms.evaluateAll((e) =>
    e.map((x) => (x.getAttribute('aria-label') || x.title).replace('Delete Search term - ', ''))
  );
  const wrong = [
    (await descriptionBox.inputValue()).trim() !== description(lang) && 'description',
    (await videoBox.inputValue()) !== VIDEO && 'video',
    saved.join('\n') !== TERMS.join('\n') && 'search terms',
    !want.every((f, i) => alts[i].endsWith(` ${f}`)) && 'pictures',
  ].filter(Boolean);
  if (wrong.length) throw new Error(`saved draft differs: ${wrong.join(', ')}`);
}

const done = [];
const failed = [];
for (const lang of langs) {
  try {
    void [description(lang), shots(lang)]; // a missing file must fail before anything is deleted
    await open(lang);
    await replaceImages(lang);
    await replaceTerms();
    await videoBox.fill(VIDEO);
    await descriptionBox.fill(description(lang));
    await descriptionBox.blur();
    await press(page.locator('v6_he-button').filter({ hasText: /^\s*Save draft\s*$/ }));
    await page.waitForTimeout(6000);
    await check(lang);
    done.push(lang);
    console.log('ok', lang);
  } catch (e) {
    failed.push(lang);
    console.log('FAIL', lang, e.message);
  }
}
console.log('done:', done.join(' ') || '-', '\nfailed:', failed.join(' ') || '-');

// Edge validates after saving (a link it cannot read, for example) and only says so here.
const status = async (lang) => {
  const row = page.locator('tr, [role=row]').filter({
    has: page.locator(`button[aria-label="Edit ${nameOf(lang)} language details page"]`),
  });
  return (await row.last().innerText()).match(/\b(Complete|Incomplete|Validating)\b/)?.[0];
};
await page.goto(`${url}listings`);
await page.waitForTimeout(8000);
for (const lang of done) {
  let s;
  await until('', async () => (s = await status(lang)) && s !== 'Validating').catch(() => {});
  console.log('Edge says', lang, s ?? 'nothing');
  if (s !== 'Complete') process.exitCode = 1;
}
if (failed.length) process.exitCode = 1;
await page.close();
await browser.close().catch(() => {});
