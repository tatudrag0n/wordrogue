// ============================================================================
// ワードローグ — 語辞書と「文の成立判定」
//
// ここがこのゲームの心臓。語を並べて連結した文字列が、
// 辞書で完全に分割できるときだけ「文が成立する」。
// 成立しなければその武器は無効化される。
//
//   「火」「の」「球」 -> 「火の球」 -> ['火','の','球'] -> 成立 (分节)
//   「火」「球」       -> 「火球」   -> ['火','球']    -> 成立 (形の二字熟語は無い)
//   「発」「電」「する」 -> 「発電する」 -> 熟語「発電」に する が付く (電する は不成立)
//   「火」             -> 「火」     -> 1 語          -> 不成立 (文にならない)
//   「の」             -> 「の」     -> 接続詞だけ    -> 不成立 (実質語が無い)
//   「爆裂」「する」   -> 「爆裂する」 -> 合成成立
//   「風」「の」「潮」「の」「銃」 -> のが 2 回 -> 成立 (自然さの減点)
// ============================================================================

import {
  RAW_TABLES, TAIL_UNMODIFIABLE, WEAPON_WORDS, WEAPON_WORD_SET, isWeaponWord,
  SHAPE_WORDS, isShapeWord,
} from './words.core.js?v=3.68';
import { CATEGORIES, ELEMENTS, elementPalette, blendElementPalette } from './words.core.js?v=3.68';
import { PHRASE_BONUS } from './words.phrase.js';
import {
  checkConnectors, checkTailModifier, CONNECTORS, CONNECT_ORDER, POS,
  PREDICATE_CONNECTORS, isAdnominal, isConnector, formAfter,
} from './words.connect.js';
import { poolOfText, posOfText } from './words.pool.js';
import { rankMul } from './ranks.js?v=3.68';

export {
  CATEGORIES, ELEMENTS, elementPalette, blendElementPalette, PHRASE_BONUS, CONNECTORS, CONNECT_ORDER, POS,
  TAIL_UNMODIFIABLE, SHAPE_WORDS, isShapeWord,
  PREDICATE_CONNECTORS, isAdnominal, isConnector,
  // 武器語 (基本武器) の一覧と判定。UI もここを通る。
  WEAPON_WORDS, WEAPON_WORD_SET as BASIC_WEAPONS, isWeaponWord,
};

/** 単語 ID 採番用。 */
let wordUid = 0;

/** @type {Record<string, {text:string,cat:string,el:string|null,fx:Object,player:Object|null}>} */
export const WORDS = Object.create(null);

/** 分割判定に使う語の長さの上限。 */
export const MAX_WORD_LEN = 5;

/** 二重定義された語。データ側のバグ検出用。 */
export const DUPLICATES = [];

/**
 * 効果の列を読む。`p.` が付いたキーはプレイヤー側 (部位強化で体に効く) 、
 * 無いキーは武器側 (文の効果) 。同じ語が両方持ってよい。
 * 分けるのはカテゴリではなくキーの書き方だけ — 「自身語」という分類は無い。
 */
const parseFx = (tokens) => {
  const fx = {};
  const player = {};
  for (const t of tokens) {
    const m = /^(p\.)?([A-Za-z]+)([+-][\d.]+)$/.exec(t);
    if (!m) continue;
    const v = parseFloat(m[3]);
    const into = m[1] ? player : fx;
    into[m[2]] = (into[m[2]] || 0) + v;
  }
  return { fx, player: Object.keys(player).length ? player : null };
};

for (const table of RAW_TABLES) {
  for (const line of table.split('\n')) {
    const row = line.trim();
    if (!row) continue;
    const [text, cat, el, ...fx] = row.split(/\s+/);
    if (!text || !CATEGORIES[cat]) continue;

    // 同じ語が二重に定義されていた場合は初回定義を採用して記録。
    if (WORDS[text]) {
      DUPLICATES.push(text);
      continue;
    }

    const { fx: effects, player } = parseFx(fx);
    // 品詞と接続詞プールは語ごとに words.pool.js で決める。
    const pool = poolOfText(text);
    // 接続詞を 1 つしか持たない語 (必 → ず / 特 → に) は文に組み込みにくい。
    // どの接続詞も付けられない語が選ぶ価値を失わないよう、効果を少し強くする。
    if (new Set(pool.map((e) => e.k)).size <= 1) {
      for (const k of Object.keys(effects)) effects[k] *= 1.2;
      if (player) for (const k of Object.keys(player)) player[k] *= 1.2;
    }
    // 複数カテゴリ: 本来の分類 (cat) に加え、動詞の形 (述語) を持つ語は
    // 用言としても扱う (震える・還る・鍛える・癒える …)。cats は複数持ちうる。
    const cats = [cat];
    if (cat !== 'verb' && pool.some((e) => e.pred)) cats.push('verb');
    WORDS[text] = {
      text,
      cat,
      cats,
      el: el && el !== '-' ? el : null,
      fx: effects,
      // 体にだけ効く効果 (語テーブルで `p.` を付けたキー)。
      player,
      pos: posOfText(text),
      // この語の直後に付く送り仮名 (接続詞)。
      pool,
    };
    wordUid++;
  }
}

// 接続詞 (送り仮名) も分割のために辞書へ入れる。効果は CONNECTORS が正。
for (const k of CONNECT_ORDER) {
  if (WORDS[k]) { DUPLICATES.push(k); continue; }
  WORDS[k] = {
    text: k, cat: 'connect', cats: ['connect'], el: null, fx: CONNECTORS[k].fx, player: null, pos: null, pool: [],
  };
}

/** い形容の語 (表示・検査用)。プールの品詞から作る。 */
export const ADJ_STEMS = new Set(Object.keys(WORDS).filter((w) => WORDS[w].pos === POS.adj));
/** な形容の語 (表示・検査用)。 */
export const NA_ADJ_STEMS = new Set(Object.keys(WORDS).filter((w) => WORDS[w].pos === POS.naadj));

/** 品詞。 */
export function posOf(text) { return WORDS[text]?.pos || null; }

/** 武器の文の末尾に置ける終止形。「〜する」「〜させる」は文として閉じる。 */
const TERMINAL_FORMS = new Set(['する', 'させる']);

/** 分割判定に使う語集合。 */
const DICT = new Set(Object.keys(WORDS));

/** 語にかな (平仮名・片仮名) が含まれるか。 */
const KANA_RE = /[ぁ-んァ-ヶー]/;
export function hasKana(text) { return KANA_RE.test(text); }

/**
 * 語彙から引ける語のカテゴリ。
 * 武器語 (基本武器) は語彙から引かない — レベルアップの 3 択でだけ得る。
 * 弾・環・玉・壁 のような物の語は、ただの語 (効果) なので引ける。
 * 接続詞は鍛冶の接続詞プールから無限に使えるので引かない。
 * 辞書には残す — 文の分割と末尾語の判定に使う。
 *
 * 「形態語」という分類は無い。武器の形を決めるのは基本武器の 18 語だけ。
 */
const isDrawableCat = (c) => c === 'element' || c === 'phenom'
  || c === 'modifier' || c === 'verb';

/** 語彙から引ける語だけ (接続詞・動詞・武器語を除く)。 */
export const DRAWABLE = Object.keys(WORDS).filter((w) => {
  const c = WORDS[w].cat;
  if (c === 'connect' || c === 'verb') return false;
  return c !== 'weapon';
});

