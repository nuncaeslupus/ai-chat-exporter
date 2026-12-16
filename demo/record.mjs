// Records the README demo GIF: the built extension is loaded in Chromium against a local copy of a
// ChatGPT DOM fixture (tests/fixtures/dom-snapshots), the popup exports it as a web page, and the
// downloaded file is opened. Nothing leaves the machine: chatgpt.com is mapped to a local HTTPS
// server, so the real site is never contacted. Run through `make demo` (needs ffmpeg + openssl).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const root = resolve(import.meta.dirname, "..");
const ext = join(root, "dist/chrome");
const out = join(root, "demo/demo.gif");
const port = 8443;
const tmp = mkdtempSync(join(tmpdir(), "demo-"));

// Self-signed cert for the local stand-in host.
execFileSync("openssl", [
  "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=chatgpt.com",
  "-addext", "subjectAltName=DNS:chatgpt.com",
  "-keyout", join(tmp, "k.pem"), "-out", join(tmp, "c.pem"),
], { stdio: "ignore" });

// The fixture, with a little styling so the chat page reads like a chat. Styling only: the
// parser keys off data attributes and classes.
const style = `<style>
  body { font: 16px/1.6 system-ui, sans-serif; background: #fff; color: #1a1a1a; margin: 0; }
  main { max-width: 720px; margin: 0 auto; padding: 32px 24px; }
  [data-turn=user] { background: #f1f1f1; border-radius: 16px; padding: 4px 18px; margin: 16px 0 16px 120px; }
  pre { background: #f6f6f6; padding: 12px; border-radius: 8px; overflow: auto; }
  table { border-collapse: collapse; } td, th { border: 1px solid #ccc; padding: 4px 10px; }
</style>`;
const fixture = readFileSync(
  join(root, "tests/fixtures/dom-snapshots/chatgpt/comprehensive.html"), "utf8",
).replace("</head>", `${style}</head>`);
const server = https
  .createServer({ key: readFileSync(join(tmp, "k.pem")), cert: readFileSync(join(tmp, "c.pem")) }, (_q, s) => {
    s.writeHead(200, { "content-type": "text/html" });
    s.end(fixture);
  })
  .listen(port, "127.0.0.1");

try {
  const ctx = await chromium.launchPersistentContext(join(tmp, "profile"), {
    executablePath: process.env.CHROME_PATH || undefined,
    headless: false,
    ignoreHTTPSErrors: true,
    viewport: { width: 1280, height: 800 },
    recordVideo: { dir: join(tmp, "video"), size: { width: 1280, height: 800 } },
    acceptDownloads: true,
    args: [
      "--headless=new", "--no-sandbox", "--no-proxy-server",
      `--disable-extensions-except=${ext}`, `--load-extension=${ext}`,
      `--host-resolver-rules=MAP chatgpt.com 127.0.0.1:${port}`,
    ],
  });
  let [sw] = ctx.serviceWorkers();
  sw ??= await ctx.waitForEvent("serviceworker");
  const extId = new URL(sw.url()).host;

  // A page's video starts when the page is created and runs until the context closes, so note
  // when each scene begins and ends and trim the clips to that window.
  const marks = [];
  const mark = (i, what) => (marks[i] = { ...marks[i], [what]: Date.now() });
  mark(0, "created");
  const chat = await ctx.newPage();
  mark(0, "start");
  await chat.goto("https://chatgpt.com/c/demo");
  await chat.waitForTimeout(3500);
  await chat.mouse.move(640, 400);
  await chat.mouse.wheel(0, 300);
  await chat.waitForTimeout(2500);
  await chat.mouse.wheel(0, -300);
  await chat.waitForTimeout(1000);
  mark(0, "end");

  // Scene 2: the extension popup, aimed at the chat tab (opened as a tab, it would otherwise see
  // itself as the active tab), exporting as a web page.
  const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: "https://chatgpt.com/*" }))[0].id);
  mark(1, "created");
  const popup = await ctx.newPage();
  await popup.addInitScript((id) => {
    chrome.tabs.query = async () => [{ id, url: "https://chatgpt.com/c/demo", active: true }];
  }, tabId);
  mark(1, "start");
  await popup.goto(`chrome-extension://${extId}/popup/popup.html`);
  await popup.addStyleTag({
    content: "html{background:#dfe7e4} body{margin:48px auto!important;box-shadow:0 8px 40px #0003;border-radius:12px;background:#fff}",
  });
  await popup.waitForTimeout(2500);
  await popup.locator('#format-grid [data-format="html"]').click();
  await popup.waitForTimeout(1800);
  const download = chat.waitForEvent("download");
  await popup.getByRole("button", { name: /^Save as/ }).click();
  const file = join(tmp, "export.html");
  await (await download).saveAs(file);
  await popup.waitForTimeout(2500);
  mark(1, "end");

  // Scene 3: the exported file.
  mark(2, "created");
  const result = await ctx.newPage();
  mark(2, "start");
  await result.goto(pathToFileURL(file).href);
  await result.waitForTimeout(3500);
  await result.mouse.move(640, 400);
  await result.mouse.wheel(0, 300);
  await result.waitForTimeout(3000);
  mark(2, "end");

  const clips = [];
  const pages = [chat, popup, result];
  await ctx.close();
  for (const p of pages) {
    clips.push(await p.video().path());
  }

  const inputs = clips.flatMap((f, i) => [
    "-ss", String((marks[i].start - marks[i].created) / 1000 + 0.3),
    "-t", String((marks[i].end - marks[i].start) / 1000),
    "-i", f,
  ]);
  const scaled = clips.map((_, i) => `[${i}:v]fps=8,scale=720:-2:flags=lanczos,setsar=1[v${i}]`).join(";");
  const cat = clips.map((_, i) => `[v${i}]`).join("") + `concat=n=${clips.length}:v=1:a=0,split[a][b];[a]palettegen=max_colors=64[p];[b][p]paletteuse=dither=bayer`;
  execFileSync("ffmpeg", ["-y", "-v", "error", ...inputs, "-filter_complex", `${scaled};${cat}`, out], { stdio: "inherit" });
  console.log(`wrote ${out}`);
} finally {
  server.close();
  rmSync(tmp, { recursive: true, force: true });
}
