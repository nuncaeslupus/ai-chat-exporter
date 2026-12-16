#!/usr/bin/env node
/**
 * Store screenshots (1280x800) of the real popup, per language.
 *
 * Not shipped code. Serves the built popup (dist/chrome) to a headless
 * Chromium with a stubbed `chrome` API that answers with an invented
 * conversation, frames it next to a mock chat page and writes
 * docs/store-listings/screenshots/<locale>/<n>-<name>.jpg, plus captions.json
 * (the headlines, for build/amo-previews.cjs).
 *
 * A caption's \n marks where a line may break (CJK has no spaces to wrap at).
 *
 * Usage, from the repository root, after `pnpm build:chrome`:
 *
 *     node scripts/store-screenshots.mjs [locale ...]   # default: en es de fr ja zh_CN
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';

// Playwright comes from the environment, not the project's dependencies.
const { chromium } = createRequire(import.meta.url)('playwright');

const ROOT = resolve(import.meta.dirname, '..');
const DIST = join(ROOT, 'dist/chrome');
const FONTS = join(ROOT, 'node_modules/@fontsource');
const OUT = join(ROOT, 'docs/store-listings/screenshots');
const ORIGIN = 'https://ext.test';
const W = 1280;
const H = 800;

/** Captions and the invented conversation, per locale. */
const COPY = {
  en: {
    shots: [
      ['Save any AI chat in one click', 'Pick a format, press Save. That’s it.'],
      ['Saved straight to Downloads', 'No dialogs, no folders to choose. Open it right away.'],
      ['Make it yours', '19 languages, file names, text size, light or dark.'],
      ['Export just the questions you want', 'Leave out what you don’t need.'],
    ],
    title: 'Planning a week in Lisbon',
    qa: [
      [
        'What should I see in Lisbon in a week?',
        'Here is a day-by-day plan: Alfama and the castle on day one, Belém on day two…',
      ],
      [
        'Which day trips are worth it?',
        'Sintra is the classic one. Cascais is great if you want the coast…',
      ],
      ['How do I get around?', 'Get a Viva Viagem card for trams, metro and trains.'],
      ['Where should I eat?', 'Try the Time Out Market for variety, and a tasca in Mouraria.'],
    ],
  },
  es: {
    shots: [
      ['Guarda cualquier chat de IA en un clic', 'Elige un formato y pulsa Guardar. Así de fácil.'],
      ['Guardado directo en Descargas', 'Sin diálogos ni carpetas que elegir. Ábrelo al momento.'],
      ['A tu manera', '19 idiomas, nombre de archivo, tamaño de texto, claro u oscuro.'],
      ['Exporta solo las preguntas que quieras', 'Deja fuera lo que no necesites.'],
    ],
    title: 'Una semana en Lisboa',
    qa: [
      [
        '¿Qué ver en Lisboa en una semana?',
        'Aquí tienes un plan por días: Alfama y el castillo el primer día, Belém el segundo…',
      ],
      ['¿Qué excursiones merecen la pena?', 'Sintra es la clásica. Cascais si quieres costa…'],
      [
        '¿Cómo me muevo por la ciudad?',
        'Compra la tarjeta Viva Viagem para tranvía, metro y tren.',
      ],
      ['¿Dónde comer?', 'El Time Out Market para variedad, y una tasca en Mouraria.'],
    ],
  },
  de: {
    shots: [
      ['Jeden KI-Chat mit einem Klick sichern', 'Format wählen, Speichern drücken. Fertig.'],
      ['Direkt in Downloads gespeichert', 'Keine Dialoge, keine Ordnerwahl. Sofort öffnen.'],
      ['Ganz nach deinem Geschmack', '19 Sprachen, Dateiname, Textgröße, hell oder dunkel.'],
      ['Nur die Fragen exportieren, die du willst', 'Lass weg, was du nicht brauchst.'],
    ],
    title: 'Eine Woche in Lissabon',
    qa: [
      [
        'Was sollte ich in einer Woche in Lissabon sehen?',
        'Hier ist ein Plan pro Tag: Alfama und die Burg am ersten Tag, Belém am zweiten…',
      ],
      [
        'Welche Tagesausflüge lohnen sich?',
        'Sintra ist der Klassiker. Cascais, wenn du ans Meer willst…',
      ],
      ['Wie komme ich herum?', 'Hol dir die Viva-Viagem-Karte für Tram, Metro und Zug.'],
      ['Wo soll ich essen?', 'Der Time Out Market für Vielfalt, eine Tasca in der Mouraria.'],
    ],
  },
  fr: {
    shots: [
      [
        'Enregistrez un chat IA en un clic',
        'Choisissez un format, cliquez sur Enregistrer. C’est tout.',
      ],
      [
        'Enregistré directement dans Téléchargements',
        'Ni boîte de dialogue ni dossier à choisir. Ouvrez-le tout de suite.',
      ],
      ['À votre façon', '19 langues, nom de fichier, taille du texte, clair ou sombre.'],
      [
        'Exportez seulement les questions voulues',
        'Laissez de côté ce dont vous n’avez pas besoin.',
      ],
    ],
    title: 'Une semaine à Lisbonne',
    qa: [
      [
        'Que voir à Lisbonne en une semaine ?',
        'Voici un programme jour par jour : l’Alfama et le château le premier jour, Belém le deuxième…',
      ],
      [
        'Quelles excursions valent le coup ?',
        'Sintra est la classique. Cascais si vous voulez la mer…',
      ],
      ['Comment me déplacer ?', 'Prenez la carte Viva Viagem pour tram, métro et train.'],
      ['Où manger ?', 'Le Time Out Market pour le choix, et une tasca dans la Mouraria.'],
    ],
  },
  ja: {
    shots: [
      ['AIチャットを\nワンクリックで保存', '形式を選んで保存を押すだけ。'],
      ['ダウンロードにそのまま保存', 'ダイアログもフォルダ選択もなし。すぐに開けます。'],
      ['自分好みに', '19言語、ファイル名、文字サイズ、ライト／ダーク。'],
      ['必要な質問だけを\nエクスポート', '不要な部分は外せます。'],
    ],
    title: 'リスボン1週間の旅の計画',
    qa: [
      [
        'リスボンで1週間、何を見るべき？',
        '日ごとのプランです。1日目はアルファマと城、2日目はベレン…',
      ],
      ['日帰り旅行のおすすめは？', '定番はシントラ。海ならカスカイスがおすすめです…'],
      ['移動手段は？', 'トラム、地下鉄、電車にはViva Viagemカードが便利です。'],
      ['どこで食べればいい？', '種類ならタイムアウト・マーケット、モウラリアの食堂もおすすめ。'],
    ],
  },
  zh_CN: {
    shots: [
      ['一键保存任何 AI 对话', '选好格式，点击保存，就这么简单。'],
      ['直接保存到“下载”文件夹', '无需对话框，无需选择文件夹。保存后立即打开。'],
      ['按你的习惯来', '19 种语言、文件名、文字大小、浅色或深色。'],
      ['只导出你想要的问题', '不需要的部分可以去掉。'],
    ],
    title: '里斯本一周旅行计划',
    qa: [
      ['在里斯本一周该看些什么？', '这是按天的安排：第一天阿尔法玛和城堡，第二天贝伦…'],
      ['哪些一日游值得去？', '辛特拉是经典之选。想看海就去卡斯凯什…'],
      ['怎么在城里出行？', '办一张 Viva Viagem 卡，电车、地铁和火车都能用。'],
      ['去哪里吃饭？', 'Time Out 市场选择多，也可以去莫拉里亚的小餐馆。'],
    ],
  },
};