/**
 * 語彙から引ける語。動詞も含む。
 * 接続詞は鍛冶の接続詞プールから無限に使えるので引かない。
 * 動詞は 1 枚で 1 つの動作になる。武器語 (基本武器) は 3 択でだけ得る。
 * 弾・環・玉 のような物の語はただの語 (効果) として引ける。
 * 出る比重は種別ごとに少しずつ抑えてある。
 */
export const DRAWABLE_ALL = Object.keys(WORDS).filter(
  (w) => isDrawableCat(WORDS[w].cat) && !isWeaponWord(w),
);

/** 接続詞。分割はするが、それだけでは文にならない。 */
export const CONNECTOR_SET = new Set(
  Object.keys(WORDS).filter((w) => WORDS[w].cat === 'connect'),
);

/**
 * 接続詞の一覧。鍛冶の接続詞プールが無限に出す。
 * 接続詞は語彙から引かない — 文を編集するときにいつでも使える。
 */
export const CONNECTOR_LIST = CONNECT_ORDER.slice();

/**
 * 開始時に放进語彙する語。漢字だけで、短いもの。
 * 漢字だけの武器をリズムよく並べるための土台にする。
 */
export const SIMPLE_POOL = Object.keys(WORDS).filter((w) => {
  const c = WORDS[w].cat;
  if (c !== 'element' && c !== 'phenom' && c !== 'modifier') return false;
  return !KANA_RE.test(w) && w.length <= 2;
});

/** 種別ごとの語配列。 */
export const WORDS_BY_CAT = {
  element: [], phenom: [], modifier: [], verb: [], connect: [], weapon: [],
};
for (const w of Object.keys(WORDS)) WORDS_BY_CAT[WORDS[w].cat].push(w);

