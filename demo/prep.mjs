// Prepares the real inputs for the promo video (demo/storyboard.json): the built extension is loaded
// in Chromium against a local copy of a ChatGPT DOM fixture (tests/fixtures/dom-snapshots), exports
// the conversation in every format, and the exported files are rendered to pictures in demo/build/.
// Nothing leaves the machine: chatgpt.com is mapped to a local HTTPS server, so the real site is
// never contacted. Run through `make demo` (needs ffmpeg, openssl, pdftoppm, soffice).
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright"); // CJS resolution, so NODE_PATH works

const root = resolve(import.meta.dirname, "..");
const ext = join(root, "dist/chrome");
const build = join(root, "demo/build");
const port = 8443;
/** How much larger the popup close-up in the video is drawn. */
const ZOOM = 1.6;
const tmp = mkdtempSync(join(tmpdir(), "demo-prep-"));
mkdirSync(build, { recursive: true });

execFileSync("openssl", [
  "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=chatgpt.com",
  "-addext", "subjectAltName=DNS:chatgpt.com", "-keyout", join(tmp, "k.pem"), "-out", join(tmp, "c.pem"),
], { stdio: "ignore" });

// Styling only: the parser keys off data attributes and classes.
const style = `<style>
  body { font: 17px/1.6 system-ui, 'Inter', sans-serif; background: #fff; color: #1a1a1a; margin: 0; }
  main { max-width: 760px; margin: 0 auto; padding: 36px 24px; }
  [data-turn=user] { background: #f1f1f1; border-radius: 16px; padding: 4px 18px; margin: 16px 0 16px 120px; }
  pre { background: #f6f6f6; padding: 0; border-radius: 10px; white-space: normal; border: 1px solid #e3e3e3; margin: 14px 0; }
  pre .h-9 { background: #ececec; padding: 6px 14px; font: 13px system-ui; color: #555; border-radius: 10px 10px 0 0; }
  pre code { display: block; white-space: pre; font: 14px/1.5 'DejaVu Sans Mono', monospace; padding: 12px 16px; overflow: hidden; }
  ::-webkit-scrollbar { display: none; }
  pre img { max-height: 90px; }
  table { border-collapse: collapse; } td, th { border: 1px solid #ccc; padding: 4px 10px; }
</style>`;
const fixture = readFileSync(join(root, "tests/fixtures/dom-snapshots/chatgpt/comprehensive.html"), "utf8")
  .replace("</head>", `${style}</head>`);
// A second conversation (a real capture with a table, lists, a quote, code and LaTeX) is only exported.
const showcase = readFileSync(join(root, "tests/fixtures/dom-snapshots/chatgpt/formatting-showcase-2026-07.html"), "utf8");
const server = https
  .createServer({ key: readFileSync(join(tmp, "k.pem")), cert: readFileSync(join(tmp, "c.pem")) }, (q, s) => {
    s.writeHead(200, { "content-type": "text/html" });
    s.end(q.url.includes("showcase") ? showcase : fixture);
  })
  .listen(port, "127.0.0.1");