/** "Works with", per locale, before the platform names on every shot. */
const WORKS_WITH = {
  en: 'Works with',
  es: 'Funciona con',
  de: 'Funktioniert mit',
  fr: 'Compatible avec',
  ja: '対応サービス',
  zh_CN: '支持',
};

const SHOTS = [
  { name: 'save', theme: 'light', act: async () => {} },
  { name: 'saved', theme: 'light', act: async (f) => f.click('#export-button') },
  { name: 'settings', theme: 'light', act: async (f) => f.click('#header-gear') },
  {
    name: 'questions',
    theme: 'dark',
    partial: true,
    act: async (f) => f.click('[data-nav="content"]'),
  },
];

const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

/** Runs inside the popup frame before its scripts: the `chrome` API, answered locally. */
function stub({ messages, conversation, store }) {
  if (window.top === window) return;
  localStorage.setItem('lastExportFormat', 'pdf');
  const fill = (key, subs) => {
    const entry = messages[key];
    if (!entry) return '';
    const values = [].concat(subs ?? []);
    return entry.message.replace(/\$(\d)/g, (_, n) => String(values[n - 1] ?? ''));
  };
  const pick = (keys) => {
    if (keys == null) return { ...store };
    const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
    return Object.fromEntries(list.filter((k) => k in store).map((k) => [k, store[k]]));
  };
  const conv = {
    ...conversation,
    exportedAt: new Date(),
    pairs: conversation.pairs.map((p) => ({
      ...p,
      question: { ...p.question, timestamp: new Date() },
      answer: { ...p.answer, timestamp: new Date() },
    })),
  };
  const tab = { id: 1, url: 'https://chatgpt.com/c/lisbon' };
  window.chrome = {
    runtime: {
      id: 'stub',
      lastError: undefined,
      getURL: (p) => `${location.origin}/${String(p).replace(/^\//, '')}`,
      getManifest: () => ({ version: '1.5.0', content_scripts: [] }),
      sendMessage: async () => ({}),
      onMessage: { addListener() {} },
    },
    i18n: { getMessage: fill, getUILanguage: () => 'en' },
    storage: {
      local: {
        get: async (k) => pick(k),
        set: async (o) => void Object.assign(store, o),
        remove: async () => {},
      },
      sync: { get: async () => ({}), set: async () => {}, remove: async () => {} },
    },
    tabs: {
      query: async () => [tab],
      get: async () => tab,
      create: async () => ({}),
      sendMessage: async (_id, msg) =>
        msg.type === 'get_conversation' ? { success: true, data: conv } : { success: true },
    },
    downloads: { showDefaultFolder() {} },
  };
}