/** 語を「インスタンス」として引くためのプロトタイプをキャッシュ。 */
export function makeWord(text) {
  const base = WORDS[text];
  if (!base) throw new Error(`未知の語: ${text}`);
  return {
    uid: wordUid++,
    text: base.text,
    cat: base.cat,
    cats: base.cats,
    el: base.el,
    fx: base.fx,
    player: base.player,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 文の組み立て
//
// 枠 (slots) には語だけが入る。接続詞は connects に入れて、
// connects[i] は slots[i] の直後 (つまり枠と枠のあいだ) に置かれる。
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 枠と接続詞から文の並び (evaluate に渡す配列) を作る。
 * @param {Array<object|null>} slots 枠。語だけ。
 * @param {Array<object|null>} connects 接続詞。connects[i] は slots[i] の直後。
 * @param {object|null} tailWord 末尾語。枠の外に固定で付く。
 * @returns {Array<object>}
 */
export function composeSegments(slots, connects, tailWord) {
  const out = [];
  const n = Math.max(slots.length, connects ? connects.length : 0);
  for (let i = 0; i < n; i++) {
    const w = slots[i];
    if (w) out.push(w);
    const c = connects && connects[i];
    if (c) out.push(c);
  }
  if (tailWord) out.push(tailWord);
  return out;
}

/** 文面 (結合した文字列)。末尾語も含める。 */
export function composeText(slots, connects, tailWord) {
  return composeSegments(slots, connects, tailWord).map((w) => w.text).join('');
}

// ─────────────────────────────────────────────────────────────────────────────
// 分节 (Segmentation) — 動的計画法で最長優先の分割を探す
// ─────────────────────────────────────────────────────────────────────────────

const segCache = new Map();

/**
 * 文字列を辞書で完全に分割する。
 * @param {string} s
 * @returns {string[]|null} 分割結果。不可なら null
 */
export function segment(s) {
  if (!s) return [];
  if (segCache.has(s)) return segCache.get(s);

  const n = s.length;
  // memo[i] = s.slice(i) の最短分割 (語数が少ないほうを採用)
  const memo = new Array(n + 1).fill(null);
  memo[n] = [];

  for (let i = n - 1; i >= 0; i--) {
    const lim = Math.min(MAX_WORD_LEN, n - i);
    for (let l = lim; l >= 1; l--) {
      const sub = s.slice(i, i + l);
      if (!DICT.has(sub)) continue;
      const rest = memo[i + l];
      if (!rest) continue;
      if (!memo[i] || rest.length + 1 < memo[i].length) memo[i] = [sub, ...rest];
    }
  }

  const out = memo[0];
  segCache.set(s, out);
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// 熟語の検出
//
// 文面は核語から始まる (例: 「力火球」)。そのため合成語は文面中の
// 部分列として探す。長いものから順に、部分文字列として現れたものを 1 つ採用する。
//
// 熟語は三字 (毒蝕弾) と二字 (発電) がある。採るのは最長の 1 つだけなので、
// 「大地震」のように二字熟語 (地震・大地) を含む三字熟語は三字熟語が勝つ。
// 同じ長さなら文の前にあるほう。1 文に熟語を 2 つ作っても乗るのは 1 つ
// (重ねがけで効果が膨らまないように、あえて単純にしてある)。
// ─────────────────────────────────────────────────────────────────────────────
const MAX_COMPOUND = Object.keys(PHRASE_BONUS).reduce((m, k) => Math.max(m, k.length), 2);

/**
 * 文面の [start, end) が登録済み熟語の内側にあるか。
 *
 * 熟語は最長 MAX_COMPOUND 文字。文面を熟語ごとに走査すると、辞書から拾った
 * 熟語が数千あるときに毎回の評価が重くなるので、位置の前後だけを見る。
 *
 * @param {string} joined 文面
 * @param {number} start 範囲の開始 (文字位置)
 * @param {number} end 範囲の終了 (文字位置)
 * @returns {boolean}
 */
export function inCompoundSpan(joined, start, end) {
  if (!joined || start < 0 || end <= start) return false;
  const width = end - start;
  for (let len = Math.max(2, width); len <= MAX_COMPOUND; len++) {
    for (let at = start - (len - width); at <= start; at++) {
      if (at < 0 || at + len > joined.length) continue;
      if (PHRASE_BONUS[joined.slice(at, at + len)]) return true;
    }
  }
  return false;
}

/**
 * 文面の中から最長の合成語を探す。
 * @param {string} text
 * @returns {{phrase:string,name:string,desc:string,fx:Object}|null}
 */
export function findCompound(text) {
  return findCompounds(text)[0] || null;
}

/**
 * 文面の中の合成語を **すべて** 探す。重なりは許さない。
 * 左から走査し、その位置で最長の熟語を採って、採ったぶんだけ進む。
 *   「毒蝕弾の発電刃」→ [毒蝕弾, 発電] (毒蝕 のような内側は採らない)
 * @param {string} text
 * @returns {Array<{phrase:string,name:string,desc:string,fx:Object,power:number,natural:number}>}
 */
export function findCompounds(text) {
  if (!text) return [];
  const out = [];
  let i = 0;
  while (i < text.length) {
    let hit = null;
    for (let l = Math.min(MAX_COMPOUND, text.length - i); l >= 2; l--) {
      const sub = text.slice(i, i + l);
      const p = PHRASE_BONUS[sub];
      if (p) { hit = p; break; }
    }
    if (hit) {
      out.push(hit);
      i += hit.phrase.length;
    } else {
      i++;
    }
  }
  // 長い熟語ほど先に来るように並べる (表示と内訳の主役は最初の 1 つ)。
  out.sort((a, b) => b.phrase.length - a.phrase.length);
  return out;
}

/**
 * 文面の各語が登録済みの熟語 (PHRASE_BONUS) の内側にあるか。
 *
 * 熟語は 1 つの名詞として扱う。中の動詞だった語 (爆風 の 爆、貫通 の 貫) は
 * 文の述語ではないので、動詞の数や文頭の品詞から外す。
 *
 * @param {string[]} segs 分割結果
 * @param {string} joined 連結した文面
 * @returns {{mask:boolean[], head:string|null}}
 *   mask … 各語が熟語の内側にあるか
 *   head … 文頭 (0 文字目) から始まる熟語。無ければ null
 */
function phraseMask(segs, joined) {
  const mask = new Array(segs.length).fill(false);
  /** 熟語の最後の語の位置。熟語は 1 つの名詞なので、末尾語の判定に使う。 */
  const ends = new Set();
  let head = null;
  // offs[i] は i 番目の語の開始位置。offs[segs.length] は文末。
  const offs = [];
  let off = 0;
  for (const t of segs) {
    offs.push(off);
    off += t.length;
  }
  offs.push(off);

  // 熟語は語の切れ目から切れ目までしか作れない。候補は語境界の組だけなので、
  // 熟語が何千と登録されていても調べる回数は語数の 2 乗で済む
  // (以前は熟語の数だけ文面を走査していて、辞書の熟語を入れると重くなった)。
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      const len = offs[j + 1] - offs[i];
      if (len > MAX_COMPOUND) break;
      const key = joined.slice(offs[i], offs[j + 1]);
      if (len < 2 || !PHRASE_BONUS[key]) continue;
      if (i === 0) head = key;
      for (let x = i; x <= j; x++) mask[x] = true;
      ends.add(j);
    }
  }
  return { mask, head, ends };
}

// ─────────────────────────────────────────────────────────────────────────────
// 文の成立判定
// ─────────────────────────────────────────────────────────────────────────────

export const GRADES = {
  // 紙の上で読む色。明るい地では彩度を上げるより濃くする。
  broken: { key: 'broken', name: '不成文', color: '#b8332b' },
  plain:  { key: 'plain',  name: '成立',   color: '#23703f' },
  idiom:  { key: 'idiom',  name: '名文',   color: '#a8770f' },
  great:  { key: 'great',  name: '絶句',   color: '#b3620f' },
};

const REASONS = {
  empty:      '語が置かれていない',
  onelexeme:  '実質語が 1 つだけ。文になっていない',
  unseg:      '辞書にある語に分割できない',
  noparticle: '接続詞だけの羅列。実質語が要る',
  fewwords:   '実質語が足りない。語を足してください',
  tailverb:   '末尾語を動詞が直接修飾している',
  tailparticle: '格の接続詞の後に末尾語が来る',
  tailform:   '形を表す語が隣り合っている',
  connorder:  '接続詞どうしが続いている',
  floatconn:  '接続詞が直前の語に結べない',
  tailconn:   '文末が接続詞で終わっている。述語のあとに語を置いて閉じること（例：貫く鉄）',
  connnoun:   '連用形の接続詞のあとに名詞が来ている',
  noobject:   '「〜を」のあとに動詞 (=目的語) が無い',
  intransitive: '「〜を」のあとに自動詞が来ている',
  subjectverb: '「〜の」のあとに他動詞が来ている (前の語が主体になれない)',
};

/**
 * 語の配列を評価して、文として成立するか判定し、効果を合算する。
 * @param {Array<{text:string}>} words
 * @param {{minContent?:number, tail?:string}} [opt]
 *   minContent … 実質語の最低数。既定は 2。
 *     武器は末尾語 (tail) を文に含めて評価するため、末尾語ぶん余分に要求する。
 *   tail … 末尾語のテキスト。渡すと末尾語の直前の語も日本語として正しいか見る。
 *     も判定する。武器は渡す。
 * @returns {{
 *   valid:boolean, reason:string, reasonText:string, text:string,
 *   segments:string[], content:number, grade:string, gradeInfo:Object,
 *   element:string, fx:Object, idiom:Object|null, idioms:Array, phraseBonus:number, bonusWords:number
 * }}
 */
export function evaluate(words, opt = {}) {
  const minContent = opt.minContent || 2;
  const texts = (words || []).map((w) => w.text);
  const joined = texts.join('');

  const base = {
    text: joined,
    segments: [],
    content: 0,
    verbs: 0,
    predicated: false,
    element: 'none',
    subElement: null,
    elements: [],
    fx: {},
    idiom: null,
    phraseBonus: 0,
    conn: null,
    compounds: [],
    bonusWords: 0,
    natural: 0,
    naturalParts: [],
  };

  if (!texts.length) {
    return { ...base, valid: false, reason: 'empty', reasonText: REASONS.empty, grade: 'broken', gradeInfo: GRADES.broken };
  }

  const segs = segment(joined);
  if (!segs) {
    return { ...base, valid: false, reason: 'unseg', reasonText: REASONS.unseg, grade: 'broken', gradeInfo: GRADES.broken };
  }
  // 熟語の範囲。熟語の中の動詞は名詞の一部なので、文の述語として数えない。
  const phrase = phraseMask(segs, joined);
  // 分割結果から実効語 (接続詞でない語) を数えながら効果を集計する。
  let content = 0;
  let verbs = 0;
  const elWeight = Object.create(null);
  const fx = Object.create(null);

  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const w = WORDS[s];
    if (!w) continue;
    // 接続詞は文の骨組みであって、実効語ではない。
    const filler = w.cat === 'connect';
    if (!filler) content++;
    if (w.cat === 'verb' && !phrase.mask[i]) verbs++;
    if (w.el) elWeight[w.el] = (elWeight[w.el] || 0) + 1;
    // 語のランク (言葉くじの重複で上がる) ぶんだけ効果を伸ばす。
    const rmul = rankMul(s);
    for (const [k, v] of Object.entries(w.fx)) {
      fx[k] = (fx[k] || 0) + v * rmul;
    }
  }

  // 成立条件: 実効語 (接続詞でない語) が minContent 個以上あること。
  //   実質語が 1 つだけ …「火の」     -> onelexeme
  // 「火の球」「火球」は実質語が 2 つなので成立する。
  if (content < minContent) {
    return {
      ...base, segments: segs, content, valid: false,
      reason: content === 0 ? 'noparticle' : (content === 1 ? 'onelexeme' : 'fewwords'),
      reasonText: content === 0 ? '接続詞だけの羅列。実質語が要る'
        : (content === 1 ? REASONS.onelexeme : REASONS.fewwords),
      grade: 'broken', gradeInfo: GRADES.broken,
    };
  }

  // 文末が接続詞で終わる文は不成文。
  //   接続詞は語に付くもので、文を閉じない。「氷を斬る」は「氷を斬る…」の途中。
  // ただし部位 (implicitTail) は「速い足」のように体の部位名が後ろに付く。
  // 連体形 (速い・静かな・駆ける) と「の」で終わる形だけは、その名詞に係る
  // 形として閉じてよい。連用形 (速く) や「を」で終わる形は閉じない。
  // ただし武器の文では「〜する」「〜させる」の終止形も文として成立する (「吸血する」など)。
  // 部位 (implicitTail) は名詞で閉じる必要があるため、従来どおり不成立のまま。
  let implicitClose = null;
  if (CONNECTOR_SET.has(segs[segs.length - 1])) {
    implicitClose = opt.implicitTail ? trailingModifier(segs) : null;
    const terminal = !opt.implicitTail && TERMINAL_FORMS.has(segs[segs.length - 1]);
    if (!implicitClose && !terminal) {
      return {
        ...base, segments: segs, content, valid: false,
        reason: 'tailconn', reasonText: REASONS.tailconn,
        grade: 'broken', gradeInfo: GRADES.broken,
      };
    }
  }

  // 接続詞の規則。語ごとのプールと、選んだ形の役割で見る。
  // 同じ接続詞 2 回は不成立ではなく、自然さの減点 (下)。
  const conn = checkConnectors(segs, WORDS);
  if (!conn.ok) {
    return {
      ...base, segments: segs, content, valid: false,
      reason: conn.reason, reasonText: conn.reasonText,
      conn,
      grade: 'broken', gradeInfo: GRADES.broken,
    };
  }

  // 接続詞の合成。束ねた 1 語として数える。
  //   「爆裂」+「する」 -> 爆裂する
  const compounds = conn.compounds;

  // 形を表す語どうしは隣り合えない。パーツ (部位) も同じ規則で落とす。
  // 「刃弾」「弾環」は日本語に無い並び。これは分類ではなく文法の規則で、
  // 語のカテゴリに「形態」は無い (弾・環・玉 はただの語=効果)。
  // 熟語の内側 (電光石火の 光石) は 1 つの名詞なので許す。
  // 末尾語との隣接は、下の末尾語判定が「末尾語を修飾できない」として扱う。
  {
    const tailIdx = opt.tail ? segs.lastIndexOf(opt.tail) : -1;
    for (let i = 0; i + 1 < segs.length; i++) {
      if (!isShapeWord(segs[i]) || !isShapeWord(segs[i + 1])) continue;
      if (phrase.mask[i] || phrase.mask[i + 1]) continue;
      if (opt.tail && (i === tailIdx || i + 1 === tailIdx)) continue;
      return {
        ...base, segments: segs, content, valid: false,
        reason: 'tailform',
        reasonText: `形を表す「${segs[i]}」と「${segs[i + 1]}」が隣り合っている。`
          + '「刃剣」のような重複は日本語に無い。語を 1 つ挟むこと。',
        conn, compounds,
        grade: 'broken', gradeInfo: GRADES.broken,
      };
    }
  }

  // 末尾語を日本語として正しく修飾できているか。
  //   「斬剣」「貫通を剣」… 用言や格助詞が直前にあるものは日本語に無い。
  //   「刃剣」… 形を表す語を 2 つ並べたものは無い。
  if (opt.tail && segs.length >= 1) {
    // 末尾語の位置。末尾語は 2 通りの渡され方をする。
    //   (a) 語の配列の最後に末尾語そのものが含まれている (tailIdx = 最後の語)
    //   (b) 末尾語は opt でだけ渡され、配列には含まれていない (tailIdx = 文末の 1 つ先)
    // どちらの呼び方でも「末尾語の直前の語」は同じ語を指すよう、ここで位置を揃える。
    // 以前は (a) 前提で segs[segs.length - 2] を決め打ちしていたため、(b) の
    // 呼び方では熟語の頭の語 (昇龍 の 昇、爆風 の 爆) を直前の語と誤認し、
    // 熟語マスク (phrase.ends) の照合もずれて、登録済み熟語 + 末尾語が
    // 軒並み tailverb で落ちていた。
    const tailIdx = segs[segs.length - 1] === opt.tail ? segs.length - 1 : segs.length;
    const prevIdx = tailIdx - 1;
    const last = prevIdx >= 0 ? segs[prevIdx] : null;
    const isConn = !!last && CONNECTOR_SET.has(last);
    // 接続詞なら、その場の役割 (連体・格「の」) で名詞を修飾できるかを見る。
    const lastC = isConn ? compounds.find((c) => c.idx === prevIdx) : null;
    const adn = !!lastC && (lastC.role === 'adn' || (lastC.role === 'case' && lastC.next === 'noun'));
    // 熟語の末尾 (爆裂 の 裂、貫通 の 通) は、語 1 つの品詞ではなく
    // 熟語 1 語の名詞として扱う。爆は動詞だが「爆裂弾」は日本語として正しい。
    // 直前の語が熟語の内側・末尾なら、その語単体の品詞では判定しない。
    const compoundEnd = !isConn && prevIdx >= 0 && phrase.ends.has(prevIdx);
    const tail = checkTailModifier(
      last, isConn ? null : (compoundEnd ? POS.noun : WORDS[last]?.pos), isConn, TAIL_UNMODIFIABLE, adn,
    );
    if (!tail.ok) {
      return {
        ...base, segments: segs, content, valid: false,
        reason: tail.reason, reasonText: tail.reasonText,
        conn, compounds,
        grade: 'broken', gradeInfo: GRADES.broken,
      };
    }

    // 末尾語に係っている「連体修飾句」の先頭も見る。
    //   「業火を斬られた刃剣」… された は名詞を修飾できるので通るが、
    //   その名詞句の頭が「刃」なので「刃剣」になる。日本語に無い。
    // 接続詞を挟んでも、末尾語に直続する語は形を表す語にできない。
    // 上で揃えた tailIdx の 1 つ前 (prevIdx) からたどる。末尾語の渡され方に
    // かかわらず同じ語から走査が始まる。
    for (let i = prevIdx; i >= 0; i--) {
      if (CONNECTOR_SET.has(segs[i])) continue;
      // 格「の」で結ばれていれば「光の刃」「雷の刃」のように普通に読める。
      // 形の重複として落とすのは、連体節 (〜された・〜る) で名詞句の頭に
      // 形の語が来ているとき (斬られた刃剣) と、直結しているときだけ。
      const genitive = compounds.some((c) => c.idx === i + 1
        && c.role === 'case' && (c.next === 'noun' || c.connector === 'へ'));
      if (genitive) break;
      if (TAIL_UNMODIFIABLE.has(segs[i])) {
        return {
          ...base, segments: segs, content, valid: false,
          reason: 'tailform',
          reasonText: `末尾語に係った「${segs[i]}」の形が重複している。`
            + `「${segs[i]}${opt.tail}」は日本語に無い。`
            + '属性や効果の語を挟むこと。',
          conn, compounds,
          grade: 'broken', gradeInfo: GRADES.broken,
        };
      }
      break;
    }
  }

  const connFx = Object.create(null);
  for (const c of compounds) {
    // 束ねた分だけ、合成 1 つぶんとして数える。実質語数には影響させない。
    for (const [k, v] of Object.entries(CONNECTORS[c.connector].fx)) {
      connFx[k] = (connFx[k] || 0) + v;
    }
  }
  for (const [k, v] of Object.entries(connFx)) fx[k] = (fx[k] || 0) + v;

  // 受身の意味: 「燃やされた剣」の燃は、剣が受けた動作であって力の源ではない。
  // 受身で結ばれた語 (熟語なら熟語の全語) の効果は半減する。
  let hasPassive = false;
  for (const c of compounds) {
    if (!c.passive) continue;
    hasPassive = true;
    for (let i = c.start; i < c.idx; i++) {
      const w = WORDS[segs[i]];
      if (!w) continue;
      const pmul = rankMul(segs[i]);
      for (const [k, v] of Object.entries(w.fx)) fx[k] = (fx[k] || 0) - v * 0.5 * pmul;
    }
  }

  // 属性は重みの最大のものを採用。すべて重み 1 なので立ち上がり数で決まる。
  // 同点は最初に現れた属性を主にする (従来どおり)。次点の属性は副属性
  // (subElement) として返す。副属性は描画専用で、威力・状態異常・主属性の
  // 決定には一切使わない (「聖なる炎」の見た目を複合にするためだけの情報)。
  let element = 'none';
  let subElement = null;
  let elements = [];
  {
    const order = new Map();
    let oi = 0;
    for (let i = 0; i < segs.length; i++) {
      const w = WORDS[segs[i]];
      if (w && w.el && !order.has(w.el)) order.set(w.el, oi++);
    }
    const ranked = Object.entries(elWeight)
      .sort((a, b) => (b[1] - a[1]) || ((order.get(a[0]) ?? 99) - (order.get(b[0]) ?? 99)));
    if (ranked.length) element = ranked[0][0];
    if (ranked.length > 1) subElement = ranked[1][0];
    // 文に現れた属性は全部。主・副だけでなく、3つ目以降も性質として付く
    // (「雷燃える氷」は雷の連鎖も燃の炎上も氷の凍結も持つ)。
    elements = [...order.keys()];
  }

  // 熟語 (合成語) ボーナス。文面中の重ならない熟語 **すべて** に乗る。
  //   「毒蝕弾の発電刃」→ 毒蝕弾 と 発電 の両方。内側の部分列 (毒蝕) は別に数えない。
  // idiom はいちばん長い 1 つ (表示・互換用)。全員のぶんは idioms に入る。
  const idioms = findCompounds(joined);
  const idiom = idioms[0] || null;
  for (const id of idioms) {
    for (const [k, v] of Object.entries(id.fx)) {
      fx[k] = (fx[k] || 0) + v;
    }
  }

  // 目的語が効果の対象を決める。「敵を癒す拳」は敵を回復させる拳であって、
  // プレイヤーを回復させる拳ではない (本人指摘 2027-01-02)。
  // 敵を + 益になる他動詞 (癒す・守る・護る・助ける・愛する) のとき、その語の
  // プレイヤー向け効果 (回復・盾・装甲・吸血) を外し、敵回復へ振り替える。
  // 別の攻撃動詞も述語にある文 (敵を癒して斬る剣) は両方起きるので mixed。
  let enemyBenefit = null;
  {
    const BENEFIT = {
      癒: ['regen'], 守: ['shield', 'regen'], 護: ['shield', 'regen'],
      助: ['regen', 'armor'], 愛: ['regen', 'lifesteal'],
    };
    const TRANSITIVE = {
      癒: ['す', 'して', 'した'], 守: ['る', 'って', 'った'],
      護: ['る', 'って', 'った'], 助: ['ける', 'けて', 'けた'],
      愛: ['する', 'して', 'した'],
    };
    const DAMAGING = new Set('斬裂潰刻終葬屠討戮祓射撃貫爆炸刺穿突殴叩砕破壊薙刈掃噛焼焦蝕侵吸');
    const INTRANSITIVE = new Set(['える', 'えて', 'えた', 'れる', 'れて']);
    for (const c of compounds) {
      if (c.source !== '敵' || c.connector !== 'を' || c.resolved == null) continue;
      const verb = compounds.find((v) => v.start === c.resolved);
      if (!verb || !BENEFIT[verb.source]) continue;
      if (!TRANSITIVE[verb.source].includes(verb.connector)) continue;
      const mixed = compounds.some((v) => v !== verb && v.pred && !v.passive
        && DAMAGING.has(v.source) && !INTRANSITIVE.has(v.connector));
      for (const k of BENEFIT[verb.source]) {
        const v = (WORDS[verb.source]?.fx?.[k] || 0) * rankMul(verb.source);
        if (v) fx[k] = (fx[k] || 0) - v;
      }
      fx.enemyHeal = mixed ? 0.5 : 1;
      enemyBenefit = { verb: verb.source, mixed };
      break;
    }
  }

  // ───────────────────────────────────────────────────────────────────────
  // 自然さと完成度
  //
  // ここがこのゲームの中心。日本語として自然で、しかも文として完成している
  // ほど強くする。長いから強JEく、自然だから強く、完成しているから強くする。
  //
  //   属性で始まる   …「刃必殺剣」より「業火剛利剣」のほうが主題として自然
  //   格がある       …「〜の」で前修飾される
  //   連体がある     …形容の〜く・〜い・〜な
  //   述語がある     …用言がある / 「〜する」「〜された」で述語になる
  //   羅列・宙に浮く接続詞は，自然さを下げる
  // ───────────────────────────────────────────────────────────────────────
  const parts = [];
  const segWords = segs.map((s) => ({ s, info: WORDS[s] }));
  const contentSegs = segWords.filter((w) => w.info && w.info.cat !== 'connect');

  // ── 主題 ────────────────────────────────────────────────────────────────
  // 日本語の武器名は「属性 (青・炎・業火…) で始まるときに最も自然」。
  // 形や効果、動詞で始めると主題が立たない。
  // 文頭が登録済みの熟語で、その頭が動詞でも、熟語は 1 つの名詞として扱う。
  //   「爆風剣」… 爆 は動詞だが、熟語「爆風」の一部。動詞で始まる扱いにしない。
  //   「毒蝕弾」… 頭が属性語なら、熟語でも属性で始まる主題として扱う。
  const headCat = phrase.head && contentSegs.length && contentSegs[0].info.cat === 'verb'
    ? null
    : (contentSegs.length ? contentSegs[0].info.cat : null);
  // 先頭の語が連体形で結べているなら、それは正しい連体修飾の文頭。
  //   「凍える剣」「溶かされた剣」「滑らかな刀」… 自然な文頭なので減点しない。
  // 減点が残るのは、裸の語幹で始まる場合だけ。
  const headBound = compounds.some((c) => c.start === 0 && (c.role === 'adn' || c.role === 'adv'));
  // 文頭の語が格 (の・を・に・へ) を取っているなら、それは名詞句としての
  // 主題であって「効果で始まる」文頭ではない。分類が効果語でも減点しない。
  //   敵を深く斬る剣 / 敵の剣を斬る剣
  // 敵・魂・力 のように分類は効果語でも、プールは名詞 (の・を・に・へ) だけ
  // という語が多く、減点は分類ではなく「その場の使われ方」で決める。
  const headNounUse = compounds.some((c) => c.start === 0 && c.role === 'case');
  if (headCat === 'element') {
    parts.push({ key: 'topic', label: '属性で始まる', v: 1.2 });
  } else if (headCat === 'weapon') {
    parts.push({ key: 'topicform', label: '武器語で始まる', v: -0.8 });
  } else if (headCat === 'modifier' && !headBound && !headNounUse) {
    parts.push({ key: 'topicmod', label: '効果で始まる', v: -0.3 });
  } else if (headCat === 'verb' && !headBound) {
    parts.push({ key: 'topicverb', label: '動詞で始まる', v: -0.4 });
  }
  // 同じ語の繰り返し (炎を燃やす炎)。冗長なので減点。
  // 熟語の中の並び (鋼鉄) は 1 つの語なので数えない。
  {
    const segOff = [];
    let off = 0;
    for (const t of segs) { segOff.push(off); off += t.length; }
    const inPhraseAt = (pos) => inCompoundSpan(joined, pos, pos + 1);
    // 同じ「語」が 2 回以上ある (炎を燃やす炎)。同じ属性でも語が違えば
    // 炎焔・鋼鉄のような正当な複合があるので、属性単位では数えない。
    const byWord = Object.create(null);
    segs.forEach((t, i) => {
      if (!CONNECTOR_SET.has(t)) (byWord[t] ||= []).push(segOff[i]);
    });
    for (const [t, poss] of Object.entries(byWord)) {
      const bare = poss.filter((pos) => !inPhraseAt(pos)).length;
      if (bare >= 2) {
        parts.push({ key: 'dupword', label: `同じ語「${t}」が ${bare} 回`, v: -0.5 * (bare - 1) });
      }
    }
  }
  // 接続詞を挟まずに並んだ語は、連続する文字数が長いほど羅列に近づく。
  //   「聖杖」        … 2 字。名詞の複合として読めるので減点しない。
  //   「聖杖剛剣」    … 4 字。まだ名前として読めるが、少しだけ下げる。
  //   「業火剛利必殺吸血剣」… 9 字。修飾が係らず名詞の列になるので大きく下げる。
  //   「業火の鋭く斬る剣」  … 接続詞で切れているので羅列にならない。
  //
  // 語数ではなく **文字数** で数える。熟語 (2 字以上) が混ざっても同じ尺度になる。
  // 減点は 4 字目から 1 字ごとに一定 (-0.30)。段差を作らず、長いほどなだらかに弱くする。
  let runChars = 0;
  let worstRun = 0;
  for (const w of segWords) {
    if (!w.info || w.info.cat === 'connect') { runChars = 0; continue; }
    runChars += w.s.length;
    if (runChars > worstRun) worstRun = runChars;
  }
  if (worstRun >= 4) {
    parts.push({ key: 'enumeration', label: `${worstRun} 字が連接`, v: -0.5 * (worstRun - 3) });
  }
  // 送り仮名・助詞なしで実質語が並ぶ組。1組は複合名詞として読める
  // (炎剣) が、2組以上は漢字の積み重ね (斬速鎖・癒静速風槌) で、
  // 文として読めない。成立はするが、文らしく組んだ形より明確に弱くする。
  // 熟語の内部の並びは数えない。
  {
    const segOff = [];
    let off = 0;
    for (const t of segs) { segOff.push(off); off += t.length; }
    let barePairs = 0;
    for (let i = 0; i + 1 < segs.length; i++) {
      if (CONNECTOR_SET.has(segs[i]) || CONNECTOR_SET.has(segs[i + 1])) continue;
      if (!WORDS[segs[i]] || !WORDS[segs[i + 1]]) continue;
      if (inCompoundSpan(joined, segOff[i], segOff[i] + segs[i].length + segs[i + 1].length)) continue;
      barePairs++;
    }
    if (barePairs >= 2) {
      parts.push({
        key: 'barestack',
        label: `送り仮名・助詞なしで語が ${barePairs + 1} つ並ぶ`,
        v: -0.45 * (barePairs - 1),
      });
    }
  }
  // 同じ接続詞の 2 回目以降。不成立にはしないが、くどいので減点。
  //   「風の潮の銃」… 読めるが「の」の連続は少し重い。
  for (const d of conn.dups) {
    parts.push({ key: 'dupconn', label: `接続詞「${d}」の重複`, v: -0.4 });
  }
  // 格 (の・へ。「いの」のような名詞化 + の も含む)。
  const isGenitive = (c) => c.role === 'case' && (c.next === 'noun' || c.connector === 'へ');
  for (const c of compounds) {
    if (isGenitive(c)) {
      parts.push({ key: 'genitive', label: `格「〜${c.connector}」`, v: 0.55 });
    }
  }
  const compAt = new Map(compounds.map((c) => [c.idx, c]));
  // 格句と連体節が同じ語に係る並び。
  //   「火傷する毒の剣」… 「火傷する毒」の「剣」。連体節が先に来て、格がその名詞に付く。
  //   「毒の火傷する剣」… 「毒の」「火傷する剣」。格と「〜する」が同じ名詞に同時に付く。
  //                       日本語ではどちらかに係り損ねる。片方を内側に入れるので減点。
  // 「業火を斬られた剛硬な剣」のように述語が一文を閉じる並びは別物なので見ない。
  for (const c of compounds) {
    if (!isGenitive(c)) continue;
    const i = c.idx - 1;
    const next = segs[i + 2];
    const nc = segs[i + 3];
    // 「格 + 名詞 + 連体節 (する / る / された)」 の並びだけを見る。
    if (!next || !nc || !CONNECTOR_SET.has(nc)) continue;
    if (!compAt.get(i + 3)?.pred) continue;
    if (WORDS[next]?.pos !== POS.noun) continue;
    // 連体節が係る先。連体形だから、その直後の名詞に付く。
    const tailWord = opt.tail || segs[segs.length - 1];
    const bound = segs[i + 4] || tailWord;
    if (bound !== tailWord) continue;
    parts.push({
      key: 'overlap',
      label: `格句と連体節が末尾語に重なる (${segs.slice(i, i + 4).join('')})`,
      v: -0.5,
    });
  }
  // 連体。い形容詞の「〜い」(い) と な形容詞の「〜な」(な) はどちらも名詞を修飾する。
  // かな もな形容詞の連体形なので同じ加点。静かな刃 / 確かな刃。
  // 形容の形 (プールで + の印) のうち、名詞を修飾する連体だけ。
  for (const c of compounds) {
    if (c.adj && c.role === 'adn') {
      parts.push({ key: 'adjectival', label: `連体「${c.connector}」`, v: 0.5 });
    }
  }
  // 連体修飾の重なり。一つの名詞句に連体節 (〜る・〜える) と
  // 形容の連体 (〜な・〜い) が重なると、名詞句が厚くなる。
  //   「燃える聖なる炎」「静かに燃える聖なる炎」
  // 格 (を・の・に・へ) で別の句に切れているものは数えない。
  {
    let finalPos = opt.tail ? segs.lastIndexOf(opt.tail) : segs.length - 1;
    while (finalPos > 0 && CONNECTOR_SET.has(segs[finalPos])) finalPos--;
    let chain = 0;
    for (const c of compounds) {
      if (c.role !== 'adn' || c.idx >= finalPos) continue;
      let broken = false;
      for (let k = c.idx + 1; k < finalPos; k++) {
        if (!CONNECTOR_SET.has(segs[k])) continue;
        const cc = compAt.get(k);
        if (cc && cc.role === 'case') { broken = true; break; }
      }
      if (!broken) chain++;
    }
    if (chain >= 2) {
      parts.push({ key: 'modifierchain', label: `連体が ${chain} 重なる`, v: 0.45 });
    }
  }
  // 部位の暗黙の名詞 (「速い足」の「足」)。文末の連体形が部位名に係っている。
  if (implicitClose) {
    parts.push({ key: 'implicitnoun', label: '部位の名詞に係る', v: 0.5 });
  }
  // 末尾語を直前に修飾しているか。
  //   「業火の剛利く剣」… 結合した連体が末尾語に係っている。
  //   「業火剛利な剣」… な形容詞の連体。「〜な」が末尾語に係っている。
  // 末尾語は文の途中ではないので、ここは末尾語そのものを見る。
  const tailPos = opt.tail ? segs.lastIndexOf(opt.tail) : segs.length;
  // 末尾語に係っている名詞句の頭。接続詞を飛ばした最初の実体語。
  //   業火 を 斬 る 静 な 剛硬 剣 → 剛硬
  let head = null;
  let headPos = -1;
  for (let i = tailPos - 1; i >= 0; i--) {
    if (CONNECTOR_SET.has(segs[i])) continue;
    head = segs[i];
    headPos = i;
    break;
  }
  const headInfo = head ? WORDS[head] : null;
  let compoundBindInfo = null;
  if (opt.tail && headInfo && !TAIL_UNMODIFIABLE.has(head)) {
    // 連体形（い・な・された・る）が直前にあれば、その接続詞が末尾語に係っている。
    const boundToTail = compounds.some((c) => c.idx === headPos + 1);
    compoundBindInfo = { bound: boundToTail };
    if (boundToTail || !isWeaponWord(head)) {
      parts.push({ key: 'modifier', label: '末尾語を修飾', v: 0.6 });
    }
    // い形容詞・な形容詞は連体形でしか名詞を修飾しない。
    //   「業火剛利剣」  … 「剛利」が落のまま「剣」に付いている。
    //   「業火剛利な剣」… 「〜な」が「剣」に係っている。日本語として完成。
    if (!boundToTail
      && (headInfo.pos === POS.adj || headInfo.pos === POS.naadj)) {
      parts.push({
        key: 'bareadj',
        label: `形容「${head}」が連体形でない`,
        v: -0.6,
      });
    }
  }
  // 武器語の直前に、名詞を修飾できない裸の語幹が付いている。
  //   「炎必刃」(必は必ず+動詞が要る)「電速銃」(速い銃が本来)「毒固壁」
  //   「電貫弓」(貫く弓が本来)… 成立はするが日本語として不自然なので弱くする。
  //   熟語として登録された並び (必殺刃の「殺刃」) は語幹複合として認める。
  {
    // 文面での各セグメントの開始位置 (熟語の範囲判定用)。
    const segOff = [];
    let off = 0;
    for (const t of segs) { segOff.push(off); off += t.length; }
    const inPhrase = (a, b) => inCompoundSpan(joined, a, b);
    for (let i = 1; i < segs.length; i++) {
      if (!isWeaponWord(segs[i])) continue;
      // 末尾語として渡された語は tail 側の判定 (bareadj 等) に任せる。
      if (opt.tail && i === segs.lastIndexOf(opt.tail)) continue;
      const j = i - 1;
      if (CONNECTOR_SET.has(segs[j])) continue; // 接続詞の形で係っていればよい
      const prev = WORDS[segs[j]];
      if (!prev) continue;
      const pool = prev.pool || [];
      const stemOnly = prev.pos === POS.adj || prev.pos === POS.naadj
        || pool.some((e) => e.pred)
        || !pool.some((e) => e.role === 'adn' || (e.role === 'case' && e.next === 'noun'));
      if (!stemOnly) continue;
      if (inPhrase(segOff[j], segOff[j] + segs[j].length + segs[i].length)) continue;
      parts.push({
        key: 'bareform',
        label: `「${segs[j]}」が裸で武器語「${segs[i]}」に付いている`,
        v: -0.6,
      });
    }
  }
  // 述語。用言そのものか、「〜する」「〜された」「〜る」。
  if (verbs) parts.push({ key: 'verb', label: '動作', v: 0.4 * Math.min(verbs, 3) });
  // 連用修飾。形容の「〜く」「〜に」や副詞、動詞の連用形が、
  // 直後の動作・形容を修飾している関係。日本語の文を組み立てる
  // 中心的な係り方なので、これまで無評価だったのを加点する。
  //   「静かに燃える」「速く斬る」「必ず斬る」「斬り裂く」
  const advMods = compounds.filter((c) => c.role === 'adv').length;
  if (advMods) {
    parts.push({
      key: 'adverbial',
      label: advMods > 1 ? `連用修飾 ${advMods} 個` : '連用修飾',
      v: 0.5 * Math.min(advMods, 3),
    });
  }
  // 述語。名詞を修飾する連体形 (〜る・〜える・〜された) だけを
  // 「文を閉じる述語」として数える。連用形 (斬り・舞い) は
  // 後ろの動作へ続く形なので、述語の加点を二重に取らない。
  let hasPredicate = false;
  for (const c of compounds) {
    if (c.pred && c.role === 'adn') {
      parts.push({ key: 'predicated', label: `述語「〜${c.connector}」`, v: 0.6 });
      hasPredicate = true;
    }
  }
  // 目的語。格助詞「〜を」の係り先が後方の他動詞まで解決していれば、
  // 一文として閉じている。連用修飾が間に入っても、目的語句が先でも後でも同じ。
  //   「業火を斬る剣」「敵を深く斬る剣」「深く敵を斬る剣」
  for (const c of compounds) {
    if (!(c.role === 'case' && c.next === 'verb')) continue;
    if (c.resolved != null) {
      parts.push({ key: 'object', label: '目的語', v: 0.7 });
      break;
    }
  }
  // 述語を置いたのに、そのあとに述語句をぶら下げる語が残っている。
  //   「業火斬る剛利剣」… 斬る剣の剛利。日本語に無い並び方。
  //   ただし「業火を斬る硬剣」のように、残った語が末尾語を修飾しているなら
  //   減点しない。これが接続詞ありきの自然な形 (述語 + 連体修飾 + 末尾語)。
  //   い形容詞は語幹複合の「業火斬る鋭剣」も日本語として読める (鋭い剣と同義) が、
  //   な形容詞は語幹で名詞を修飾しないので、「業火斬る剛利剣」は減点のまま。
  if (hasPredicate) {
    const lastPredicate = compounds
      .filter((c) => c.pred)
      .map((c) => c.idx)
      .pop();
    const after = segs.slice(lastPredicate + 1, tailPos);
    // 残った語が末尾語直前の修飾語そのもの (head)、または末尾語に係る句 (名詞 + の など)
    // なら末尾語に係っている。head が末尾語を修飾できないとき (な形容詞が語幹のまま
    // 連体形無しで置かれたとき) は、係り損ねとして減点する。
    const lastMod = after.length ? after[after.length - 1] : null;
    const modInfo = lastMod ? WORDS[lastMod] : null;
    const headBound = lastMod === head && headInfo
      && (!compoundBindInfo || compoundBindInfo.bound
        || headInfo.pos !== POS.naadj);
    const tailBinder = headBound || (modInfo && modInfo.cat === 'connect');
    if (after.length && !tailBinder) {
      parts.push({
        key: 'dangling',
        label: `述語が末尾語に係っていない (${after.join('')})`,
        v: -0.5,
      });
    }
  }
  // 熟語の加点は格で違う。三字熟語 +0.7 / 二字熟語 +0.4 (PHRASE_TIER)。
  // 複数の熟語が成立していれば、そのぶんだけ重ねて乗る。
  for (const id of idioms) {
    parts.push({ key: 'idiom', label: `熟語「${id.name}」`, v: id.natural ?? 0.7 });
  }
  const natural = Math.max(0, parts.reduce((s, p) => s + p.v, 0));

  // 文の力。自然な分量だけが足される。
  //   実質語 1 つに 5% (長さは少しだけ報いる)
  //   自然さに 1 単位あたり 30% — 自然さが本命。
  //   熟語はさらに固定で足す。別の語と重なっていても熟語が成立すれば乗る。
  //   三字熟語 +0.20 / 二字熟語 +0.10 (PHRASE_TIER)。複数なら合算。
  const phraseBonus = idioms.reduce((s, id) => s + (id.power ?? 0.2), 0);
  const bonusWords = Math.max(0, content - 1);
  const predicated = hasPredicate;
  // 自然さが本命。ボーナスは自然さに勝たないよう小さくする。
  // 本人指示 (2026-12-31): 漢字を積んだ文も成立はするが、送り仮名・助詞・
  // 接続詞で文らしく組んだ形の方が明確に強いこと。自然さの重みを
  // 0.38→0.55 に上げ、積み重ね側は barestack / enumeration で下げる。
  // 本人指摘 (2027-01-01): 長くて意味の通る文が強くなる仕様のはず。
  // 以前は長さの加点が1語0.006でほぼ無く、積んだだけの長い文は
  // 語の効果の積み重ねだけで勝てた。長さは意味が通っている分だけ
  // 報いる形にする。自然さが熟語級 (1.5) に届けば1語ごとに満額、
  // 積んだだけ (自然さ0) の長さには加点しない。
  const lengthBonus = bonusWords * 0.05 * Math.min(1, natural / 1.5);
  fx.power = 1 + lengthBonus + natural * 0.55 + phraseBonus;

  // 評価。自然さと完成度で決まる。
  //   連用修飾と連体の重なりを評価するようになったので、しきい値も
  //   実際の文の厚みに合わせる (以前は 2.8 / 1.6 で、静かに燃える… が
  //   成立のまま止まっていた)。
  let grade = 'plain';
  if (natural >= 2.4) grade = 'great';
  else if (natural >= 1.5) grade = 'idiom';

  return {
    valid: true,
    reason: '',
    reasonText: '',
    text: joined,
    segments: segs,
    content,
    verbs,
    predicated,
    conn,
    compounds,
    grade,
    gradeInfo: GRADES[grade],
    element,
    subElement,
    elements,
    enemyBenefit,
    fx,
    idiom,
    idioms,
    phraseBonus,
    bonusWords,
    natural,
    naturalParts: parts,
  };
}

