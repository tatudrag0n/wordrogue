// ============================================================================
// ワードローグ — 武器定義
//
// 武器そのものは弱く、文で強化する前提。
// 自由に並べた語が、そのまま武器名 (= 文面) になる。
//   例 「業火」「を」「斬」-> 「業火を斬」  成立
//
// 末尾語は自動で付かない。tail はこの武器の「初期の武器語」であって、
// 文の中に自分で置く（戦闘中のレベルアップで武器語を得ると増える）。
// 置いた武器語が攻撃を決める。置かなければこの武器の既定の型になる。
//   例 「業火」「を」「斬」「刃」-> 斬撃
//
// level を上げるほど基礎値が伸びる。文の長さは武器レベルとは無関係で 10 文字まで。
// ============================================================================

import { WEAPON_WORD_SET } from './words.core.js?v=3.08';
import { WORDS, weaponHeadKind } from './words.js?v=3.08';

/**
 * kind の種類と挙動:
 *   slash     前方扇形を薙ぎ払う。近接。
 *   shot      最も近い敵へ向けて弾を撃つ。
 *   pierce    貫通する直線弾。
 *   orbit     プレイヤー周囲を周回し続ける刃。
 *   bomb      進行方向へ投げて着弾点で爆発。
 *   chain     最寄りの敵へ連鎖する稲光。
 *   boomerang 出てから戻ってくる刃。
 *   whip      プレイヤー周囲を薙ぐ。
 *   aura      プレイヤー周圍の毒のフィールド。触れた敵に継続ダメージ。
 *   beam      一直線の貫通光。
 */
