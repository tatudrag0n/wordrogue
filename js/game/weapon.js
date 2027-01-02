// ============================================================================
// ワードローグ — 武器インスタンスと性能の解決
//
// ここが「文が成立していなければその武器は無効化される」の実装。
// 解決結果が active=false なら、combat 側は撃たない。
//
// 武器は「自由に並べた文」です。枠に嵌めない。
//   語彙から語をドラッグして文の中に落とす。並べ替えてもよい。
//   語の横 (直後) には接続詞が付く。語をタップすると切り替わる。
//   文は 16 文字まで。
//
// 攻撃の型は「文の中の武器語 (剣・弾・環…)」が決める。
// 武器語は自動で付かない。戦闘中のレベルアップで語として得る。
// 武器語が文に無いときは、その武器の既定の型を使う。
// ============================================================================

import { WEAPONS, baseStatsForLevel, lookupDef, ELEMENT_KIND, WORD_KIND, FORM_SHAPE, KIND_SHAPE, BASIC_WEAPONS, SPECIAL_SHAPE, ELEMENT_SHAPE, VERB_SHAPE, VERB_SLASH_STYLE, COMPOUND_WEAPON_KINDS, COMPOSE_KINDS, COMPOSE_PAIRS, SUB_ACTION_MUL } from '../data/weapons.js?v=3.68';
import { evaluate, makeWord, ELEMENTS, WORDS, GRADES, PHRASE_BONUS, inCompoundSpan, isShapeWord } from '../data/words.js?v=3.68';
import { fusionOf } from '../data/fusion.js?v=3.68';
import { clamp } from '../core/util.js';
import { Sentence, MAX_SENTENCE_LEN } from './sentence.js';

/**
 * 形を表す語か。**分類ではない** — 「刃弾」「弾環」のような並びを落とす
 * 文法の規則にだけ使う (words.core.js の SHAPE_WORDS)。
 * 語のカテゴリに「形態」は無く、弾・環・玉 はただの語 (効果)。
 */
const isForm = (text) => isShapeWord(text);

/**
 * 物理動作の型。特殊武器 (属性頭) でもこれらだけは動詞が属性の攻撃を上書きする
 *   「光を斬る」→ 斬撃 / 「風を貫く」→ 貫通。
 * 属性色の動詞 (燃・焦・凍…) は特殊武器では頭にした属性の攻撃をそのまま使う
 *   「焔を焦がす光」→ 光線 (燃焼ではない)。
 * 通常武器では属性色の動詞も型を決める (「燃やす刃」→ 燃焼)。
 */
const PHYSICAL_VERB_KINDS = new Set([
  'slash', 'shot', 'pierce', 'bomb', 'chain', 'orbit', 'boomerang', 'whip',
  'thrust', 'smash', 'sweep', 'dual', 'flail', 'helper',
  'flurry', 'snip', 'grind', 'quake', 'reap',
]);

/** 手の属性が武器に与える、状態異常以外の小さな特徴。 */
const HAND_TRAITS = {
  wind:  { knock: 18, speed: 25 },
  earth: { knock: 20 },
  light: { crit: 0.02 },
  dark:  { crit: 0.02, lifesteal: 0.001 },
  blood: { lifesteal: 0.0015 },
  gold:  { magnet: 0.12 },
  steel: { pierce: 1 },
};

let wUid = 0;

/**
 * 文面に 2 文字以上の武器語 (鉄球・双剣・分身) が熟語として現れているか。
 * 接続詞はひらがななので、漢字だけの部分列が一致する = 語が隣り合っている。
 * 「鉄の球」のように隔たっているときは武器語ではない。
 * @returns {object|null} COMPOUND_WEAPON_KINDS の値
 */
function compoundWeaponOf(text) {
  if (!text) return null;
  for (const [phrase, info] of Object.entries(COMPOUND_WEAPON_KINDS)) {
    if (text.includes(phrase)) return info;
  }
  return null;
}

/**
 * 語 (熟語ならその語幹) が「何をする攻撃か」を持つか。
 * 熟語 (貫通・爆裂) は辞書に語として無いので、語幹の動詞で型を決める。
 * @returns {string|null} VERB_SHAPE の値 (slash / shot / pierce / bomb …)
 */
function verbKindOf(text) {
  if (!text) return null;
  if (VERB_SHAPE[text]) return VERB_SHAPE[text];
  for (const ch of text) if (VERB_SHAPE[ch]) return VERB_SHAPE[ch];
  return null;
}

const COMPOSE_KIND_SET = new Set(COMPOSE_KINDS);

