/**
 * Scroll-to-load: parse every turn of a virtualized conversation, not just the
 * window that happens to be rendered.
 *
 * chatgpt.com and claude.ai both virtualize conversation turns -- nodes are
 * mounted and unmounted as the viewport moves, not merely hidden with
 * `content-visibility` -- so a single parse sees one window of the chat.
 * Measured live on 2026-11-13: a 3-exchange ChatGPT conversation had 4 of its 6
 * message units in the DOM at rest and only 2 of 6 scrolled to the top. The
 * export silently lost the rest, and when the rendered window held no complete
 * user+assistant pair the popup reported "no conversation" on a page whose
 * selectors were all healthy.
 *
 * Because the turns are *unmounted* rather than hidden, no scroll position
 * leaves them all in the DOM at once: scrolling and then parsing once would
 * still see a window. So the pass walks the scroller from the bottom upwards
 * and stitches each window's pairs onto the ones already collected. Walking
 * upwards also gives the page the chance to fetch older turns it had not
 * loaded at all.
 *
 * The contract is "never worse than the plain parse": the walk's result is
 * used only when it contains everything `parser.parse()` already saw (see
 * `containsAll`). A pass that is cut short by the step cap before it reaches
 * the user's own position therefore falls back rather than returning a
 * conversation missing the turns in front of them.
 *
 * chatgpt.com and gemini.google.com also *paginate*: a conversation opens
 * with only its latest turns (10 on both sites, measured live 2026-12-21; ChatGPT's
 * fetch asks for `num_turns=10`) and fetches an older page each time the
 * scroller reaches the top -- seconds later on Gemini, 2.6-2.9 s measured. A
 * platform that sets `selectors.olderTurns` makes the walk wait at the top, up
 * to `waitMs`, for the content to grow before it concludes it has reached the
 * first turn. Gemini does not virtualize, so it gets a lighter pass instead of
 * the walk: scroll to the top, wait, repeat until nothing more arrives, then
 * parse once.
 */

import type { IParser, ParseResult, QAPair } from '../../core/types';

/**
 * Hard cap on scroll steps, each `STEP_FRACTION` of a viewport. An export must
 * finish even on a conversation that keeps loading older turns forever.
 */
export const MAX_SCROLL_STEPS = 500;

/**
 * Cap on "scroll to the top, wait for an older page" rounds, so an export ends
 * even on a page that keeps growing.
 */
export const MAX_LOAD_ROUNDS = 200;

/** How long to let the page mount newly revealed turns after each scroll. */
export const SETTLE_MS = 150;

/** How long to wait for a mounted turn to be drawn. Grok takes about 0.9 s. */
export const PENDING_TURN_MS = 4000;

/**
 * How far to scroll per step, as a fraction of the viewport.
 *
 * Successive windows must *overlap*: a pair is only harvested where its
 * question and its answer are mounted at the same time, so stepping by a whole
 * viewport drops any pair that straddles a window boundary. Half a viewport
 * guarantees every pair shorter than that is wholly inside some window.
 */
const STEP_FRACTION = 0.5;

/**
 * How much taller than its viewport a candidate must be to count as *the*
 * scroller. A conversation page has several nested scroll boxes that are a few
 * pixels over their content; the one holding the chat is far taller.
 */
const SCROLLABLE_MARGIN_PX = 200;

/**
 * The first candidate of `custom.scrollContainer` that is actually scrollable.
 *
 * ChatGPT names its scroller (`.thread-scroll-container`); Claude's selector is
 * a loose candidate list, because the live scroller is an inner element whose
 * utility classes churn. No `scrollContainer` means no pass.
 */
function findScroller(doc: Document, selector: string | undefined): HTMLElement | null {
  if (!selector) {
    return null;
  }
  for (const candidate of doc.querySelectorAll<HTMLElement>(selector)) {
    if (candidate.scrollHeight > candidate.clientHeight + SCROLLABLE_MARGIN_PX) {
      return candidate;
    }
  }
  return null;
}

/** Whether a response is still being written: never scroll a live turn away. */
function isStreaming(parser: IParser, doc: Document): boolean {
  const selector = parser.selectors.custom?.streamingTurn;
  return !!selector && doc.querySelector(selector) !== null;
}

