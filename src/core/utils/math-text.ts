/**
 * Readable math from LaTeX source, without a TeX engine: `$x_i^2 + \alpha$`
 * becomes x with a subscript i and superscript 2, plus α. Covers what chat
 * answers actually use (Greek, operators, relations, \frac, \sqrt, \text,
 * scripts); anything unknown keeps its command name. Markdown export keeps the
 * LaTeX source instead, which is what a reader pastes into a math tool.
 */

export interface MathPart {
  text: string;
  pos: 'base' | 'sup' | 'sub';
}

const SYMBOLS: Record<string, string> = {
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  epsilon: 'ε',
  varepsilon: 'ε',
  zeta: 'ζ',
  eta: 'η',
  theta: 'θ',
  vartheta: 'ϑ',
  iota: 'ι',
  kappa: 'κ',
  lambda: 'λ',
  mu: 'μ',
  nu: 'ν',
  xi: 'ξ',
  pi: 'π',
  rho: 'ρ',
  sigma: 'σ',
  tau: 'τ',
  upsilon: 'υ',
  phi: 'φ',
  varphi: 'φ',
  chi: 'χ',
  psi: 'ψ',
  omega: 'ω',
  Gamma: 'Γ',
  Delta: 'Δ',
  Theta: 'Θ',
  Lambda: 'Λ',
  Xi: 'Ξ',
  Pi: 'Π',
  Sigma: 'Σ',
  Phi: 'Φ',
  Psi: 'Ψ',
  Omega: 'Ω',
  sum: '∑',
  prod: '∏',
  int: '∫',
  oint: '∮',
  partial: '∂',
  nabla: '∇',
  infty: '∞',
  cdot: '·',
  times: '×',
  div: '÷',
  pm: '±',
  mp: '∓',
  ast: '∗',
  circ: '∘',
  leq: '≤',
  le: '≤',
  geq: '≥',
  ge: '≥',
  neq: '≠',
  ne: '≠',
  approx: '≈',
  equiv: '≡',
  sim: '∼',
  propto: '∝',
  ll: '≪',
  gg: '≫',
  to: '→',
  rightarrow: '→',
  leftarrow: '←',
  Rightarrow: '⇒',
  Leftarrow: '⇐',
  leftrightarrow: '↔',
  Leftrightarrow: '⇔',
  implies: '⇒',
  iff: '⇔',
  mapsto: '↦',
  in: '∈',
  notin: '∉',
  subset: '⊂',
  subseteq: '⊆',
  supset: '⊃',
  cup: '∪',
  cap: '∩',
  emptyset: '∅',
  forall: '∀',
  exists: '∃',
  neg: '¬',
  land: '∧',
  lor: '∨',
  ldots: '…',
  cdots: '⋯',
  dots: '…',
  degree: '°',
  prime: '′',
  lim: 'lim',
  log: 'log',
  ln: 'ln',
  exp: 'exp',
  sin: 'sin',
  cos: 'cos',
  tan: 'tan',
  max: 'max',
  min: 'min',
  det: 'det',
  quad: '  ',
  qquad: '    ',
};

/** Commands whose braced argument is shown as plain text. */
const TEXT_COMMANDS = new Set([
  'text',
  'mathrm',
  'mathbf',
  'mathit',
  'mathsf',
  'mathtt',
  'operatorname',
  'textbf',
  'textit',
  'boldsymbol',
  'mathbb',
  'mathcal',
  'displaystyle',
  'left',
  'right',
  'big',
  'Big',
]);

function stripDelimiters(src: string): string {
  const s = src.trim();
  const pairs: [string, string][] = [
    ['$$', '$$'],
    ['$', '$'],
    ['\\[', '\\]'],
    ['\\(', '\\)'],
  ];
  for (const [open, close] of pairs) {
    if (s.startsWith(open) && s.endsWith(close) && s.length >= open.length + close.length) {
      return s.slice(open.length, s.length - close.length).trim();
    }
  }
  return s;
}