export const WEAPONS = {
  sword: {
    trait: '波刃', traitDesc: '斬撃が波として飛ぶ',
    id: 'sword', name: '短剣', kind: 'slash', glyph: '刃', tail: '刃',
    desc: '斬撃を飛ばす。刃を離れた波が、扇ごと薙ぎ払う。',
    base: { dmg: 9, rate: 1.9, range: 92, arc: 1.9, size: 1, crit: 0.05 },
    grow: { dmg: 3.2, rate: 0.1, range: 4, arc: 0.05 },
    startWord: '炎', startWord2: '必', maxLevel: 8, unlock: { stage: 5 },
  },
  gun: {
    trait: '連射', traitDesc: '弾数が多い',
    id: 'gun', name: '銃', kind: 'shot', glyph: '銃', tail: '銃',
    desc: '最も近い敵へ自動で撃つ。',
    base: { dmg: 6, rate: 2.0, speed: 330, count: 1, size: 1, crit: 0.05, spread: 0 },
    grow: { dmg: 2.1, rate: 0.22, speed: 12, count: 0.34 },
    startWord: '電', startWord2: '速', maxLevel: 8, unlock: null,
  },
  arrow: {
    trait: '貫通', traitDesc: '敵を貫いて飛ぶ',
    id: 'arrow', name: '弓', kind: 'pierce', glyph: '弓', tail: '弓',
    desc: '貫通して飛ぶ。素直に強い。',
    base: { dmg: 8, rate: 1.1, speed: 420, pierce: 2, size: 1, crit: 0.08, homing: 0 },
    grow: { dmg: 2.8, rate: 0.1, pierce: 0.34, speed: 10 },
    startWord: '電', startWord2: '貫', maxLevel: 8, unlock: { stage: 1 },
  },
  bomb: {
    trait: '爆裂', traitDesc: '爆発範囲が広い',
    id: 'bomb', name: '弾', kind: 'bomb', glyph: '爆', tail: '弾',
    desc: '投げて爆発させる。範囲と炎上。',
    base: { dmg: 14, rate: 0.55, speed: 210, explode: 30, area: 26, size: 1.1, count: 1, knock: 50 },
    grow: { dmg: 4.6, rate: 0.06, explode: 8, area: 5 },
    startWord: '炎', startWord2: '焔', maxLevel: 8, unlock: { stage: 10 },
  },
  orbit: {
    trait: '周回', traitDesc: '刃が回り続ける',
    id: 'orbit', name: '環', kind: 'orbit', glyph: '環', tail: '環',
    desc: '自分のまわりに回る刃。',
    base: { dmg: 7, orbit: 2, size: 1, crit: 0.04, rate: 0.5 },
    grow: { dmg: 2.4, orbit: 0.34, size: 0.05 },
    startWord: '鋼', startWord2: '捷', maxLevel: 8, unlock: { stage: 2 },
  },
  thunder: {
    trait: '連鎖', traitDesc: '敵へ跳ぶ',
    id: 'thunder', name: '雷', kind: 'chain', glyph: '雷', tail: '雷',
    desc: '敵から敵へ連鎖する稲光。',
    base: { dmg: 11, rate: 1.1, chain: 3, shock: 0.10, size: 1, crit: 0.05 },
    grow: { dmg: 3.6, chain: 0.34, rate: 0.1 },
    startWord: '電', startWord2: '連', maxLevel: 8, unlock: { stage: 11 },
  },
  whip: {
    trait: '薙ぎ', traitDesc: '周囲を薙ぐ',
    id: 'whip', name: '鞭', kind: 'whip', glyph: '鞭', tail: '鞭',
    desc: '渦を描きながら伸びていく。触れた敵を手元から遠くまでなぎ払う。',
    base: { dmg: 10, rate: 1.25, range: 130, area: 10, size: 1, knock: 60, crit: 0.05 },
    grow: { dmg: 3.4, rate: 0.1, range: 7, area: 2 },
    startWord: '嵐', startWord2: '豪', maxLevel: 8, unlock: { stage: 3 },
  },
  aura: {
    trait: '城壁', traitDesc: '常時展開',
    id: 'aura', name: '壁', kind: 'aura', glyph: '壁', tail: '壁',
    desc: '纏った毒の城壁。触れると傷つく。',
    base: { dmg: 4, rate: 1.0, range: 92, size: 1, slowImmune: 0, regen: 0 },
    grow: { dmg: 1.6, range: 7, rate: 0.1 },
    startWord: '毒', startWord2: '固', maxLevel: 8, unlock: { stage: 13 },
  },
  boomerang: {
    trait: '往復', traitDesc: '戻りでも当たる',
    id: 'boomerang', name: '還', kind: 'boomerang', glyph: '還', tail: '還',
    desc: '飛んで戻ってくる刃。貫通する。',
    base: { dmg: 10, rate: 0.9, speed: 300, pierce: 4, bounce: 2, size: 1, crit: 0.06 },
    grow: { dmg: 3.4, rate: 0.1, pierce: 0.34, bounce: 0.3 },
    startWord: '電', startWord2: '貫', maxLevel: 8, unlock: { stage: 4 },
  },
  beam: {
    trait: '貫光', traitDesc: '一直線に貫く',
    id: 'beam', name: '光', kind: 'beam', glyph: '光', tail: '光',
    desc: '一直線を貫く光。装甲も切り裂く。',
    base: { dmg: 16, rate: 0.7, range: 460, pierce: 99, size: 1, crit: 0.1, speed: 900 },
    grow: { dmg: 5.2, rate: 0.08, range: 20 },
    startWord: '聖', startWord2: '輝', maxLevel: 8, unlock: { stage: 15 },
  },
  // ── 追加分。末尾語が違えば攻撃も形も違になる。──
  tachi: {
    trait: '居合', traitDesc: '会心が高い',
    id: 'tachi', name: '刀', kind: 'sweep', glyph: '刀', tail: '刀',
    desc: '広い弧で横一帯を薙ぎ払う。一振りで複数を刈る。',
    base: { dmg: 15, rate: 0.75, range: 112, arc: 2.9, size: 1.15, crit: 0.06 },
    grow: { dmg: 4.6, rate: 0.06, range: 5, arc: 0.08 },
    startWord: '炎', startWord2: '焔', maxLevel: 8, unlock: { stage: 14 },
  },
  needle: {
    trait: '縫い', traitDesc: '貫通が多い',
    id: 'needle', name: '針', kind: 'shot', glyph: '針', tail: '針',
    desc: '細くて速い。連射で削り、貫通する。',
    base: { dmg: 3, rate: 3.0, speed: 480, count: 1, pierce: 0, size: 0.7, crit: 0.05, spread: 0.08 },
    grow: { dmg: 1.0, rate: 0.2, count: 0.15, pierce: 0.15 },
    startWord: '毒', startWord2: '蝕', maxLevel: 8, unlock: { stage: 16 },
  },
  claw: {
    trait: '連爪', traitDesc: '手数が多い',
    id: 'claw', name: '爪', kind: 'flurry', glyph: '爪', tail: '爪',
    desc: '短い引っ掻きを 3 連続で叩き込む。速くて手数が多い。',
    base: { dmg: 7, rate: 2.6, range: 100, arc: 2.3, area: 6, size: 0.9, crit: 0.08, knock: 20 },
    grow: { dmg: 2.3, rate: 0.16, range: 4, arc: 0.04 },
    startWord: '血', startWord2: '蓮', maxLevel: 8, unlock: { stage: 5 },
  },
  dragon: {
    trait: '龍撃', traitDesc: '威力が高い',
    id: 'dragon', name: '矛', kind: 'thrust', glyph: '矛', tail: '矛',
    desc: '長い。遠くを串刺しにする。',
    base: { dmg: 13, rate: 0.85, speed: 460, pierce: 5, size: 1.2, crit: 0.12 },
    grow: { dmg: 4.0, rate: 0.07, pierce: 0.5, speed: 14 },
    startWord: '火', startWord2: '貫', maxLevel: 8, unlock: { stage: 6 },
  },
  clone: {
    trait: '分身', traitDesc: '分身が撃つ',
    id: 'clone', name: '球', kind: 'shot', glyph: '珠', tail: '球',
    desc: '命中した弾が分裂する。',
    base: { dmg: 8, rate: 1.0, speed: 300, count: 2, split: 2, size: 1, crit: 0.05, spread: 0.2 },
    grow: { dmg: 2.7, rate: 0.1, split: 0.3, count: 0.25 },
    startWord: '漆', startWord2: '裂', maxLevel: 8, unlock: { stage: 17 },
  },
  greatblade: {
    trait: '大薙ぎ', traitDesc: '扇が広い',
    id: 'greatblade', name: '斧', kind: 'smash', glyph: '斧', tail: '斧',
    desc: '重い一振りで地面を叩き割り、衝撃波で敵を吹き飛ばす。',
    base: { dmg: 18, rate: 0.6, range: 168, arc: 3.0, area: 18, size: 1.2, knock: 110, crit: 0.06 },
    grow: { dmg: 5.6, rate: 0.05, range: 9, arc: 0.05, area: 2 },
    startWord: '鋼', startWord2: '剛', maxLevel: 8, unlock: { stage: 7 },
  },
  // 追加の基本武器。剣・杖・拳も既存の武器語を独立した初期武器として選べる。
  hammer: {
    trait: '粉砕', traitDesc: '吹き飛ばす',
    id: 'hammer', name: '槌', kind: 'quake', glyph: '槌', tail: '槌',
    desc: '地面を叩いて岩の棘を正面へ走らせる。重い一撃。',
    base: { dmg: 22, rate: 0.58, range: 142, arc: 2.2, area: 16, size: 1.25, knock: 130, crit: 0.05 },
    grow: { dmg: 6.2, rate: 0.045, range: 7, area: 2 },
    startWord: '岩', startWord2: '剛', maxLevel: 8, unlock: { stage: 1 },
  },
  longsword: {
    trait: '長刃', traitDesc: '間合いが長い',
    id: 'longsword', name: '剣', kind: 'thrust', glyph: '剣', tail: '剣',
    desc: '素早く踏み込み、一直線に突いて貫く。',
    base: { dmg: 11, rate: 1.45, range: 106, arc: 2.0, size: 1.05, crit: 0.07 },
    grow: { dmg: 3.8, rate: 0.09, range: 5, arc: 0.04 },
    startWord: '炎', startWord2: '必', maxLevel: 8, unlock: { stage: 1 },
  },
  staff: {
    trait: '魔弾', traitDesc: '貫通する魔力弾',
    id: 'staff', name: '杖', kind: 'shadow', glyph: '杖', tail: '杖',
    desc: '敵を追う魔力の玉。貫通して複数の敵を射抜く。',
    base: { dmg: 9, rate: 1.25, speed: 300, pierce: 2, size: 1.15, crit: 0.08 },
    grow: { dmg: 3.1, rate: 0.09, pierce: 0.3, speed: 10 },
    startWord: '光', startWord2: '貫', maxLevel: 8, unlock: { stage: 1 },
  },
  fist: {
    trait: '連打', traitDesc: '速い',
    id: 'fist', name: '拳', kind: 'dual', glyph: '拳', tail: '拳',
    desc: '左右交互の連打。3 回に 1 回は体ごと回る大振り。',
    base: { dmg: 6, rate: 2.8, range: 74, arc: 2.4, area: 7, size: 0.9, knock: 28, crit: 0.1 },
    grow: { dmg: 2.0, rate: 0.16, range: 3, arc: 0.04 },
    startWord: '血', startWord2: '速', maxLevel: 8, unlock: { stage: 12 },
  },
  flank: {
    trait: '突き', traitDesc: '直線に突く',
    id: 'flank', name: '槍', kind: 'shard', glyph: '槍', tail: '槍',
    desc: '鋭い穂先を扇状に投げ、複数を貫く。',
    base: { dmg: 9, rate: 1.3, speed: 340, count: 2, spread: 0.9, size: 1, crit: 0.05 },
    grow: { dmg: 3.0, rate: 0.1, count: 0.24, spread: 0.04 },
    startWord: '風', startWord2: '旋', maxLevel: 8, unlock: { stage: 8 },
  },
  flurry: {
    trait: '乱打', traitDesc: '数が多い',
    id: 'flurry', name: '玉', kind: 'shot', glyph: '玉', tail: '玉',
    desc: '散らばった弾を連射する。数で押す。',
    base: { dmg: 6, rate: 2.4, speed: 380, count: 3, spread: 0.7, size: 0.9, crit: 0.04 },
    grow: { dmg: 2.0, rate: 0.2, count: 0.28 },
    startWord: '風', startWord2: '多', maxLevel: 8, unlock: { stage: 9 },
  },
  // ── 第二の庭で解放される武器 (第 18 戦・第 19 戦)。──
  fang: {
    trait: '牙撃', traitDesc: '会心で伸びる',
    id: 'fang', name: '牙', kind: 'reap', glyph: '牙', tail: '牙',
    desc: '噛み裂いて血を吸う。間合いは狭いが、肉を深く切る。',
    base: { dmg: 13, rate: 1.7, range: 94, arc: 2.4, size: 1, crit: 0.1, knock: 34 },
    grow: { dmg: 4.2, rate: 0.12, range: 5, arc: 0.05 },
    startWord: '炎', startWord2: '焔', maxLevel: 8, unlock: { stage: 18 },
  },
  chain: {
    trait: '鎖縛', traitDesc: '引き寄せる',
    id: 'chain', name: '鎖', kind: 'whip', glyph: '鎖', tail: '鎖',
    desc: '鎖を渦巻かせる。届く範囲が広く、庭の端まで巻き込む。',
    base: { dmg: 11, rate: 1.0, range: 156, area: 14, size: 1, knock: 74, crit: 0.05 },
    grow: { dmg: 3.6, rate: 0.08, range: 8, area: 2.4 },
    startWord: '嵐', startWord2: '豪', maxLevel: 8, unlock: { stage: 19 },
  },
  // ── 道具の基本武器。鋏は挟み切る短い二枚刃、鋸は挽き切る wide な刃。──
  scissors: {
    trait: '挟撃', traitDesc: '挟んで切る',
    id: 'scissors', name: '鋏', kind: 'snip', glyph: '鋏', tail: '鋏',
    desc: '両側から挟み切って急所を抜く。会心が高い。',
    base: { dmg: 8, rate: 2.2, range: 78, arc: 1.5, size: 0.9, crit: 0.16 },
    grow: { dmg: 2.6, rate: 0.16, range: 3, arc: 0.04 },
    startWord: '鋭', startWord2: '斬', maxLevel: 8, unlock: { stage: 1 },
  },
  saw: {
    trait: '削り', traitDesc: '継続で削る',
    id: 'saw', name: '鋸', kind: 'grind', glyph: '鋸', tail: '鋸',
    desc: '挽き傷を残して触れた敵を削り続ける。広く深く裂く。',
    base: { dmg: 13, rate: 1.15, range: 122, arc: 2.5, area: 10, size: 1.1, knock: 40, crit: 0.05 },
    grow: { dmg: 4.1, rate: 0.08, range: 6, arc: 0.05, area: 2 },
    startWord: '鋼', startWord2: '裂', maxLevel: 8, unlock: { stage: 2 },
  },
};