/**
 * 文の中の「動作」動詞を、出現順に型つきで並べる (動作合成用)。
 * 数えるのは接続詞で文に結ばれた動詞だけ。熟語の一部 (爆裂 の 爆) や
 * 受身 (斬られた = 武器が受ける動作) は、その武器の動作ではないので除く。
 * 同じ型が続いたら 1 つにまとめる (斬り裂く = 斬撃 1 つ)。
 * @param {object} e evaluate の結果
 * @returns {Array<{kind:string, source:string}>}
 */
export function verbActions(e) {
  const out = [];
  for (const c of (e?.compounds || [])) {
    if (c.phrase || c.passive) continue;
    if (!isVerbText(c.source)) continue;
    const k = verbKindOf(c.source);
    if (!k || !COMPOSE_KIND_SET.has(k)) continue;
    if (out.length && out[out.length - 1].kind === k) continue;
    out.push({ kind: k, source: c.source });
  }
  return out;
}

/**
 * 動作合成が成立するか。異なる型の動作が 2 つあり、ペアが定義済みのときだけ。
 * 順序は文中の出現順 (先 = 主動作、後 = 副動作)。3 つ目以降は見ない。
 * @param {object} e evaluate の結果
 * @returns {{main:string, sub:string, mainVerb:string, subVerb:string}|null}
 */
export function composeOf(e) {
  const acts = verbActions(e);
  if (acts.length < 2) return null;
  const [a, b] = acts;
  if (a.kind === b.kind) return null;
  if (!COMPOSE_PAIRS.has(`${a.kind}>${b.kind}`)) return null;
  return { main: a.kind, sub: b.kind, mainVerb: a.source, subVerb: b.source };
}

/**
 * 融合がステータスへ行う再配分。融合効果 (場・爆発・連鎖) のぶんを
 * 主攻撃から少し差し引く。総威力が一方的に跳ねないための原資。
 * combat 側の振る舞い (applyFusion) と対になる。
 */
function applyFusionStats(st, fusionId, kind) {
  switch (fusionId) {
    case 'steam': st.dmg *= 0.9; break;
    case 'steamblast': st.dmg *= 0.9; break;
    case 'conduct':
      // 連鎖する攻撃は、跳躍と感電そのものが伸びる (combat 側の追加連鎖は無い)。
      if (kind === 'chain') {
        st.chain = (st.chain || 0) + 2;
        st.shock = (st.shock || 0) + 0.08;
        st.dmg *= 0.97;
      }
      break;
    case 'firestorm': st.area = (st.area || 0) + 24; st.dmg *= 0.92; break;
    case 'blizzard': st.dmg *= 0.96; st.chill = Math.max(st.chill || 0, 0.2); break;
    case 'mud': st.dmg *= 0.95; st.knock = (st.knock || 0) * 0.4; break;
    case 'pollution': st.dmg *= 0.92; break;
    default: break;
  }
}

/**
 * 熟語も含めて「動詞として使える語」か。
 * 爆・裂・貫・通 は単体では動詞だが、爆裂・貫通 は 1 つの名詞になる。
 * 述語になれるかは語 1 つの品詞ではなく、その場の熟語で見る。
 */
function isVerbText(text) {
  if (!text) return false;
  if (WORDS[text]?.cats?.includes('verb')) return true;
  if (!PHRASE_BONUS[text]) return false;
  for (const ch of text) if (WORDS[ch]?.cats?.includes('verb')) return true;
  return false;
}

export class WeaponInst {
  /**
   * @param {string} defId 武器の定義 ID。'form:剣' のような武器語由来の ID も可。
   * @param {number} level
   */
  constructor(defId, level = 1) {
    this.uid = ++wUid;
    this.defId = defId;
    this.def = lookupDef(defId);
    if (!this.def) throw new Error(`未知の武器: ${defId}`);
    this.level = level;
    /** @type {Sentence} 自由に並べた文。 */
    this.sentence = new Sentence({ maxLen: MAX_SENTENCE_LEN });
    this.cd = 0;
    this.phase = 0;         // 攻撃ごとの描画用 位相
    this.aim = 0;           // 照準角
    this.orbitAngle = 0;
    this.flash = 0;         // 攻撃フラッシュ
    /** 何回撃ったか。攻撃のパターン (3 回に 1 回は範囲、など) に使う。 */
    this.attackCount = 0;
    /** 予備動作から振り抜けまでの、見た目だけのモーション。 */
    this.motion = null;
    this.lastMotion = null;
    this.motionSeq = 0;
    /** テストと UI の確認用 (直近のモーションだけ保持)。 */
    this.motionLog = [];
    this._sig = null;       // 再計算の判定用シグネチャ
    this._cache = null;
  }