/**
 * 文末の接続詞が、暗黙の名詞 (部位名) を修飾できる形か。
 * 連体形と「の」だけを許す。連用形 (速く) や格「を」「に」は許さない。
 * @param {string[]} segs 分割結果
 * @returns {{k:string, role:string, next?:string}|null}
 */
function trailingModifier(segs) {
  const last = segs[segs.length - 1];
  if (!CONNECTOR_SET.has(last)) return null;
  const run = [];
  for (let i = segs.length - 2; i >= 0 && !CONNECTOR_SET.has(segs[i]); i--) {
    run.unshift(segs[i]);
  }
  if (!run.length) return null;
  const hit = formAfter(run, last);
  if (!hit) return null;
  const f = hit.form;
  if (f.role === 'case' && f.next === 'noun') return f;
  // 形容の連体 (速い・静かな) と、1 語の動詞の連体 (駆ける) は部位名に係る。
  // 熟語の受身 (鍛錬された・凍結された) も「鍛錬された右手」とそのまま係る。
  // 自動詞の「する」(発電する) だけは単独で名詞を修飾させない — 名詞を置いて閉じる。
  if (f.role === 'adn' && (f.adj || !hit.compound || f.passive)) return f;
  return null;
}

/**
 * 手持ちの語だけで作れる熟語を列挙する。言葉鍛冶のヒントに使う。
 * @param {Iterable<string>} available 手元の語
 * @param {number} limit
 * @returns {Array<{phrase:string,name:string,desc:string,fx:Object,needs:string[]}>}
 */
