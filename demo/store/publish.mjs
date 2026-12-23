// Copies the drawn screenshots (demo/build/pictures/) to docs/store-listings/screenshots/<locale>/,
// where scripts/cws-listing.mjs and build/amo-previews.cjs take them from, and writes
// captions.json, their headlines. Run through `make store-screenshots`.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const demo = resolve(import.meta.dirname, "..");
const out = resolve(demo, "../docs/store-listings/screenshots");
/** The pictures in board order, and the i18n key of each headline. */
const SHOTS = ["save", "document", "formats", "choose", "works"];

const captions = {};
for (const file of readdirSync(join(demo, "i18n"))) {
  const locale = file.replace(".yaml", "");
  const folder = locale.replace("-", "_"); // as in _locales/
  const texts = JSON.parse(readFileSync(join(demo, "i18n", file), "utf8"));
  rmSync(join(out, folder), { recursive: true, force: true });
  mkdirSync(join(out, folder), { recursive: true });
  SHOTS.forEach((name, i) =>
    copyFileSync(
      join(demo, `build/pictures/${locale}/chrome/screenshot-${i + 1}.png`),
      join(out, folder, `${i + 1}-${name}.png`),
    ),
  );
  captions[folder] = SHOTS.map((name) => texts[name].replaceAll("\n", locale === "ja" || locale === "zh-CN" ? "" : " "));
}
writeFileSync(join(out, "captions.json"), `${JSON.stringify(captions, null, 2)}\n`);