const FORMATS = ["pdf", "docx", "md", "html", "txt", "json"];
try {
  const ctx = await chromium.launchPersistentContext(join(tmp, "profile"), {
    headless: false,
    ignoreHTTPSErrors: true,
    viewport: { width: 1280, height: 800 },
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
  await chat.goto("https://chatgpt.com/c/demo");
  await chat.waitForTimeout(2500);
  await chat.screenshot({ path: join(build, "chat.png") });
  await chat.mouse.move(640, 400);
  await chat.mouse.wheel(0, 700);
  await chat.waitForTimeout(800);
  await chat.screenshot({ path: join(build, "chat-2.png") });

  // The popup, aimed at the chat tab (opened as a tab it would otherwise see itself as active).
  const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: "https://chatgpt.com/*" }))[0].id);
  const files = {};
  const exportAs = async (fmt, url, name, snap) => {
    const popup = await ctx.newPage();
    await popup.setViewportSize({ width: 436, height: 620 });
    await popup.addInitScript(([id, u]) => {
      chrome.tabs.query = async () => [{ id, url: u, active: true }];
    }, [tabId, url]);
    await popup.goto(`chrome-extension://${extId}/popup/popup.html`);
    await popup.addStyleTag({ content: "html,body{overflow:hidden!important} ::-webkit-scrollbar{display:none}" });
    await popup.waitForTimeout(1500);
    await popup.locator(`#format-grid [data-format="${fmt}"]`).click();
    await popup.waitForTimeout(500);
    if (snap) {
      await popup.locator("body").screenshot({ path: join(build, "popup.png") });
      // The same popup laid out at 1.6x, so the close-up in the video stays sharp.
      await popup.setViewportSize({ width: Math.round(436 * ZOOM), height: Math.round(620 * ZOOM) });
      const zoomStyle = await popup.addStyleTag({ content: `html{zoom:${ZOOM}}` });
      await popup.waitForTimeout(300);
      await popup.locator("body").screenshot({ path: join(build, "popup-zoom.png") });
      await zoomStyle.evaluate((el) => el.remove());
      await popup.setViewportSize({ width: 436, height: 620 });
    }
    const download = chat.waitForEvent("download");
    await popup.getByRole("button", { name: /^Save as/ }).click();
    const d = await download;
    files[name] = join(build, `${name}.${fmt}`);
    await d.saveAs(files[name]);
    await popup.close();
  };
  for (const fmt of FORMATS) await exportAs(fmt, "https://chatgpt.com/c/demo", `export-${fmt}`, fmt === "pdf");
  await chat.goto("https://chatgpt.com/c/showcase");
  await chat.waitForTimeout(1000);
  await exportAs("pdf", "https://chatgpt.com/c/showcase", "show-pdf", false);
  await exportAs("docx", "https://chatgpt.com/c/showcase", "show-docx", false);
  await exportAs("md", "https://chatgpt.com/c/showcase", "show-md", false);
  await ctx.close();

  // Render every exported file to a picture.
  const toPng = (pdf, prefix, last = 3) => execFileSync("pdftoppm", ["-png", "-r", "80", "-f", "1", "-l", String(last), pdf, join(build, prefix)]);
  const docxToPdf = (docx) => {
    execFileSync("soffice", ["--headless", "--convert-to", "pdf", "--outdir", tmp, docx], { stdio: "ignore" });
    return join(tmp, docx.split("/").pop().replace(/\.docx$/, ".pdf"));
  };
  toPng(files["export-pdf"], "pdf");
  toPng(docxToPdf(files["export-docx"]), "docx");
  toPng(files["show-pdf"], "showpdf", 2);
  toPng(docxToPdf(files["show-docx"]), "showdocx", 2);

  const shot = async (html, out, w, h) => {
    const b = await chromium.launch();
    const p = await b.newPage({ viewport: { width: w, height: h } });
    await p.setContent(html);
    await p.screenshot({ path: out });
    await b.close();
  };
  const esc = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
  const mono = "font:19px/1.5 'DejaVu Sans Mono',monospace;white-space:pre-wrap;margin:0;padding:24px;";
  const md = readFileSync(files["export-md"], "utf8");
  await shot(`<body style="margin:0;background:#fbfbf8"><pre style="${mono}color:#222">${esc(md.slice(0, 1800))}</pre>`, join(build, "md.png"), 640, 800);
  const txt = readFileSync(files["export-txt"], "utf8");
  await shot(`<body style="margin:0;background:#fff"><pre style="${mono}color:#222">${esc(txt.slice(0, 1800))}</pre>`, join(build, "txt.png"), 640, 800);
  const json = readFileSync(files["export-json"], "utf8");
  await shot(`<body style="margin:0;background:#fff"><pre style="${mono}color:#222">${esc(json.slice(0, 1800))}</pre>`, join(build, "json.png"), 640, 800);
  // The saved web page, opened as a file.
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1000, height: 800 } });
  await p.goto(pathToFileURL(files["export-html"]).href);
  await p.waitForTimeout(500);
  await p.screenshot({ path: join(build, "html.png") });
  await b.close();

  // Top halves of the pages, so a grid of small cards stays readable.
  for (const f of ["pdf-1", "docx-1", "md", "txt", "json", "html"]) {
    execFileSync("convert", [join(build, `${f}.png`), "-gravity", "north", "-crop", f === "html" ? "1000x640+0+0" : "640x410+0+0", "+repage", join(build, `${f}-top.png`)]);
  }

  // The part of the Markdown export worth showing: from the first heading on.
  const showMd = readFileSync(files["show-md"], "utf8");
  writeFileSync(join(build, "show-excerpt.md"), showMd.slice(showMd.indexOf("## ")).split("\n").slice(0, 34).join("\n"));

  // The extension's own icon and the chatbot logos it ships, for the store art and the "works with" scene.
  for (const f of ["icon.svg", "chatgpt-logo.svg", "claude-logo.svg", "gemini-spark.svg"]) {
    copyFileSync(join(ext, "assets/icons", f), join(build, f));
  }

  // Compose: the chat page with the popup floating over it.
  const b64 = (f) => readFileSync(join(build, f)).toString("base64");
  await shot(`<body style="margin:0;position:relative;width:1280px;height:800px;overflow:hidden">
    <img src="data:image/png;base64,${b64("chat.png")}" style="position:absolute;left:0;top:0;width:1280px">
    <img src="data:image/png;base64,${b64("popup.png")}" style="position:absolute;right:34px;top:28px;width:436px;border-radius:12px;box-shadow:0 14px 50px rgba(0,0,0,.45)">`,
    join(build, "chat-popup.png"), 1280, 800);
  // Close-up: the chat dimmed, the popup large enough to read in the video.
  await shot(`<body style="margin:0;position:relative;width:1280px;height:800px;overflow:hidden;background:#000">
    <img src="data:image/png;base64,${b64("chat.png")}" style="position:absolute;left:0;top:0;width:1280px;opacity:.45;filter:blur(1.5px)">
    <img src="data:image/png;base64,${b64("popup-zoom.png")}" style="position:absolute;left:50%;top:24px;transform:translateX(-50%);max-height:752px;border-radius:16px;box-shadow:0 18px 60px rgba(0,0,0,.55)">`,
    join(build, "chat-popup-zoom.png"), 1280, 800);
  console.log(`prepared ${readdirSync(build).length} files in ${build}`);
} finally {
  server.close();
  rmSync(tmp, { recursive: true, force: true });
}