export const WEAPON_IDS = Object.keys(WEAPONS);

/** 同時に持てる武器の最大数。戦闘中に武器語を得ると 1 つ増える。 */
export const WEAPON_MAX = 3;

/**
 * 武器語 (基本武器) と、描画の形・攻撃の型の対応。
 *
 * ここに載っている語だけが武器語。文の中に置くと攻撃の型を決める。
 * 環・弾・玉・球・壁 のような語は載せない — ただの語 (効果) なので、
 * 攻撃の型は変えない (その武器の既定の型がそのまま残る)。
 * 武器語が文に無ければ、その武器の既定の型になる。
 * **「形態語」という分類は無い。** 形を決めるのは基本武器の 18 語だけ。
 */
export const FORM_SHAPE = {
  // 近接。武器ごとに攻撃の「仕組み」が違う (描き分けではなく挙動)。
  刃: ['blade', 'slash'], 剣: ['blade', 'thrust'], 刀: ['blade', 'sweep'],
  斧: ['blade', 'smash'], 槌: ['blade', 'quake'], 牙: ['blade', 'reap'], 爪: ['blade', 'flurry'],
  拳: ['blade', 'dual'],
  鋏: ['blade', 'snip'], 鋸: ['blade', 'grind'],
  // 射撃。武器ごとに弾の形と飛び方が違う。
  銃: ['shot', 'shot'], 杖: ['orb', 'shadow'],
  弓: ['arrow', 'pierce'], 槍: ['shard', 'shard'], 矛: ['lance', 'thrust'],
  針: ['shard', 'shot'],
  // 薙ぎ
  鞭: ['blade', 'whip'], 鎖: ['blade', 'whip'],
};