function stage(copy, shot, index) {
  const [headline, sub] = copy.shots[index];
  const dark = shot.theme === 'dark';
  const bubbles = copy.qa
    .slice(0, 2)
    .map(
      ([q, a]) =>
        `<div class="q">${q}</div><div class="a">${a}<i></i><i></i><i class="short"></i></div>`
    )
    .join('');
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:'Source Sans 3';font-weight:400;src:url(/fonts/source-sans-3/files/source-sans-3-latin-400-normal.woff2)}
@font-face{font-family:'Source Sans 3';font-weight:700;src:url(/fonts/source-sans-3/files/source-sans-3-latin-700-normal.woff2)}
@font-face{font-family:'Noto Sans JP';font-weight:400;src:url(/fonts/noto-sans-jp/files/noto-sans-jp-japanese-400-normal.woff2)}
@font-face{font-family:'Noto Sans JP';font-weight:700;src:url(/fonts/noto-sans-jp/files/noto-sans-jp-japanese-700-normal.woff2)}
@font-face{font-family:'Noto Sans SC';font-weight:400;src:url(/fonts/noto-sans-sc/files/noto-sans-sc-chinese-simplified-400-normal.woff2)}
@font-face{font-family:'Noto Sans SC';font-weight:700;src:url(/fonts/noto-sans-sc/files/noto-sans-sc-chinese-simplified-700-normal.woff2)}
*{box-sizing:border-box;margin:0}
body{width:${W}px;height:${H}px;overflow:hidden;font-family:'Source Sans 3',${copy.font};
 background:${dark ? 'radial-gradient(circle at 20% 15%,#14453a,#08201a 70%)' : 'radial-gradient(circle at 20% 15%,#e3f6ef,#bfe8da 75%)'};
 color:${dark ? '#eef5f1' : '#0c2f26'}}
.copy{position:absolute;left:64px;top:0;bottom:0;width:430px;display:flex;flex-direction:column;gap:22px;padding-top:200px}
.works{position:absolute;left:64px;bottom:64px;display:flex;align-items:center;gap:10px;font-size:18px}
.works span{opacity:.75}
.works b{padding:6px 14px;border-radius:16px;font-weight:700;background:${dark ? 'rgba(127,217,190,.14)' : 'rgba(10,107,84,.1)'}}
.logo{width:64px;height:64px}
h1{font-size:46px;line-height:1.12;font-weight:700;letter-spacing:-.01em}
p{font-size:23px;line-height:1.4;opacity:.8}
.win{position:absolute;left:540px;top:56px;width:690px;height:690px;border-radius:14px;overflow:hidden;
 background:${dark ? '#1c1f1e' : '#fff'};box-shadow:0 24px 60px rgba(0,40,30,.25)}
