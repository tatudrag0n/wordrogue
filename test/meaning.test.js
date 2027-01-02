// 言葉の意味が、そのまま武器の性質になるか。   node test/meaning.test.js
//
// 「意味」は語の登録 (words.core.js) にある属性 (el) と効果 (fx) を指す。
// ここで見るのは、文にその語を置いたとき
//
//   動詞   … その語の意味する攻撃の型 (斬る→斬撃 / 貫く→貫通 / 爆ぜる→爆発) になるか
//   属性語 … 文の属性が語の属性になり、その属性の状態 (炎上・凍結・感電・毒) が付くか
//   効果語 … 効果が 1 つ以上、武器の性能に足されるか
//   武器語 … 形と攻撃の型が語の意味どおりか (基本武器は素振りで撃てるかも見る)
//
// を、実際に文を組んで resolve() した結果で確かめる。語を足したのに
// 何も変わらないなら、その語の意味は武器に届いていない (バグ)。
//
// 乱数は最初に固定する。必ず先頭に置くこと。
import './seed.mjs';
import { Run } from '../js/game/run.js';
import { STARTER_WORDS } from '../js/core/save.js';
import { makeWord, WORDS, ELEMENTS, WEAPON_WORDS } from '../js/data/words.js';
import { WeaponInst } from '../js/game/weapon.js';
import { VERB_SHAPE, FORM_SHAPE, defForForm, ELEMENT_KIND, ELEMENT_SHAPE } from '../js/data/weapons.js';
import { connectorsAfter, formAfter } from '../js/data/words.connect.js';
import { makeRng } from '../js/core/util.js';
import { PHRASE_BONUS } from '../js/data/words.phrase.js';
import { makeEnemy } from '../js/game/entities.js';
import { fireWeapon } from '../js/game/combat.js';
import { fxText, fxLine, FX_LABEL, PS_LABEL } from '../js/ui/labels.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL:', m); } };
const sec = (t) => console.log(`\n== ${t} ==`);
const audio = new Proxy({}, { get: () => () => {} });
const run = new Run({
  stageId: 1, audio, save: { d: {} }, weaponIds: ['longsword'], lexiconSize: 12,
  rng: makeRng(31337),
});
const ps = run.player.stats;

/**
 * 文を組んで解決する。接続詞は直前の語に付く (push では入らない)。
 * @param {Array<[string, string?]>} spec
 */
function resolve(spec) {
  const w = new WeaponInst('longsword', 1);
  for (const [text, conn] of spec) {
    w.sentence.push(makeWord(text));
    if (conn) w.sentence.setConnAt(w.sentence.count - 1, conn);
  }
  return w.resolve(ps);
}

/** その語が述語 (動詞の形) になれる送り仮名を 1 つ返す。 */
function predicateOf(text) {
  for (const k of connectorsAfter([text])) {
    const f = formAfter([text], k);
    if (f && f.form.pred) return k;
  }
  return null;
}

const fxKeys = (r) => Object.keys(r.evalResult?.fx || {}).filter((k) => k !== 'power');
const bare = resolve([['刃']]);

// ─────────────────────────────────────────────────────────────────────────────
sec('動詞の意味が性質になる (形は武器語が決める)');
{
  // 本人コンセプト「文の意味がそのまま武器の性質になる」:
  // 武器語がある文では形は武器語、動詞は性質 (fx) として付く。
  // 貫く槌は矢にならず貫通性質の槌、燃える鞭は鞭のまま燃える。
  const verbs = Object.keys(WORDS).filter((t) => WORDS[t].cat === 'verb');
  const noPred = [];
  const inert = [];
  const SIGN = {
    blaze: (s) => s.burn > 0, nova: (s) => s.chill > 0 || s.freeze > 0,
    venom: (s) => s.poison > 0, smash: (s) => s.knock > 0 || s.explode > 0,
    sweep: (s) => s.arc > bare.stats.arc || s.area > 0,
    thrust: (s) => s.pierce > 0, pierce: (s) => s.pierce > 0,
    bomb: (s) => s.explode > 0, chain: (s) => s.chain > 0,
    orbit: (s) => s.orbit > 0 || s.bounce > 0,
    vortex: (s) => s.magnet > bare.stats.magnet || s.lifesteal > 0 || s.orbit > 0,
    gale: (s) => s.knock > 0, tide: (s) => s.knock > 0 || s.chill > 0,
    quake: (s) => s.knock > 0 || s.area > 0, reap: (s) => s.lifesteal > 0,
  };
  const noSign = [];
  for (const t of verbs) {
    const k = predicateOf(t);
    if (!k) { noPred.push(t); continue; }
    const r = resolve([[t, k], ['刃']]);
    ok(r.active, `「${t}${k}刃」が武器にならない (${r.reason})`);
    if (r.kind !== bare.kind) inert.push(`${t}${k}: 形が ${r.kind} に変わった`);
    const sign = SIGN[VERB_SHAPE[t]];
    if (sign && !sign(r.stats)) noSign.push(`${t}${k} (${VERB_SHAPE[t]})`);
    if (!fxKeys(r).length) inert.push(`${t}${k}: 効果なし`);
  }
  ok(!noPred.length, `述語の形が無い動詞: ${noPred.join(' ')}`);
  ok(!inert.length, `形を上書き/効果なしの動詞: ${inert.join(' / ')}`);
  ok(!noSign.length, `看板性質が付かない動詞: ${noSign.join(' / ')}`);
  console.log(`  動詞 ${verbs.length} 語 / 看板性質なし ${noSign.length}`
    + ` / 形上書き・効果なし ${inert.length} / 述語になれない ${noPred.length}`);
}

// ─────────────────────────────────────────────────────────────────────────────
sec('属性語の意味が文の属性と状態になる');
{
  const elements = Object.keys(WORDS).filter((t) => WORDS[t].cat === 'element' || WORDS[t].cat === 'phenom');
  const wrongEl = [];
  const noStatus = [];
  for (const t of elements) {
    const el = WORDS[t].el;
    // 現象語 (渦・乱) は属性を持たない。状態異常も無いので対象外。
    if (!el) continue;
    const r = resolve([[t, 'の'], ['刃']]);
    if (r.element !== el) wrongEl.push(`${t}: ${r.element} (意味は ${el})`);
    const status = ELEMENTS[el]?.status;
    if (status && status !== 'none' && !(r.stats[status] > 0)) {
      noStatus.push(`${t}: ${status} が付かない (${el})`);
    }
  }
  ok(!wrongEl.length, `属性が違う語: ${wrongEl.join(' / ')}`);
  ok(!noStatus.length, `状態異常が付かない語: ${noStatus.join(' / ')}`);
  console.log(`  属性語 ${elements.length} 語 (現象語を除く) / 属性違い ${wrongEl.length} / 状態なし ${noStatus.length}`);
}

// ─────────────────────────────────────────────────────────────────────────────
sec('効果語の意味が性能に乗る');
{
  const mods = Object.keys(WORDS).filter((t) => WORDS[t].cat === 'modifier');
  const inert = [];
  for (const t of mods) {
    // 連体「な」で受けられる語だけを見る。受けられない語は別の並びで確かめる。
    const w = new WeaponInst('longsword', 1);
    w.sentence.push(makeWord(t));
    if (!w.sentence.setConnAt(0, 'な').ok) continue;
    w.sentence.push(makeWord('刃'));
    const r = w.resolve(ps);
    if (!r.valid) continue;
    if (!fxKeys(r).length) inert.push(t);
  }
  ok(!inert.length, `武器に何も足さない効果語: ${inert.join(' ')}`);
  console.log(`  効果語 ${mods.length} 語 / 効果なし ${inert.length}`);
}

