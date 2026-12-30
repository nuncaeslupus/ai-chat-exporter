// Photographs the real "Export several chats" page for the promo video (demo/board.yaml) into
// demo/assets/several-*.png: the built extension lists and exports invented chats served by a
// local stand-in for claude.ai, so the real site is never contacted.
// Run after `pnpm build`: node demo/chats.mjs (needs openssl and Playwright).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const { chromium } = createRequire(import.meta.url)("playwright"); // CJS resolution, so NODE_PATH works

const root = resolve(import.meta.dirname, "..");
const ext = join(root, "dist/chrome");
const out = (name) => join(root, `demo/assets/several-${name}.png`);
const org = "11111111-1111-4111-8111-111111111111";
const uuid = (i) => `22222222-2222-4222-8222-${String(i).padStart(12, "0")}`;
const titles = ["Weekend in Lisbon", "Sourdough for beginners", "Balcony tomatoes", "Learn guitar chords", "Birthday party ideas", "Fix a squeaky door"];
const at = "2026-12-20T10:00:00Z";
const message = (id, sender, text, parent) => ({
  uuid: id, sender, text: "", created_at: at, parent_message_uuid: parent, content: [{ type: "text", text }], files: [], attachments: [],
});
const chat = (i) => ({
  uuid: uuid(i), name: titles[i], chat_messages: [
    message(`q${i}`, "human", titles[i]),
    message(`a${i}`, "assistant", `Here is a plan for **${titles[i]}**.`, `q${i}`),
  ],
});

const tmp = mkdtempSync(join(tmpdir(), "chats-"));
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=claude.ai",
  "-keyout", join(tmp, "k.pem"), "-out", join(tmp, "c.pem")], { stdio: "ignore" });
const server = https.createServer({ key: readFileSync(join(tmp, "k.pem")), cert: readFileSync(join(tmp, "c.pem")) }, (req, res) => {
  const { pathname, searchParams } = new URL(req.url, "https://claude.ai");
  const json = (data) => res.setHeader("content-type", "application/json").end(JSON.stringify(data));
  const index = titles.findIndex((_, i) => pathname.endsWith(uuid(i)));
  if (pathname.includes("/chat_conversations/")) return json(chat(index));
  if (pathname.endsWith("/chat_conversations"))
    return json(Number(searchParams.get("offset") ?? 0) ? [] : titles.map((name, i) => ({ uuid: uuid(i), name, updated_at: at })));
  if (pathname.startsWith("/api/organizations")) return json([{ uuid: org, name: "x", capabilities: ["chat"] }]);
  res.setHeader("content-type", "text/html").setHeader("set-cookie", `lastActiveOrg=${org}; Path=/`);
  res.end(`<!doctype html><title>${titles[index] ?? "Claude"} - Claude</title><main><div data-testid="user-message">${titles[index]}</div>
    <div class="font-claude-response"><p>Here is a plan.</p></div></main>`);
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));

const ctx = await chromium.launchPersistentContext(join(tmp, "profile"), {
  channel: "chromium", headless: true, ignoreHTTPSErrors: true, acceptDownloads: true, deviceScaleFactor: 2,
  viewport: { width: 820, height: 490 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, "--no-proxy-server", "--ignore-certificate-errors",
    `--host-resolver-rules=MAP * 127.0.0.1:${server.address().port}`],
});
try {
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));
  const tab = await ctx.newPage();
  await tab.goto(`https://claude.ai/chat/${uuid(0)}`);
  await tab.waitForTimeout(1000); // the content script
  const id = await sw.evaluate(async () => (await chrome.tabs.query({ url: "https://claude.ai/*" }))[0].id);
  const page = await ctx.newPage();
  await page.goto(new URL(`/bulk/bulk.html?tab=${id}`, sw.url()).href);
  const boxes = page.locator(".chat input[type=checkbox]");
  await boxes.nth(titles.length - 1).waitFor({ timeout: 15_000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: out(0) });
  for (const n of [1, 2, 3]) {
    await boxes.nth(n - 1).check();
    await page.evaluate(() => document.activeElement.blur());
    await page.screenshot({ path: out(n) });
  }
  const spot = async (locator) => JSON.stringify(await locator.boundingBox());
  console.log("boxes", await spot(boxes.nth(0)), await spot(boxes.nth(1)), await spot(boxes.nth(2)), "export", await spot(page.locator("#export")));
  const download = page.waitForEvent("download", { timeout: 60_000 });
  await page.locator("#export").click();
  const start = page.locator("dialog[open] button.primary");
  if (await start.count()) await start.click();
  const zip = await download;
  await zip.saveAs(join(tmp, "out.zip"));
  console.log(zip.suggestedFilename(), execFileSync("unzip", ["-l", join(tmp, "out.zip")]).toString());
  await page.waitForTimeout(800);
  await page.screenshot({ path: out("done") });
} finally {
  await ctx.close();
  server.close();
  rmSync(tmp, { recursive: true, force: true });
}