/**
 * 基本武器: それ単体でも武器として成立する語。
 * 語彙からは引けず、レベルアップの 3 択でだけ得られる。
 * 武器語の一覧は words.core.js の WEAPON_WORDS が唯一のソース。
 */
export const BASIC_WEAPONS = WEAPON_WORD_SET;

/** @deprecated 形態語という分類は無くなった。常に空。 */
export const FORM_WORDS = new Set();

/** 現象語が特殊武器になったときの形と攻撃の型。 */
export const SPECIAL_SHAPE = {
  渦: ['orb', 'orbit'],
};

/**
 * 動詞 (述語の形) から決まる攻撃の型。
 * 特殊武器で動詞が付いているとき、その動詞の種類で攻撃の型を上書きする。
 *   「光を斬る」→ 光線ではなく斬撃。「風を貫く」→ 貫通。
 * ここに無い動詞は、属性の既定の型 (炎なら爆弾、光なら光線) のまま。
 */
export const VERB_SHAPE = {
  斬: 'slash', 裂: 'slash', 潰: 'slash', 刻: 'slash', 絶: 'slash',
  終: 'slash', 葬: 'slash', 屠: 'slash', 討: 'slash', 戮: 'slash', 祓: 'slash',
  射: 'shot', 撃: 'shot', 散: 'shot',
  貫: 'pierce',
  爆: 'bomb', 炸: 'bomb',
  響: 'chain',
  舞: 'orbit',
  // ── 意味ごとの攻撃。違う動詞は違う型・違う演出になる。──
  刺: 'thrust', 穿: 'thrust', 突: 'thrust',
  殴: 'smash', 叩: 'smash', 砕: 'smash', 破: 'smash', 壊: 'smash',
  薙: 'sweep', 刈: 'sweep', 掃: 'sweep',
  吸: 'vortex', 旋: 'vortex', 回: 'vortex',
  凍: 'nova', 冷: 'nova',
  燃: 'blaze', 焼: 'blaze', 焦: 'blaze',
  蝕: 'venom', 侵: 'venom',
  吹: 'gale',
  流: 'tide', 滝: 'tide',
  噛: 'reap',
  揺: 'quake', 震: 'quake',
};