  get name() { return this.def.name; }
  get filled() { return this.sentence.words; }

  // ── 旧スロット API の互換。内部は自由配置。 ────────────────────────────────
  get slots() { return this.sentence.words; }
  get connects() { return this.sentence.conns; }
  /** 語を index に置く。空いていれば挿入、すでにあれば置き換える。 */
  setSlot(i, word) {
    if (!word) return this.sentence.removeAt(i).ok;
    if (i >= this.sentence.count) return this.sentence.push(word).ok;
    if (this.sentence.entries[i].word === word) return true;
    // 長さは「その語の文字数の差だけ」見る。
    const old = this.sentence.entries[i].word.text;
    const d = word.text.length - old.length;
    if (this.sentence.len + d > this.sentence.maxLen) return false;
    this.sentence.entries[i].word = word;
    this._sig = null;
    return true;
  }
  /** 語の直後 (i) に接続詞を置く。 */
  setConnect(i, word) {
    const text = word ? word.text : null;
    const r = this.sentence.setConnAt(i, text);
    if (r.ok) this._sig = null;
    return r.ok;
  }
  /** 枠数は自由配置になったので何もしない (残互換)。 */
  resizeSlots() { this._sig = null; }

  /**
   * 文の中の基本武器 (末尾から見て最初に見つかったもの)。
   * それ単体で武器として成立するので、攻撃の型はこれが決める。無いなら null。
   */
  get tail() {
    const ws = this.sentence.words;
    for (let i = ws.length - 1; i >= 0; i--) {
      if (BASIC_WEAPONS.has(ws[i].text)) return ws[i].text;
    }
    return null;
  }

  /**
   * 文の中の特殊武器 (末尾から見て最初に見つかったもの)。
   * 属性語と現象語。武器になるのは攻撃できる動詞が付いているときだけ
   * (hasAttackVerb)。
   */
  get specialTail() {
    const ws = this.sentence.words;
    for (let i = ws.length - 1; i >= 0; i--) {
      const t = ws[i].text;
      if (WORDS[t]?.cat === 'element' || WORDS[t]?.cat === 'phenom') return t;
    }
    return null;
  }

  /**
   * 文に「攻撃できる動詞」が述語の形で付いているか。
   * 直接の述語 (斬る・貫く 等) のみを数える。熟語は名詞なので数えない
   * (爆風 の 爆 は動詞ではなく、熟語を作る語幹)。
   * @param {object} e evaluate の結果
   */
  hasAttackVerb(e) {
    return !!this.attackVerb(e);
  }

  /**
   * 特殊武器の攻撃の型を決める動詞 (最後の述語) を返す。
   * 「光を斬る」の 斬 のように、動詞そのものが文の述語になっているものだけ。
   * @param {object} e evaluate の結果
   * @returns {string|null}
   */
  attackVerb(e) {
    // 熟語 (貫通する・爆裂する) も述語になる。熟語は WORDS に無いので、
    // 語 1 つの品詞ではなく熟語の語幹で動詞かを見る。
    const hits = (e?.compounds || []).filter((c) => c.pred && isVerbText(c.source));
    return hits.length ? hits[hits.length - 1].source : null;
  }
  get tailWord() { return this.tail ? makeWord(this.tail) : null; }

  /** 文の並び (evaluate に渡す配列)。 */
  get segments() { return this.sentence.segments(); }

  levelUp() {
    if (this.level >= this.def.maxLevel) return false;
    this.level++;
    this._sig = null;
    return true;
  }

  /** 武器名。文そのもの。 */
  get title() {
    const t = this.sentence.text;
    return t || this.def.name;
  }

  /** 文面。 */
  get fullText() { return this.sentence.text; }

  /**
   * 文の中に 2 つ以上の形の語が並んでいないか。
   * 「刃剣」「刃弾」は日本語に無い並びなので落とす。分類ではなく文法の規則。
   * @returns {string[]|null}  並んでいた 2 語
   */
  adjacentForms() {
    const ws = this.sentence.words;
    for (let i = 0; i + 1 < ws.length; i++) {
      if (!isForm(ws[i].text) || !isForm(ws[i + 1].text)) continue;
      // 接続詞が間に入っていれば、語は隣り合っていない。
      //   刃の剣 / 約束された剣 … 形を重ねたのではなく、修飾されている。
      if (this.sentence.conns[i]) continue;
      // 熟語として固定された並び (電光石火の「光石」) は重複ではない。
      if (this.inPhrase(i)) continue;
      return [ws[i].text, ws[i + 1].text];
    }
    return null;
  }

