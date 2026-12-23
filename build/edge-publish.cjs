#!/usr/bin/env node
/**
 * Upload a zip to Edge Add-ons and submit it for certification (Update REST API v1.1).
 *
 *   EDGE_PRODUCT_ID=... EDGE_CLIENT_ID=... EDGE_API_KEY=... node build/edge-publish.cjs <zip>
 *
 * The API only updates an extension that is already published: the first
 * submission is made by hand (docs/store/edge.md). Without the three variables
 * it does nothing. The key is never printed.
 */
const { readFileSync } = require('fs');

const API = 'https://api.addons.microsoftedge.microsoft.com/v1/products';
const NOTES = 'Update. How to test and why each permission is needed: see the first submission.';
const POLL_MS = Number(process.env.EDGE_POLL_MS ?? 10_000);

async function main() {
  const zip = process.argv[2];
  const { EDGE_PRODUCT_ID: product, EDGE_CLIENT_ID: clientId, EDGE_API_KEY: apiKey } = process.env;
  if (!product || !clientId || !apiKey) {
    console.log('Edge Add-ons: EDGE_PRODUCT_ID, EDGE_CLIENT_ID or EDGE_API_KEY missing, skipped');
    return;
  }
  if (!zip) throw new Error('Usage: node build/edge-publish.cjs <zip>');

  const call = async (method, path, type, body) => {
    const headers = { Authorization: `ApiKey ${apiKey}`, 'X-ClientID': clientId };
    if (type) headers['Content-Type'] = type;
    const res = await fetch(`${API}/${product}/submissions${path}`, { method, headers, body });
    if (!res.ok) throw new Error(`${method} ${path || '/'} -> ${res.status}: ${await res.text()}`);
    return res;
  };
  // Both steps answer 202 with an operation id in Location, then run in the background.
  const run = async (name, path, type, body) => {
    const started = await call('POST', path, type, body);
    const operation = started.headers.get('location')?.split('/').at(-1);
    if (!operation) throw new Error(`${name}: no operation id in the answer`);
    for (let i = 0; i < 60; i++) {
      const state = await (await call('GET', `${path}/operations/${operation}`)).json();
      if (state.status === 'Succeeded') return console.log(`${name}: ${state.status}`);
      if (state.status !== 'InProgress') throw new Error(`${name}: ${JSON.stringify(state)}`);
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
    throw new Error(`${name}: still in progress`);
  };

  await run('upload', '/draft/package', 'application/zip', readFileSync(zip));
  await run('publish', '', 'application/json', JSON.stringify({ notes: NOTES }));
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
