#!/usr/bin/env node
/**
 * Upload a zip to the Chrome Web Store and submit it for review (API v2).
 *
 *   CWS_SERVICE_ACCOUNT_JSON='<key json>' node build/cws-publish.cjs <zip>
 *
 * Auth is a service account linked in the CWS dashboard (Settings > Service
 * account): a self-signed JWT is exchanged for an access token. The key and
 * token are never printed. The listing text cannot be changed through the API.
 */
const crypto = require('crypto');
const { readFileSync } = require('fs');

const PUBLISHER_ID = 'e9736018-9eb1-499a-940d-c7b424e45f56';
const ITEM_ID = 'jnllafelflonllnhccgofcakopbpjahf';
const SCOPE = 'https://www.googleapis.com/auth/chromewebstore';
const ITEM = `publishers/${PUBLISHER_ID}/items/${ITEM_ID}`;
const API = 'https://chromewebstore.googleapis.com';

const b64url = (data) => Buffer.from(data).toString('base64url');

async function accessToken(key) {
  const now = Math.floor(Date.now() / 1000);
  const tokenUri = key.token_uri || 'https://oauth2.googleapis.com/token';
  const unsigned = [
    b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' })),
    b64url(
      JSON.stringify({
        iss: key.client_email,
        scope: SCOPE,
        aud: tokenUri,
        iat: now,
        exp: now + 3600,
      })
    ),
  ].join('.');
  const signature = crypto.sign('RSA-SHA256', Buffer.from(unsigned), key.private_key);
  const res = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${b64url(signature)}`,
    }),
  });
  const body = await res.json();
  if (!res.ok || !body.access_token) {
    throw new Error(`token request failed (${res.status}): ${body.error ?? 'no access_token'}`);
  }
  return body.access_token;
}

async function call(token, method, url, body) {
  const res = await fetch(url, { method, headers: { Authorization: `Bearer ${token}` }, body });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${url} -> ${res.status}: ${text}`);
  return text ? JSON.parse(text) : {};
}

async function main() {
  const zip = process.argv[2];
  const raw = process.env.CWS_SERVICE_ACCOUNT_JSON;
  if (!zip || !raw) {
    console.error('Usage: CWS_SERVICE_ACCOUNT_JSON=... node build/cws-publish.cjs <zip>');
    process.exit(2);
  }
  const token = await accessToken(JSON.parse(raw));

  let upload = await call(token, 'POST', `${API}/upload/v2/${ITEM}:upload`, readFileSync(zip));
  for (let i = 0; upload.uploadState === 'IN_PROGRESS' && i < 30; i++) {
    await new Promise((r) => setTimeout(r, 10_000));
    const status = await call(token, 'GET', `${API}/v2/${ITEM}:fetchStatus`);
    upload = { uploadState: status.lastAsyncUploadState ?? status.uploadState, ...status };
  }
  console.log(`upload: ${upload.uploadState} ${upload.crxVersion ?? ''}`.trim());
  if (upload.uploadState !== 'SUCCEEDED') {
    throw new Error(`upload did not succeed: ${JSON.stringify(upload)}`);
  }

  const publish = await call(token, 'POST', `${API}/v2/${ITEM}:publish`);
  console.log(`publish: ${publish.state ?? JSON.stringify(publish)}`);
}

module.exports = { API, ITEM, accessToken, call };

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