  /** words[i] と words[i+1] が登録済み熟語の一部になっていれば true。 */
  inPhrase(i) {
    const ws = this.sentence.words;
    let start = 0;
    for (let j = 0; j < i; j++) start += ws[j].text.length + (this.sentence.conns[j]?.text.length || 0);
    const end = start + ws[i].text.length + ws[i + 1].text.length;
    return inCompoundSpan(this.sentence.text, start, end);
  }

  /**
   * 並べた語・接続詞を文として評価する。
   * 武器語はプレイヤーが置いた語なので、実質語の要求は 2 つでよい。
   * 武器語は文のどこに置いてもよいので「末尾語」として扱わない。
   * (直前の語が武器語を修飾できるかの判定は下の adjacentForms で行う)
   */
  evaluate() {
    // 初期状態は武器名だけで成立させる。これは意図的な「基本武器の素振り」で、
    // 余分な語を得た後は通常の文法評価に戻る。1 文字の武器語 (刃) も、
    // 2 語に分かれた熟語武器 (鉄球 = 鉄+球) も、文面が武器名と一致していればよい。
    if (this.sentence.text === this.def.tail) {
      const e = this.sentence.evaluate({ minContent: 1 });
      return {
        ...e, valid: true, reason: null, reasonText: '', grade: 'plain',
        gradeInfo: GRADES.plain, text: this.def.name,
      };
    }
    // 空の枠に基本武器の語を 1 つ置いただけでも武器として成立する。
    // 基本武器はそれ単体で武器になる語なので、実質語 2 つの要求は掛けない。
    const only = this.sentence.words;
    if (only.length === 1 && !this.sentence.conns[0] && BASIC_WEAPONS.has(only[0].text)) {
      const e = this.sentence.evaluate({ minContent: 1 });
      return {
        ...e, valid: true, reason: null, reasonText: '', grade: 'plain',
        gradeInfo: GRADES.plain, text: only[0].text,
      };
    }
    const e = this.sentence.evaluate({ minContent: 2 });
    if (!e.valid) return e;
    const pair = this.adjacentForms();
    if (pair) {
      return {
        ...e,
        valid: false,
        reason: 'tailform',
        reasonText: `「${pair[0]}」と「${pair[1]}」が並んでいる。`
          + `形を表す語どうしは隣り合えないので、語を 1 つ挟むこと。`,
        grade: 'broken',
        gradeInfo: GRADES.broken,
      };
    }
    // 弾・環・玉 のような物の語はただの語なので、置く場所は自由。
    // 「文は武器語で締める」という制約はやめた — 文末にこられると
    // 攻撃の型を失って不利益になるので、そこは型だけで判断する。
    return e;
  }

  /**
   * 特殊武器 (属性語・現象語を頭にした文) は、攻撃できる動詞が述語として
   * 付いているときだけ発動する。付けている間は文はあるが武器がまだ無い。
   * 固定の武器 (光・雷・壁 …) はこの判定を見ない。既定の型で最初から撃てる。
   * @param {object} e evaluate の結果
   */
  pendingSpecialVerb(e) {
    return !!this.def.special && !this.hasAttackVerb(e);
  }