// ─────────────────────────────────────────────────────────────────────────────
sec('武器語の意味が形と攻撃の型になる');
{
  const bad = [];
  const badKind = [];
  for (const t of WEAPON_WORDS) {
    // 武器語はそれ単体が武器名になる。素振り (末尾語 1 つ) で撃てること。
    const def = defForForm(t);
    const w = new WeaponInst(def.id, 1);
    w.sentence.push(makeWord(def.tail));
    const r = w.resolve(ps);
    ok(r.active, `「${t}」が単体で武器にならない (${r.reason})`);
    const want = FORM_SHAPE[t];
    if (!want) { bad.push(t); continue; }
    if (r.shape !== want[0]) bad.push(`${t}: 形 ${r.shape} (意味は ${want[0]})`);
    if (r.kind !== want[1]) badKind.push(`${t}: 型 ${r.kind} (意味は ${want[1]})`);
  }
  ok(!bad.length, `形が違う武器語: ${bad.join(' / ')}`);
  ok(!badKind.length, `型が違う武器語: ${badKind.join(' / ')}`);
  console.log(`  武器語 ${WEAPON_WORDS.length} 語 / 形違い ${bad.length} / 型違い ${badKind.length}`);
}

// ─────────────────────────────────────────────────────────────────────────────
sec('意味が武器の数字に出る (足すと上がる)');
{
  // 効果の向き。数値が増えるほど「意味どおり強くなる」キーだけを見る。
  const UP = ['dmg', 'rate', 'crit', 'critDmg', 'pierce', 'count', 'speed', 'size',
    'area', 'knock', 'lifesteal', 'regen', 'burn', 'chill', 'shock', 'poison',
    'freeze', 'explode', 'chain', 'homing', 'bounce', 'split', 'spread', 'arc',
    'duration', 'armor', 'magnet'];
  const mods = Object.keys(WORDS).filter((t) => WORDS[t].cat === 'modifier');
  for (const t of mods) {
    const w = new WeaponInst('longsword', 1);
    w.sentence.push(makeWord(t));
    if (!w.sentence.setConnAt(0, 'な').ok) continue;
    w.sentence.push(makeWord('刃'));
    const r = w.resolve(ps);
    if (!r.valid) continue;
    const keys = fxKeys(r).filter((k) => UP.includes(k));
    const grew = keys.some((k) => (r.stats[k] || 0) > (bare.stats[k] || 0));
    ok(grew, `「${t}」の効果が数字に出ない (${keys.join(',') || 'キーなし'})`);
  }
  console.log(`  ${mods.length} 語を確認`);
}

// ─────────────────────────────────────────────────────────────────────────────
// 語彙監査 (Ver.1.73)。「言葉の意味が武器の効果になっていない」ズレの回帰防止。
//   観点 1: 矛盾 (意味と逆方向の効果)
//   観点 2: 看板効果の欠落 (その語なら当然あるべき効果が無い)
//   観点 3: 属性の付け間違い
//   観点 4: 意味の未表現 (意味の強い語が dmg だけで終わっている)
// chill は冷気そのものではなく「敵を遅くする」効果キーとして使う
// (静・減・衰など既存の語も減速の意味で使っている)。束縛・捕縛の語が
// 敵を遅くするのもこのキーで表す。slowImmune は「自分が遅くならない」
// プレイヤー側の効果で、語の意味として持つ語は無い (部品・パッシブの領分)。
// ─────────────────────────────────────────────────────────────────────────────
sec('監査: 矛盾ペアの禁止 (観点1)');
{
  const BURN_OK = new Set(['沸', '燃', '焼', '焦', '蒸', '擦', '煉', '干', '日']);
  const POISON_OK = new Set(['呪', '穢', '爛', '侵', '溶', '吐', '浸', '錆', '祟', '濁', '屍', '蛇', '憂', '罪', '苦', '邪', '枯', '犯']);
  const HEAVY = ['鉄', '鋼', '岩', '石', '土', '地', '陸', '原', '崖', '鉱'];
  const bad = [];
  for (const [t, w] of Object.entries(WORDS)) {
    if (w.cat === 'connect') continue;
    const fx = w.fx || {};
    if ((fx.slowImmune || 0) > 0) bad.push(`${t}: slowImmune (自分の減速無効は語の意味に無い)`);
    if ((fx.burn || 0) > 0 && w.el !== 'fire' && w.el !== 'blood' && !BURN_OK.has(t)) {
      bad.push(`${t}: burn が火・血の属性でも熱・摩擦の語でもない`);
    }
    if ((fx.poison || 0) > 0 && w.el !== 'poison' && w.el !== 'nature' && !POISON_OK.has(t)) {
      bad.push(`${t}: poison が毒・自然の属性でも腐食・呪いの語でもない`);
    }
  }
  for (const t of HEAVY) {
    const fx = WORDS[t]?.fx || {};
    if ((fx.speed || 0) > 0) bad.push(`${t}: 重い素材なのに speed が正`);
  }
  ok(!bad.length, `矛盾ペア: ${bad.join(' / ')}`);
  console.log(`  全 ${Object.keys(WORDS).length} 語を走査 / 矛盾 ${bad.length}`);
}

sec('監査: 看板効果の必須 (観点2)');
{
  const bad = [];
  // 束縛・捕縛の語は敵を遅くする (chill) を必ず持つ。
  for (const t of ['縛', '捕', '封', '拘', '網', '嚇']) {
    if (!((WORDS[t]?.fx?.chill || 0) > 0)) bad.push(`${t}: 束縛の語なのに chill が無い`);
  }
  const SIGN = {
    '吸': (fx) => (fx.lifesteal || 0) > 0 && (fx.magnet || 0) > 0,
    '癒': (fx) => (fx.regen || 0) > 0,
    '聖': (fx) => (fx.regen || 0) > 0,
    '毒': (fx) => (fx.poison || 0) > 0,
    '磁': (fx) => (fx.magnet || 0) > 0,
    '引': (fx) => (fx.magnet || 0) > 0,
    '導': (fx) => (fx.homing || 0) > 0,
    '追': (fx) => (fx.homing || 0) > 0,
    '貫': (fx) => (fx.pierce || 0) > 0,
    '穿': (fx) => (fx.pierce || 0) > 0,
  };
  for (const [t, need] of Object.entries(SIGN)) {
    if (!need(WORDS[t]?.fx || {})) bad.push(`${t}: 看板効果が無い`);
  }
  ok(!bad.length, `看板効果の欠落: ${bad.join(' / ')}`);
  console.log(`  束縛 6 語 + 看板 ${Object.keys(SIGN).length} 語を確認 / 欠落 ${bad.length}`);
}