/**
 * Identity of a pair across windows. `pair.id` is regenerated on every parse
 * and `pair.index` is a position within one window, so the content is the only
 * thing that identifies the same exchange seen twice.
 *
 * ponytail: content keying drops one of two *adjacent* exchanges whose question
 * and answer text are both byte-identical, when the two are together taller
 * than a step so that no window mounts both. The walk then sees windows `[A]`,
 * `[A]` and cannot tell "the same pair again" from "the next pair, identical" --
 * they are the same observation. `overlapLength` reads it as the former and
 * `containsAll` passes it, since the baseline window holds neither copy.
 *
 * The upgrade path is per-message identity that survives unmounting, and it is
 * not available today: a virtualizer remounts a turn as a *fresh node*, so no
 * DOM-node identity carries over, and only the app's own id attribute does.
 * ChatGPT has one (`custom.messageIdAttr`, `data-message-id`); Claude's DOM
 * carries no per-message id at all (its turns expose only `data-testid`,
 * `data-test-render-count` and `data-is-streaming`). Keying on `message.id`
 * regardless would be worse, not better: both parsers fall back to
 * `generateId()` per element when the attribute is missing, and a generated id
 * never matches across windows, so every such pair would be re-prepended at
 * every one of the up-to-100 steps -- trading a rare silent drop for frequent
 * silent duplication.
 *
 * Fix it when a platform exposes a stable id for every message, or when the
 * merge is rebuilt on turn geometry rather than on parsed text.
 */
function pairKey(pair: QAPair): string {
  return `${pair.question.content}\u0000${pair.answer.content}`;
}

/** The same exchange, seen twice -- whole in both windows, or whole in one. */
function matches(pair: QAPair, other: QAPair | undefined): boolean {
  if (other === undefined) {
    return false;
  }
  return pairKey(pair) === pairKey(other) || subsumes(pair, other) || subsumes(other, pair);
}

/**
 * How many of `incoming`'s trailing pairs are already the leading pairs of
 * `collected` -- i.e. where the two overlapping windows join.
 *
 * Matching runs of pairs rather than individual pairs is what keeps two
 * genuinely distinct exchanges that happen to have identical text ("thanks" /
 * "you're welcome", twice in one chat) from collapsing into one: they are told
 * apart by their position in the sequence, not by their content.
 *
 * A pair matches its own partial copy as well, since a boundary can fall inside
 * one grouped answer. Keying strictly on the answer text failed the join
 * *outright* there -- the whole run stopped matching, so both copies survived
 * and so did the pairs around them, which the export then printed twice.
 */
function overlapLength(incoming: QAPair[], collected: QAPair[]): number {
  for (let length = Math.min(incoming.length, collected.length); length > 0; length -= 1) {
    const tail = incoming.slice(incoming.length - length);
    if (tail.every((pair, index) => matches(pair, collected[index]))) {
      return length;
    }
  }
  return 0;
}

/**
 * Whether `whole` is the same exchange as `part`, seen with more of its answer.
 *
 * One turn can deliver several assistant units and units unmount
 * independently, so a window boundary can fall *inside* one answer: the same
 * exchange is harvested once as `(Q, A1)` and again as `(Q, A1 + A2)`.
 * Identity is the pair id -- ChatGPT reads it off the turn's own
 * `data-turn-key`, so it repeats across windows. Content alone would fold two
 * *distinct* exchanges together whenever one answer happens to contain the
 * other ("Continue" -> "Done." beside "Continue" -> "Done. Next step."), and
 * the one with less of its answer would be the copy thrown away. A parser that
 * leaves the id regenerated per parse never subsumes, which costs it only the
 * duplicate this fold removes.
 *
 * The longer answer need not *contain* the shorter one: a Claude project
 * transcript renders a message as an empty placeholder until it is measured,
 * so one window reads `A1 + A3` and the next `A1 + A2 + A3`. With the id
 * already proving it is the same turn, requiring a substring made every such
 * window fail to join and the export printed the conversation once per
 * window (192 pairs for 22 questions, measured live 2026-12-18).
 */
function subsumes(whole: QAPair, part: QAPair): boolean {
  return (
    whole.id === part.id &&
    whole.question.content === part.question.content &&
    whole.answer.content.length > part.answer.content.length
  );
}

/**
 * Whether `haystack` holds at least as many of each pair as `needles` does.
 *
 * A pair the walk completed counts as holding the partial copy the plain parse
 * saw, or the contract would reject the very result that fixed it.
 */
function containsAll(haystack: QAPair[], needles: QAPair[]): boolean {
  const left = [...haystack];
  for (const needle of needles) {
    const exact = left.findIndex((pair) => pairKey(pair) === pairKey(needle));
    const at = exact >= 0 ? exact : left.findIndex((pair) => subsumes(pair, needle));
    if (at < 0) {
      return false;
    }
    left.splice(at, 1);
  }
  return true;
}

/**
 * The chat the address names. The rest of the address may change without a
 * switch: Grok keeps a message id in `rid`. Its project chats differ in `chat`.
 */
function openChat({ location }: Document): string {
  return `${location.pathname} ${new URLSearchParams(location.search).get('chat') ?? ''}`;
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
}