  /**
   * 戦闘に使う最終ステータスを作る。
   * @param {object} ps プレイヤー能力
   */
  resolve(ps) {
    const sig = this.level + '|' + this.sentence.sig() + '|' + (ps.handElement || '-');
    if (this._sig === sig && this._cache) return this._cache;

    const e = this.evaluate();
    const base = baseStatsForLevel(this.def, this.level);
    // 攻撃の型は文の中の武器語が決める。無ければこの武器の既定。
    //   基本武器 … それ単体で武器として成立する。
    //   特殊武器 … 攻撃できる動詞が付いているときだけ武器として成立する。
    let tail = this.tail;
    let special = false;
    let info = tail ? FORM_SHAPE[tail] : null;
    const verb = this.attackVerb(e);
    if (!tail) {
      const sp = this.specialTail;
      if (sp && verb) {
        tail = sp;
        special = true;
        info = SPECIAL_SHAPE[sp] || ELEMENT_SHAPE[WORDS[sp]?.el] || null;
      }
    }
    // 攻撃の形は武器語が決め、動詞・修飾は性質を変える (本人コンセプト
    // 「文の意味がそのまま武器の性質になる」)。貫く槌は矢にならず、
    // 貫通性質 (pierce) を持った槌の地走りになる。燃える鞭は鞭のまま燃える。
    // 動詞が形を決めるのは、武器語の無い特殊武器 (属性・現象を頭にした文) だけ。
    const elementKind = special ? (WORD_KIND[tail] || ELEMENT_KIND[WORDS[tail]?.el]) : null;
    const compHit = compoundWeaponOf(e.text);
    const rawVerbKind = verbKindOf(verb);
    const verbKind = special ? (PHYSICAL_VERB_KINDS.has(rawVerbKind) ? rawVerbKind : null) : null;
    // 武器語ごとの型は FORM_SHAPE と同じにする。ここで粗い型へ潰すと
    // 刀の薙ぎ払い・槌の地走り・剣の突き等が消え、選択画面の表示と食い違う。
    const MELEE_KIND = {
      刃: 'slash', 剣: 'thrust', 刀: 'sweep', 斧: 'smash', 槌: 'quake',
      爪: 'flurry', 牙: 'reap', 拳: 'dual', 鋏: 'snip', 鋸: 'grind',
      鎖: 'whip', 鞭: 'whip', 槍: 'shard', 矛: 'thrust', 針: 'shot',
      銃: 'shot', 弓: 'pierce', 杖: 'shadow', 盾: 'smash',
    };
    let kind;
    if (tail && MELEE_KIND[tail]) kind = MELEE_KIND[tail];
    else if (compHit) kind = compHit.kind;
    else if (special) kind = verbKind || elementKind || (info && info[1]) || this.def.kind;
    else kind = (info && info[1]) || this.def.kind;
    // 動作合成も武器語のある文では形を上書きしない。動詞の性質は fx で付く。
    const compose = special ? composeOf(e) : null;
    if (compose) kind = compose.main;
    const shape = (tail && FORM_SHAPE[tail])
      ? FORM_SHAPE[tail][0]
      : compHit
        ? compHit.shape
        : special
          ? (KIND_SHAPE[kind] || (info && info[0]) || this.def.shape || 'blade')
          : (this.def.shape || (info && info[0]) || KIND_SHAPE[kind] || 'blade');
    // 手の部位に属性語を置いていれば、文に属性が無くてもその属性を纏う。
    // 「炎の右手」で炎の斬撃になる、という意味の対応。
    const handEl = ps.handElement && ps.handElement !== 'none' ? ps.handElement : null;
    const effEl = e.element !== 'none' ? e.element : (handEl || 'none');
    // 副属性は描画専用。主属性が文から決まったときだけ、文の次点属性を副にする。
    // 威力・状態異常・主属性の決定には使わない (blendElementPalette 参照)。
    const subEl = (e.element !== 'none' && e.subElement && e.subElement !== effEl)
      ? e.subElement : null;
    // 文中の属性は全部性質として付く。主属性だけでなく副・3つ目以降も
    // 戦闘の挙動 (elementBehavior) とタグ表示に使う。
    const allEls = [...new Set([...(e.elements || []), ...(effEl !== 'none' ? [effEl] : [])])];
    // 属性融合。主・副の両属性が文の中に実在し、定義済みのペアのときだけ
    // 発動する。定義の無いペアは従来どおり色ブレンドだけに落ちる。
    const fusionDef = subEl ? fusionOf(effEl, subEl) : null;
    // 武器になるのは、武器語 (剣・銃・鋏…) がある文、熟語武器、
    // 属性語・現象語に攻撃できる動詞の述語が付いた特殊武器、
    // そして開始時から持っている固定武器だけ。
    // 「斬燃」のように武器名詞の無い文は、文法が通っても武器にならない。
    // 既存の成立文の扱い: 貫く風・雷燃える氷 (属性+動詞述語) は特殊武器として
    // そのまま成立。魂水・鉄鉄 (属性だけで動詞なし) は設計どおり動詞待ちになる。
    const hasHead = !!this.tail || special || !!compHit || !this.def.isForm;
    const sentWords = this.sentence.words;
    const single = sentWords.length === 1 ? sentWords[0].text : null;
    // 属性語・現象語が1語だけの文は「特殊武器の頭」。表示どおり特殊武器として
    // 扱い、動詞待ちにする (単独ではまだ撃てない)。文法上は1語で不成文でも、
    // 鍛冶の＋表示と判定を食い違わせない。
    const singleSpecial = !!single && !!this.specialTail && !verb;
    // 属性語を頭にした文は、動詞が無くても不成文ではない。ただ撃てない。
    const pending = (e.valid || singleSpecial) && !hasHead && !!this.specialTail && !verb;
    const noWeapon = e.valid && !hasHead && !pending;
    const active = e.valid && hasHead;

    // 不成文の理由は「何が足りないか」が読み取れる文面にする。
    // 「斬鉄」のように動詞の語幹がある文に「動詞が無い」と出すと、
    // 実際に必要なもの (述語の形か武器語) が分からない。
    const verbStem = sentWords.find((w) => WORDS[w.text]?.cat === 'verb')?.text || null;
    // 文末が動詞の語幹 (静燃・聖燃) は、後ろに名詞語が無いと閉じない。
    const lastWord = sentWords[sentWords.length - 1]?.text || null;
    const tailVerbStem = lastWord && WORDS[lastWord]?.cat === 'verb'
      && !this.sentence.conns[sentWords.length - 1] ? lastWord : null;
    let reasonText = e.reasonText;
    if (!active && tailVerbStem && sentWords.length > 1) {
      reasonText = `文末の「${tailVerbStem}」は動詞の語幹で、後ろに名詞語が要る。`
        + '武器語（剣・銃・弓等）か属性語を後ろに置くこと（例：静かに燃える剣、燃える炎）。'
        + '名詞語なしでは武器にならない。';
    } else if (pending && singleSpecial) {
      reasonText = `「${single}」は特殊武器の頭。単独ではまだ撃てないので、`
        + '前（左）に動詞の述語を置くこと（例：燃える炎、貫く鉄）。'
        + '武器語（剣・銃・弓等）を足してもよい。';
    } else if (pending && verbStem) {
      reasonText = `武器語がない。「${verbStem}」は語幹のままでは述語にならないので、`
        + '送り仮名を付けた述語を属性語の前に置く（例：斬る鉄）か、武器語（剣・銃・弓等）を入れること。';
    } else if (pending) {
      reasonText = '武器語も動詞もない。武器語（剣・銃・弓等）を入れるか、'
        + '属性語の前に動詞の述語（斬る・燃える等）を置くこと。';
    } else if (noWeapon) {
      reasonText = '武器語がない。武器語（剣・銃・弓等）を入れるか、'
        + '属性語の前に動詞の述語（斬る・燃える等）を置くこと。';
    } else if (!e.valid && single && !hasHead) {
      const cat = WORDS[single]?.cat;
      if (cat === 'verb') {
        reasonText = `「${single}」だけでは文にならない。後ろに名詞語（武器語・属性語等）が要る。`
          + '「燃える剣」のように述語にして名詞語で閉じること。';
      }
    }

    const out = {
      active,
      valid: e.valid,
      pending,
      reason: pending ? 'nov' : noWeapon ? 'noweapon' : e.reason,
      reasonText,
      grade: e.grade,
      gradeInfo: e.gradeInfo,
      element: effEl,
      elementInfo: ELEMENTS[effEl] || ELEMENTS.none,
      subElement: subEl,
      elements: allEls,
      subElementInfo: subEl ? (ELEMENTS[subEl] || ELEMENTS.none) : null,
      fusion: fusionDef ? { id: fusionDef.id, name: fusionDef.name, a: effEl, b: subEl } : null,
      compose,
      kind,
      shape,
      tail,
      special,
      compound: !!compHit,
      verb,
      verbStyle: (verb && kind === 'slash') ? (VERB_SLASH_STYLE[verb] || null) : null,
      // 「敵を癒す拳」は当たった敵を回復させる。別の攻撃動詞もある文は
      // ダメージと敵回復の両方が起きるので、丸ごとの変換にはしない。
      heal: !!(e.enemyBenefit && !e.enemyBenefit.mixed),
      title: this.title,
      text: this.fullText,
      fullText: e.text,
      evalResult: e,
      stats: {},
      dps: 0,
    };

    if (!active) {
      // 不成文 (または特殊武器の動詞待ち)。性能はゼロ。戦闘では完全に無効化される。
      out.stats = { ...base, dmg: 0, rate: 0, count: 0 };
      this._sig = sig; this._cache = out;
      return out;
    }

    const fx = e.fx || {};
    const st = { ...base };

    // 文の効果を base に加算する。
    for (const [k, v] of Object.entries(fx)) {
      if (k === 'power' || k === 'atkMul' || k === 'xpMul' || k === 'hpMul' || k === 'slowImmune') continue;
      st[k] = (st[k] || 0) + v;
    }

    // プレイヤー能力との合成。
    st.dmg = Math.max(0, st.dmg || 0) * ps.atk * ps.atkMul * (1 + (fx.atkMul || 0));
    // 手の部位の属性を、武器そのものの属性として乗せる。
    // 状態異常を持たない属性 (風・光・闇・金…) にも、意味に沿った
    // わずかな特徴を足して「炎の右手」「風の右手」が体感で変わるようにする。
    if (handEl && e.element === 'none') {
      if (ps.handStatus) {
        for (const [k, v] of Object.entries(ps.handStatus)) st[k] = (st[k] || 0) + v;
      }
      const trait = HAND_TRAITS[handEl];
      if (trait) for (const [k, v] of Object.entries(trait)) st[k] = (st[k] || 0) + v;
    }
    st.crit = clamp((st.crit || 0) + ps.crit, 0, 1);
    // 会心倍率は 1.5 を基準に、文の効果が足し算される。
    st.critDmg = Math.max(1, (st.critDmg || 0) + 1.5);
    st.lifesteal = clamp((st.lifesteal || 0) + ps.lifesteal, 0, 0.2);
    st.magnet = (st.magnet || 0) + ps.magnet;
    st.xpMul = (fx.xpMul || 0) + ps.xpMul;
    // 文の力 (自然さ) を実際の威力に反映する。以前は fx.power が
    // どこにも乗っておらず、文らしく組んでも表示だけだった。
    // 積んだだけの文 (power≈1) は等倍。長くて意味の通る文
    // (power≈2.3) は約1.45倍、名文級 (power≈2.8) は約1.6倍。
    // 以前の 0.8+0.2×power では文の力が威力へ薄まって届かず、
    // 長く文らしく組んでも体感できなかった (本人指摘 2027-01-01)。
    st.power = fx.power || 1;
    st.powerMul = 0.65 + 0.35 * st.power;
    st.dmg *= st.powerMul;

    // 文の新闻中心。敵の文を斬る量と確率に使う。
    st.grade = e.grade;
    st.idiom = e.idiom ? 1 : 0;
    st.predicated = e.predicated ? 1 : 0;
    st.cutPower = 1 + st.idiom + st.predicated;
    st.cutChance = 0.15 * st.cutPower * (1 + (e.idiom ? 0.5 : 0)) * (1 + (e.predicated ? 0.5 : 0));

    // 範囲系の下限と上限。
    st.size = clamp(st.size ?? 1, 0.3, 4);
    st.area = Math.max(0, st.area || 0);
    // 間合い: 基礎値の無い武器 (銃など) は既定 100 に文の増減を足す。
    // 以前は fx の range がそのまま絶対値になり「長い銃」が素の銃より
    // 短くなっていた (100 -> 25)。意味の向きを守る。
    st.range = Math.max(30, (base.range ?? 100) + (fx.range || 0));
    // 腕・手の「速さ」の意味は攻撃速度に乗る。
    st.rate = Math.max(0.05, (st.rate || 1) * (ps.rateMul || 1)) / 2.5;
    st.dmg = (st.dmg || 0) * 2.5;
    // 弾速: 素の武器の速さは従来どおり (下限 500 × 1.7) に保ち、
    // 文の speed 増減だけを上乗せする。以前は下限に潰れて
    // 「風の銃」「速い銃」「走る銃」の speed が全部無効だった。
    const baseSpeed = base.speed ?? 260;
    const fxSpeed = (st.speed || 0) - (base.speed || 0);
    st.speed = Math.max(200, Math.max(500, baseSpeed) * 1.7 + fxSpeed * 1.7);
    st.count = Math.max(0, Math.round(st.count || 0));
    st.pierce = Math.max(0, Math.round(st.pierce || 0));
    st.split = Math.max(0, Math.round(st.split || 0));
    st.bounce = Math.max(0, Math.round(st.bounce || 0));
    st.chain = Math.max(0, Math.round(st.chain || 0));
    st.orbit = Math.max(0, Math.round(st.orbit || 0));
    // 斬撃は扇が無いと当たらない。武器語から作った文 (form:剣 など) が
    // 扇 0 のままにならないよう、斬撃の既定の扇を入れる。見た目の軌跡も
    // この扇から作るので、範囲とモーションが食い違わない。
    st.arc = st.arc > 0.02 ? st.arc : (kind === 'slash' ? 1.8 : 0);
    st.spread = clamp(st.spread || 0, 0, Math.PI);
    st.duration = Math.max(0.3, st.duration || 0);
    st.homing = clamp(st.homing || 0, 0, 1);
    st.regen = Math.max(0, st.regen || 0);
    st.knock = st.knock || 0;
    st.recoil = st.recoil || 0;
    st.explode = st.explode || 0;
    st.armor = (st.armor || 0) + ps.armor;
    st.slowImmune = Math.max(st.slowImmune || 0, ps.slowImmune);
    st.freeze = st.freeze || 0;
    st.reflect = st.reflect || 0;
    // 弾・分裂・フィールドが参照する属性。
    st.el = effEl;
    // 副属性も描画用に stats へ載せる (弾・斬撃・輪が b.st / s.st から拾う)。
    st.elSub = subEl;
    st.els = allEls;
    // 描画用の形。
    st.shape = shape;
    st.kind = kind;

    // 概算 DPS (UI の比較用)。
    const multi = Math.max(1, st.count) * (1 + st.split * 0.4) * (1 + st.pierce * 0.25)
      * (1 + (st.orbit ? st.orbit * 0.9 : 0)) * (1 + st.area / 500)
      * (st.explode ? 1.4 : 1) * (1 + st.chain * 0.5);
    // 属性融合の再配分と、動作合成の副動作を stats に刻む。
    // combat はこの 2 つだけを見て融合効果と副動作を発動させる。
    if (fusionDef) {
      st.fusion = fusionDef.id;
      st.fusionName = fusionDef.name;
      applyFusionStats(st, fusionDef.id, kind);
    }
    if (compose) {
      st.subKind = compose.sub;
      st.subMul = SUB_ACTION_MUL;
    }

    out.stats = st;
    out.dps = st.dmg * st.rate * multi * (1 + st.crit * (st.critDmg - 1));

    this._sig = sig; this._cache = out;
    return out;
  }
}

