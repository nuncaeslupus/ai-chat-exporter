#!/usr/bin/env node
/**
 * Print the review status of the extension in both stores (store-status workflow).
 *
 * Chrome Web Store: the item's fetchStatus (published and submitted revisions).
 * Firefox Add-ons: the listed versions with their file review status.
 * Only status fields are printed, never keys or tokens.
 */
const { API, ITEM, accessToken, call } = require('./cws-publish.cjs');
const { SLUG, jwt } = require('./amo-listing.cjs');

async function chrome() {
  const raw = process.env.CWS_SERVICE_ACCOUNT_JSON;
  if (!raw) return console.log('Chrome Web Store: CWS_SERVICE_ACCOUNT_JSON missing, skipped');
  const token = await accessToken(JSON.parse(raw));
  const status = await call(token, 'GET', `${API}/v2/${ITEM}:fetchStatus`);
  console.log('Chrome Web Store status:');
  console.log(JSON.stringify(status, null, 2));
}

async function firefox() {
  const { WEB_EXT_API_KEY: issuer, WEB_EXT_API_SECRET: secret } = process.env;
  if (!issuer || !secret) return console.log('Firefox Add-ons: AMO keys missing, skipped');
  const url = `https://addons.mozilla.org/api/v5/addons/addon/${SLUG}/versions/?filter=all_with_unlisted&page_size=5`;
  const res = await fetch(url, { headers: { Authorization: `JWT ${await jwt(issuer, secret)}` } });
  if (!res.ok) throw new Error(`AMO versions -> ${res.status}: ${await res.text()}`);
  const { results } = await res.json();
  console.log('Firefox Add-ons versions (newest first):');
  for (const v of results) {
    console.log(
      `  ${v.version}  channel=${v.channel}  file=${v.file?.status}  created=${v.file?.created ?? '?'}`
    );
  }
}

async function main() {
  let failed = false;
  for (const check of [chrome, firefox]) {
    try {
      await check();
    } catch (error) {
      failed = true;
      console.error(`${check.name}: ${error.message}`);
    }
  }
  if (failed) process.exit(1);
}

main();