/** Wait until the scroller is taller than `height`, for at most `waitMs`. */
async function grows(scroller: HTMLElement, height: number, waitMs: number): Promise<boolean> {
  for (let waited = 0; waited < waitMs; waited += SETTLE_MS) {
    await settle();
    if (scroller.scrollHeight > height) {
      return true;
    }
  }
  return false;
}

/**
 * Pull every older page into the DOM, then parse once.
 *
 * The position is restored relative to the *bottom*: the pages arrive above
 * the user's turns, so the same `scrollTop` would now show older ones.
 */
async function loadOlder(
  parser: IParser,
  doc: Document,
  scroller: HTMLElement,
  base: ParseResult & { conversation: NonNullable<ParseResult['conversation']> },
  waitMs: number
): Promise<ParseResult> {
  const fromBottom = scroller.scrollHeight - scroller.scrollTop;
  const chat = openChat(doc);
  let result: ParseResult;
  try {
    for (let round = 0; round < MAX_LOAD_ROUNDS; round += 1) {
      const height = scroller.scrollHeight;
      scroller.scrollTop = 0;
      if (!(await grows(scroller, height, waitMs))) {
        break;
      }
    }
    result = parser.parse();
  } finally {
    scroller.scrollTop = scroller.scrollHeight - fromBottom;
  }
  const pairs = result.conversation?.pairs ?? [];
  // Same contract as the walk: never return less than the user already had,
  // and never another chat the user switched to while the pages loaded.
  return result.success &&
    pairs.length > 0 &&
    openChat(doc) === chat &&
    containsAll(pairs, base.conversation.pairs)
    ? result
    : base;
}

/** What one pass remembers from window to window. */
interface Pass {
  /** The tabs to go back to. */
  opened: Set<Element>;
  /** False once a turn stayed undrawn for the whole wait: it will not come. */
  awaitTurns: boolean;
}

/**
 * Wait for turns that are mounted but still empty (`custom.pendingTurn`). Grok
 * draws a chat's answers about a second after its questions, and a window
 * parsed in between loses exchanges, or no longer joins the one below it.
 */
async function turnsDrawn(parser: IParser, doc: Document, pass: Pass): Promise<void> {
  const selector = parser.selectors.custom?.pendingTurn;
  if (!selector || !pass.awaitTurns || isStreaming(parser, doc)) return;
  for (let waited = 0; doc.querySelector(selector); waited += SETTLE_MS) {
    if (waited >= PENDING_TURN_MS) {
      pass.awaitTurns = false;
      return;
    }
    await settle();
  }
}

/** DeepSeek's tabs react to the press; `click()` alone does nothing there. */
function selectTab(tab: Element): void {
  tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
}

/**
 * Parse what is on the page. Blocks that show a drawing instead of their text
 * (`custom.sourceTab`: DeepSeek's Mermaid diagrams) are switched to the text
 * first; the tab each one was on goes into `pass.opened`.
 *
 * They stay switched for the whole walk. Switching back after every parse
 * changes the turn's height twice per step, and DeepSeek answers a height
 * change by moving the scroll position: the walk was pushed back as far as it
 * had stepped and never reached the top (measured live 2026-12-23).
 */
async function parseWindow(parser: IParser, doc: Document, pass: Pass): Promise<ParseResult> {
  await turnsDrawn(parser, doc, pass);
  const selector = parser.selectors.custom?.sourceTab;
  const tabs = selector && !isStreaming(parser, doc) ? [...doc.querySelectorAll(selector)] : [];
  if (tabs.length > 0) {
    for (const tab of tabs) {
      const shown = tab.parentElement?.querySelector('[role="tab"][aria-selected="true"]');
      if (shown) pass.opened.add(shown);
      selectTab(tab);
    }
    await settle();
  }
  return parser.parse();
}

/** Put the drawings back. */
function closeSources(opened: Set<Element>): void {
  for (const tab of opened) {
    if (tab.isConnected) selectTab(tab);
  }
  opened.clear();
}

async function walk(parser: IParser, doc: Document): Promise<ParseResult> {
  const pass: Pass = { opened: new Set(), awaitTurns: true };
  try {
    return await readTurns(parser, doc, pass);
  } finally {
    closeSources(pass.opened);
  }
}