/**
 * 比較用に主要な項目を取り出す。
 * 威力と攻撃速度は必ず出し、それ以外は値があるものだけ出す。
 */
export function keyStats(st) {
  if (!st) return [];
  const rows = [];
  const add = (key, label, fmt) => {
    if (st[key] === undefined || st[key] === null) return;
    rows.push({ key, label, value: fmt ? fmt(st[key]) : st[key] });
  };
  const addIf = (key, label, fmt) => {
    if (!st[key]) return;
    add(key, label, fmt);
  };

  add('dmg', '威力', (v) => v.toFixed(0));
  add('rate', '攻撃速度', (v) => v.toFixed(2));
  addIf('count', '数', (v) => String(Math.round(v)));
  addIf('pierce', '貫通', (v) => String(Math.round(v)));
  addIf('orbit', '回転数', (v) => String(Math.round(v)));
  addIf('explode', '爆発', (v) => v.toFixed(0));
  addIf('chain', '連鎖', (v) => String(Math.round(v)));
  addIf('split', '分裂', (v) => String(Math.round(v)));
  addIf('bounce', '反射', (v) => String(Math.round(v)));
  const pct1 = (v) => {
    const p = v * 100;
    return `${Math.abs(p) < 10 ? p.toFixed(1).replace(/\.0$/, '') : Math.round(p)}%`;
  };
  addIf('crit', '会心', pct1);
  if (st.critDmg > 1.55) add('critDmg', '会心威力', (v) => `${v.toFixed(2)}倍`);
  addIf('burn', '炎上', (v) => v.toFixed(1));
  addIf('poison', '毒', (v) => v.toFixed(1));
  addIf('chill', '減速', pct1);
  addIf('shock', '感電', pct1);
  addIf('freeze', '凍結', pct1);
  addIf('lifesteal', '吸血', pct1);
  addIf('regen', '回復', (v) => v.toFixed(1));
  if (st.enemyHeal) add('enemyHeal', '敵回復', () => (st.enemyHeal >= 1 ? '当たった敵を回復' : '敵も回復'));
  addIf('shield', 'シールド', (v) => v.toFixed(0));
  addIf('area', '範囲', (v) => v.toFixed(0));
  addIf('range', '間合い', (v) => v.toFixed(0));
  // 速さは弾速。st.speed を実際に使う型だけ出す (全武器に下限850が入るため、
  // 近接武器に出すと「鋸 速さ850」のような無意味な数字になる)。
  // combat.js で st.speed を読むのは doShot/doBomb/doSpray/doThrust/doShard。
  const SPEED_KINDS = ['shot', 'pierce', 'boomerang', 'bomb', 'spray', 'thrust', 'shard'];
  if (SPEED_KINDS.includes(st.kind) || SPEED_KINDS.includes(st.subKind)) {
    addIf('speed', '速さ', (v) => v.toFixed(0));
  }
  addIf('homing', '追尾', pct1);
  addIf('knock', '撃退', (v) => v.toFixed(0));
  if (st.magnet > 1.05) add('magnet', '吸引', (v) => v.toFixed(1));

  // 大きさは 1.0 を基準に、変わっているときだけ出す。
  if (st.size && Math.abs(st.size - 1) > 0.02) {
    add('size', '大きさ', (v) => `${v.toFixed(2)}倍`);
  }
  return rows;
}
