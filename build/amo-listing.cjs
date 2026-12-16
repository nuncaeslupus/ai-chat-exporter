#!/usr/bin/env node
/**
 * Push the translated AMO summary and description from
 * docs/store-listings/localized.json (release workflow, after signing).
 *
 * English stays as edited in the AMO dashboard; only the other locales are
 * sent. A locale AMO does not accept is dropped and the rest retried, so one
 * unknown code never blocks the others.
 */
const { createHmac, randomUUID } = require('crypto');
const { readFileSync } = require('fs');
const { resolve } = require('path');

const SLUG = 'ai-chat-exporter-and-printer';
/** Bundle folder -> AMO locale code. */
const AMO_LOCALE = {
  es: 'es-ES',
  pt: 'pt-PT',
  pt_BR: 'pt-BR',
  zh_CN: 'zh-CN',
  zh_TW: 'zh-TW',
  hi: 'hi-IN',
};

function jwt(issuer, secret) {
  const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const iat = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ iss: issuer, jti: randomUUID(), iat, exp: iat + 60 })}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}

async function main() {
  const { WEB_EXT_API_KEY: issuer, WEB_EXT_API_SECRET: secret } = process.env;
  if (!issuer || !secret) throw new Error('WEB_EXT_API_KEY / WEB_EXT_API_SECRET missing');
  const listings = JSON.parse(
    readFileSync(resolve(__dirname, '../docs/store-listings/localized.json'), 'utf-8')
  );
  const locales = new Map(Object.entries(listings).map(([k, v]) => [AMO_LOCALE[k] ?? k, v]));

  for (let attempt = 0; attempt < 4 && locales.size > 0; attempt++) {
    const summary = {};
    const description = {};
    for (const [locale, text] of locales) {
      summary[locale] = text.summary;
      description[locale] = text.description;
    }
    const response = await fetch(`https://addons.mozilla.org/api/v5/addons/addon/${SLUG}/`, {
      method: 'PATCH',
      headers: {
        Authorization: `JWT ${jwt(issuer, secret)}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ summary, description }),
    });
    const text = await response.text();
    if (response.ok) {
      console.log(`AMO listing updated for ${[...locales.keys()].join(', ')}`);
      return;
    }
    // eslint-disable-next-line security/detect-non-literal-regexp -- locale codes from our own JSON
    const rejected = [...locales.keys()].filter((l) =>
      new RegExp(`[^a-zA-Z_-]${l}[^a-zA-Z_-]`).test(text)
    );
    console.warn(`AMO answered ${String(response.status)}: ${text.slice(0, 500)}`);
    if (response.status !== 400 || rejected.length === 0) process.exit(1);
    rejected.forEach((l) => locales.delete(l));
  }
  process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