sec('監査: 1.73 で直した語の効果 (観点1〜4)');
{
  // has: そのキーを持ち値が下限以上 / lacks: そのキーを持たない /
  // neg: そのキーが負 / el: 属性。
  const FIXED = {
    '創': { el: 'blood', has: { lifesteal: 0.025, crit: 0.04 }, lacks: ['burn'] },
    '霧': { el: 'water', has: { chill: 0.15 }, lacks: ['poison'] },
    '峰': { el: 'earth' }, '嶺': { el: 'earth' },
    '聖': { has: { regen: 0.5 } },
    '輝': { has: { crit: 0.03 }, lacks: ['burn'] },
    '赤': { has: { lifesteal: 0.015 }, lacks: ['burn'] },
    '鉄': { has: { armor: 1 }, neg: ['speed'] },
    '鉱': { has: { size: 0.1 }, lacks: ['speed'] },
    '苔': { has: { regen: 0.3 }, lacks: ['chill'] },
    '香': { has: { regen: 0.8 }, lacks: ['poison'] },
    '網': { has: { chill: 0.15 }, lacks: ['slowImmune'] },
    '端': { has: { pierce: 1 }, lacks: ['armor'] },
    '昂': { has: { rate: 0.25 } },
    '霓': { has: { chain: 1 }, lacks: ['pierce'] },
    '汰': { has: { area: 6 }, lacks: ['speed'] },
    '侵': { has: { poison: 2 }, lacks: ['burn'] },
    '焦': { has: { area: 4 }, lacks: ['poison'] },
    '溶': { has: { poison: 2 }, lacks: ['chill'] },
    '融': { has: { regen: 0.5, area: 6 }, lacks: ['chill'] },
    '吐': { has: { poison: 2, knock: 30 }, lacks: ['explode'] },
    '掴': { has: { magnet: 0.45, chill: 0.1 }, lacks: ['size', 'speed'] },
    '嚇': { has: { knock: 40 }, lacks: ['slowImmune'] },
    '縛': { has: { chill: 0.3 }, lacks: ['slowImmune', 'magnet'] },
    '浴': { has: { duration: 0.6 }, lacks: ['burn'] },
    '封': { has: { chill: 0.18 }, lacks: ['slowImmune'] },
    '捕': { has: { chill: 0.2 }, lacks: ['slowImmune'] },
    '拘': { has: { chill: 0.2 } },
    '傷': { has: { lifesteal: 0.02 } },
    '痛': { has: { crit: 0.07 } },
    '怒': { has: { rate: 0.3, knock: 20 } },
    '憤': { has: { rate: 0.25, knock: 30 } },
    '罪': { has: { poison: 1.5 } },
    '逆': { has: { bounce: 1 } },
    '独': { has: { atkMul: 0.04 } },
    '厨': { has: { regen: 1 } },
    '宗': { has: { regen: 0.4 } },
    '底': { has: { armor: 2 } },
    '元': { has: { regen: 0.4 } },
    '賊': { has: { magnet: 0.25 } },
    '倣': { has: { homing: 0.25 } },
    '獣': { has: { crit: 0.04 } },
    '失': { has: { chill: 0.12 } },
    '尽': { has: { rate: 0.2 } },
    '干': { has: { burn: 1.5 } },
    '残': { has: { duration: 0.6 } },
    '消': { has: { pierce: 1 } },
    '犯': { has: { poison: 1.5 } },
    '造': { has: { count: 1 } },
    '閉': { has: { shield: 10 } },
    '闢': { has: { area: 8 } },
    '縄': { has: { chill: 0.15 } },
    '綱': { has: { magnet: 0.3 }, lacks: ['knock'] },
    '凪': { has: { chill: 0.12, regen: 0.3 }, lacks: ['speed'] },
    '秋': { has: { chill: 0.06 }, lacks: ['poison'] },
  };
  const bad = [];
  for (const [t, exp] of Object.entries(FIXED)) {
    const w = WORDS[t];
    if (!w) { bad.push(`${t}: 語が無い`); continue; }
    const fx = w.fx || {};
    if (exp.el && w.el !== exp.el) bad.push(`${t}: 属性 ${w.el} (期待 ${exp.el})`);
    for (const [k, min] of Object.entries(exp.has || {})) {
      if (!((fx[k] || 0) >= min - 1e-9)) bad.push(`${t}: ${k} が ${fx[k] ?? 0} (期待 ${min} 以上)`);
    }
    for (const k of exp.lacks || []) if (fx[k] !== undefined && fx[k] !== 0) bad.push(`${t}: ${k} が残っている`);
    for (const k of exp.neg || []) if (!((fx[k] || 0) < 0)) bad.push(`${t}: ${k} が負でない`);
  }
  ok(!bad.length, `修正語の効果: ${bad.join(' / ')}`);
  console.log(`  ${Object.keys(FIXED).length} 語を確認 / 不一致 ${bad.length}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// 文レベル検証 (1.73 で追加)。語単体の fx ではなく、その語を含む成立文を
// evaluate → WeaponInst.resolve まで通し、最終ステータスに効果が届くかを見る。
// ─────────────────────────────────────────────────────────────────────────────
/** その語を含む代表文 (末尾は刃) を組んで resolve する。 */
function sentenceWith(t) {
  const wd = WORDS[t];
  const build = (conn) => {
    const w = new WeaponInst('longsword', 1);
    w.sentence.push(makeWord(t));
    if (conn) w.sentence.setConnAt(0, conn);
    w.sentence.push(makeWord('刃'));
    return w;
  };
  if (wd.cat === 'verb') {
    const p = predicateOf(t);
    const w = p && build(p);
    return w ? w.resolve(ps) : null;
  }
  if (wd.cat === 'modifier') {
    for (const k of connectorsAfter([t])) {
      const w = build(k);
      if (!w) continue;
      const r = w.resolve(ps);
      if (r.valid) return r;
    }
    return null;
  }
  const w = build('no');
  return w ? w.resolve(ps) : null;
}

sec('文レベル: 直した語の効果が最終ステータスに届く');
{
  // up: 素の刃より上がる / absent: 素の刃と同じ (= 付かない) / el: 文の主属性。
  const SENT = {
    '創': { up: ['crit', 'lifesteal'], absent: ['burn'], el: 'blood' },
    '霧': { up: ['chill', 'area'], absent: ['poison'], el: 'water' },
    '峰': { up: ['pierce'], el: 'earth' },
    '嶺': { up: ['range'], el: 'earth' },
    '聖': { up: ['regen', 'pierce'], el: 'light' },
    '輝': { up: ['crit'], absent: ['burn'], el: 'light' },
    '赤': { up: ['lifesteal'], absent: ['burn'], el: 'blood' },
    '鉄': { up: ['armor', 'size'], el: 'steel' },
    '鉱': { up: ['size', 'pierce'], el: 'steel' },
    '苔': { up: ['regen', 'poison'], el: 'nature' },
    '香': { up: ['regen', 'area'], absent: ['poison'] },
    '網': { up: ['chill', 'area'], absent: ['slowImmune'] },
    '端': { up: ['pierce'], absent: ['armor'] },
    '昂': { up: ['rate'] },
    '霓': { up: ['chain'], el: 'light' },
    '汰': { up: ['area', 'chill'], el: 'water' },
    '侵': { up: ['poison'], absent: ['burn'] },
    '焦': { up: ['area', 'burn'], absent: ['poison'] },
    '溶': { up: ['poison'], absent: ['chill'] },
    '融': { up: ['area', 'regen'], absent: ['chill'] },
    '吐': { up: ['poison', 'knock', 'area'], absent: ['explode'] },
    '掴': { up: ['magnet', 'chill'] },
    '嚇': { up: ['knock', 'chill'], absent: ['slowImmune'] },
    '縛': { up: ['chill'], absent: ['slowImmune'] },
    '浴': { up: ['area', 'duration'], absent: ['burn'] },
    '封': { up: ['chill'], absent: ['slowImmune'] },
    '捕': { up: ['chill'], absent: ['slowImmune'] },
    '拘': { up: ['chill'] },
    '傷': { up: ['lifesteal'] },
    '痛': { up: ['crit'] },
    '怒': { up: ['rate', 'knock'] },
    '憤': { up: ['rate', 'knock'] },
    '罪': { up: ['poison'] },
    '逆': { up: ['bounce'] },
    '独': { up: ['dmg'] },
    '厨': { up: ['regen'] },
    '宗': { up: ['regen'] },
    '底': { up: ['armor'] },
    '元': { up: ['regen'] },
    '賊': { up: ['magnet'] },
    '倣': { up: ['homing'] },
    '獣': { up: ['crit'] },
    '失': { up: ['chill'] },
    '尽': { up: ['rate'] },
    '干': { up: ['burn'] },
    '残': { up: ['duration'] },
    '消': { up: ['pierce'] },
    '犯': { up: ['poison'] },
    '造': { up: ['count'] },
    '閉': { up: ['shield'] },
    '闢': { up: ['area'] },
    '縄': { up: ['chill', 'area'] },
    '綱': { up: ['magnet'], absent: ['knock'] },
    '凪': { up: ['chill', 'regen', 'armor'] },
    '秋': { up: ['chill', 'regen'], absent: ['poison'] },
  };
  let cases = 0;
  const bad = [];
  for (const [t, exp] of Object.entries(SENT)) {
    const r = sentenceWith(t);
    if (!r || !r.valid) { bad.push(`${t}: 文が成立しない`); continue; }
    cases++;
    for (const k of exp.up || []) {
      if (!((r.stats[k] || 0) > (bare.stats[k] || 0))) bad.push(`${t}: ${k} が最終ステータスに届かない (${r.stats[k] ?? 0} <= ${bare.stats[k] ?? 0})`);
    }
    for (const k of exp.absent || []) {
      if ((r.stats[k] || 0) !== (bare.stats[k] || 0)) bad.push(`${t}: 消したはずの ${k} が文に残る`);
    }
    if (exp.el && r.element !== exp.el) bad.push(`${t}: 文の主属性 ${r.element} (期待 ${exp.el})`);
  }
  ok(!bad.length, `文レベルの効果: ${bad.join(' / ')}`);
  console.log(`  ${cases} 文を確認 / 不一致 ${bad.length}`);
}

sec('文レベル: 属性変更が主属性・副属性に出る');
{
  const bad = [];
  const r1 = resolve([['炎', 'no'], ['霧', 'no'], ['刃']]);
  if (!(r1.element === 'fire' && r1.subElement === 'water')) bad.push(`炎+霧: ${r1.element}/${r1.subElement} (期待 fire/water)`);
  const r2 = resolve([['霧', 'no'], ['炎', 'no'], ['刃']]);
  if (!(r2.element === 'water' && r2.subElement === 'fire')) bad.push(`霧+炎: ${r2.element}/${r2.subElement} (期待 water/fire)`);
  const r3 = resolve([['創', 'no'], ['刃']]);
  if (r3.element !== 'blood') bad.push(`創: ${r3.element} (期待 blood)`);
  const r4 = resolve([['峰', 'no'], ['刃']]);
  if (r4.element !== 'earth') bad.push(`峰: ${r4.element} (期待 earth)`);
  ok(!bad.length, `属性の文レベル確認: ${bad.join(' / ')}`);
  console.log(`  4 文を確認 / 不一致 ${bad.length}`);
}

sec('文レベル: 状態異常が sim で敵に付く');
{
  // 状態異常は文の属性で決まる (combat.js)。動詞の状態は対応する属性語と
  // 組にした文で撃ち、敵に実際に付くところまで見る。
  const hit = (spec) => {
    const r2 = new Run({ stageId: 1, audio, save: { d: {} }, weaponIds: ['longsword'], lexiconSize: 12, rng: makeRng(777) });
    const wi = r2.weapons[0];
    for (const [text, conn] of spec) {
      wi.sentence.push(makeWord(text));
      if (conn) wi.sentence.setConnAt(wi.sentence.count - 1, conn);
    }
    const res = wi.resolve(r2.player.stats);
    const e = makeEnemy('bat', r2.player.x + 55, r2.player.y);
    e.hp = 1e9; e.maxHp = 1e9;
    r2.enemies.push(e);
    fireWeapon(r2, wi, res);
    for (let i = 0; i < 30; i++) r2.bulletTick(1 / 60);
    return { res, e };
  };
  const bad = [];
  const mist = hit([['霧', 'no'], ['刃']]);
  if (!(mist.e.chill > 0)) bad.push('霧の刃で chill が付かない');
  const waterOnly = hit([['水', 'no'], ['刃']]);
  const bind = hit([['水', 'no'], ['縛', predicateOf('縛')], ['刃']]);
  if (!(bind.e.chill > (waterOnly.e.chill || 0) + 0.2)) bad.push(`縛の chill が敵に届かない (縛 ${bind.e.chill} / 水のみ ${waterOnly.e.chill})`);
  const melt = hit([['毒', 'no'], ['溶', predicateOf('溶')], ['刃']]);
  if (!(melt.e.poisonT > 0 && melt.e.poison >= 4)) bad.push(`溶の毒が敵に付かない (poison ${melt.e.poison})`);
  const dry = hit([['炎', 'no'], ['干', predicateOf('干')], ['刃']]);
  if (!(dry.e.burnT > 0 && dry.e.burn >= 2.5)) bad.push(`干の炎上が敵に付かない (burn ${dry.e.burn})`);
  ok(!bad.length, `状態異常の実適用: ${bad.join(' / ')}`);
  console.log(`  5 文 (基準含む) を実戦確認 / 不一致 ${bad.length}`);
}

sec('文レベル: 熟語経由でも効果が変わる');
{
  const bad = [];
  // 辞書熟語の fx は構成語から自動生成される (words.compounds.js)。
  // 元語を直したので、熟語側にも新しい効果が伝わっているはず。
  const checks = [
    ['冬霧', (fx) => (fx.chill || 0) > 0 && !fx.poison, '霧の毒が残る/減速が無い'],
    ['呪縛', (fx) => (fx.chill || 0) > 0 && !fx.slowImmune, '縛の slowImmune が残る/減速が無い'],
    ['地縛霊', (fx) => !fx.slowImmune, 'slowImmune が残る'],
    ['剣聖', (fx) => (fx.regen || 0) > 0, '聖の回復が伝わっていない'],
    ['真赤', (fx) => !fx.burn, '赤の炎上が残る'],
    ['濃霧', (fx) => (fx.chill || 0) > 0 && !fx.poison, '霧の毒が残る/減速が無い'],
  ];
  for (const [p, need, why] of checks) {
    const e = PHRASE_BONUS[p];
    if (!e) { bad.push(`${p}: 熟語が無い`); continue; }
    if (!need(e.fx || {})) bad.push(`${p}: ${why}`);
  }
  // 文でも: 冬霧は並べただけの霧冬より減速が強く、剣聖は聖単独より回復が強い。
  const fwd = resolve([['冬'], ['霧'], ['刃']]);
  const rev = resolve([['霧'], ['冬'], ['刃']]);
  if (!((fwd.stats.chill || 0) > (rev.stats.chill || 0))) bad.push('冬霧の熟語ボーナスが文に出ない');
  const ks = resolve([['剣'], ['聖', 'no'], ['刃']]);
  const sOnly = resolve([['聖', 'no'], ['刃']]);
  if (!((ks.stats.regen || 0) > (sOnly.stats.regen || 0))) bad.push('剣聖の熟語ボーナスが文に出ない');
  const zb = resolve([['呪'], ['縛'], ['刃']]);
  if (!((zb.stats.chill || 0) > 0 && (zb.stats.slowImmune || 0) === (bare.stats.slowImmune || 0))) bad.push('呪縛の文で減速が付かない/slowImmune が混ざる');
  ok(!bad.length, `熟語経由の効果: ${bad.join(' / ')}`);
  console.log(`  熟語 ${checks.length} 件 + 文 3 件を確認 / 不一致 ${bad.length}`);
}

sec('文レベル: 1.75 で足した属性語が文と特殊武器に届く');
{
  // 語: [属性, 文で素の刃より上がる看板ステータス]
  const NEW = {
    '雹': ['ice', 'chill'], '霰': ['ice', 'chill'], '冽': ['ice', 'chill'], '霙': ['ice', 'chill'],
    '銭': ['gold', 'magnet'], '錦': ['gold', 'magnet'], '璧': ['gold', 'magnet'],
    '脈': ['blood', 'lifesteal'], '滴': ['blood', 'lifesteal'], '臓': ['blood', 'lifesteal'],
    '疫': ['poison', 'poison'], '腐': ['poison', 'poison'], '痺': ['poison', 'poison'],
    '銅': ['steel', 'pierce'], '錫': ['steel', 'armor'], '鉛': ['steel', 'knock'],
    '霆': ['thunder', 'shock'],
    // 風の speed は斬撃型の最終ステータスでは固定 (既存の風・颯・雲も同じ)。
    // 看板は fx 側の speed で見て、最終ステータスでは各語の副効果で確かめる。
    '凛': ['wind', 'chill'], '爽': ['wind', 'crit'], '薫': ['wind', 'area'],
  };
  const bad = [];
  let cases = 0;
  for (const [t, [el, key]] of Object.entries(NEW)) {
    const w = WORDS[t];
    if (!w) { bad.push(`${t}: 語が無い`); continue; }
    if (w.cat !== 'element' || w.el !== el) bad.push(`${t}: 分類 ${w.cat}/${w.el} (期待 element/${el})`);
    // 「Xの刃」: 文の主属性がその語の属性になり、看板効果が最終ステータスに乗る。
    const r = sentenceWith(t);
    if (!r || !r.valid) { bad.push(`${t}: 文が成立しない`); continue; }
    cases++;
    if (r.element !== el) bad.push(`${t}: 文の主属性 ${r.element} (期待 ${el})`);
    if (!((r.stats[key] || 0) > (bare.stats[key] || 0))) bad.push(`${t}: ${key} が最終ステータスに届かない`);
    if (el === 'wind' && !((r.evalResult?.fx?.speed || 0) > 0)) bad.push(`${t}: 風の看板 speed が fx に無い`);
    // 特殊武器: 定義が引け、形と型が属性の既定 (ELEMENT_SHAPE) に解決できる。
    // 動詞を述べて解決したときの型は ELEMENT_KIND になる (下の発動確認で見る)。
    const def = defForForm(t);
    if (!def.special) bad.push(`${t}: 特殊武器にならない`);
    if (def.shape !== ELEMENT_SHAPE[el][0] || def.kind !== ELEMENT_SHAPE[el][1]) {
      bad.push(`${t}: 特殊武器の形/型 ${def.shape}/${def.kind} (期待 ${ELEMENT_SHAPE[el][0]}/${ELEMENT_SHAPE[el][1]})`);
    }
    // 動詞を述べた文では特殊武器として発動する (燃やすX)。
    const sp = resolve([['燃', 'やす'], [t]]);
    if (!(sp.special === true && sp.tail === t && sp.kind === ELEMENT_KIND[el])) {
      bad.push(`${t}: 「燃やす${t}」で特殊武器が発動しない (special=${sp.special} tail=${sp.tail} kind=${sp.kind})`);
    }
  }
  // 動詞の形を持つ新語は、その形でも文にできる (腐る刃・痺れる刃)。
  for (const t of ['腐', '痺']) {
    const p = predicateOf(t);
    const r = p && resolve([[t, p], ['刃']]);
    if (!r || !r.valid || !(r.stats.poison > (bare.stats.poison || 0))) bad.push(`${t}: 「${t}${p}刃」で毒が届かない`);
    else cases++;
  }
  // 属性別の語数 (1.75 の追加後)。
  const counts = {};
  for (const w of Object.values(WORDS)) if (w.cat === 'element') counts[w.el] = (counts[w.el] || 0) + 1;
  const want = { ice: 8, gold: 7, blood: 9, poison: 9, steel: 9, thunder: 10, wind: 12 };
  for (const [el, n] of Object.entries(want)) {
    if (counts[el] !== n) bad.push(`${el}: ${counts[el]} 語 (期待 ${n})`);
  }
  ok(!bad.length, `1.75 の属性語: ${bad.join(' / ')}`);
  console.log(`  新語 ${Object.keys(NEW).length} 語 / 文 ${cases} 件を確認 / 不一致 ${bad.length}`);
}

sec('文レベル: 1.75 の新語でも融合が発動する');
{
  const bad = [];
  // 氷の新語 + 風 → 吹雪。融合は属性ペアで決まるので、新語でも自動で効くはず。
  const bliz = resolve([['雹', 'no'], ['風', 'no'], ['刃']]);
  if (!(bliz.element === 'ice' && bliz.subElement === 'wind')) bad.push(`雹+風: 属性 ${bliz.element}/${bliz.subElement}`);
  if (bliz.fusion?.id !== 'blizzard' || bliz.stats.fusion !== 'blizzard') bad.push(`雹+風: 融合 ${bliz.fusion?.id} (期待 blizzard)`);
  // 雷の新語 + 水 → 感電。
  const cond = resolve([['霆', 'no'], ['水', 'no'], ['刃']]);
  if (!(cond.element === 'thunder' && cond.subElement === 'water')) bad.push(`霆+水: 属性 ${cond.element}/${cond.subElement}`);
  if (cond.fusion?.id !== 'conduct' || cond.stats.fusion !== 'conduct') bad.push(`霆+水: 融合 ${cond.fusion?.id} (期待 conduct)`);
  ok(!bad.length, `新語の融合: ${bad.join(' / ')}`);
  console.log(`  2 文 (吹雪・感電) を確認 / 不一致 ${bad.length}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// 意味監査 (2026-12-31)。speed/range の向き、死んでいた効果キー、
// 接続詞の意味差、程度・否定の方向を回帰防止する。
// ─────────────────────────────────────────────────────────────────────────────
sec('監査: 弾速と間合いの向き');
{
  const gun = (spec) => {
    const w = new WeaponInst('gun', 1);
    for (const [t, c] of spec) { w.sentence.push(makeWord(t)); if (c) w.sentence.setConnAt(w.sentence.count - 1, c); }
    return w.resolve(ps);
  };
  const bareGun = gun([['銃']]);
  const bad = [];
  if (!(gun([['風', 'の'], ['銃']]).stats.speed > bareGun.stats.speed)) bad.push('風の銃が速くない');
  if (!(gun([['速', 'い'], ['銃']]).stats.speed > bareGun.stats.speed)) bad.push('速い銃が速くない');
  if (!(gun([['冷', 'たい'], ['銃']]).stats.speed < bareGun.stats.speed)) bad.push('冷たい銃が遅くない');
  if (!(gun([['長', 'い'], ['銃']]).stats.range > bareGun.stats.range)) bad.push('長い銃の間合いが長くない');
  if (!(gun([['短', 'い'], ['銃']]).stats.range < bareGun.stats.range)) bad.push('短い銃の間合いが短くない');
  if (!(gun([['遠', 'い'], ['銃']]).stats.range > bareGun.stats.range)) bad.push('遠い銃の間合いが遠くない');
  if (!(gun([['近', 'い'], ['銃']]).stats.range < bareGun.stats.range)) bad.push('近い銃の間合いが近くない');
  ok(!bad.length, `弾速・間合いの向き: ${bad.join(' / ')}`);
  console.log(`  素の銃 speed ${bareGun.stats.speed.toFixed(0)} range ${bareGun.stats.range} / 不一致 ${bad.length}`);
}

sec('監査: 回・跳・鎖・無・冷の看板効果');
{
  const bad = [];
  const mawaru = resolve([['回', 'る'], ['刃']]);
  if (!(mawaru.stats.orbit > 0)) bad.push('回る刃に周回が無い');
  const haneru = resolve([['跳', 'ねる'], ['刃']]);
  if (!(haneru.stats.bounce > 0)) bad.push('跳ねる刃に跳弾が無い');
  const kusari = resolve([['鎖', 'の'], ['刃']]);
  if (!(kusari.stats.magnet > bare.stats.magnet && kusari.stats.chill > 0)) bad.push('鎖の刃に引き寄せ・束縛が無い');
  const naki = resolve([['無', 'き'], ['刃']]);
  if (!(naki.stats.pierce > 0)) bad.push('無き刃に貫通が無い');
  const tsumetai = resolve([['冷', 'たい'], ['刃']]);
  if (!(tsumetai.stats.chill > 0 && tsumetai.stats.freeze > 0)) bad.push('冷たい刃に減速・凍結が無い');
  ok(!bad.length, `看板効果: ${bad.join(' / ')}`);
  console.log(`  5 文を確認 / 不一致 ${bad.length}`);
}

sec('監査: 武器文の防御系効果が体に効く');
{
  const bad = [];
  const mk = (spec) => {
    const r2 = new Run({ stageId: 1, audio, save: { d: {} }, weaponIds: ['gun'], lexiconSize: 12, rng: makeRng(9) });
    const wi = r2.weapons[0];
    wi.sentence.clear(); wi._sig = null;
    for (const [t, c] of spec) { wi.sentence.push(makeWord(t)); if (c) wi.sentence.setConnAt(wi.sentence.count - 1, c); }
    return r2;
  };
  const shieldRun = mk([['盾', 'の'], ['銃']]);
  if (!(shieldRun.weaponBonus().shield > 0)) bad.push('盾の銃の盾が集計されない');
  const hp0 = shieldRun.player.hp;
  shieldRun.player.invuln = 0; shieldRun.hurtPlayer(20);
  if (!(shieldRun.player.hp >= hp0 - 1)) bad.push(`盾が被弾を吸収しない (${hp0} -> ${shieldRun.player.hp})`);
  const ironRun = mk([['鉄', 'の'], ['銃']]);
  if (!(ironRun.weaponBonus().armor > 0)) bad.push('鉄の銃の装甲が集計されない');
  const mirrorRun = mk([['鏡', 'の'], ['銃']]);
  if (!(mirrorRun.weaponBonus().reflect > 0)) bad.push('鏡の銃の反射が集計されない');
  const goldRun = mk([['金', 'の'], ['銃']]);
  if (!(goldRun.weaponBonus().magnet > 0)) bad.push('金の銃の吸引が集計されない');
  const healRun = mk([['癒', 'す'], ['銃']]);
  if (!(healRun.weaponBonus().regen > 0)) bad.push('癒す銃の回復が集計されない');
  ok(!bad.length, `武器文の防御系効果: ${bad.join(' / ')}`);
  console.log(`  5 文を確認 / 不一致 ${bad.length}`);
}

sec('監査: 目的語が効果の対象を決める');
{
  const bad = [];
  // 「敵を癒す拳」は敵を回復させる拳。プレイヤーの回復にはならない。
  const fist = resolve([['敵', 'を'], ['癒', 'す'], ['拳']]);
  if (!fist.heal) bad.push('敵を癒す拳が敵回復にならない');
  if ((fist.evalResult.fx.regen || 0) !== 0) bad.push('敵を癒す拳でプレイヤーが回復する');
  if (!(fist.stats.enemyHeal > 0)) bad.push('敵を癒す拳に敵回復の性質が無い');
  const e1 = makeEnemy('slime', 0, 0, 1);
  e1.hp = e1.maxHp * 0.5;
  const hp1 = e1.hp;
  run.damage(e1, { ...fist.stats, heal: true }, {});
  if (!(e1.hp > hp1)) bad.push(`敵を癒す拳が敵を回復させない (${hp1} -> ${e1.hp})`);
  if (e1.hp > e1.maxHp) bad.push('敵回復が最大HPを超える');
  // 目的語が無ければ従来どおりプレイヤーの回復。
  const hammer = resolve([['静', 'かに'], ['癒', 'す'], ['風', 'の'], ['槌']]);
  if (hammer.heal || !(hammer.evalResult.fx.regen > 0)) bad.push('静かに癒す風の槌の回復が消えた');
  // 別の攻撃動詞もある文は、回復と斬撃の両方が起きる。
  const mixed = resolve([['敵', 'を'], ['癒', 'して'], ['斬', 'る'], ['剣']]);
  if (mixed.heal || !(mixed.stats.enemyHeal > 0)) bad.push('敵を癒して斬る剣が両方にならない');
  const e2 = makeEnemy('slime', 0, 0, 1);
  e2.hp = e2.maxHp * 0.5;
  const hp2 = e2.hp;
  run.damage(e2, { ...mixed.stats, dmg: 10 }, {});
  if (!(e2.hp < hp2)) bad.push('敵を癒して斬る剣で斬撃が起きない');
  // 守るも同じ。敵を守る拳の盾はプレイヤーに付かない。
  const guard = resolve([['敵', 'を'], ['守', 'る'], ['拳']]);
  if (!guard.heal || (guard.evalResult.fx.shield || 0) !== 0) bad.push('敵を守る拳の盾がプレイヤーに付く');
  ok(!bad.length, `目的語と効果の対象: ${bad.join(' / ')}`);
  console.log(`  4 文を確認 / 不一致 ${bad.length}`);
}

sec('監査: 接続詞の意味差');
{
  const gun = (spec) => {
    const w = new WeaponInst('gun', 1);
    for (const [t, c] of spec) { w.sentence.push(makeWord(t)); if (c) w.sentence.setConnAt(w.sentence.count - 1, c); }
    return w.resolve(ps);
  };
  const bad = [];
  const to = gun([['炎', 'と'], ['氷', 'の'], ['銃']]);
  const no = gun([['炎', 'の'], ['氷', 'の'], ['銃']]);
  if (!(to.stats.count > no.stats.count)) bad.push('「と」(並列) で数が増えない');
  const ya = gun([['炎', 'や'], ['氷', 'の'], ['銃']]);
  if (!(ya.stats.count > to.stats.count)) bad.push('「や」(列挙) が「と」より多くない');
  const kara = gun([['炎', 'から'], ['斬', 'る'], ['銃']]);
  const made = gun([['炎', 'まで'], ['斬', 'る'], ['銃']]);
  if (!(made.stats.range >= kara.stats.range && made.stats.pierce > kara.stats.pierce)) bad.push('「まで」(到達) が「から」(起点) と差が無い');
  const yori = gun([['炎', 'より'], ['斬', 'る'], ['銃']]);
  if (!(yori.stats.pierce > kara.stats.pierce)) bad.push('「より」(比較) の貫通が無い');
  const he = gun([['炎', 'へ'], ['斬', 'る'], ['銃']]);
  if (!(he.stats.speed > kara.stats.speed)) bad.push('「へ」(方向) の速さが無い');
  const wo = gun([['敵', 'を'], ['斬', 'る'], ['銃']]);
  const ni = gun([['敵', 'に'], ['斬', 'る'], ['銃']]);
  if (!(wo.stats.knock > ni.stats.knock && ni.stats.homing > wo.stats.homing)) bad.push('「を」と「に」の差が無い');
  const ga = gun([['炎', 'が'], ['燃', 'える'], ['銃']]);
  if (!ga.valid) bad.push('「炎が燃える銃」が成立しない');
  ok(!bad.length, `接続詞の意味差: ${bad.join(' / ')}`);
  console.log(`  7 件を確認 / 不一致 ${bad.length}`);
}

sec('属性語＋の＋武器語と、武器語なし文の理由');
{
  const blank = (spec) => {
    const w = new WeaponInst('blank', 1);
    for (const [t, c] of spec) { w.sentence.push(makeWord(t)); if (c) w.sentence.setConnAt(w.sentence.count - 1, c); }
    return w.resolve(ps);
  };
  const bad = [];
  // 属性語＋の＋武器語は成立する (鉄の弓・炎の鋸)。
  if (!blank([['鉄', 'の'], ['弓']]).active) bad.push('「鉄の弓」が成立しない');
  if (!blank([['炎', 'の'], ['鋸']]).active) bad.push('「炎の鋸」が成立しない');
  // 空の枠に基本武器の語だけでも成立する。
  if (!blank([['弓']]).active) bad.push('空枠の「弓」単独が成立しない');
  // 武器語なし文の理由は、足りないものが読み取れる文面にする。
  const zanTetsu = blank([['斬'], ['鉄']]);
  if (zanTetsu.active) bad.push('「斬鉄」が武器になっている');
  if (!zanTetsu.reasonText.includes('武器語がない') || !zanTetsu.reasonText.includes('語幹')) {
    bad.push(`「斬鉄」の理由が具体でない: ${zanTetsu.reasonText}`);
  }
  const seiKori = blank([['聖'], ['氷']]);
  if (!seiKori.reasonText.includes('武器語も動詞もない')) {
    bad.push(`「聖氷」の理由が具体でない: ${seiKori.reasonText}`);
  }
  const zanOnly = blank([['斬']]);
  if (!zanOnly.reasonText.includes('後ろに名詞語')) {
    bad.push(`「斬」単独の理由が具体でない: ${zanOnly.reasonText}`);
  }
  ok(!bad.length, `属性＋の＋武器語と理由文: ${bad.join(' / ')}`);
  console.log(`  6 件を確認 / 不一致 ${bad.length}`);
}

sec('文末の動詞語幹と特殊武器単独の理由');
{
  const blank = (spec) => {
    const w = new WeaponInst('blank', 1);
    for (const [t, c] of spec) { w.sentence.push(makeWord(t)); if (c) w.sentence.setConnAt(w.sentence.count - 1, c); }
    return w.resolve(ps);
  };
  const bad = [];
  for (const spec of [[['静'], ['燃']], [['聖'], ['燃']]]) {
    const r = blank(spec);
    if (r.active) bad.push(`${r.text} が武器になっている`);
    if (!r.reasonText.includes('後ろに名詞語が要る')) bad.push(`${r.text} の理由に名詞語が無い: ${r.reasonText}`);
  }
  for (const t of ['炎', '水']) {
    const r = blank([[t]]);
    if (r.active || !r.pending || r.reason !== 'nov') bad.push(`「${t}」単独が動詞待ちでない`);
    if (!r.reasonText.includes('特殊武器の頭')) bad.push(`「${t}」単独の理由が表示と合わない: ${r.reasonText}`);
  }
  if (!blank([['燃', 'える'], ['炎']]).active) bad.push('「燃える炎」が成立しない');
  ok(!bad.length, `文末語幹・特殊武器単独: ${bad.join(' / ')}`);
  console.log(`  5 件を確認 / 不一致 ${bad.length}`);
}

sec('漢字を積んだ文より自然な文が明確に強い');
{
  const blank = (spec) => {
    const w = new WeaponInst('blank', 1);
    for (const [t, c] of spec) { w.sentence.push(makeWord(t)); if (c) w.sentence.setConnAt(w.sentence.count - 1, c); }
    return w.resolve(ps);
  };
  const pairs = [
    [[['癒'], ['静'], ['速'], ['風'], ['槌']], [['静', 'かに'], ['癒', 'す'], ['風', 'の'], ['槌']]],
    [[['雷'], ['静'], ['硬'], ['癒'], ['杖']], [['静', 'かに'], ['雷', 'の'], ['硬', 'い'], ['杖']]],
    [[['斬'], ['速'], ['鎖']], [['速', 'く'], ['斬', 'る'], ['鎖']]],
    [[['聖'], ['光'], ['弓']], [['聖', 'なる'], ['光', 'の'], ['弓']]],
  ];
  const bad = [];
  for (const [stacked, natural] of pairs) {
    const a = blank(stacked); const b = blank(natural);
    // 積んだ文も成立はする (不成文にしない)。
    if (!a.active) bad.push(`${a.text} が成立しない`);
    if (!b.active) bad.push(`${b.text} が成立しない`);
    if (!(b.stats.dmg > a.stats.dmg * 1.25)) {
      bad.push(`${b.text} (${b.stats.dmg.toFixed(1)}) が ${a.text} (${a.stats.dmg.toFixed(1)}) より明確に強くない`);
    }
    if (b.grade === 'plain') bad.push(`${b.text} の格が上がっていない`);
  }
  ok(!bad.length, `自然な文の優位: ${bad.join(' / ')}`);
  console.log(`  ${pairs.length} 組を確認 / 不一致 ${bad.length}`);
}

sec('監査: 速さの語で攻撃間隔が短くなる');
{
  // 「速槌」は速なのに間隔が長くなる、という報告 (プレイ確認09:50) の
  // 回帰防止。速さの意味の語は全部、素の槌より間隔が短くなければならず、
  // 遅さの語は長くなければならない。疾は rate が無く間隔が変わらなかった。
  const hammer = (spec) => {
    const w = new WeaponInst('hammer', 1);
    for (const [t, c] of spec) { w.sentence.push(makeWord(t)); if (c) w.sentence.setConnAt(w.sentence.count - 1, c); }
    return w.resolve(ps);
  };
  const bareHammer = hammer([['槌']]);
  const bareInterval = 1 / bareHammer.stats.rate;
  const bad = [];
  for (const t of ['速', '早', '捷', '迅', '疾', '軽', '小', '短']) {
    const r = hammer([[t], ['槌']]);
    if (!r.active) { bad.push(`${t}槌が成立しない`); continue; }
    if (!(1 / r.stats.rate < bareInterval)) {
      bad.push(`${t}槌の間隔 ${(1 / r.stats.rate).toFixed(2)}秒が素の槌 ${bareInterval.toFixed(2)}秒より短くない`);
    }
  }
  for (const t of ['遅', '鈍']) {
    const r = hammer([[t], ['槌']]);
    if (!r.active) { bad.push(`${t}槌が成立しない`); continue; }
    if (!(1 / r.stats.rate > bareInterval)) bad.push(`${t}槌の間隔が素の槌より長くない`);
  }
  ok(!bad.length, `攻撃間隔の向き: ${bad.join(' / ')}`);
  const fast = hammer([['速'], ['槌']]);
  console.log(`  素の槌 ${bareInterval.toFixed(2)}秒 → 速槌 ${(1 / fast.stats.rate).toFixed(2)}秒 / 不一致 ${bad.length}`);
}

sec('監査: 効果の表示が 0 にならない');
{
  // 魂の吸血 +0.003 が「吸血 +0」と出て、タグだけ付いて効果が無いように
  // 見えていた (プレイ確認14:20)。全語の効果表示で、0 でない値が
  // 0 と表示されないことを見る。
  const bad = [];
  for (const [t, info] of Object.entries(WORDS)) {
    const txt = fxText(info.fx, FX_LABEL) + ' ' + fxText(info.player, PS_LABEL)
      + ' ' + fxLine(info.fx, FX_LABEL, 99);
    if (/[+-]0(%|\s|$)/.test(txt)) bad.push(`${t}: ${txt}`);
  }
  ok(!bad.length, `表示が0になる語: ${bad.slice(0, 5).join(' / ')}`);
  ok(fxText(WORDS['魂'].fx, FX_LABEL).includes('吸血 +0.3%'),
    `魂の詳細が吸血 +0.3% でない: ${fxText(WORDS['魂'].fx, FX_LABEL)}`);
  console.log(`  全語の効果表示を確認 / 0表示 ${bad.length} / 魂「${fxText(WORDS['魂'].fx, FX_LABEL)}」`);
}

sec('長くて意味の通る文が強い');
{
  // 本人指摘 (2027-01-01)「長くて意味の通ってる文を作ると強くなる
  // 仕様なはず」。長さの加点がほぼ無く、文の力も威力へ薄まっていた。
  // 短い文 < 積んだだけの長い文 < 意味の通る長い文、の順と、
  // 同じ語数なら積んだ文より文らしい文が明確に強いことを見る。
  const mk = (id, spec) => {
    const w = new WeaponInst(id, 1);
    for (const [t, c] of spec) {
      w.sentence.push(makeWord(t));
      if (c) w.sentence.setConnAt(w.sentence.count - 1, c);
    }
    return w.resolve(ps);
  };
  const short = mk('hammer', [['槌']]);
  const stacked = mk('hammer', [['癒'], ['静'], ['速'], ['風'], ['槌']]);
  const natural = mk('hammer', [['静', 'かに'], ['癒', 'す'], ['風', 'の'], ['槌']]);
  const longer = mk('longsword',
    [['敵', 'を'], ['深', 'く'], ['斬', 'る'], ['聖', 'なる'], ['雷', 'の'], ['剣']]);
  const stackedSword = mk('longsword',
    [['敵'], ['深'], ['斬'], ['聖'], ['雷'], ['剣']]);
  ok(natural.stats.dmg > stacked.stats.dmg * 1.5,
    `意味の通る文が積んだ文より明確に強くない: ${natural.stats.dmg} / ${stacked.stats.dmg}`);
  ok(longer.text === '敵を深く斬る聖なる雷の剣', `12 文字の文が途中で切れている: ${longer.text}`);
  ok(longer.valid && longer.stats.dmg > stackedSword.stats.dmg * 1.4,
    `長い文が同じ語数の積んだ文より明確に強くない: ${longer.stats.dmg} / ${stackedSword.stats.dmg}`);
  ok(stacked.stats.power <= 1.01,
    `積んだだけの長さに文の力が付いている: ${stacked.stats.power}`);
  ok(natural.stats.power > 2 && natural.stats.powerMul > 1.4,
    `文の力が威力に届いていない: power=${natural.stats.power} mul=${natural.stats.powerMul}`);
  ok(short.stats.powerMul === 1, `素の武器の補正が等倍でない: ${short.stats.powerMul}`);
  // 本人指摘 (2027-01-01)「もっと長い文はつくれないのか？」。
  // 上限 10 文字では 12 文字の「敵を深く斬る聖なる雷の剣」自体が
  // 鍛冶で組めなかった (雷の「の」と剣が入らない)。上限は 16 文字。
  // 長い文が途中で切れず全部入り、短い文より強く、17 文字目は入らない。
  const long15 = mk('longsword',
    [['静', 'かに'], ['敵', 'を'], ['深', 'く'], ['斬', 'る'], ['聖', 'なる'], ['雷', 'の'], ['剣']]);
  ok(long15.text === '静かに敵を深く斬る聖なる雷の剣' && long15.text.length === 15,
    `15 文字の文が途中で切れている: ${long15.text}`);
  ok(long15.valid && long15.stats.dmg > longer.stats.dmg,
    `15 文字の文が 12 文字より強くない: ${long15.stats.dmg} / ${longer.stats.dmg}`);
  const cap = new WeaponInst('longsword', 1);
  for (const [t, c] of [['静', 'かに'], ['敵', 'を'], ['深', 'く'], ['斬', 'る'], ['聖', 'なる'], ['雷', 'の'], ['剣']]) {
    cap.sentence.push(makeWord(t));
    if (c) cap.sentence.setConnAt(cap.sentence.count - 1, c);
  }
  ok(cap.sentence.maxLen === 16 && cap.sentence.len === 15,
    `上限が 16 文字でない: ${cap.sentence.len} / ${cap.sentence.maxLen}`);
  ok(cap.sentence.push(makeWord('刃')).ok && cap.sentence.len === 16,
    `16 文字目が入らない: ${cap.sentence.text}`);
  ok(!cap.sentence.push(makeWord('刃')).ok && cap.sentence.len === 16,
    `17 文字目が入った: ${cap.sentence.text}`);
  console.log(`  槌 威力${short.stats.dmg.toFixed(0)} / 癒静速風槌 ${stacked.stats.dmg.toFixed(0)}`
    + ` / 静かに癒す風の槌 ${natural.stats.dmg.toFixed(0)} (文の力×${natural.stats.power.toFixed(2)})`
    + ` / 敵深斬聖雷剣 ${stackedSword.stats.dmg.toFixed(0)}`
    + ` / 敵を深く斬る聖なる雷の剣 ${longer.stats.dmg.toFixed(0)}`);
}

// 初期配布 (本人指示 2027-01-01)。最初の一文で文の意味が武器の性質に
// なる楽しさが伝わり、長く意味の通る文へ育てられる配布であること。
sec('初期配布の語');
{
  ok(STARTER_WORDS.length === 20, `初期語が20語でない: ${STARTER_WORDS.length}`);
  ok(['敵', '深', '静', '聖', '雷', '斬'].every((t) => STARTER_WORDS.includes(t)),
    '「敵を深く斬る聖なる雷の剣」の材料が初期語にそろっていない');
  const opening = new Run({
    stageId: 1, audio, save: { d: {} }, weaponIds: ['longsword'],
    deckWords: STARTER_WORDS, rng: makeRng(7),
  });
  const lex = opening.lexicon.filter(Boolean).map((w) => w.text);
  ok(lex.join('') === '静燃炎', `開始時の語彙が文の材料3語でない: ${lex.join('')}`);
  const first = resolve([['静', 'かに'], ['燃', 'える'], ['炎', 'の'], ['剣']]);
  ok(first.valid && first.stats.dmg > bare.stats.dmg * 2,
    `最初の一文が素の武器より明確に強くない: ${first.stats.dmg} / ${bare.stats.dmg}`);
  console.log(`  初期語 ${STARTER_WORDS.join('')} / 開始時 ${lex.join('')} / 静かに燃える炎の剣 威力${first.stats.dmg.toFixed(0)}`);
}

console.log(`\n---- 合格 ${pass} / 不合格 ${fail} ----`);
process.exit(fail ? 1 : 0);