export function possibleCompounds(available, limit = 16) {
  const avail = available instanceof Set ? available : new Set(available);
  const out = [];
  for (const key of Object.keys(PHRASE_BONUS)) {
    const segs = segment(key);
    if (!segs) continue;
    if (!segs.every((w) => avail.has(w))) continue;
    out.push({ ...PHRASE_BONUS[key], phrase: key, needs: segs });
  }
  // 語数が多い熟語ほど到達が面倒なので先に出す。
  out.sort((a, b) => b.needs.length - a.needs.length || b.phrase.length - a.phrase.length);
  return out.slice(0, limit);
}

/**
 * 語彙から重み付き抽選で語を引く。
 * 接続詞は含まれない (鍛冶のプールから無限に使う)。
 */
export function drawWord(rng, opts = {}) {
  const cat = opts.cat;
  // 武器語 (基本武器) は語彙から引かない。3 択でだけ得る。
  if (cat === 'weapon') return null;
  const pool = cat ? WORDS_BY_CAT[cat] : DRAWABLE_ALL;
  if (!pool || !pool.length) return null;

  // 重み付き抽選。種別ごとの重みを読む。
  // 接続詞は抽選に出ない。鍛冶の下部のプールから無限に置ける。
  // かなを含む語 (動詞) は漢字だけの武器を作りやすくするため 1/4 に抑える。
  const KANA_PENALTY = 0.25;
  const weights = pool.map((w) => {
    const word = WORDS[w];
    const c = CATEGORIES[word.cat];
    const base = c ? c.weight : 10;
    let k = base;
    if (hasKana(w)) k *= KANA_PENALTY;
    return k;
  });
  const total = weights.reduce((a, b) => a + b, 0);
  let r = rng() * total;
  for (let i = 0; i < pool.length; i++) {
    r -= weights[i];
    if (r <= 0) return makeWord(pool[i]);
  }
  return makeWord(pool[pool.length - 1]);
}