/**
 * 斬撃 (slash) の中でも動詞ごとに振り方を変える。
 * 同じ「斬撃」でも 裂=十字 / 刻=連撃 / 葬=重い / 絶=処刑 / 祓=wide で
 * 軌跡と当たり方が変わり、違う言葉が同じ演出にならない。
 */
export const VERB_SLASH_STYLE = {
  裂: 'cross', 刻: 'flurry', 葬: 'heavy', 屠: 'heavy', 戮: 'heavy',
  絶: 'exec', 終: 'exec', 祓: 'wide', 討: 'wave', 潰: 'heavy',
};

/**
 * 動作合成 (アクションコンポジション)。
 *
 * 文に異なる型の動作動詞が 2 つあるとき (「斬り貫く」など)、攻撃は
 * 「主動作 → 副動作」の連続になる。主動作は文中の出現順で先の動詞、
 * 副動作は後の動詞。副動作は同じ攻撃サイクルの中で少し遅れて、
 * 威力を落として実行される (間隔 = rate は変えない)。
 * 合成できるのは COMPOSE_KINDS の型どうしで、COMPOSE_PAIRS にある
 * 組み合わせだけ。3 つ以上の動作は合成しない (主 + 副の 2 つまで)。
 */
export const COMPOSE_KINDS = ['slash', 'pierce', 'thrust', 'sweep', 'smash', 'shot'];

