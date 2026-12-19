#!/usr/bin/env node
/**
 * Chrome Web Store listing, every language: fills the dashboard's Description and
 * replaces the localized screenshots, saving each language as a draft. The CWS API
 * cannot edit listings, so this drives a signed-in Chrome over CDP. It never presses
 * "Submit for review".
 *
 * Not shipped code. Usage, from the repository root:
 *
 *   1. google-chrome --user-data-dir=$HOME/.config/cws-listing-profile --remote-debugging-port=9222 \
 *        https://chrome.google.com/webstore/devconsole/<publisher>/<extension>/edit/listing
 *      and sign in there by hand.
 *   2. node scripts/cws-listing.mjs [lang ...] [--global]
 *        [--text docs/store-listings/chrome-description]  <locale>.txt; text after a
 *                                                          "DETAILED DESCRIPTION" line if any
 *        [--shots docs/store-listings/screenshots]         <locale>/*.jpg|png, sorted; else en/
 *        [--small demo/build/store/promo-small-440x280.png]
 *        [--marquee demo/build/store/promo-marquee-1400x560.png]
 *      lang defaults to every <locale>.txt. --global (with en) also replaces the global
 *      screenshots and both promo tiles.
 *
 * A locale the dashboard does not list (it follows the published package's _locales)
 * fails on its own; the others still run.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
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
  return resolve(ROOT, i >= 0 ? argv.splice(i, 2)[1] : def);
};
const TEXT = opt('text', 'docs/store-listings/chrome-description');
const SHOTS = opt('shots', 'docs/store-listings/screenshots');
const SMALL = opt('small', 'demo/build/store/promo-small-440x280.png');
const MARQUEE = opt('marquee', 'demo/build/store/promo-marquee-1400x560.png');
const doGlobal = argv.includes('--global');
const langs = argv.filter((a) => !a.startsWith('--'));
const all = readdirSync(TEXT)
  .filter((f) => f.endsWith('.txt'))
  .map((f) => f.slice(0, -4));

const shots = (lang) => {
  const d = join(SHOTS, existsSync(join(SHOTS, lang)) ? lang : 'en');
  return readdirSync(d)
    .filter((f) => /\.(jpe?g|png)$/i.test(f))
    .sort()
    .map((f) => join(d, f));
};
const description = (lang) =>
  readFileSync(join(TEXT, `${lang}.txt`), 'utf8')
    .split('DETAILED DESCRIPTION')
    .at(-1)
    .trim();

const browser = await chromium.connectOverCDP('http://localhost:9222');
const page = browser
  .contexts()[0]
  .pages()
  .find((p) => p.url().includes('/edit/listing'));
if (!page) throw new Error('No Store listing tab open in the debug Chrome');

// Image slots, in page order: 0 icon, 1 localized screenshots, 2 global screenshots,
// 3 small promo tile, 4 marquee. A removed single image stays in the DOM, hidden.
const slot = (i) => page.locator('[data-image-upload-type]').nth(i);
const count = (i) =>
  slot(i).evaluate(
    (c) =>
      [...c.querySelectorAll('[data-image-key]')].filter((e) => e.style.display !== 'none').length
  );

async function waitCount(i, n) {
  for (let t = 0; t < 120; t++) {
    if ((await count(i)) === n) return;
    await page.waitForTimeout(500);
  }
  throw new Error(`slot ${i}: expected ${n} images, have ${await count(i)}`);
}

async function replaceImages(i, files) {
  for (let n = await count(i); n > 0; n--) {
    await slot(i)
      .locator('[data-image-key]:not([style*="none"]) [aria-label^="Remove image"]')
      .first()
      .click();
    await waitCount(i, n - 1);
  }
  for (const [k, f] of files.entries()) {
    await slot(i).locator('input[type=file]').setInputFiles(f);
    await waitCount(i, k + 1);
  }
}

async function selectLang(lang) {
  const code = lang.replace('_', '-');
  await page
    .getByRole('combobox', { name: /Language/ })
    .first()
    .click();
  const li = page.locator(`ul[aria-label=Language] li[data-value="${code}"]`);
  if (!(await li.count())) throw new Error(`language ${code} is not in the dashboard's list`);
  await li.click();
  await page.waitForFunction(
    (c) => new RegExp(`Product details\\s*\\n\\s*.*– ${c}\\b`).test(document.body.innerText),
    code
  );
  await page.waitForTimeout(1500);
}

const done = [];
const failed = [];
for (const lang of langs.length ? langs : all) {
  try {
    await selectLang(lang);
    await page.locator('textarea').first().fill(description(lang));
    await replaceImages(1, shots(lang));
    if (doGlobal && lang === 'en') {
      await replaceImages(2, shots('en'));
      await replaceImages(3, [SMALL]);
      await replaceImages(4, [MARQUEE]);
    }
    await page.getByRole('button', { name: 'Save draft' }).click();
    await page.waitForTimeout(4000);
    done.push(lang);
    console.log('ok', lang);
  } catch (e) {
    failed.push(lang);
    console.log('FAIL', lang, e.message);
  }
}
console.log('done:', done.join(' ') || '-', '\nfailed:', failed.join(' ') || '-');
await browser.close().catch(() => {});
