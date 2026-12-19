// Screenshot a static HTML page at its body size: node render-page.cjs <page.html> <w> <h> <out.png>
const path = require('path');
const { chromium } = require('playwright');

(async () => {
  const [page, w, h, out] = process.argv.slice(2);
  const browser = await chromium.launch();
  const tab = await browser.newPage({ viewport: { width: Number(w), height: Number(h) } });
  await tab.goto('file://' + path.resolve(page));
  await tab.waitForLoadState('networkidle');
  await tab.screenshot({ path: out });
  await browser.close();
})();