/** 合成できるペア。'主動作>副動作'。 */
export const COMPOSE_PAIRS = new Set([
  'slash>pierce', 'slash>thrust', 'slash>sweep', 'slash>smash', 'slash>shot',
  'pierce>slash', 'pierce>thrust', 'pierce>sweep',
  'thrust>slash', 'thrust>pierce', 'thrust>sweep', 'thrust>smash',
  'sweep>slash', 'sweep>pierce', 'sweep>thrust', 'sweep>smash',
  'smash>slash', 'smash>sweep', 'smash>thrust',
  'shot>slash', 'shot>pierce', 'shot>thrust',
]);

/** 副動作の威力倍率。動詞を 2 つ使うコストに見合う増加 (+30% 以内) に収める。 */
export const SUB_ACTION_MUL = 0.26;

/** 副動作が主動作から遅れる秒数 (上限。実際は攻撃間隔の 45% で頭打ち)。 */
export const SUB_ACTION_DELAY = 0.24;

/**
 * 2 文字以上の武器語。**最初から選べる武器ではない** — 戦闘中に文の中で
 * 熟語として隣り合った瞬間に、その武器の攻撃の型へ変わる。
 * どの武器の文に現れてもよい (「烈鉄球」の銃は鉄球として振るわれる)。
 *   鉄球 … 鎖のついた鉄の塊。体のまわりを旋回し続け、掃いたところを吹き飛ばす。
 *   双剣 … 二刀。左右交互に斬り、3 回に 1 回は体ごと回る全面斬り。
 *   分身 … 式神。プレイヤーから離れて敵を追い、勝手に倒す。
 * 接続詞で隔たった「鉄の球」は武器語ではない。
 */
export const COMPOUND_WEAPON_KINDS = {
  鉄球: { kind: 'flail', shape: 'ball' },
  双剣: { kind: 'dual', shape: 'blade' },
  分身: { kind: 'helper', shape: 'spirit' },
};

/** 熟語武器の攻撃の型から、描画に使う語を引く。 */
export const KIND_GLYPH = {
  flail: '鉄球', dual: '双剣', helper: '分身',
};

/**
 * 特殊武器: **属性語と現象語だけ**。炎・水・岩・雷・光・闇のような属性語は、
 * 攻撃できる動詞が付いている場合のみ武器として成立する。
 *   例 「天焦がす滅亡の光」… 焦がす (動詞の述語形) があるので「光」が武器になる。
 * 弾・環・玉 のような物の語は属性語ではないので武器の頭にならない (ただの語)。
 */


