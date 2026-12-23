#!/usr/bin/env node
/**
 * Replace the Firefox Add-ons screenshots with the English set in
 * docs/store-listings/screenshots/en, captions translated from
 * captions.json, both made by `make store-screenshots` (amo-previews workflow).
 *
 * New screenshots are uploaded first and the old ones deleted only after
 * every upload worked, so a failure never leaves the listing without images.
 */
const { readFileSync, readdirSync } = require('fs');
const { join, resolve } = require('path');
const { SLUG, jwt } = require('./amo-listing.cjs');

const API = `https://addons.mozilla.org/api/v5/addons/addon/${SLUG}`;
const DIR = resolve(__dirname, '../docs/store-listings/screenshots');
const CAPTIONS = JSON.parse(readFileSync(join(DIR, 'captions.json'), 'utf-8'));
/** Screenshot folder -> AMO locale code. */
const AMO_LOCALE = {
  en: 'en-US',
  es: 'es-ES',
  pt: 'pt-PT',
  pt_BR: 'pt-BR',
  zh_CN: 'zh-CN',
  zh_TW: 'zh-TW',
};
/** Languages AMO has no listings in: it refuses the whole caption if one is sent. */
const NOT_ON_AMO = ['ca', 'hi', 'id'];

async function amo(method, path, body, json = false) {
  const { WEB_EXT_API_KEY: issuer, WEB_EXT_API_SECRET: secret } = process.env;
  const headers = { Authorization: `JWT ${await jwt(issuer, secret)}` };
  if (json) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${API}${path}`, {
    method,
    headers,
    body: json ? JSON.stringify(body) : body,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

async function main() {
  if (!process.env.WEB_EXT_API_KEY || !process.env.WEB_EXT_API_SECRET) {
    throw new Error('WEB_EXT_API_KEY / WEB_EXT_API_SECRET missing');
  }
  const old = (await amo('GET', '/')).previews.map((p) => p.id);
  const files = readdirSync(join(DIR, 'en'))
    .filter((f) => f.endsWith('.png'))
    .sort();
  for (const [index, file] of files.entries()) {
    const form = new FormData();
    form.append(
      'image',
      new Blob([readFileSync(join(DIR, 'en', file))], { type: 'image/png' }),
      file
    );
    form.append('position', String(index));
    const preview = await amo('POST', '/previews/', form);
    const caption = Object.fromEntries(
      Object.entries(CAPTIONS)
        .filter(([locale]) => !NOT_ON_AMO.includes(locale))
        .map(([locale, list]) => [AMO_LOCALE[locale] ?? locale, list[index]])
    );
    await amo('PATCH', `/previews/${preview.id}/`, { caption }, true);
    console.log(`uploaded ${file} as preview ${preview.id}`);
  }
  for (const id of old) {
    await amo('DELETE', `/previews/${id}/`);
    console.log(`deleted old preview ${id}`);
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