async function readTurns(parser: IParser, doc: Document, pass: Pass): Promise<ParseResult> {
  const older = parser.selectors.olderTurns;
  const virtualized = parser.selectors.custom?.scrollContainer;
  const scroller = findScroller(doc, virtualized ?? older?.scroller);
  // Where the user is, measured before `parseWindow` opens a diagram's source:
  // that changes the height, and the drawing is back when this is restored.
  // From the bottom where older pages may arrive above the user's turns;
  // otherwise the same offset, as heights below may change.
  const originalScrollTop = scroller?.scrollTop ?? 0;
  const fromBottom = (scroller?.scrollHeight ?? 0) - originalScrollTop;
  const chat = openChat(doc);
  const base = await parseWindow(parser, doc, pass);
  if (openChat(doc) !== chat) {
    return { success: false, error: 'Another chat was opened during the export' };
  }
  if (!base.success || !base.conversation || !scroller || isStreaming(parser, doc)) {
    return base;
  }
  if (older && !virtualized) {
    return loadOlder(
      parser,
      doc,
      scroller,
      { ...base, conversation: base.conversation },
      older.waitMs
    );
  }
  const waitMs = older?.waitMs ?? 0;

  const warnings = [...(base.warnings ?? [])];
  let pairs: QAPair[] = [];

  /** Stitch this window onto the front of what the lower windows gave us. */
  const harvest = async (): Promise<void> => {
    const result = await parseWindow(parser, doc, pass);
    const incoming = result.conversation?.pairs ?? [];
    warnings.push(...(result.warnings ?? []));
    const overlap = overlapLength(incoming, pairs);
    // Across the join, keep whichever copy of the exchange has more of its
    // answer: one turn can deliver several assistant units and they unmount
    // independently, so a window can hold only the first of them.
    const joined = pairs.slice(0, overlap).map((collected, index) => {
      const seen = incoming[incoming.length - overlap + index];
      return seen !== undefined && seen.answer.content.length > collected.answer.content.length
        ? seen
        : collected;
    });
    pairs = [...incoming.slice(0, incoming.length - overlap), ...joined, ...pairs.slice(overlap)];
  };

  try {
    const step = Math.max(1, Math.round(scroller.clientHeight * STEP_FRACTION));
    scroller.scrollTop = scroller.scrollHeight;
    await settle();
    await harvest();
    for (let i = 0; i < MAX_SCROLL_STEPS; i += 1) {
      if (scroller.scrollTop > 0) {
        scroller.scrollTop -= step;
        await settle();
      } else if (!(await grows(scroller, scroller.scrollHeight, waitMs))) {
        // At the top, and no older page arrived: this is the first turn.
        break;
      }
      await harvest();
    }
  } finally {
    if (pass.opened.size > 0) {
      closeSources(pass.opened);
      await settle();
    }
    scroller.scrollTop = waitMs > 0 ? scroller.scrollHeight - fromBottom : originalScrollTop;
  }

  // The user moved to another chat during the walk: its turns are not this one's.
  if (openChat(doc) !== chat) {
    return base;
  }

  // The "never worse than the plain parse" contract. A walk that resolved the
  // wrong element, or that ran out of steps before reaching the user's own
  // position, can hold *fewer* exchanges than they already had on screen --
  // which is what `containsAll` catches. Counting as well would discard a walk
  // that gained no pair but completed one: a lone deep-research exchange taller
  // than the viewport has one pair either way, and only the walk has all of it.
  if (!containsAll(pairs, base.conversation.pairs)) {
    return base;
  }
  // A walk that found nothing has disproved nothing: `containsAll` holds
  // trivially when `base` has no pairs either, and `base.drift` is then the
  // only report of the selector break.
  if (pairs.length === 0) {
    return base;
  }

  // `drift` is a verdict on the one window `base` was parsed from -- a
  // `turns-dropped` or `content-shortfall` against a partial render. The walk
  // has since completed that conversation, so carrying it over reports a defect
  // the stitched result does not have. Dropped, not recomputed: every window's
  // parse-time report is equally partial, and a selector that really broke
  // yields no pairs, which is the fall-back-to-`base` path above.
  const { drift: _partialWindowDrift, ...rest } = base;
  return {
    ...rest,
    ...(warnings.length > 0 ? { warnings: [...new Set(warnings)] } : {}),
    conversation: {
      ...base.conversation,
      pairs: pairs.map((pair, index) => ({ ...pair, index })),
    },
  };
}

/**
 * Passes run one at a time: export and print can be in flight together
 * (lo-08b0), and two walks sharing a scroller would interleave their scrolling
 * and restore each other's stale positions.
 */
let queue: Promise<unknown> = Promise.resolve();

/**
 * Parse the conversation, scrolling virtualized turns into the DOM first.
 *
 * Returns the plain `parser.parse()` result unchanged when there is nothing to
 * do: no scroll container for this platform, the page is not scrollable, a
 * response is streaming, or the walk did not improve on what was already there.
 */
export function parseAllTurns(parser: IParser, doc: Document = document): Promise<ParseResult> {
  const pass = queue.then(() => walk(parser, doc));
  queue = pass.catch(() => undefined);
  return pass;
}