/** 属性語が特殊武器になったときの形と攻撃の型。 */
export const ELEMENT_SHAPE = {
  fire: ['orb', 'bomb'], ice: ['orb', 'shot'], thunder: ['shot', 'chain'],
  poison: ['orb', 'aura'], light: ['arrow', 'beam'], dark: ['orb', 'shot'],
  earth: ['orb', 'bomb'], wind: ['orb', 'shot'], nature: ['orb', 'aura'],
  steel: ['orb', 'shot'], blood: ['blade', 'slash'], water: ['orb', 'shot'],
  gold: ['orb', 'shot'], none: ['orb', 'shot'],
};

/**
 * 属性語が頭の特殊武器の既定の攻撃の型。
 *   火 → 火炎放射、水 → 水鉄砲、雷 → 落雷、風 → 突風、闇 → 暗黒球、土 → 隕石。
 */
export const ELEMENT_KIND = {
  fire: 'flame', water: 'spray', thunder: 'bolt', earth: 'meteor',
  dark: 'void', wind: 'gale', ice: 'nova', poison: 'venom',
  nature: 'venom', steel: 'shard', gold: 'shard', blood: 'reap',
};

/** 単語ごとの攻撃の型上書き。属性の既定と違う振る舞いをさせる語。 */
export const WORD_KIND = {
  雨: 'rain',
  波: 'wave',
  流: 'tide',
  滝: 'tide',
};

/** 攻撃の型から描画の形を引くときの既定値。 */
export const KIND_SHAPE = {
  slash: 'blade', shot: 'shot', pierce: 'arrow', orbit: 'blade',
  bomb: 'bomb', chain: 'shot', boomerang: 'blade', whip: 'blade',
  aura: 'orb', beam: 'arrow',
  flame: 'orb', spray: 'dot', gust: 'gust', bolt: 'arrow',
  rain: 'dot', shadow: 'orb', wave: 'orb', meteor: 'bomb',
  flail: 'ball', dual: 'blade', helper: 'spirit',
  thrust: 'lance', smash: 'blade', sweep: 'blade', vortex: 'orb',
  nova: 'orb', blaze: 'orb', venom: 'orb', gale: 'gust', tide: 'wave',
  void: 'orb', quake: 'bomb', shard: 'shard', reap: 'blade',
  flurry: 'blade', snip: 'blade', grind: 'blade',
};

/**
 * 武器語から、武器の定義をその場につくる。
 *
 * 戦闘中に得た武器語 (剣・弾・銃…) から新しい文を作るときに使う。
 * 基礎値は控えめにして、語そのものが力を出す設計にする。
 */
const formDefs = new Map();

export function defForForm(text) {
  // 武器語そのものの定義をキャッシュして使い回す。
  const id = `form:${text}`;
  if (formDefs.has(id)) return formDefs.get(id);
  const head = weaponHeadKind(text);
  //   基本武器 … FORM_SHAPE が形と攻撃を決める。
  //   特殊武器 … 現象語 → 属性 → 武器の既定、の順で形を決める。
  const info = head === 'basic'
    ? (FORM_SHAPE[text] || ['blade', 'slash'])
    : (SPECIAL_SHAPE[text] || ELEMENT_SHAPE[WORDS[text]?.el] || ['orb', 'shot']);
  const def = {
    id,
    name: text,
    // 基本武器から作った文は、その語 1 つで武器として成立する。
    // 特殊武器 (光・渦) は 1 語ではまだ文にならない — 動詞を述べて初めて
    // 「動詞待ち」の行になる (氷を足すと文として成立する)。
    tail: head === 'basic' ? text : null,
    kind: info[1],
    shape: info[0],
    glyph: text,
    desc: head === 'special'
      ? `${text} の文。攻撃できる動詞を述べると「${text}」が武器になる。`
      : `${text} の文。語を並べて 10 文字までの文にする。`,
    base: { dmg: 5, rate: 1.2, speed: 260, size: 1, count: 1, range: 100, area: 0 },
    grow: { dmg: 1.9, rate: 0.08 },
    startWord: null,
    startWord2: null,
    maxLevel: 8,
    unlock: null,
    isForm: true,
    // 属性語・現象語由来の文 = 特殊武器。動詞が要る。
    special: head === 'special',
  };
  formDefs.set(id, def);
  return def;
}

