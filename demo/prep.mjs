// Photographs the real extension for the store pictures (demo/store.yaml) into demo/build/: the
// built extension is loaded in Chromium over an invented conversation (demo/store/lisbon.html),
// saves it in every format, and each saved file is drawn to a picture. Nothing leaves the machine:
// chatgpt.com is mapped to a local HTTPS server, so the real site is never contacted.
// Run through `make store-assets` (needs openssl, pdftoppm, soffice and Playwright).
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
const { chromium } = createRequire(import.meta.url)("playwright"); // CJS resolution, so NODE_PATH works

const root = resolve(import.meta.dirname, "..");
const ext = join(root, "dist/chrome");
const build = join(root, "demo/build");
const port = 8443;
const chatUrl = "https://chatgpt.com/c/lisbon";
const popupSize = { width: 436, height: 620 };
const tmp = mkdtempSync(join(tmpdir(), "store-prep-"));
rmSync(build, { recursive: true, force: true });
mkdirSync(build, { recursive: true });

execFileSync("openssl", [
  "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=chatgpt.com",
  "-addext", "subjectAltName=DNS:chatgpt.com", "-keyout", join(tmp, "k.pem"), "-out", join(tmp, "c.pem"),
], { stdio: "ignore" });
const chatHtml = readFileSync(join(root, "demo/store/lisbon.html"));
const server = https
  .createServer({ key: readFileSync(join(tmp, "k.pem")), cert: readFileSync(join(tmp, "c.pem")) }, (_q, s) => {
    s.writeHead(200, { "content-type": "text/html" });
    s.end(chatHtml);
  })
  .listen(port, "127.0.0.1");

try {
  const ctx = await chromium.launchPersistentContext(join(tmp, "profile"), {
    headless: false,
    ignoreHTTPSErrors: true,
    viewport: { width: 1100, height: 610 },
    deviceScaleFactor: 2,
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

  const chat = await ctx.newPage();
  await chat.goto(chatUrl);
  await chat.waitForTimeout(2500);
  await chat.screenshot({ path: join(build, "chat.png") });

  // The popup, aimed at the chat tab (opened as a tab it would otherwise see itself as active).
  const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: "https://chatgpt.com/*" }))[0].id);
  const openPopup = async () => {
    const popup = await ctx.newPage();
    await popup.setViewportSize(popupSize);
    await popup.addInitScript(([id, url]) => {
      chrome.tabs.query = async () => [{ id, url, active: true }];
    }, [tabId, chatUrl]);
    await popup.goto(`chrome-extension://${extId}/popup/popup.html`);
    await popup.addStyleTag({ content: "html,body{overflow:hidden!important} ::-webkit-scrollbar{display:none}" });
    await popup.waitForTimeout(1500);
    return popup;
  };

  const saved = {};
  for (const fmt of ["pdf", "docx", "md", "html", "txt", "json"]) {
    const popup = await openPopup();
    await popup.locator(`#format-grid [data-format="${fmt}"]`).click();
    await popup.waitForTimeout(500);
    if (fmt === "pdf") await popup.locator("body").screenshot({ path: join(build, "popup.png") });
    const download = chat.waitForEvent("download");
    await popup.locator("#export-button").click();
    saved[fmt] = join(build, `lisbon.${fmt}`);
    await (await download).saveAs(saved[fmt]);
    await popup.close();
  }

  // The question chooser, with one question left out.
  const chooser = await openPopup();
  await chooser.locator('[data-nav="content"]').first().click();
  await chooser.waitForTimeout(500);
  await chooser.locator("#qa-selection-list input[type=checkbox]").nth(2).click();
  await chooser.waitForTimeout(500);
  await chooser.locator("body").screenshot({ path: join(build, "questions.png") });
  await ctx.close();

  // Every saved file as a picture.
  // Page 1 without part of its margins, so its text is larger in the picture.
  const crop = ["-x", "90", "-y", "70", "-W", "1474", "-H", "2000"];
  const page1 = (pdf, name) =>
    execFileSync("pdftoppm", ["-png", "-r", "200", "-f", "1", "-l", "1", ...crop, "-singlefile", pdf, join(build, name)]);
  page1(saved.pdf, "pdf");
  execFileSync("soffice", ["--headless", "--convert-to", "pdf", "--outdir", tmp, saved.docx], { stdio: "ignore" });
  page1(join(tmp, "lisbon.pdf"), "docx");
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 640, height: 640 }, deviceScaleFactor: 2 });
  await page.goto(pathToFileURL(saved.html).href);
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(build, "html.png") });
  const esc = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
  for (const fmt of ["md", "txt", "json"]) {
    const text = esc(readFileSync(saved[fmt], "utf8").slice(0, 2500));
    await page.setContent(
      `<body style="margin:0;background:#fff"><pre style="font:19px/1.5 'JetBrains Mono','DejaVu Sans Mono',monospace;white-space:pre-wrap;margin:0;padding:28px;color:#1f2937">${text}</pre>`,
    );
    await page.screenshot({ path: join(build, `${fmt}.png`) });
  }

  // The popup open over the chat, as the browser shows it.
  const b64 = (f) => readFileSync(join(build, f)).toString("base64");
  await page.setViewportSize({ width: 1100, height: 610 });
  await page.setContent(`<body style="margin:0;overflow:hidden">
    <img src="data:image/png;base64,${b64("chat.png")}" style="position:absolute;left:0;top:0;width:1100px">
    <img src="data:image/png;base64,${b64("popup.png")}" style="position:absolute;right:20px;top:8px;width:${popupSize.width}px;border-radius:12px;box-shadow:0 12px 44px rgba(0,0,0,.4)">`);
  await page.screenshot({ path: join(build, "chat-popup.png") });
  await browser.close();

  // The extension's own icon and the chatbot logos it ships.
  for (const f of ["icon.svg", "chatgpt-logo.svg", "claude-logo.svg", "gemini-spark.svg"])
    copyFileSync(join(ext, "assets/icons", f), join(build, f));
} finally {
  server.close();
  rmSync(tmp, { recursive: true, force: true });
}