.bar{height:44px;display:flex;align-items:center;gap:8px;padding:0 16px;background:${dark ? '#2a2e2d' : '#eef1f0'}}
.bar b{width:11px;height:11px;border-radius:50%;background:${dark ? '#555' : '#cfd6d3'}}
.url{margin-left:14px;flex:1;height:26px;border-radius:13px;background:${dark ? '#1c1f1e' : '#fff'};font:14px/26px 'Source Sans 3',${copy.font};padding:0 14px;color:#7a8a84}
.chat{padding:30px 34px;width:250px;display:flex;flex-direction:column;gap:18px;font-size:16px;color:${dark ? '#d8dedc' : '#2b3431'}}
.chat h2{font-size:18px;font-weight:700;margin-bottom:6px}
.q{align-self:flex-start;max-width:100%;background:${dark ? '#2f3533' : '#eef1f0'};padding:10px 16px;border-radius:16px}
.a{line-height:1.5}
.a i{display:block;height:10px;border-radius:5px;background:${dark ? '#2f3533' : '#e9eeec'};margin-top:10px}
.a i.short{width:60%}
iframe{position:absolute;right:40px;top:96px;width:436px;border:0;border-radius:12px;
 box-shadow:0 18px 50px rgba(0,30,20,.35);background:transparent;transform:scale(1.08);transform-origin:top right}
</style></head><body>
<div class="copy"><img class="logo" src="/assets/icons/icon-128.png"><h1>${headline.replaceAll('\n', '<br>')}</h1><p>${sub}</p></div>
<div class="works"><span>${copy.worksWith}</span><b>ChatGPT</b><b>Claude</b><b>Gemini</b></div>
<div class="win"><div class="bar"><b></b><b></b><b></b><div class="url">chatgpt.com/c/lisbon</div></div>
<div class="chat"><h2>${copy.title}</h2>${bubbles}</div></div>
<iframe src="/popup/popup.html" scrolling="no"></iframe>
</body></html>`;
}

const FONT_STACK = {
  ja: "'Noto Sans JP',sans-serif",
  zh_CN: "'Noto Sans SC',sans-serif",
};

async function main() {
  const locales = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(COPY);
  const browser = await chromium.launch();
  for (const locale of locales) {
    const copy = {
      ...COPY[locale],
      worksWith: WORKS_WITH[locale],
      font: FONT_STACK[locale] ?? 'sans-serif',
    };
    if (!copy.shots) throw new Error(`no copy for ${locale}`);
    const messages = JSON.parse(readFileSync(join(DIST, '_locales/en/messages.json'), 'utf-8'));
    const conversation = {
      id: 'lisbon',
      title: copy.title,
      platform: 'chatgpt',
      url: 'https://chatgpt.com/c/lisbon',
      pairs: copy.qa.map(([q, a], index) => ({
        id: `p${index}`,
        index,
        selected: true,
        question: { id: `q${index}`, role: 'user', content: q },
        answer: { id: `a${index}`, role: 'assistant', content: a },
      })),
    };
    mkdirSync(join(OUT, locale), { recursive: true });
    for (const [index, shot] of SHOTS.entries()) {
      const store = {
        language_preference: locale.replace('_', '-') === 'en' ? 'en' : locale,
        theme_preference: shot.theme,
        last_export_format: 'pdf',
      };
      const context = await browser.newContext({
        viewport: { width: W, height: H },
        colorScheme: shot.theme,
      });
      // The last shot shows a partial selection: one question left out.
      const pairs = conversation.pairs.map((p) => ({
        ...p,
        selected: !shot.partial || p.index !== 2,
      }));
      await context.addInitScript(stub, {
        messages,
        conversation: { ...conversation, pairs },
        store,
      });
      await context.route(`${ORIGIN}/**`, (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/stage.html')
          return route.fulfill({ contentType: 'text/html', body: stage(copy, shot, index) });
        const file = path.startsWith('/fonts/') ? join(FONTS, path.slice(7)) : join(DIST, path);
        try {
          route.fulfill({
            contentType: TYPES[extname(file)] ?? 'application/octet-stream',
            body: readFileSync(file),
          });
        } catch {
          route.fulfill({ status: 404, body: '' });
        }
      });
      const page = await context.newPage();
      page.on('pageerror', (e) => console.error(`${locale}/${shot.name}:`, e.message));
      await page.goto(`${ORIGIN}/stage.html`);
      const frame = page.frameLocator('iframe');
      await frame.locator('#export-button:not([disabled])').waitFor();
      await shot.act(page.frames()[1]);
      await page.waitForTimeout(400);
      // Size the frame to the popup's own height, as the browser would.
      const height = await page.frames()[1].evaluate(() => document.documentElement.scrollHeight);
      await page.evaluate(
        (h) => (document.querySelector('iframe').style.height = `${Math.min(h, 640)}px`),
        height
      );
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(200);
      const file = join(OUT, locale, `${index + 1}-${shot.name}.jpg`);
      await page.screenshot({ path: file, type: 'jpeg', quality: 92 });
      console.log(file.replace(`${ROOT}/`, ''));
      await context.close();
    }
  }
  await browser.close();
  // Store captions (Firefox Add-ons shows one per screenshot): the headlines.
  const captions = Object.fromEntries(
    Object.entries(COPY).map(([locale, { shots }]) => [
      locale,
      shots.map(([h]) => h.replaceAll('\n', '')),
    ])
  );
  writeFileSync(join(OUT, 'captions.json'), `${JSON.stringify(captions, null, 2)}\n`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