/**
 * この語から新しい文 (武器) を作れるか。
 *   基本武器の語 … 置いてすぐ攻撃の型が決まる。
 *   属性語・現象語 … 特殊武器。攻撃できる動詞を述語に足すまで無効。
 * 弾・環・玉 のような物の語は武器語ではないので作れない。
 * (「形態語」という分類は無い。武器の頭になれるのは基本武器だけ)
 * @returns {{ok:boolean, kind:string|null, reason:string}}
 */
export function canCraftFrom(text) {
  const head = weaponHeadKind(text);
  if (head) return { ok: true, kind: head, reason: '' };
  return { ok: false, kind: null, reason: 'notweapon' };
}

/** 空の新しい武器枠。武器語が無いので名前も型も持たない。 */
const BLANK_DEF = {
  id: 'blank', name: '空の文', kind: 'slash', glyph: '', tail: null,
  desc: '語を並べて文を組み立てると攻撃できる。',
  base: { dmg: 9, rate: 1.9, range: 92, arc: 1.9, size: 1, crit: 0.05 },
  grow: { dmg: 3.2, rate: 0.1, range: 4, arc: 0.05 },
  startWord: null, startWord2: null, maxLevel: 8, unlock: null, isForm: true,
};

/** 武器の定義を引く。武器語由来のものはその場でつくる。 */
export function lookupDef(id) {
  if (id === 'blank') return BLANK_DEF;
  if (WEAPONS[id]) return WEAPONS[id];
  if (id && id.startsWith('form:')) return defForForm(id.slice(5));
  return null;
}

/** 攻撃の種類の日本語名。UI は必ずこれを使う (raw な kind を出さない)。 */
export const KIND_LABEL = {
  slash: '斬撃', shot: '射撃', bomb: '爆弾', chain: '連鎖',
  orbit: '軌道', whip: '薙ぎ', aura: '城壁', beam: '光線',
  flame: '火炎放射', spray: '水鉄砲', gust: '突風', bolt: '落雷',
  rain: '雨降らせ', shadow: '暗黒球', wave: '波動', meteor: '隕石',
  boomerang: '還り刃', pierce: '貫通', none: '',
  // dual は拳と熟語「双剣」の共通の型 (左右交互+3回目全面)。武器名ではなく
  // 攻撃の名前を出す — 「双剣」だと拳のチップが「拳 双剣」になってしまう。
  flail: '鉄球', dual: '双撃', helper: '分身',
  thrust: '突き', smash: '打撃', sweep: '薙ぎ払い', vortex: '吸引',
  nova: '氷結', blaze: '燃焼', venom: '毒霧', gale: '竜巻', tide: '押し波',
  void: '暗黒', quake: '地走り', shard: '鉄片', reap: '血刃',
  flurry: '連撃', snip: '挟み切り', grind: '挽き切り',
};

/** 武器レベルに応じた基礎値を計算する。末尾語 (tail) の効果は文の側で加わる。 */
export function baseStatsForLevel(def, level) {
  const out = {};
  for (const [k, v] of Object.entries(def.base)) out[k] = v;
  const steps = Math.max(0, level - 1);
  if (def.grow) {
    for (const [k, v] of Object.entries(def.grow)) {
      out[k] = (out[k] || 0) + v * steps;
    }
  }
  return out;
}

/** あるステージで解放される武器。 */
export function weaponsUnlockedAt(stageId) {
  return WEAPON_IDS.filter((id) => {
    const u = WEAPONS[id].unlock;
    return u && u.stage <= stageId;
  });
}

/** ステージ開始時点で選択できる武器。 */
export function startingWeaponsFor(stageId) {
  return WEAPON_IDS.filter((id) => {
    const u = WEAPONS[id].unlock;
    return !u || u.stage <= stageId;
  });
}