/**
 * 武器語 (基本武器) を 1 つ引く。
 * レベルアップの 3 択には他の語より低い確率で出る。
 * 語彙からは引けない — 戦闘中に得た武器語は、そのまま新しい文になる。
 *
 * 弾・環・玉 のような物の語は武器語ではない (ただの語)。ここでは出ない。
 * @param {Function} rng
 * @param {Set<string>} [exclude] すでに入っている武器語
 * @returns {object|null}
 */
export function drawWeaponWord(rng, exclude) {
  const pool = WEAPON_WORDS.filter((w) => !(exclude && exclude.has(w)));
  if (!pool.length) return null;
  return makeWord(pool[Math.floor(rng() * pool.length)]);
}

/** @deprecated 武器語 = 基本武器だけになった。drawWeaponWord を使うこと。 */
export const drawFormWord = drawWeaponWord;

/**
 * 文の頭になれる語か。
 *   basic   … 基本武器 (武器語)。それ単体で攻撃の型を決める。
 *   special … 属性語・現象語。攻撃できる動詞が述語で付いているときだけ武器になる。
 *   null    … ただの語。
 */
export function weaponHeadKind(text) {
  if (isWeaponWord(text)) return 'basic';
  const info = WORDS[text];
  if (!info) return null;
  if (info.cat === 'element' || info.cat === 'phenom') return 'special';
  return null;
}

/**
 * 開始時に使う語を引く。漢字だけで短い語だけから。
 * 1 語ずつ重複を避けて取る。
 * @param {Function} rng
 * @returns {object|null}
 */
export function drawSimple(rng, used = new Set()) {
  if (!SIMPLE_POOL.length) return null;
  for (let tries = 0; tries < 24; tries++) {
    const w = SIMPLE_POOL[Math.floor(rng() * SIMPLE_POOL.length)];
    if (!used.has(w)) { used.add(w); return makeWord(w); }
  }
  return null;
}

/** 文の成立・不成文の判定結果を文章化する (ログ用)。 */
export function describePhrase(evalResult) {
  if (!evalResult.valid) return `不成文 — ${evalResult.reasonText}`;
  const base = `${evalResult.gradeInfo.name}「${evalResult.text}」`;
  return evalResult.idiom ? `${base} — 熟語「${evalResult.idiom.name}」成立` : base;
}