/** Read one argument at `i`: a {group} or a single (possibly \command) token. */
function readArg(src: string, i: number): [string, number] {
  while (src[i] === ' ') i++;
  if (src[i] === '{') {
    let depth = 0;
    for (let j = i; j < src.length; j++) {
      if (src[j] === '{') depth++;
      else if (src[j] === '}' && --depth === 0) return [src.slice(i + 1, j), j + 1];
    }
    return [src.slice(i + 1), src.length];
  }
  if (src[i] === '\\') {
    const m = /^\\([a-zA-Z]+|.)/.exec(src.slice(i));
    if (m) return [m[0], i + m[0].length];
  }
  return [src[i] ?? '', i + 1];
}

const simple = (t: string) => /^[\p{L}\p{N}.]+$/u.test(t);
const wrap = (t: string) => (simple(t) ? t : `(${t})`);

/** Flatten to base text (no scripts), used for \frac/\sqrt arguments and scripts. */
function flat(src: string): string {
  return toParts(src)
    .map((p) => (p.pos === 'base' ? p.text : `${p.pos === 'sup' ? '^' : '_'}${wrap(p.text)}`))
    .join('');
}

function toParts(src: string): MathPart[] {
  const parts: MathPart[] = [];
  const push = (text: string, pos: MathPart['pos'] = 'base') => {
    if (!text) return;
    const last = parts[parts.length - 1];
    if (last?.pos === pos) last.text += text;
    else parts.push({ text, pos });
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i] ?? '';
    if (ch === '^' || ch === '_') {
      const [arg, next] = readArg(src, i + 1);
      push(flat(arg), ch === '^' ? 'sup' : 'sub');
      i = next;
    } else if (ch === '\\') {
      const m = /^\\([a-zA-Z]+|.)/.exec(src.slice(i));
      const name = m?.[1] ?? '';
      i += m?.[0].length ?? 1;
      if (name === 'frac' || name === 'dfrac' || name === 'tfrac') {
        const [a, n1] = readArg(src, i);
        const [b, n2] = readArg(src, n1);
        push(`${wrap(flat(a))}/${wrap(flat(b))}`);
        i = n2;
      } else if (name === 'sqrt') {
        const [a, n1] = readArg(src, i);
        push(`√${wrap(flat(a))}`);
        i = n1;
      } else if (TEXT_COMMANDS.has(name)) {
        if (src[i] === '{') {
          const [a, n1] = readArg(src, i);
          push(flat(a));
          i = n1;
        }
      } else if (name in SYMBOLS) {
        push(SYMBOLS[name] ?? name);
      } else if (name === ',' || name === ';' || name === ' ' || name === ':') {
        push(' ');
      } else if (name === '!') {
        // negative thin space: nothing
      } else if (name === '{' || name === '}' || name === '%' || name === '$' || name === '&') {
        push(name);
      } else if (name === '\\') {
        push(' ');
      } else {
        push(name);
      }
    } else if (ch === '{' || ch === '}') {
      i++;
    } else {
      push(ch);
      i++;
    }
  }
  return parts;
}

/** LaTeX (delimited or not) to base/superscript/subscript parts. */
export function mathToParts(latex: string): MathPart[] {
  return toParts(stripDelimiters(latex));
}

const SUP: Record<string, string> = { '1': '¹', '2': '²', '3': '³' };

/**
 * One line of text, for outputs with no sub/superscript formatting (PDF).
 * Only ¹ ² ³ are in the PDF font; other scripts read as ^x and _x.
 */
export function mathToText(latex: string, keep: (ch: string) => boolean = () => true): string {
  const ascii: Record<string, string> = {
    '∑': 'sum ',
    '∏': 'prod ',
    '∫': 'int ',
    '∂': 'd',
    '∞': 'inf',
    '≤': '<=',
    '≥': '>=',
    '≠': '!=',
    '≈': '~',
    '→': '->',
    '←': '<-',
    '⇒': '=>',
    '√': 'sqrt',
    '∈': ' in ',
    '…': '...',
  };
  const fix = (t: string) => [...t].map((c) => (keep(c) ? c : (ascii[c] ?? c))).join('');
  return mathToParts(latex)
    .map((p) => {
      if (p.pos === 'base') return fix(p.text);
      if (p.pos === 'sup' && [...p.text].every((c) => SUP[c] !== undefined && keep(SUP[c]))) {
        return [...p.text].map((c) => SUP[c]).join('');
      }
      return `${p.pos === 'sup' ? '^' : '_'}${wrap(fix(p.text))}`;
    })
    .join('');
}
