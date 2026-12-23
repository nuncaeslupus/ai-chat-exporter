/**
 * The small panel shown over the chat page while several chats are exported:
 * says what is happening, asks to keep the tab open, and stops the run.
 *
 * In a shadow root, so neither the site's CSS nor the parsers' selectors
 * (which only ever look inside the conversation) can touch it.
 */

const HOST_ID = 'ai-chat-exporter-bulk-panel';

const CSS = `
:host{all:initial}
.panel{position:fixed;z-index:2147483647;left:50%;bottom:24px;transform:translateX(-50%);
display:flex;align-items:center;gap:16px;max-width:calc(100vw - 32px);box-sizing:border-box;
padding:14px 16px 14px 20px;border-radius:14px;background:#0a6b54;color:#fff;
font:15px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;box-shadow:0 12px 36px rgba(0,0,0,.35)}
.text{min-width:0}
p{margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:460px}
.main{font-weight:600}
button{flex:none;min-height:40px;padding:0 16px;border:1px solid #fff;border-radius:10px;
background:transparent;color:#fff;font:inherit;font-weight:600;cursor:pointer}
button:hover{background:rgba(255,255,255,.14)}
button:focus-visible{outline:3px solid #fff;outline-offset:2px}
`;

export interface PanelText {
  main: string;
  detail: string;
  stop: string;
}

export function showBulkPanel(text: PanelText, onStop: () => void): void {
  hideBulkPanel();
  const host = document.createElement('div');
  host.id = HOST_ID;
  const root = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = CSS;

  const panel = document.createElement('div');
  panel.className = 'panel';
  const words = document.createElement('div');
  words.className = 'text';
  words.setAttribute('role', 'status');
  for (const [className, value] of [
    ['main', text.main],
    ['detail', text.detail],
  ] as const) {
    const line = document.createElement('p');
    line.className = className;
    line.textContent = value;
    words.appendChild(line);
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = text.stop;
  button.addEventListener('click', () => {
    button.disabled = true;
    onStop();
  });
  panel.append(words, button);
  root.append(style, panel);
  document.documentElement.appendChild(host);
}

/** Change the first line in place, so the button keeps its focus. */
export function updateBulkPanel(main: string): void {
  const line = document.getElementById(HOST_ID)?.shadowRoot?.querySelector('.main');
  if (line) line.textContent = main;
}

export function hideBulkPanel(): void {
  document.getElementById(HOST_ID)?.remove();
}
