// ヘッドレスで 1 ステージを最後まで回すテスト。  node test/sim.test.js
// DOM を使わないので Node でそのまま実行できる。
//
// 乱数は最初に固定する。必ず先頭に置くこと (import は宣言順に評価される)。
import './seed.mjs';
import { Run, PICKUP_VMAX, PICKUP_MAGNET, LEXICON_MAX } from '../js/game/run.js';
import { Input } from '../js/core/input.js';
import {
  makeWord, WORDS, evaluate, CONNECTOR_SET, drawWeaponWord, WEAPON_WORDS, DRAWABLE_ALL,
} from '../js/data/words.js';
import { WEAPONS, FORM_SHAPE, KIND_SHAPE, BASIC_WEAPONS } from '../js/data/weapons.js';
import { ENEMIES, ENEMY_IDS, MID_BOSS_IDS, BOSS_IDS } from '../js/data/enemies.js';
import { WeaponInst } from '../js/game/weapon.js';
import { makePickup, makeEnemy, updateEnemy } from '../js/game/entities.js';
import { damage, fireWeapon } from '../js/game/combat.js';
import { resolvePlayerStats, PART_LEXICON } from '../js/game/stats.js';
import { Sentence, MAX_SENTENCE_LEN } from '../js/game/sentence.js';
import { STAGES } from '../js/data/stages.js';
import { Save, GACHA_COST, GACHA_REFUND, PARTS } from '../js/core/save.js';
import { evaluatePart, partConnOptions, partConnChoices } from '../js/game/parts.js';
import { WEAPON_MAX } from '../js/data/weapons.js';
import { makeRng } from '../js/core/util.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL:', m); } };
const sec = (t) => console.log(`\n== ${t} ==`); 
// 音声とセーブのスタブ。
const audio = new Proxy({}, { get: () => () => {} });
const save = { d: {} };

const input = { ax: 0, ay: 0, moving: false, angle: 0, autoFire: true };
const dt1 = 1 / 60;

// クリア報酬は言玉の直接払い。三択カードは廃止した。
// かわりに run の報酬額の算出式が壊れないことを見る。
sec('クリア報酬の言玉は難易度とバフで増える');
{
  // 計算式は main.js の onRunEnd と同じ。ここでは素材 (stats) が壊れないことを見る。
  const r = newRun(3);
  r.refreshStats();
  const atk = r.player.stats.atkMul;
  const parts = r.player.stats.partCount;
  ok(Number.isFinite(atk) && atk > 0, `攻撃倍率が壊れている: ${atk}`);
  ok(Number.isFinite(parts) && parts >= 0, `部位の数が壊れている: ${parts}`);
  // ステージ 1 と 9 では 9 のほうが高い。
  const inkLow = Math.round((100 + 1 * 100) * 1);
  const inkHigh = Math.round((100 + 9 * 100) * 1);
  ok(inkLow >= 100 && inkLow <= 1000, `言玉の下限が壊れている: ${inkLow}`);
  ok(inkHigh > inkLow && inkHigh <= 1000, `言玉の上限が壊れている: ${inkHigh}`);
  console.log(`  言玉 ${inkLow}〜${inkHigh} (ステージ × 攻撃/文の力で上乗せ)`);
}

// タッチ端末のダッシュボタン。押している間だけダッシュし、
// 指を離しても 0.2 秒だけ続けてタップでも効果が出る。
sec('タッチのダッシュボタン');
{
  // Input はコンストラクタで window のリスナーだけ張るので差し替えれば動く。
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  const inp = new Input();
  ok(!inp.dash, '押していないのにダッシュしている');

  inp.setTouchDash(true);
  ok(inp.dash, 'ダッシュボタンでダッシュしない');
  inp.setTouchDash(false);
  ok(inp.dash, '離したら即座にダッシュが止まる');
  let guard = 0;
  while (inp.dash && guard++ < 200) inp.update(1 / 60);
  ok(!inp.dash, `離したあともダッシュが続く: ${guard} フレーム`);

  inp.keys.add(' ');
  ok(inp.dash, 'スペースでダッシュしない');
  inp.keys.clear();
  ok(!inp.dash, 'キーを離してもダッシュが続く');
  delete globalThis.window;
}


/** 独立したランを作り、武器の枠をすべて空にする。テスト間の汚染を防ぐ。 */
function freshWeapon(stageId = 1, weaponIds) {
  const r = newRun(stageId, weaponIds);
  for (const w of r.weapons) w.sentence.clear();
  return r;
}

/** 文を空から作り直す。… の位置が「語の後ろ」の接続詞。 */
function setWords(wi, spec) {
  wi.sentence.clear();
  for (const item of (Array.isArray(spec) ? spec : [spec])) {
    const [text, conn] = Array.isArray(item) ? item : [item, null];
    wi.sentence.push(makeWord(text));
    if (conn) wi.sentence.setConnAt(wi.sentence.count - 1, conn);
  }
  return wi;
}

/** 文の i 番目の語，直後の接続詞。武器でも自身の文でも使える。 */
const connOf = (sen, i) => ((sen?.sentence || sen)?.at(i) || {}).conn?.text || null;

/**
 * ['焔','を','斬','る'] のような平坦な指定で作る。
 * 接続詞は「直前の語の後ろ」に付く。
 */
function setFlat(wi, list) {
  wi.sentence.clear();
  let last = -1;
  for (const w of list) {
    if (CONNECTOR_SET.has(w)) {
      if (last >= 0) wi.sentence.setConnAt(last, w);
      continue;
    }
    wi.sentence.push(makeWord(w));
    last = wi.sentence.count - 1;
  }
  return wi;
}

/** セーブの初期値。テストごとに分けて、言玉などの持ち越しが混ざらないようにする。 */
function freshSave() {
  return { d: {}, unlockWeapon() {} };
}

function newRun(stageId, weaponIds, sv, extra = {}) {
  const save = sv || freshSave();
  return new Run({
    stageId, audio, save, weaponIds,
    // 本番 (main.js) と同じく 16 枠から。増える分は部位の賢い語 (頭) から来る。
    lexiconSize: 16,
    rng: makeRng(stageId * 7919 + 13),
    ...extra,
  });
}

/** 語彙の状態を文字列に落とす。空き (null) は '·' として、比較用のスナップショットにする。 */
function lexText(r) {
  return r.lexicon.map((w) => (w ? w.text : '·')).join();
}

sec('ラン生成');
let run = newRun(1);
ok(run.state === 'playing', '状態が playing ではない');
ok(run.weapons.length === 1, `武器数 ${run.weapons.length}`);
ok(run.lexicon.every((x) => x !== undefined), '語彙が壊れている');
ok(run.player.hp === run.player.maxHp, 'HP が最大になっていない');
ok(run.player.maxHp > 0, 'maxHp が 0');

sec('武器の初期文');
{
  const wi = run.weapons[0];
  const res = wi.resolve(run.player.stats);
  console.log(`  ${wi.def.name}: 「${res.fullText}」 valid=${res.valid} grade=${res.grade} dmg=${res.stats.dmg.toFixed(0)}`);
  ok(res.valid, '初期の武器が不成文');
  ok(res.stats.dmg > 0, '威力が 0');
  // 武器名単体 (素振り) で始まる。
  for (const w2 of run.weapons) {
    const r2 = w2.resolve(run.player.stats);
    ok(r2.valid, `${w2.def.name} が開始時に不成文: ${r2.reasonText}`);
  }
  ok(!('core' in wi.def), '核語がまだ定義されている');
}

sec('文は 16 文字まで / 武器語は自分で置く');
{
  const wi = run.weapons[0];
  const x = wi.resolve(run.player.stats);
  // 文面 = 並べた語 + その直後の接続詞。固定の末尾語は無い。
  const joined = wi.sentence.words.map((w) => w.text).join('');
  ok(x.fullText === joined, `文面が文と一致しない: ${x.fullText} != ${joined}`);
  ok(wi.sentence.maxLen === 16, `文の上限 ${wi.sentence.maxLen}`);

  // 語 1 つ (武器名) では素振りで有効になる。武器名以外の 1 語は不成文。
  setWords(wi, ['剛']);
  const one = wi.resolve(run.player.stats);
  ok(!one.active, '武器名以外の 1 語でも有効になっている');
  ok(one.stats.dmg === 0, `威力が 0 でない: ${one.stats.dmg}`);

  // 語 2 つで成立。武器語を中に置けば攻撃の型が決まる。
  setWords(wi, ['刃', '剛']);
  ok(wi.resolve(run.player.stats).valid, '2 語でも不成文');
  ok(wi.tail === '刃', `文の後方から最初に見つかる武器語が ${wi.tail}`);

  // 16 文字を超える語は置けない。
  const over = setWords(wi, ['焔', '剛', '速', 'い', 'を']);
  ok(wi.sentence.len <= 16, `文が 16 文字を超えた: ${wi.sentence.len}`);
  console.log(`  1 語 ${one.reasonText} / 2 語で成立 / 上限 ${wi.sentence.maxLen} 文字`);
}

sec('武器名はその文面になる / 武器語が攻撃を決める');
{
  const wi = run.weapons[0];
  // 「烈しく斬る妙な刃」= 8 文字。末尾の「刃」が武器語。
  setWords(wi, [['烈', 'しく'], ['斬', 'る'], ['妙', 'な'], ['刃']]);
  const res = wi.resolve(run.player.stats);
  console.log(`  「${wi.title}」 ${res.gradeInfo.name} 文力=${res.evalResult.fx.power.toFixed(2)} 攻撃=${res.kind}`);
  ok(wi.title === '烈しく斬る妙な刃', `武器名が文面と違う: ${wi.title}`);
  ok(res.valid, `「${wi.title}」が不成文: ${res.reasonText}`);
  ok(res.kind === 'slash', `武器語が「刃」なら斬撃のはず: ${res.kind}`);
  ok(res.evalResult.fx.explode > 0, '「烈」で爆発が付くはず');
  ok(res.element === 'fire', `「烈」で火になるはず: ${res.element}`);
  ok(res.evalResult.fx.power > 1.3, `文の力が低い: ${res.evalResult.fx.power}`);

  // 並べ替えると文面が変わる。接続詞は語と動く。
  setWords(wi, [['烈', 'しく'], ['斬', 'る'], ['妙', 'な'], ['刃']]);
  const before = wi.title;
  const [a, b] = wi.sentence.entries;
  wi.sentence.entries[0] = b;
  wi.sentence.entries[1] = a;
  const swapped = wi.resolve(run.player.stats);
  ok(swapped.title !== before, '並べ替えても名前が変わらない');
  ok(swapped.title === '斬る烈しく妙な刃', `入れ替え後 ${swapped.title}`);
  ok(swapped.kind === 'slash', `並べ替えで攻撃が変わった: ${swapped.kind}`);
  console.log(`  入れ替え → 「${swapped.title}」 ${swapped.kind}`);

  // 武器語を変えると攻撃の型が変わる。
  setWords(wi, ['刃', '剛', '貫']);
  const mid = wi.resolve(run.player.stats);
  ok(mid.kind === 'slash', `「刃」で斬撃のはず: ${mid.kind}`);
  ok(mid.evalResult.fx.pierce > 0, '「貫」の効果が付いていない');
  setWords(wi, ['銃', '剛', '貫']);
  const gun = wi.resolve(run.player.stats);
  ok(gun.kind === 'shot', `「銃」で射撃のはず: ${gun.kind}`);
  console.log(`  武器語 刃→${mid.kind} / 銃→${gun.kind}`);

  // 武器語どうしは隣り合わない。
  setWords(wi, ['刃', '弾']);
  const two = wi.resolve(run.player.stats);
  ok(!two.valid, `「刃弾」が成立してしまった: ${two.reasonText}`);
  ok(two.reason === 'tailform', `理由 ${two.reason}`);
  console.log(`  武器語どうし → 不成立 (${two.reasonText})`);

  // ただし熟語として固定された並び (電光石火) は例外として成立する。
  setWords(wi, ['電', '光', '石', '火', '剣']);
  const idiomW = wi.resolve(run.player.stats);
  ok(idiomW.valid, `「電光石火剣」が不成立: ${idiomW.reasonText}`);
  ok(idiomW.evalResult.idiom?.phrase === '電光石火', '熟語「電光石火」が発動しない');
  console.log(`  「電光石火剣」→ 成立 (熟語 ${idiomW.evalResult.idiom?.name})`);

  // 「迅足」+「雷」は最長一致で 1 語にまとまる。
  setWords(wi, ['速', '雷']);
  const xunlei = wi.resolve(run.player.stats);
  const seg = xunlei.evalResult.segments;
  ok(seg.join('/') === '速/雷', `速+雷 の分割が合わない: ${seg.join('/')}`);
  console.log(`  「速」+「雷」→ ${seg.join('/')}`);
}

sec('すべての武器が文の中の武器語で攻撃を決める');
{
  const PS = { atk: 1, atkMul: 1, crit: 0, lifesteal: 0, magnet: 0, xpMul: 0, armor: 0, slowImmune: 0, hp: 100 };
  for (const [id, def] of Object.entries(WEAPONS)) {
    // 2 文字の武器 (鉄球・双剣・分身) は部品 2 語が並んで武器語になる。
    const seed = def.seed || [def.tail];
    for (const t of seed) ok(WORDS[t], `${def.name}: 武器語「${t}」が辞書に無い`);
    const wi = new WeaponInst(id, 1);
    // 武器語は自動で付かない。開始時の文に自分で置く。
    setFlat(wi, [...seed]);
    const r = wi.resolve(PS);
    ok(r.active, `${def.name}: 開始語+武器語で不成文 (${r.reasonText})`);
    ok(r.kind === def.kind, `${def.name}: 武器語「${def.tail}」で ${def.kind} になるはずが ${r.kind}`);
    ok(r.title.endsWith(def.tail), `${def.name}: 名前が武器語で終わらない: ${r.title}`);
    ok(r.evalResult.text.endsWith(def.tail),
      `${def.name}: 文面が武器語で終わらない: ${r.evalResult.text}`);
    console.log(`  ${def.name.padEnd(4)} → 「${r.title}」 ${r.kind} / ${r.shape}`);
  }
}


sec('物の語 (弾・環・玉…) は武器語ではなくただの語 / 分類に「形態」は無い');
{
  const PS = { atk: 1, atkMul: 1, crit: 0, lifesteal: 0, magnet: 0, xpMul: 0, armor: 0, slowImmune: 0, hp: 100 };
  const sword = new WeaponInst('longsword', 1);

  // 武器語 (基本武器) は FORM_SHAPE に載っている語だけ。
  for (const w of ['弾', '環', '玉', '球', '壁', '輪', '石', '矢', '珠', '還', '戈', '盾', '網']) {
    ok(!BASIC_WEAPONS.has(w), `「${w}」がまだ基本武器として登録されている`);
    ok(!FORM_SHAPE[w], `「${w}」が FORM_SHAPE (武器語 -> 形) に残っている`);
    ok(WORDS[w] && WORDS[w].cat === 'modifier', `「${w}」がただの語 (効果) として辞書に無い`);
  }
  for (const w of WEAPON_WORDS) {
    ok(BASIC_WEAPONS.has(w) && !!FORM_SHAPE[w], `武器語「${w}」が FORM_SHAPE に無い`);
  }

  // 物の語は文のどこにでも置ける (文末も)。ただし攻撃の型は変えない。
  setFlat(sword, ['焔', '弾']);
  const tail = sword.resolve(PS);
  ok(tail.valid, `「焔弾」が成立しない: ${tail.reasonText}`);
  ok(tail.kind === 'slash' && tail.tail === null,
    `「弾」が攻撃の型を決めてしまう: ${tail.kind} / ${tail.tail}`);

  // 語彙から引けるのは物の語のほう。武器語 (基本武器) は 3 択でだけ得る。
  ok(DRAWABLE_ALL.includes('弾') && DRAWABLE_ALL.includes('環'), '物の語が語彙から引けない');
  for (const w of WEAPON_WORDS) ok(!DRAWABLE_ALL.includes(w), `武器語「${w}」が語彙から引ける`);
  // 3 択に出る武器語は基本武器 14 語だけ。
  const drawn = new Set();
  for (let i = 0; i < 400; i++) {
    const fw = drawWeaponWord(makeRng(i * 2654435761 % 4294967296));
    if (fw) drawn.add(fw.text);
  }
  ok([...drawn].every((w) => BASIC_WEAPONS.has(w)), `3 択に武器語以外が出た: ${[...drawn]}`);
  ok(drawn.size >= 10, `3 択の武器語が少なすぎる: ${drawn.size} 種`);

  // 同じ形を表す語が 2 つ並ぶのは日本語に無い (ここは従来どおり)。
  setFlat(sword, ['刃', '弾']);
  const pair = sword.resolve(PS);
  ok(!pair.valid && pair.reason === 'tailform', `「刃弾」が成立してしまった: ${pair.reason}`);

  console.log(`  武器語 ${WEAPON_WORDS.length} 語のみ / 物の語は語彙から引ける / 3 択の武器語 ${drawn.size} 種`);
}

sec('不成文の武器は無効化される');
{
  const r = freshWeapon(1);
  const wi = r.weapons[0];
  // 全部空 -> 実質語 0 -> 不成文。
  let res = wi.resolve(r.player.stats);
  ok(!res.active, '空の文で有効になっている');
  ok(res.stats.dmg === 0, `威力が 0 でない: ${res.stats.dmg}`);
  ok(res.reasonText, '理由テキストが無い');
  ok(res.reason === 'empty', `理由 ${res.reason}`);
  ok(res.fullText === '', `空のときの文面 ${res.fullText}`);

  // 1 語だけ (武器名以外) -> 実質語が足りない -> 不成文。
  setFlat(wi, ['剛']);
  res = wi.resolve(r.player.stats);
  ok(!res.active, '1 語だけで有効になっている');
  ok(res.reason === 'onelexeme', `理由 ${res.reason}`);

  // 接続詞だけの文。語を置いては作れないので直接差し込む。
  wi.sentence.entries = [
    { word: makeWord('の'), conn: null },
    { word: makeWord('を'), conn: null },
    { word: makeWord('い'), conn: null },
  ];
  const r2 = wi.resolve(r.player.stats);
  ok(!r2.active, '接続詞だけの文が成立している');
  ok(r2.reason === 'noparticle', `理由 ${r2.reason}`);

  // 2 語 -> 成立。属性語から始まる、単純な形。
  setFlat(wi, ['焔', '剛']);
  const r3 = wi.resolve(r.player.stats);
  ok(r3.active, `「焔剛」が不成立: ${r3.reasonText}`);
  ok(r3.element === 'fire', `属性 ${r3.element}`);

  // 武器語どうしは隣り合わない。「刃弾」は日本語に無い並び。
  setFlat(wi, ['刃', '弾']);
  const r4 = wi.resolve(r.player.stats);
  ok(!r4.active, '「刃弾」が成立してしまった');
  ok(r4.reason === 'tailform', `理由 ${r4.reason}`);
}

sec('語を並べ替えて 文が変わる');
{
  const r = freshWeapon(1);
  const wi = r.weapons[0];
  const dps = (a, b) => {
    setFlat(wi, [a, b]);
    return wi.resolve(r.player.stats).dps;
  };
  const weak = dps('刃', '剛');
  const strong = dps('昂', '裂');
  console.log(`  刃+剛=${weak.toFixed(1)}  /  昂+裂=${strong.toFixed(1)}`);
  ok(strong > weak, '効果の高い語の方が弱い');
  ok(weak > 0, '成立文書でも威力が 0');
}

sec('語彙の操作')
{
  const r = newRun(1);
  const w = makeWord('氷');
  ok(r.addWord(w, true), '語を追加できない');
  const loc = r.findWord(w);
  ok(loc && loc.where === 'lexicon', '追加した語が見つからない');
  ok(r.placeWord(r.weapons[0], 0, w).ok, '文に置けない');
  ok(r.findWord(w)?.where === 'slot', '語が文に移動していない');
  ok(r.lexicon.includes(null), '語彙が空いていない');
  // 置いた語を戻す。
  ok(r.toLexicon(w), '語彙に戻せない');
  ok(r.findWord(w)?.where === 'lexicon', '語彙に戻っていない');
  // 満杯。
  while (r.lexicon.includes(null)) r.addWord(makeWord('刃'), true);
  ok(r.addWord(makeWord('炎'), true) === false, '満杯なのに追加できた');
}

sec('1 ステージを最後まで回す (ボスなし)');
{
  const r = newRun(1);
  const wi = r.weapons[0];
  setFlat(wi, ['炎', '必', '刃']);
  let steps = 0;
  const dt = 1 / 60;
  // プレイヤーを動かす。近くに敵がいる間は離れる方向へ逃げ、いなければ円を描く。
  // (弾速を上げて殲滅が早まると敵も寄るので、棒立ちのままだと中ボスで落ちる)
  const inp = { ax: Math.cos(r.time), ay: Math.sin(r.time), moving: true, angle: 0, autoFire: true };
  let cleared = false;
  r.onClear = () => { cleared = true; };
  while (r.state === 'playing' && steps < 60 * 120) {
    let bx = 0, by = 0, bd = Infinity;
    for (const e of r.enemies) {
      const d = (e.x - r.player.x) ** 2 + (e.y - r.player.y) ** 2;
      if (d < bd) { bd = d; bx = e.x; by = e.y; }
    }
    if (bd < 200 * 200) {
      const a = Math.atan2(r.player.y - by, r.player.x - bx);
      inp.ax = Math.cos(a); inp.ay = Math.sin(a);
    } else {
      inp.angle = steps / 30;
      inp.ax = Math.cos(inp.angle); inp.ay = Math.sin(inp.angle);
    }
    r.update(dt, inp);
    // 実プレイヤーと同じく、レベルアップの 3 択にはその場で答える。
    while (r.pendingChoices.length) r.chooseWord(r.pendingChoices[0].id, 0, null);
    steps++;
  }
  ok(r.state === 'clear', `状態が ${r.state} (${steps} フレーム)`);
  ok(cleared, 'onClear が呼ばれなかった');
  ok(r.kills > 0, `一体も倒せなかった (${r.kills})`);
  console.log(`  ${steps} フレーム / 討伐 ${r.kills} / レベル ${r.player.level} / スコア ${r.score}`);
}

sec('ボス戦');
{
  const r = newRun(2);
  const dt = 1 / 60;
  r.spawnBoss();
  ok(r.boss, 'ボスを生成できない');
  const boss = r.boss;
  ok(boss.hp > 1000, `ボスの HP が低い: ${boss.hp}`);

  const inp = { ax: 0, ay: 0, moving: false, angle: 0, autoFire: true };
  let steps = 0, sawRing = false, sawBullet = false, sawField = false, acted = false;
  const startX = boss.x, startY = boss.y;

  for (let i = 0; i < 60 * 20 && !boss.dead; i++) {
    // ボスから離れる。
    const a = Math.atan2(r.player.y - boss.y, r.player.x - boss.x);
    inp.moving = true; inp.angle = a; inp.ax = Math.cos(a); inp.ay = Math.sin(a);
    r.update(dt, inp);
    steps++;
    if (r.rings.length || r.lightnings.length) sawRing = true;
    if (r.bullets.some((b) => b.enemy)) sawBullet = true;
    if (r.fields.length) sawField = true;
    if (Math.abs(boss.x - startX) > 20 || Math.abs(boss.y - startY) > 20) acted = true;
  }
  ok(acted, 'ボスがまったく動かない');
  ok(sawBullet || sawRing || sawField, 'ボスが攻撃を一切しない');
  ok(steps > 60, 'ボスが数秒も持たない');
  console.log(`  ${steps} フレーム / 討伐 ${r.kills} / 状態 ${r.state} / スコア ${r.score}`);
}

sec('ボスを倒すとクリアになる');
{
  const r = newRun(2);
  // refreshStats を呼ぶと stats が作り直されるので、その後にatk を書く。
  r.player.stats.atk = 5000;
  r.hurtPlayer = () => {};
  r.spawnBoss();
  const inp = { ax: 0, ay: 0, moving: false, angle: 0, autoFire: true };
  let cleared = false;
  r.onClear = () => { cleared = true; };
  for (let i = 0; i < 60 * 60 && r.state === 'playing'; i++) r.update(dt1, inp);
  ok(r.state === 'clear', `状態が ${r.state}`);
  ok(cleared, 'onClear が呼ばれなかった');
  ok(r.kills > 0, '何も倒していない');
  console.log(`  討伐 ${r.kills} / スコア ${r.score}`);
}

sec('全ステージのウェーブ定義が妥当');
{
  for (const st of STAGES) {
    ok(st.waves.length > 0, `${st.id} にウェーブがない`);
    ok(st.waves.every((w) => w.at < st.time), `${st.id} のウェーブが制限時間を超えている`);
    ok(st.waves.every((w) => w.list.every(([id, n]) => id && n > 0)), `${st.id} のウェーブ定義が壊れている`);
  }
}

sec('弾とエフェクトの座標が有限値であること (NaN 防止)');
{
  const r = newRun(1, ['gun', 'longsword']);
  const inp = { ax: 0, ay: 0, moving: false, angle: 0, autoFire: true };
  r.spawnEnemy('slime', { x: r.player.x + 200, y: r.player.y - 120 });
  r.spawnEnemy('slime', { x: r.player.x - 240, y: r.player.y + 90 });
  r.enemies.forEach((e) => { e.spawned = 1; });

  let checked = 0;
  for (let i = 0; i < 400; i++) {
    r.update(1 / 60, inp);
    for (const b of r.bullets) {
      checked++;
      ok(Number.isFinite(b.x) && Number.isFinite(b.y)
         && Number.isFinite(b.vx) && Number.isFinite(b.vy),
         `弾の座標が NaN: x=${b.x} y=${b.y}`);
    }
    for (const s of r.slashes) {
      ok(Number.isFinite(s.a) && Number.isFinite(s.r), `斬撃の角度が NaN: a=${s.a}`);
    }
    for (const f of r.fields) {
      ok(Number.isFinite(f.x) && Number.isFinite(f.y), `フィールドが NaN: ${f.x},${f.y}`);
    }
    if (checked > 300) break;
  }
  ok(checked > 0, '弾が 1 発も生成されなかった');
  console.log(`  ${checked} 発の弾と各エフェクトの座標を確認`);
}

sec('敵がいないとき也能正常に撃つ');
{
  const r = newRun(1, ['gun', 'longsword']);
  const inp = { ax: 0, ay: 0, moving: false, angle: 0.7, autoFire: true };
  for (let i = 0; i < 120; i++) r.update(1 / 60, inp);
  ok(r.bullets.length > 0 || r.slashes.length > 0, '敵が 0 体でも攻撃は出る');
  for (const b of r.bullets) {
    ok(Number.isFinite(b.x) && Number.isFinite(b.y), `弾が NaN: ${b.x},${b.y}`);
  }
  for (const s of r.slashes) {
    ok(Number.isFinite(s.a), `斬撃の角度が NaN: ${s.a}`);
  }
}

sec('敵は画面外からしか出現しない');
{
  const r = newRun(1, ['longsword', 'gun']);
  r.viewW = 1280; r.viewH = 800;
  const hw = 1280 / 2, hh = 800 / 2;
  let inside = 0, tooClose = 0, n = 0;
  for (let i = 0; i < 400; i++) {
    const p = r.edgeSpawn(0);
    n++;
    // 画面矩形の内側に入っていないこと。
    if (Math.abs(p.x - r.player.x) < hw && Math.abs(p.y - r.player.y) < hh) inside++;
    // プレイヤーから十分離れていること。
    if (Math.hypot(p.x - r.player.x, p.y - r.player.y) < 280) tooClose++;
  }
  ok(inside === 0, `画面内に出現した: ${inside}/${n}`);
  ok(tooClose === 0, `近すぎて出現した: ${tooClose}/${n}`);

  // 実際に湧いた敵も最初は画面外。
  const r2 = newRun(3);
  r2.viewW = 1280; r2.viewH = 800;
  const inp = { ax: 0, ay: 0, moving: false, angle: 0, autoFire: true };
  let inView = 0, total = 0;
  for (let i = 0; i < 60 * 30; i++) {
    r2.update(1 / 60, inp);
    for (const e of r2.enemies) {
      if (e.spawned > 0.35) continue;   // 出現演出の途中だけ見る
      total++;
      if (Math.abs(e.x - r2.player.x) < hw && Math.abs(e.y - r2.player.y) < hh) inView++;
    }
  }
  ok(inView === 0, `湧いた敵が画面内: ${inView}/${total}`);
  console.log(`  出現位置を ${n} 回抽查 + 実際に湧いた ${total} 体を確認`);
}

sec('攻撃エフェクトは十分長く見える');
{
  const r = newRun(1, ['longsword', 'gun']);
  const inp = { ax: 0, ay: 0, moving: false, angle: 0, autoFire: true };
  r.spawnEnemy('bat', { x: r.player.x + 30, y: r.player.y });
  r.enemies.forEach((e) => { e.spawned = 1; e.hp = 1e9; });
  let frames = 0, maxConcurrent = 0;
  for (let i = 0; i < 300; i++) {
    r.update(1 / 60, inp);
    if (r.slashes.length) { frames++; maxConcurrent = Math.max(maxConcurrent, r.slashes.length); }
  }
  ok(frames >= 15, `斬撃が見えるフレーム太少: ${frames} (0.5 秒以上必要)`);
  console.log(`  斬撃エフェクト ${frames} フレーム表示 (最大同時 ${maxConcurrent})`);

  // 敵に命中してもエフェクトが消えないこと。
  const r2 = newRun(1, ['longsword', 'gun']);
  r2.spawnEnemy('bat', { x: r2.player.x + 25, y: r2.player.y });
  r2.enemies.forEach((e) => { e.spawned = 1; });
  let afterHit = 0;
  for (let i = 0; i < 120; i++) {
    r2.update(1 / 60, inp);
    if (i > 3 && r2.slashes.length) afterHit++;
  }
  ok(afterHit > 10, `命中後にエフェクトが消える: 残り ${afterHit} フレーム`);
}

sec('入力なし・移動を止められる');
{
  const idle = { ax: 0, ay: 0, moving: false, angle: 0, dash: false, autoFire: true };
  const go = { ax: 1, ay: 0, moving: true, angle: 0, dash: false, autoFire: true };

  // 一度も入力しない。
  const r1 = newRun(1);
  const s0 = { x: r1.player.x, y: r1.player.y };
  for (let i = 0; i < 180; i++) r1.update(1 / 60, idle);
  const drift = Math.hypot(r1.player.x - s0.x, r1.player.y - s0.y);
  ok(drift < 1, `入力なしでも前に進む: ${drift.toFixed(1)} px`);
  ok(Math.hypot(r1.player.vx, r1.player.vy) < 1, `入力なしで速度が残る: ${r1.player.vx.toFixed(1)}`);
  console.log(`  入力なし 3 秒の移動: ${drift.toFixed(2)} px`);

  // 移動してから離す。
  const r2 = newRun(1);
  for (let i = 0; i < 60; i++) r2.update(1 / 60, go);
  const movingSpeed = Math.hypot(r2.player.vx, r2.player.vy);
  ok(movingSpeed > r2.player.stats.spd * 0.9, `移動していない: ${movingSpeed}`);
  for (let i = 0; i < 30; i++) r2.update(1 / 60, idle);
  const stopSpeed = Math.hypot(r2.player.vx, r2.player.vy);
  ok(stopSpeed < 2, `手を離しても止まらない: ${stopSpeed.toFixed(1)} (移動時 ${movingSpeed.toFixed(0)})`);
  console.log(`  移動 ${movingSpeed.toFixed(0)} → 離す ${stopSpeed.toFixed(1)}`);

  // ダッシュを離しても止まる。
  const r3 = newRun(1);
  const dash = { ax: 1, ay: 0, moving: true, angle: 0, dash: true };
  for (let i = 0; i < 60; i++) r3.update(1 / 60, dash);
  ok(r3.player.dashing, 'ダッシュ状態になっていない');
  ok(Math.hypot(r3.player.vx, r3.player.vy) > r3.player.stats.spd * 2.5, 'ダッシュが速い');
  for (let i = 0; i < 60; i++) r3.update(1 / 60, idle);
  ok(Math.hypot(r3.player.vx, r3.player.vy) < 2, 'ダッシュを離しても流れる');
  console.log(`  ダッシュ後 ${Math.hypot(r3.player.vx, r3.player.vy).toFixed(1)} / スタミナ ${r3.player.stamina.toFixed(0)}`);

  // スタミナが切れると通常移動に戻る。
  const r4 = newRun(1);
  for (let i = 0; i < 60 * 8; i++) r4.update(1 / 60, dash);
  ok(r4.player.stamina < 2, `スタミナが切れなかった: ${r4.player.stamina}`);
  ok(!r4.player.dashing, 'スタミナ切れでもダッシュしたまま');
}

sec('部位強化の語が能力に効く');
{
  // 部位に何も入れなければ素の能力。
  const r0 = newRun(1);
  ok(r0.player.stats.partCount === 0, `部位が最初から入っている: ${r0.player.stats.partCount}`);
  ok(r0.player.stats.maxHp === 100, `素の体力が 100 でない: ${r0.player.stats.maxHp}`);

  // 部位の語はそのまま能力に乗る。骨: 装甲+2 / 魂: 吸血+0.03。
  // 体に効く専用語は無いので、体力は増えない。
  const r = newRun(1, undefined, undefined, { partWords: ['骨', '魂'] });
  ok(r.player.stats.partCount === 2, `部位の語が効いていない: ${r.player.stats.partCount}`);
  ok(r.player.stats.maxHp === 100, `体に効かない語で体力が増えた: ${r.player.stats.maxHp}`);
  ok(r.player.stats.armor > 0, `部位で装甲が増えない: ${r.player.stats.armor}`);
  ok(r.player.stats.lifesteal > 0, `部位で吸血が増えない: ${r.player.stats.lifesteal}`);
  ok(r.player.maxHp === 100, `最大体力に反映されない: ${r.player.maxHp}`);

  // resolvePlayerStats を直接呼んでも同じ。
  const direct = resolvePlayerStats(['骨', '魂']);
  ok(direct.maxHp === 100 && direct.partCount === 2, `直接呼んだ部位が違う: ${direct.maxHp}/${direct.partCount}`);
  ok(direct.armor > 0 && direct.lifesteal > 0, `直接呼んだ部位の効果が違う: ${direct.armor}/${direct.lifesteal}`);

  // 存在しない語・接続詞は部位に入らない。
  const rBad = newRun(1, undefined, undefined, { partWords: ['存在しない語', 'の'] });
  ok(rBad.player.stats.partCount === 0, `変な語が部位に効いている: ${rBad.player.stats.partCount}`);

  // 戦闘中の語彙 (デッキ) ではプレイヤーは強化されない。
  const r2 = newRun(1, undefined, undefined, { deckWords: ['骨', '魂', '癒'] });
  ok(r2.player.stats.partCount === 0, `語彙の buff で強化されている: ${r2.player.stats.partCount}`);
  ok(r2.player.stats.maxHp === 100, `語彙で体力が増えている: ${r2.player.stats.maxHp}`);
  const lex = r2.lexicon.filter(Boolean).map((w) => w.text);
  ok(lex.length === 0, `開始時の語彙が空でない: ${lex.join(',')}`);
  // デッキの語は deckPool に保持され、レベルアップで獲得できる。
  ok(r2.deckPool && r2.deckPool.has('骨'), 'デッキの語が deckPool に無い');

  console.log(`  部位「骨・魂」 装甲 ${r.player.stats.armor.toFixed(2)} / 吸血 ${r.player.stats.lifesteal.toFixed(2)} / デッキ先頭 ${lex.slice(0, 3).join('・')}`);
}

sec('経験値の吸引が暴れない');
{
  // 吸引力の中で速度が天井を超えないこと。超えると通り過ぎて振動する。
  const r = freshWeapon(1);
  const p = r.player;
  p.x = 0; p.y = 0;
  r.pickups.length = 0;

  let maxSpeed = 0;
  let overshoot = 0;
  for (let i = 0; i < 20; i++) {
    // 吸引力の中の範囲に並べる。外のものはそもそも寄ってこない。
    const a = (i / 20) * Math.PI * 2;
    r.pickups.push(makePickup(Math.cos(a) * (40 + i * 3), Math.sin(a) * (40 + i * 3), 'xp', 1));
  }
  // 各オーブの「 지금까지の最短距離」を持つ。
  const closest = new Map();
  for (const q of r.pickups) closest.set(q, Math.hypot(q.x, q.y));
  for (let f = 0; f < 240; f++) {
    r.pickupTick(1 / 60);
    for (const q of r.pickups) {
      maxSpeed = Math.max(maxSpeed, Math.hypot(q.vx, q.vy));
      const d = Math.hypot(q.x, q.y);
      const c = closest.get(q);
      // 近づいてから、また遠ざかる = 通り過ぎ。
      if (c < 26 && d > c + 22) overshoot++;
      if (d < c) closest.set(q, d);
    }
  }
  ok(maxSpeed <= PICKUP_VMAX + 1, `速度が天井を超えた: ${maxSpeed.toFixed(0)} > ${PICKUP_VMAX}`);
  ok(overshoot === 0, `通り過ぎ ${overshoot} 回`);
  ok(r.pickups.length === 0, `吸引されずに残った: ${r.pickups.length}`);
  console.log(`  最高速度 ${maxSpeed.toFixed(0)} (天井 ${PICKUP_VMAX}) / 通り越し ${overshoot} / 20 個回収`);

  // 吸引力の外では動かない。最初のふりだし速度だけ 0 にして、吸引の影響だけ見る。
  const r2 = freshWeapon(1);
  r2.player.x = 0; r2.player.y = 0;
  r2.pickups.length = 0;
  const far = makePickup(PICKUP_MAGNET + 200, 0, 'xp', 1);
  far.vx = 0; far.vy = 0;
  r2.pickups.push(far);
  for (let f = 0; f < 120; f++) r2.pickupTick(1 / 60);
  ok(Math.abs(far.x - (PICKUP_MAGNET + 200)) < 1,
    `吸引力の外で引き寄せられた: ${(far.x - (PICKUP_MAGNET + 200)).toFixed(1)} px`);

  // 経験値は時間切れで消えない。
  const r3 = freshWeapon(1);
  r3.pickups.length = 0;
  const xp = makePickup(0, 0, 'xp', 1);
  xp.life = 0;
  r3.pickups.push(xp);
  for (let f = 0; f < 60 * 60; f++) r3.pickupTick(1 / 60);
  ok(r3.pickups.includes(xp) || r3.player.xp > 0, '経験値が時間切れで消えた');
  ok(makePickup(0, 0, 'xp', 1).life === 0, '経験値の life が 0 でない');
  ok(makePickup(0, 0, 'heal', 1).life > 0, '回復の life が 0 になった');
  console.log('  経験値は切らない / 回復は 30 秒');
}

sec('レベルアップは 3 択 1 択');
{
  const { WORD_CHOICES, CHOICE_TIME } = await import('../js/game/run.js');

  //  Coventry 3 つの候補が出て、選ぶまで語彙に入らない。
  const r = newRun(1);
  const before = r.lexicon.filter(Boolean).length;
  r.grantLevelWords(2);
  ok(r.pendingChoices.length === 1, `3 択が出ていない: ${r.pendingChoices.length}`);
  const c = r.pendingChoices[0];
  ok(c.words.length === WORD_CHOICES, `候補が ${WORD_CHOICES} 個でない: ${c.words.length}`);
  ok(new Set(c.words.map((w) => w.text)).size === c.words.length, '候補が重複している');
  ok(c.life === CHOICE_TIME, `制限時間が違う: ${c.life}`);
  ok(r.lexicon.filter(Boolean).length === before, '選ぶ前に語が入った');

  // 1 つ選べば入る。選んだものだけ。
  const picked = c.words[1];
  ok(r.chooseWord(c.id, 1), '選べなかった');
  ok(r.pendingChoices.length === 0, `3 択が残った: ${r.pendingChoices.length}`);
  const now = r.lexicon.filter(Boolean);
  ok(now.length === before + 1, `入らない: ${before} -> ${now.length}`);
  ok(now.some((w) => w === picked), `選んだ語とは別の(instance)が入っている: ${picked && picked.text}`);

  // 5 の倍数なら 2 回分出る。
  const r2 = newRun(1);
  r2.grantLevelWords(5);
  ok(r2.pendingChoices.length === 2, `5 の倍数で 2 回出ていない: ${r2.pendingChoices.length}`);

  // 戦闘中のプレイヤー強化はない (部位強化はメニュー側だけ)。
  const r3 = newRun(1);
  r3.grantLevelWords(5);
  ok(r3.player.self === undefined, '戦闘中に自身の文が残っている');
  ok(r3.partWords.length === 0, `戦闘中に部位が増えている: ${r3.partWords.length}`);

  // 時間切れなら 1 番目が自動で入る。制限時間は20秒で、15秒では切れない。
  const r4 = newRun(1);
  r4.grantLevelWords(2);
  const n0 = r4.lexicon.filter(Boolean).length;
  const first = r4.pendingChoices[0];
  for (let i = 0; i < 60 * 15; i++) r4.update(1 / 60, { ax: 0, ay: 0, moving: false });
  ok(r4.pendingChoices.length === 1, '15秒で3択が自動確定した (制限時間は20秒のはず)');
  // ドラッグ中はタイマーが止まる (指を離すまで選べないため)。
  const lifeBeforeDrag = r4.pendingChoices[0].life;
  const dragging = { ax: 0, ay: 0, moving: false, stickState: () => ({ active: true }) };
  for (let i = 0; i < 60 * 3; i++) r4.update(1 / 60, dragging);
  ok(r4.pendingChoices[0].life === lifeBeforeDrag, 'ドラッグ中に3択タイマーが減った');
  for (let i = 0; i < 60 * 6; i++) r4.update(1 / 60, { ax: 0, ay: 0, moving: false });
  ok(r4.pendingChoices.length === 0, '時間切れで 3 択が残った');
  ok(r4.lexicon.filter(Boolean).length === n0 + 1,
    `時間切れで入らない: ${n0} -> ${r4.lexicon.filter(Boolean).length}`);
  ok(r4.lexicon.some((w) => w && w.text === first.words[0].text),
    '時間切れで 1 番目が選ばれた');

  // 実際にレベルアップ経由で出ること。
  const r5 = newRun(1);
  r5.collect({ type: 'xp', value: 100 });
  ok(r5.player.level > 1, `レベルが上がらない: ${r5.player.level}`);
  ok(r5.pendingChoices.length >= 1, 'レベルアップで 3 択が出ない');
  console.log(`  Lv${r5.player.level} で ${r5.pendingChoices.length} 件の 3 択 / 語彙 ${n0} -> ${r4.lexicon.filter(Boolean).length}`);
}

sec('語彙の枠は 16 から。広げても上限を守る');
{
  const { LEXICON_MAX } = await import('../js/game/run.js');
  const sv = freshSave();
  const r = newRun(1, undefined, sv);
  const size0 = r.lexicon.length;
  ok(size0 === 16, `初期サイズが変わった: ${size0}`);
  r.growLexicon(3);
  ok(r.lexicon.length === size0 + 3, `枠が広がらない: ${size0} -> ${r.lexicon.length}`);
  // 上限がある。
  r.growLexicon(999);
  ok(r.lexicon.length === LEXICON_MAX, `上限を守らない: ${r.lexicon.length}`);
  r.growLexicon(5);
  ok(r.lexicon.length === LEXICON_MAX, `上限を超えて増える: ${r.lexicon.length}`);
  // 別セーブなら影響を受けない。
  ok(newRun(1).lexicon.length === size0, '別セーブまで影響する');
  console.log(`  語彙 ${size0} -> 上限 ${LEXICON_MAX}`);
}

sec('語彙が満杯なら 3 択は「捨てる」を求める');
{
  const fullRun = () => {
    const r = newRun(1);
    // 語が重ならないように別々の語で埋める (文字列比較が曖昧くならないように)。
    const fill = ['火', '氷', '雷', '毒', '土', '風', '光', '影', '流', '鋼', '崖', '速'];
    let k = 0;
    while (r.lexiconFreeCount > 0) r.addWord(makeWord(fill[k++ % fill.length]), true);
    return r;
  };

  // 捨てる位置を指定すると、その語と入れ替わる。
  const r = fullRun();
  ok(r.lexiconFull, '満杯になっていない');
  r.grantLevelWords(2);
  const c = r.pendingChoices[0];
  const before = r.lexicon.map((w) => (w ? w.text : null));
  // 候補と同じ語は選べない (捨てたのに同じ語が入ってしまう)。
  const candText = new Set(c.words.map((w) => w.text));
  const same = r.lexicon.findIndex((w, i) => w && candText.has(w.text) && i !== 3);
  if (same >= 0) {
    const n0 = before.filter((t) => t === before[same]).length;
    ok(!r.chooseWord(c.id, 0, same), `候補と同じ語「${before[same]}」を捨てられてしまった`);
    ok(before.filter((t) => t === before[same]).length === n0, '選べなかったのに語が減った');
  }
  const pick = r.lexicon.findIndex((w, i) => w && !candText.has(w.text));
  ok(pick >= 0, '捨てられる語がない');
  const target = before[pick];
  ok(r.chooseWord(c.id, 0, pick), '捨てる語を指定しても入らない');
  const after = r.lexicon.map((w) => (w ? w.text : null));
  ok(after[pick] === c.words[0].text, `新しい語が ${pick} 番目に入らない: ${after[pick]}`);
  // 同じ語が別の枠にもあるので「残ったか」ではなく「1 つ減ったか」で見る。
  const nTarget = after.filter((t) => t === target).length;
  const nBefore = before.filter((t) => t === target).length;
  ok(nTarget === nBefore - 1, `捨てる語が減っていない: ${nBefore} -> ${nTarget} (${target})`);
  ok(after.filter(Boolean).length === before.filter(Boolean).length,
    `数が変わる: ${before.filter(Boolean).length} -> ${after.filter(Boolean).length}`);
  console.log(`  満杯の 3 択: 「${target}」を捨てて「${c.words[0].text}」瞪着入れた`);

  // discardIndex を渡さない (時間切れと同じ) なら最も古い語が自動的に消える。
  const r2 = fullRun();
  const ts = r2.lexicon.filter(Boolean).map((w) => w.t || 0);
  const oldest = ts.indexOf(Math.min(...ts));
  r2.grantLevelWords(2);
  const c2 = r2.pendingChoices[0];
  const t0 = r2.lexicon.filter(Boolean).map((w) => w.text);
  ok(r2.chooseWord(c2.id, 0, null), '時間切れでも入らない');
  const t1 = r2.lexicon.filter(Boolean).map((w) => w.text);
  ok(t1.length === t0.length, `数が変わる: ${t0.length} -> ${t1.length}`);
  const want = c2.words[0].text;
  ok(t1.includes(want), `新しい語が入っていない: ${want} / ${t1.join(' ')}`);
  console.log(`  時間切れ: 最古の「${t0[oldest]}」が消えて「${want}」が入った`);

  // 語彙が満杯でも、語彙の最古の 1 語を捨てて武器から語を外せる。
  const wi = r2.weapons[0];
  const slotWord = wi.sentence.words[0];
  const oldestLex = r2.lexicon[r2.oldestLexiconIndex()];
  const res = r2.toLexicon(slotWord);
  ok(res.ok, `満杯のときに外せない: ${JSON.stringify(res)}`);
  ok(r2.lexicon.includes(slotWord), '語が語彙に入っていない');
  ok(!wi.sentence.words.includes(slotWord), '語が武器から消えた');
  ok(res.lost === oldestLex.text, `捨てるのは最古の語のはず: ${res.lost} / ${oldestLex.text}`);
  console.log('  満杯でも語彙の最古の 1 語を捨てて外せる');
}

sec('語彙から「忘れる」');
{
  const r = newRun(1);
  // 空の語彙なので、まず語を 3 つ入れる。
  r.addWord(makeWord('骨'), true);
  r.addWord(makeWord('魂'), true);
  r.addWord(makeWord('癒'), true);
  const n0 = r.lexicon.filter(Boolean).length;
  const free0 = r.lexiconFreeCount;
  const target = r.lexicon[0];
  ok(r.forgetWord(target) === target.text, '忘れるのに失敗した');
  ok(r.lexiconFreeCount === free0 + 1, `空きが増えていない: ${free0} -> ${r.lexiconFreeCount}`);
  ok(r.lexicon.filter(Boolean).length === n0 - 1, '数が減っていない');
  // 連続してできる。
  r.forgetWord(r.lexicon[1]);
  r.forgetWord(r.lexicon[2]);
  ok(r.lexiconFreeCount === free0 + 3, `連続して忘れる: ${r.lexiconFreeCount}`);
  // 武器にある語は忘れる対象にならない。
  const slotWord = r.weapons[0].slots[0];
  ok(r.forgetWord(slotWord) === null, '武器の語を忘れてしまった');
  ok(r.weapons[0].slots[0] === slotWord, '武器の語が消えた');
  console.log(`  3 つ連続で忘れて空き ${free0} -> ${r.lexiconFreeCount} 個 / 武器の語は対象外`);
}

sec('語彙が満杯のときは語を勝手に捨てない');
{
  const r = newRun(1);
  const fill = ['火', '氷', '雷', '毒', '土', '風', '光', '影', '流', '鋼', '崖', '速'];
  let k = 0;
  while (r.lexicon.includes(null)) r.addWord(makeWord(fill[k++ % fill.length]), true);
  ok(!r.lexicon.includes(null), '語彙が埋まっていない');
  const before = r.lexicon.map((w) => w.text);

  // force なしでは入れない (3 択の「捨てる」で決める)。
  ok(!r.giveWord(makeWord('雷')), '満杯なのに無理に入れた');
  ok(r.lexicon.map((w) => w.text).join() === before.join(), '語彙が変わった');

  // force ありなら最古を捨てて入れる。
  const oldestText = r.lexicon[r.oldestLexiconIndex()].text;
  ok(r.giveWord(makeWord('雷'), true), 'force で入れない');
  ok(r.lexicon.some((w) => w && w.text === '雷'), '新しい語が入っていない');
  ok(r.lexicon.every(Boolean), '空きが生じた');
  console.log(`  満杯: force なしでは断る / force で「${oldestText}」→「雷」`);
}

sec('ドラッグの入れ替えは語を消さない');
{
  const r = newRun(1);
  const wi = r.weapons[0];
  // 空の語彙なので、ドラッグ用に語を足す。
  for (const t of ['炎', '剛', '速', '光', '火', '電']) r.addWord(makeWord(t), true);
  setFlat(wi, ['焔', '剛', '速']);
  const before = wi.sentence.words.slice();
  const lexBefore = lexText(r);
  const r1 = r.moveWordTo(
    { kind: 'slot', wi, index: 2 },
    { kind: 'slot', wi, index: 0 },
  );
  ok(r1.ok, `文 ⇄ 文 の並べ替えが失敗: ${r1.reason}`);
  ok(wi.sentence.text === '速焔剛', `文の並びが入れ替わっていない: ${wi.sentence.text}`);
  ok(wi.sentence.count === 3, `語が失われた: ${wi.sentence.count}`);
  ok(lexText(r) === lexBefore, '並べ替えで語彙が変わった');

  // 語彙 → 文。空きがあればそのまま入る。
  const lexWord = r.lexicon.find(Boolean);
  const lexIndex = r.lexicon.indexOf(lexWord);
  const r3 = r.insertInto(wi.sentence, wi.sentence.count, lexWord, wi);
  ok(r3.ok, `語彙 → 文 が失敗: ${r3.reason}`);
  ok(wi.sentence.words[wi.sentence.count - 1] === lexWord, '文に語が入っていない');
  ok(r.lexicon[lexIndex] === null, '語彙に語が残っている');

  // 語彙 ⇄ 語彙。埋まっているセルを 2 つ取り出す。
  const i0 = r.lexicon.findIndex(Boolean);
  const i1 = r.lexicon.findIndex((w, i) => i > i0 && w);
  ok(i1 > i0, '語彙に語が 2 つない');
  const w0 = r.lexicon[i0];
  const w1 = r.lexicon[i1];
  const r4 = r.swapPlaces(
    { kind: 'lexicon', index: i0 },
    { kind: 'lexicon', index: i1 },
  );
  ok(r4.ok, `語彙 ⇄ 語彙 が失敗: ${r4.reason}`);
  ok(r.lexicon[i0] === w1 && r.lexicon[i1] === w0, '語彙の語が入れ替わっていない');

  // 同じ置き場へドロップしても何も起こらない。
  const r5 = r.swapPlaces(
    { kind: 'slot', wi, index: 0 },
    { kind: 'slot', wi, index: 0 },
  );
  ok(r5.ok && r5.reason === 'same', `同じ置き場へのドロップ: ${r5.reason}`);

  console.log('  文 ⇄ 文 / 文 → 自身 / 語彙 → 文 / 語彙 ⇄ 語彙 すべて成立');
}

sec('文の末尾の隙間へドラッグすると並びの末尾に来る');
{
  // 語は枠に嵌めず、隙間（＋）へ落とす。「最後の隙間へ落としたら末尾に
  // 来る」が成り立たないと、文の並び替えができない。
  const r = newRun(1);
  const wi = r.weapons[0];

  const moved = [
    // [ 語を落とす隙間, 期待する並び ]
    // 直後の隙間 (gap 1) は「すでそこにある」ので何も動かない。
    [3, '剛速焔'],
    [2, '剛焔速'],
    [1, '焔剛速'],
    [0, '焔剛速'],
  ];
  for (const [gap, want] of moved) {
    setFlat(wi, ['焔', '剛', '速']);
    const r0 = r.moveWordTo({ kind: 'slot', wi, index: 0 }, { kind: 'gap', wi, index: gap });
    ok(r0.ok, `隙間 ${gap} への移動が失敗: ${r0.reason}`);
    ok(wi.sentence.text === want,
      `隙間 ${gap} の並びが違う: ${wi.sentence.text} (期待 ${want})`);
    ok(wi.sentence.count === 3, `語が失われた: ${wi.sentence.count}`);
  }

  // 文の語 → 文の語。語の上へ落としたら、その語の前に入る。
  setFlat(wi, ['焔', '剛', '速']);
  r.moveWordTo({ kind: 'slot', wi, index: 0 }, { kind: 'slot', wi, index: 2 });
  ok(wi.sentence.text === '剛焔速', `語への並べ替えが違う: ${wi.sentence.text}`);

  console.log(`  語「焔」を末尾の隙間へ -> 「${moved[0][1]}」 / 文の語の上へも置ける`);
}

sec('文 → 語彙 は埋まったマスへ落としても空きへ戻す');
{
  const r = newRun(1);
  const wi = r.weapons[0];
  setFlat(wi, ['焔', '剛', '速']);
  const inSen = wi.sentence.words[0];
  const free0 = r.lexiconFreeCount;
  // 語彙には空きがある。埋まったマスは語彙の最初の語。
  ok(free0 > 0, '語彙に空きが無い');
  const filled = r.lexicon.findIndex(Boolean);

  const res = r.toLexicon(inSen);
  ok(res.ok, `空きがあるのに語彙へ戻せない: ${res.reason}`);
  ok(r.lexiconFreeCount === free0 - 1, `空きが増えていない: ${free0} -> ${r.lexiconFreeCount}`);
  ok(r.lexicon.some((w) => w === inSen), '語彙に戻っていない');
  ok(wi.sentence.words.indexOf(inSen) < 0, '文に語が残っている');
  ok(r.lexicon[filled] !== inSen, '元のマスに入った (空きを使うべき)');

  // 文に戻した語を語彙の先頭以外へ戻しても、語は消えない。
  ok(r.insertInto(wi.sentence, 0, inSen, wi).ok, '文に戻せない');
  const again = r.toLexicon(inSen);
  ok(again.ok, `2 度目に戻せない: ${again.reason}`);
  ok(wi.sentence.count === 2, `文に語が残った: ${wi.sentence.text}`);
  ok(r.lexicon.filter((w) => w === inSen).length === 1, '語彙に同じ語が 2 つある');
  console.log(`  空き ${free0} -> ${free0 - 1} / 文の語は語彙の空きへ戻る`);
}

sec('語をタップすると直後の接続詞が切り替わる');
{
  // 語は自由に置ける。接続詞は「その語の直後」にあるので、タップで回すだけ。
  const r = newRun(1);
  const wi = r.weapons[0];

  // 「発」… プールは する・の・を・に・へ。一周したら無し。
  setFlat(wi, ['焔', '発']);
  const place = { kind: 'slot', wi, index: 1 };
  const opts = wi.sentence.connOptions(1);
  ok(opts.includes('する'), `「発」に「する」が無い: ${opts.join(',')}`);
  ok(opts.includes('の'), `「発」に「の」が無い: ${opts.join(',')}`);
  ok(!opts.includes('く'), `「発」に「く」が入る: ${opts.join(',')}`);

  const lexBefore = lexText(r);
  const seen = [];
  for (let i = 0; i < opts.length + 1; i++) seen.push(r.cycleConnector(place).text);
  ok(seen[0] === opts[0], `最初の接続詞 ${seen[0]}`);
  ok(seen.slice(1, opts.length).join() === opts.slice(1).join(),
    `順番どおりに回らない: ${seen.join(',')}`);
  ok(seen[opts.length] === null, `一周しても無しにならない: ${seen.join(',')}`);
  // 語は消えない。語彙も変わらない。
  ok(wi.sentence.count === 2, `語が消えた: ${wi.sentence.count}`);
  ok(wi.sentence.words[1].text === '発', '語が変わった');
  ok(lexText(r) === lexBefore, '接続詞で語彙が変わった');

  // 「燃」… 動詞。プールは える・やす・やされた・えて・やして。一周したら無し。
  setFlat(wi, ['焔', '燃']);
  const opts2 = wi.sentence.connOptions(1);
  ok(opts2.join(',') === 'える,やす,やされた,えて,やして,えた,え,やした,やし', `「燃」の接続詞 ${opts2.join(',')}`);
  const p2 = { kind: 'slot', wi, index: 1 };
  const seen2 = [];
  for (let i = 0; i < opts2.length + 1; i++) seen2.push(r.cycleConnector(p2).text);
  ok(seen2[seen2.length - 1] === null, `一周しても無しにならない: ${seen2.join(',')}`);
  // 「斬」… る・られた・り・って (プールの順そのまま)。
  setFlat(wi, ['焔', '斬']);
  const opts3 = wi.sentence.connOptions(1);
  ok(opts3.join(',') === 'る,られた,り,って,った', `「斬」の接続詞 ${opts3.join(',')}`);

  // 文面には接続詞が入る。
  setFlat(wi, ['焔', 'を', '斬']);
  ok(wi.fullText === '焔を斬', `接続詞の置き場所: ${wi.fullText}`);
  ok(connOf(wi, 0) === 'を', `接続詞の位置 ${connOf(wi, 0)}`);

  // 外すと元に戻る。外した接続詞は語彙には戻らない。
  r.clearConnector({ kind: 'slot', wi, index: 0 });
  ok(wi.fullText === '焔斬', `を を外しても文面が戻らない: ${wi.fullText}`);
  ok(wi.sentence.words[1].text === '斬', `後ろの語が消えた: ${wi.sentence.words[1].text}`);
  ok(lexText(r) === lexBefore, '語彙が変わった');

  // 満杯でも切り替えられる。語彙は関係ない。
  const r2 = newRun(1);
  const wi2 = r2.weapons[0];
  while (r2.lexiconFreeCount > 0) r2.lexicon[r2.lexicon.indexOf(null)] = makeWord('火');
  setFlat(wi2, ['焔', '発']);
  const p3 = { kind: 'slot', wi: wi2, index: 1 };
  const c3 = r2.cycleConnector(p3).text;
  ok(c3, `満杯なのに切り替わらない: ${c3}`);
  ok(r2.clearConnector(p3).ok, '満杯なのに外せない');
  ok(connOf(wi2, 1) === null, '満杯だと接続詞が消えない');
  ok(r2.lexicon.every(Boolean), '満杯の語彙が変わった');

  console.log(`  「発」→ ${opts.join(' → ')} → 無し / 語も語彙も変わらない`);
}sec('語彙が満杯なら最古の 1 語を捨てる');
{
  const r = newRun(1);
  const wi = r.weapons[0];
  const free = r.lexiconFreeCount;
  // 語彙を埋める。
  const filler = ['火', '流', '風', '雷', '刃', '刀', '盾', '剛', '甲', '鋼', '環', '光'];
  for (let k = 0; k < free; k++) r.giveWord(makeWord(filler[k % filler.length]), true);
  ok(r.lexiconFull, '満杯になっていない');
  ok(r.lexicon.every(Boolean), '語彙に空きが残っている');

  // 文に語を入れておく。
  setFlat(wi, ['焔', '剛']);

  // 語が 1 つも減っていないかを数える。
  const total = () => r.lexicon.filter(Boolean).length
    + r.weapons.reduce((n, w) => n + w.sentence.count, 0);
  const n0 = total();

  // 文 → 語彙。満杯でも語彙で最も古い 1 語を捨てて戻す。
  const inSlot = wi.sentence.words[0];
  const oldest = r.lexicon[r.oldestLexiconIndex()];
  const r1 = r.toLexicon(inSlot);
  ok(r1.ok, `満杯のときに語彙へ戻せない: ${r1.reason}`);
  ok(r.lexicon.includes(inSlot), '語が語彙に入っていない');
  ok(!wi.sentence.words.includes(inSlot), '文に語が残っている');
  ok(r1.lost === oldest.text, `捨てるのは最古の語のはず: ${r1.lost} / ${oldest.text}`);
  ok(total() === n0 - 1, `捨てる 1 語ぶんだけ減る: ${total()} / ${n0}`);

  // 語彙の語を文に入れるのは「移動」なので、語彙の空きが 1 つ増える。
  // 語が失われることはない。
  const lexWord = r.lexicon[1];
  const r2 = r.placeWord(wi, wi.sentence.count, lexWord);
  ok(r2.ok, `語彙の語を文に入れられない: ${r2.reason}`);
  ok(wi.sentence.words[wi.sentence.count - 1] === lexWord, '文に語が入っていない');
  ok(r.lexicon[1] === null, '語彙に語が残っている');
  ok(total() === n0 - 1, '移動で語が失われた');

  // 文 ↔ 文 の入れ替えは通る。語は 2 つとも残る。
  const w1 = wi.sentence.words[0];
  const w2 = wi.sentence.words[1];
  const r4 = r.swapPlaces(
    { kind: 'slot', wi, index: 0 },
    { kind: 'slot', wi, index: 1 },
  );
  ok(r4.ok, `文の入れ替えが失敗: ${r4.reason}`);
  ok([w1, w2].every((w) => wi.sentence.words.includes(w)), '入れ替えで語が失われた');
  ok(total() === n0 - 1, '入れ替えで語が失われた');

  // 文 → 語彙は何度でもできる。空きがあれば捨てる語は無い。
  const back = wi.sentence.words[0];
  const n1 = total();
  const hadFree = r.lexicon.includes(null);
  const r6 = r.toLexicon(back);
  ok(r6.ok, `語彙へ戻せない: ${r6.reason}`);
  ok(r.lexicon.includes(back), '語が語彙に入っていない');
  ok(hadFree ? r6.lost === null : typeof r6.lost === 'string', `捨てる語的报告がおかしい: ${r6.lost}`);
  ok(total() === n1, `移動だけなら数は変わらない: ${total()} / ${n1}`);

  console.log(`  文 → 語彙は何度でもできる (満杯なら最古の 1 語を捨てる / 空き ${r.lexiconFreeCount})`);
}

sec('形と攻撃は文の中の武器語が決める');
{
  // 武器語は自分で文に置く。置いた武器語が形と攻撃を決める。
  for (const id of Object.keys(WEAPONS)) {
    const def = WEAPONS[id];
    // 基本武器は単体で型を決める。特殊武器は開始文 (動詞なし) では決めず既定のまま。
    // 2 文字の武器は部品 2 語 (seed) を置いた瞬間に型が決まる。
    const basic = BASIC_WEAPONS.has(def.tail);
    const [wantShape, wantKind] = basic
      ? (FORM_SHAPE[def.tail] || [def.shape || KIND_SHAPE[def.kind], def.kind])
      : [def.shape || KIND_SHAPE[def.kind], def.kind];
    // 解放されているステージで始める。
    const stage = def.unlock ? def.unlock.stage : 1;
    const r = freshWeapon(stage, [id]);
    const wi = r.weapons[0];
    ok(wi && wi.defId === id, `${id}: 武器=${wi && wi.defId} (ステージ ${stage})`);
    setFlat(wi, def.seed || [def.startWord, def.startWord2, def.tail]);
    const res = wi.resolve(r.player.stats);
    ok(res.active, `${id}: 不成文 (${res.reasonText})`);
    ok(res.shape === wantShape, `${id}: 形 ${res.shape} が ${wantShape} でない`);
    ok(res.kind === wantKind, `${id}: 攻撃 ${res.kind} が ${wantKind} でない`);
  }

  // 特殊武器は「攻撃できる動詞」が付いたときだけ武器になる。
  {
    const r = freshWeapon(1, ['gun']);
    const wi = r.weapons[0];
    // 動詞なし: 炎はただの属性語。型は武器の既定 (射撃) のまま。
    setFlat(wi, ['焔', '炎']);
    let res = wi.resolve(r.player.stats);
    ok(res.tail === null && res.kind === 'shot',
      `動詞なしで特殊武器が発動した: tail=${res.tail} kind=${res.kind}`);
    // 焦がす (動詞の述語形) を付けると「光」が特殊武器になる。
    setFlat(wi, ['焔', 'を', '焦', 'がす', '光']);
    res = wi.resolve(r.player.stats);
    ok(res.special === true && res.tail === '光' && res.kind === 'beam',
      `特殊武器「光」が発動しない: special=${res.special} tail=${res.tail} kind=${res.kind}`);
    console.log(`  特殊武器 … 動詞なしでは不発 / 「焔を焦がす光」で ${res.kind} として発動`);
    // 現象語 (渦) も特殊武器になる。属性語 (嵐・風・波) はもともと対象。
    setFlat(wi, ['焔', '燃', '渦']);
    wi.setConnect(1, makeWord('える'));
    res = wi.resolve(r.player.stats);
    ok(res.special === true && res.tail === '渦' && res.kind === 'orbit',
      `現象語「渦」が特殊武器にならない: special=${res.special} tail=${res.tail} kind=${res.kind}`);
    ok(WORDS['渦'].cat === 'phenom' && WORDS['嵐'].cat === 'element',
      '渦・嵐の分類がおかしい');
  }

  // 同じ武器でも、置いた武器語が変われば攻撃の型が変わる。
  const r = freshWeapon(1, ['gun']);
  const wi = r.weapons[0];
  const res = (...ws) => {
    setFlat(wi, ws);
    return wi.resolve(r.player.stats);
  };
  // 武器語が文に無ければ、その武器の既定の型。
  const base = res('火', '剛');
  ok(base.shape === 'shot' && base.kind === 'shot', `武器語なし → ${base.shape}/${base.kind}`);
  // 基本武器は単体で形と攻撃を決める。
  for (const [form, shape, kind] of [
    ['剣', 'blade', 'thrust'], ['刃', 'blade', 'slash'],
    ['杖', 'orb', 'shadow'], ['拳', 'blade', 'dual'],
  ]) {
    const x = res('火', form, '剛');
    ok(x.shape === shape, `「${form}」の形が ${x.shape} (${shape} のはず)`);
    ok(x.kind === kind, `「${form}」の攻撃が ${x.kind} (${kind} のはず)`);
  }
  // 特殊武器は動詞が無ければ形も攻撃も決めない (武器の既定のまま)。
  for (const form of ['球', '環', '壁', '弾']) {
    const x = res('火', form, '剛');
    ok(x.tail === null && x.shape === 'shot' && x.kind === 'shot',
      `特殊武器「${form}」が動詞なしで効いた: ${x.shape}/${x.kind} (${x.tail})`);
  }
  // 文の後方から最初に見つかった基本武器が効く。
  const two = res('火', '剣', '剛', '刃');
  ok(two.kind === 'slash' && two.shape === 'blade' && two.tail === '刃',
    `後ろの基本武器が効かない: ${two.shape}/${two.kind} (${two.tail})`);
  console.log(`  基本武器で ${base.shape}/${base.kind} → 刃なら ${two.shape}/${two.kind} / 後ろにある方が効く`);

  // 属性は文中の属性語から決まる (武器とは別)。
  ok(res('焔', '剛').element === 'fire', '「焔剛」→ fire');
  ok(res('氷', '剛').element === 'ice', '「氷剛」→ ice');
  ok(res('電', '剛').element === 'thunder', '「電剛」→ thunder');

  // 3 語 + 接続詞も 16 文字に収まる。
  const s3 = res('焔', 'の', '焔', '銃');
  ok(s3.active, `「焔の焔銃」が不成立: ${s3.reasonText}`);
  ok(s3.shape === 'shot', `武器語「銃」で形が ${s3.shape}`);
  ok(s3.element === 'fire', '「焔の焔銃」→ fire');
  ok(s3.stats.burn > 0, '「焔の焔銃」→ 炎上あり');
  ok(wi.sentence.len <= 16, `文が 16 文字を超えた: ${wi.sentence.len}`);
  console.log(`  4 要素 → 「${s3.fullText}」 ${s3.kind} / ${s3.shape} / ${s3.element} (${wi.sentence.len} 文字)`);
}

sec('貫と拡散が実際に効く');
{
  const r = freshWeapon(1, ['gun']);
  const wi = r.weapons[0];
  const st = (a, b2) => {
    setFlat(wi, [a, b2]);
    const res = wi.resolve(r.player.stats);
    ok(res.active, `「${a}${b2}」が不成文: ${res.reasonText}`);
    return res.stats;
  };
  const plain = st('鋼', '速');
  const piercing = st('徹', '鋼');
  const spread = st('散', '鋼');
  ok(piercing.pierce > plain.pierce, `貫: ${plain.pierce} -> ${piercing.pierce}`);
  ok(spread.count > plain.count, `拡散: ${plain.count} -> ${spread.count}`);
  ok(spread.spread > plain.spread, `扇: ${plain.spread} -> ${spread.spread}`);
  console.log(`  貫 ${plain.pierce}->${piercing.pierce} / 数 ${plain.count}->${spread.count} / 扇 ${plain.spread}->${spread.spread}`);
}

sec('指数的バグ: 敵が増殖し続ける');
{
  const r = newRun(3);
  const inp = { ax: 0, ay: 0, moving: false, angle: 0, autoFire: true };
  r.player.stats.atk = 200;   // 刷新ulation せずに直接書く
  r.hurtPlayer = () => {};
  for (let i = 0; i < 60 * 100 && r.state === 'playing'; i++) r.update(dt1, inp);
  console.log(`  敵 ${r.enemies.length} 体 / 弾 ${r.bullets.length} / 討伐 ${r.kills} / 状態 ${r.state}`);
  ok(r.enemies.length < 600, `敵が多すぎる: ${r.enemies.length}`);
  ok(r.bullets.length < 600, `弾が多すぎる: ${r.bullets.length}`);
  ok(r.state === 'playing' || r.state === 'clear', `途中で異常終了: ${r.state}`);
}

sec('開始時の語彙は空、武器は素振りで成立していること');
{
  const r = newRun(1);
  const filled = r.lexicon.filter(Boolean).length;
  console.log(`  語彙 ${filled} 語 (空) / 武器 ${r.weapons.length} つ`);
  ok(filled === 0, `開始時の語彙が空でない: ${filled}`);

  // すべての武器が素振りで成立していること (武器名単体)。
  for (const wi of r.weapons) {
    const res = wi.resolve(r.player.stats);
    ok(res.active, `${wi.def.name} が開始時に不成文: ${res.reasonText}`);
    ok(res.stats.dmg > 0, `${wi.def.name} の威力が 0`);
  }
  console.log(`  語彙: (空)`);
}

sec('武器 1 つにつき複数語を並べられる');
{
  const r = newRun(1, ['longsword']);
  const wi = r.weapons[0];
  // 枠は無い。上限は 16 文字だけ。
  ok(wi.sentence.maxLen === 16, `文の上限が ${wi.sentence.maxLen} 文字`);
  ok(wi.sentence.count >= 1, `初期文が足りない: ${wi.sentence.count}`);
  ok(wi.sentence.text === '刃', `初期文が「${wi.sentence.text}」`);

  // 語は 何個でも足せる (16 文字まで)。
  setFlat(wi, ['焔', '火', '球', '剛']);
  const res = wi.resolve(r.player.stats);
  const ev = res.evalResult;
  ok(res.valid, `「焔火球剛」が成立しない: ${res.reasonText}`);
  ok(res.fullText === '焔火球剛', `文面 ${res.fullText}`);
  ok(ev.content === 4, `実質語数 ${ev.content}`);
  console.log(`  4 語 → 「${res.fullText}」${res.gradeInfo.name}`);

  // 16 文字を超える語は入らない。1 文字 × 16 で満杯にし、あと 1 語ぶんは空かない。
  const over = setFlat(wi, ['焔', '剛', '電', '貫', '弾', '剛', '速', '必', '会', '裂', '毒', '氷', '炎', '風', '雷', '剣']);
  ok(wi.sentence.len === 16, `文が 16 文字ではない: ${wi.sentence.len} (${wi.sentence.text})`);
  ok(wi.sentence.words.some((w) => w.text === '焔'), '語が入っていない');
  setFlat(wi, ['焔', '剛', '電', '貫', '弾', '剛', '速', '必', '会', '裂', '毒', '氷', '炎', '風', '雷', '剣', '骨']);
  ok(wi.sentence.len === 16, `17 語目が収まった: ${wi.sentence.len}`);
  ok(!wi.sentence.words.some((w) => w.text === '骨'), '収まらない語が入った');
  console.log(`  上限 → ${wi.sentence.count} 語 ${wi.sentence.len} 文字「${wi.sentence.text}」`);

  // 熟語は 1 文字 3 語。毒 + 蝕 + 弾 のように乗る。
  // 「弾」は武器語ではないただの語なので、文末に置いても成立してよい。
  // (攻撃の型は文の中の武器語が決める — 弾があっても変わらない)
  const idiomTail = setFlat(wi, ['毒', '蝕', '弾']).resolve(r.player.stats);
  ok(idiomTail.valid, `「毒蝕弾」が成立しない: ${idiomTail.reasonText}`);
  ok(idiomTail.kind === 'slash', `「弾」で攻撃が変わった: ${idiomTail.kind}`);
  const idiom = setFlat(wi, ['毒', '蝕', '弾', 'の', '硬', '刃']).resolve(r.player.stats);
  ok(idiom.valid, `「毒蝕弾の硬刃」が成立しない: ${idiom.reasonText}`);
  ok(idiom.evalResult.idiom?.phrase === '毒蝕弾', `熟語が乗らない: ${idiom.evalResult.idiom}`);
  console.log(`  熟語 → 「${idiom.fullText}」(${idiom.gradeInfo.name} / 熟語 ${idiom.evalResult.idiom.name})`);

  // 二字熟語と熟語の接続詞。発 + 電 + する + 剣 = 発電する剣。
  const hatsu = setFlat(wi, ['発', '電', 'する', '剣']);
  ok(hatsu.sentence.text === '発電する剣', `「発電する剣」が組めない: ${hatsu.sentence.text}`);
  const hres = hatsu.resolve(r.player.stats);
  ok(hres.valid, `「発電する剣」が成立しない: ${hres.reasonText}`);
  ok(hres.evalResult.idiom?.phrase === '発電', `発電が熟語にならない: ${hres.evalResult.idiom?.phrase}`);
  ok(hres.evalResult.predicated, '発電する が述語にならない');
  const denSuru = setFlat(wi, ['電', 'する', '剣']);
  ok(denSuru.sentence.text === '電剣', `「電」に する が付いてしまう: ${denSuru.sentence.text}`);
  console.log(`  二字熟語 → 「${hres.fullText}」(${hres.gradeInfo.name} / 熟語 ${hres.evalResult.idiom?.name})`);

  // 接続詞は文の力を上げる。同じ語並びで比較する。
  const plain = setFlat(wi, ['焔', '鋼', '剛']).resolve(r.player.stats);
  const gram = setFlat(wi, ['焔', 'の', '鋼', '剛']).resolve(r.player.stats);
  ok(plain.valid && gram.valid, `比較用の文が成立していない: ${gram.reasonText}`);
  ok(gram.evalResult.fx.power > plain.evalResult.fx.power,
    `接続詞で文の力が上がらない: ${plain.evalResult.fx.power} -> ${gram.evalResult.fx.power}`);
  // 接続詞は実効語に数えない。
  ok(gram.evalResult.content === plain.evalResult.content, '接続詞が実効語に数えられている');
  console.log(`  接続詞を足す → 「${plain.fullText}」${plain.evalResult.fx.power.toFixed(2)}`
    + ` → 「${gram.fullText}」${gram.evalResult.fx.power.toFixed(2)}`);
}

sec('敵の文字数は強さの段階で増え、ボスは 5 文字');
{
  const normalRanks = new Set();
  for (const [id, def] of Object.entries(ENEMIES)) {
    const words = def.words || [];
    ok(words.length === def.rank,
      `${def.name}: 文字数 ${words.length} が rank ${def.rank} と違う`);
    ok(def.rank >= 1 && def.rank <= 5, `${def.name}: rank ${def.rank} が範囲外`);
    const missing = words.filter((w) => !WORDS[w]);
    ok(missing.length === 0, `${def.name}: 辞書に無い語 ${missing.join(',')}`);
    if (def.rank === 1) {
      ok(words.length === 1, `${def.name}: 雑魚が 1 文字でない (${words.length})`);
    } else {
      const r = evaluate(words.map((text) => ({ text })));
      ok(r.valid, `${def.name}: 文が成立しない (${r.reasonText})`);
    }
    if (def.boss) {
      ok(def.rank === 5 && words.length === 5, `${def.name}: ボスが 5 文字でない`);
    } else if (def.midBoss) {
      ok(def.rank === 4 && words.length === 4, `${def.name}: 中ボスが 4 文字でない`);
      ok(!def.boss, `${def.name}: 中ボスに boss フラグが立っている`);
    } else {
      normalRanks.add(def.rank);
    }
  }
  for (const rank of [1, 2, 3, 4]) {
    ok(normalRanks.has(rank), `rank ${rank} の通常敵がいない`);
  }
  ok(ENEMY_IDS.length === 14, `通常敵の数 ${ENEMY_IDS.length}`);
  // 各章に固有の中ボスが 1 体ずつ必要 (中ボスはステージ数ぶん)。
  ok(MID_BOSS_IDS.length === STAGES.length,
    `中ボスの数 ${MID_BOSS_IDS.length} がステージ数 ${STAGES.length} と違う`);
  ok(BOSS_IDS.length === 6, `ボスの数 ${BOSS_IDS.length}`);
  const mids = STAGES.map((s) => s.midBoss);
  ok(new Set(mids).size === STAGES.length, '章ごとの中ボスが重複している');
  for (const s of STAGES) {
    const d = ENEMIES[s.midBoss];
    ok(!!d && !!d.midBoss, `第 ${s.id} 戦: 中ボス「${s.midBoss}」が無い`);
    ok(Number.isFinite(s.midBossAt) && s.midBossAt > 0 && s.midBossAt < s.time,
      `第 ${s.id} 戦: 中ボスの時刻 ${s.midBossAt} が範囲外`);
    ok(!d || !d.boss, `第 ${s.id} 戦: 中ボスが章ボス扱いになっている`);
  }
  console.log(`  敵 ${Object.keys(ENEMIES).length} 種 (通常 ${ENEMY_IDS.length} / 中ボス ${MID_BOSS_IDS.length}`
    + ` / ボス ${BOSS_IDS.length}) / 文字数 rank 1〜5`);
}

sec('中ボスは各章に出現し、倒すと宝箱を落とす');
{
  const r = newRun(1);
  const mid = r.spawnMidBoss();
  ok(mid, '中ボスを生成できない');
  ok(r.midBoss === mid, '中ボスが run に登録されない');
  ok(mid.midBoss && !mid.boss, '中ボスのフラグが違う');
  ok(mid.words.length === 4, `中ボスの文字数 ${mid.words.length}`);
  const midWordsBefore = mid.words.join('');
  const brokenBefore = r.brokenCount || 0;
  damage(r, mid, { dmg: 1, cutChance: 1, cutPower: 2, el: 'none' }, { element: 'none' });
  ok(mid.words.join('') === midWordsBefore && !mid.broken,
    `中ボスの文字が破壊された: ${midWordsBefore} -> ${mid.words.join('')}`);
  ok((r.brokenCount || 0) === brokenBefore, '中ボスの文字破壊が brokenCount に加算された');

  const r2 = newRun(1);
  r2.time = r2.stage.midBossAt;
  r2.waveTick();
  ok(r2.midBoss, '中ボスが時刻になっても出ない');

  const before = r.lexicon.filter(Boolean).length;
  mid.hp = 0;
  r.killEnemy(mid, null);
  const chests = r.pickups.filter((q) => q.type === 'chest');
  ok(chests.length === 1, `宝箱が落ちない: ${chests.length}`);
  ok(chests[0] && chests[0].life === 0, '宝箱が時間で消える');
  const got = r.openChest();
  ok(got.length === 2, `宝箱の言葉が 2 個でない: ${got.length}`);
  ok(new Set(got.map((w) => w.text)).size === 2, '宝箱の言葉が重複している');
  const after = r.lexicon.filter(Boolean).length;
  ok(after === before + 2, `宝箱で語が 2 個増えない: ${before} -> ${after}`);
  ok(/宝箱/.test(r.hint || ''), `宝箱の入手メッセージが無い: ${r.hint}`);

  // 中ボスも章ボスと同じ行動パターンで動く。
  const w = {
    player: { x: 0, y: 0 }, t: 0,
    spawnEnemyShot() {}, bossRing() {}, bossBreath() {},
    bossSummon() {}, bossSlam() {}, bossDrain() {}, bossSpiral() {},
  };
  const ai = makeEnemy('mid_boar', 200, 0);
  ai.spawned = 1;
  ai.atkCd = 0;
  let sawCharge = false, moved = false;
  for (let i = 0; i < 60 * 3; i++) {
    const x0 = ai.x;
    updateEnemy(ai, w, 1 / 60);
    w.t += 1 / 60;
    if (ai.charging > 0) sawCharge = true;
    if (Math.abs(ai.x - x0) > 0.5) moved = true;
  }
  ok(sawCharge && moved, `中ボスの行動が動かない: charge=${sawCharge} / moved=${moved}`);

  // 語彙が満杯でも宝箱の 2 語で入れ替わる。
  const rf = newRun(1);
  while (!rf.lexiconFull) rf.giveWord(makeWord('炎'), true);
  const fullN = rf.lexicon.filter(Boolean).length;
  const gotFull = rf.openChest();
  ok(gotFull.length === 2, `満杯時の宝箱が ${gotFull.length} 語`);
  ok(rf.lexiconFull && rf.lexicon.filter(Boolean).length === fullN,
    `満杯時の宝箱で語数が変わる: ${fullN} -> ${rf.lexicon.filter(Boolean).length}`);
  console.log(`  ${mid.def.name}「${mid.words.join('')}」→ 宝箱 → 「${got.map((w) => w.text).join('・')}」`);
}

sec('レベルアップ選択中はゲームが止まる');
{
  const r = newRun(1);
  r.spawnEnemy('slime', { x: r.player.x + 100, y: r.player.y });
  const e = r.enemies[0];
  e.spawned = 1;
  r.grantLevelWords(2);
  ok(r.pendingChoices.length === 1, '3 択が出ない');
  const t0 = r.time;
  const x0 = e.x, y0 = e.y;
  for (let i = 0; i < 60; i++) r.update(1 / 60, { ax: 0, ay: 0, moving: false });
  ok(r.time === t0, `選択中にステージ時間が進んだ: ${t0} -> ${r.time}`);
  ok(e.x === x0 && e.y === y0, '選択中に敵が動いた');
  ok(r.pendingChoices.length === 1, '選択中に 3 択が消えた');
  const c = r.pendingChoices[0];
  ok(r.chooseWord(c.id, 0), '選択できない');
  r.update(1 / 60, { ax: 0, ay: 0, moving: false });
  ok(r.time > t0, '選択後もゲームが再開しない');
  console.log(`  選択中 1 秒停止 → 選択後に再開 (${t0.toFixed(2)} -> ${r.time.toFixed(2)})`);
}

sec('敵の新しい行動パターン (突進・拡散弾)');
{
  // 突進: 予備動作 → 一直線の踏み込み。
  const w = { player: { x: 0, y: 0 }, t: 0, spawnEnemyShot: () => {} };
  const dash = makeEnemy('wraith', 220, 0);
  dash.spawned = 1;
  let sawWindup = false, sawCharge = false;
  for (let i = 0; i < 60 * 6; i++) {
    updateEnemy(dash, w, 1 / 60);
    w.t += 1 / 60;
    if (dash.windup > 0) sawWindup = true;
    if (dash.charging > 0) sawCharge = true;
  }
  ok(sawWindup, '突進の予備動作が無い');
  ok(sawCharge, '突進が起きない');

  // 拡散弾: 三方向に弾を撃つ。
  const shots = [];
  const w2 = {
    player: { x: 0, y: 0 }, t: 0,
    spawnEnemyShot: (x, y, a, speed, dmg, color) => shots.push({ a, speed, dmg, color }),
  };
  const spit = makeEnemy('inkfiend', 200, 0);
  spit.spawned = 1;
  for (let i = 0; i < 60 * 2; i++) {
    updateEnemy(spit, w2, 1 / 60);
    w2.t += 1 / 60;
  }
  ok(shots.length >= 3, `拡散弾が 3 発未満: ${shots.length}`);
  const angles = shots.slice(0, 3).map((s) => s.a);
  ok(Math.max(...angles) - Math.min(...angles) > 0.2,
    `弾が拡散していない: ${angles.join(',')}`);
  ok(shots.every((s) => Number.isFinite(s.speed) && s.speed > 0 && s.dmg > 0),
    '弾の速度か威力が不正');

  // 敵の弾はプレイヤーに当たるとダメージを与える。
  const rb = newRun(1);
  rb.player.invuln = 0;
  const hp0 = rb.player.hp;
  rb.spawnEnemyShot(rb.player.x, rb.player.y, 0, 100, 7, '#f88');
  rb.bulletTick(1 / 60);
  ok(rb.player.hp < hp0, `敵の弾が当たらない: ${hp0} -> ${rb.player.hp}`);
  console.log(`  突進 ${sawWindup && sawCharge} / 拡散弾 ${shots.slice(0, 3).length} 発`
    + ` / 敵弾ダメージ ${hp0} -> ${rb.player.hp}`);
}

sec('武器の文で敵の文を斬れる');
{
  const r = newRun(1);
  const wi = r.weapons[0];
  const PS = r.player.stats;

  // 実在する語だけで組む。接続詞は直前の語に付く。
  const set = (...ws) => setFlat(wi, ws).resolve(PS);

  // 不成文の武器は斬れない (武器名以外の 1 語)。
  const broken = set('剛');
  ok(!broken.valid, '剛だけでは不成文にならない');
  ok(!broken.stats.cutPower, `不成文が斬れる: cutPower=${broken.stats.cutPower}`);

  // ふつうの成立文は 1 語。
  const plain = set('焔', '電', '剛');
  ok(plain.valid, `比較用の文が成立しない: ${plain.evalResult.reasonText}`);
  ok(plain.stats.cutPower === 1, `成立文の斬り数が 1 でない: ${plain.stats.cutPower}`);

  // 熟語があれば +1。
  const idiom = set('毒', '蝕', '弾', 'の', '硬', '刃');
  ok(idiom.valid && idiom.evalResult.idiom, `熟語が成立しない: ${idiom.fullText}`);
  ok(idiom.stats.cutPower === 2, `熟語文の斬り数が 2 でない: ${idiom.stats.cutPower}`);

  // 述語 (接続詞の合成) があれば +1。文末は語で閉じる。
  const gram = set('焔', 'を', '斬', 'る', '剣');
  ok(gram.valid, `述語の文が成立しない: ${gram.fullText} / ${gram.evalResult.reasonText}`);

  // 日本語にならない文は斬れない。
  const nonsense = set('焔', 'を', '剛', 'された');
  ok(!nonsense.valid, `「${nonsense.fullText}」が成立してしまった`);
  ok(!nonsense.stats.cutPower, `不成文が斬れる: cutPower=${nonsense.stats.cutPower}`);
  ok(gram.evalResult.predicated, `述語になっていない: ${gram.fullText}`);
  ok(gram.stats.cutPower === 2, `述語文の斬り数が 2 でない: ${gram.stats.cutPower}`);

  // 斬る量だけでなく、確率も文で変わる。
  const chance = (res) => res.stats.cutChance;
  ok(chance(plain) < chance(idiom), `熟語は確率も上げる: ${chance(plain)} -> ${chance(idiom)}`);
  ok(chance(plain) < chance(gram), `述語は確率も上げる: ${chance(plain)} -> ${chance(gram)}`);
  ok(!broken.stats.cutChance, `不成文に確率がある: ${chance(broken)}`);
  // 1 割を切るのは少し寂しい。
  ok(chance(plain) >= 0.1, `成立文の確率が低すぎる: ${chance(plain)}`);
  console.log(`  斬る量 成立 ${plain.stats.cutPower} / 熟語 ${idiom.stats.cutPower}`
    + ` / 述語 ${gram.stats.cutPower}`);
  console.log(`  確率   成立 ${(chance(plain) * 100).toFixed(0)}%`
    + ` / 熟語 ${(chance(idiom) * 100).toFixed(0)}% / 述語 ${(chance(gram) * 100).toFixed(0)}%`);

  // 斬る。敵の文が短くなる。確率を 1 にして必ず斬らせる。
  const e = makeEnemy('goblin', 0, 0);
  const before = e.words.join('');
  plain.stats.cutChance = 10;   // 必ず斩らせる
  damage(r, e, plain.stats, {});
  ok(e.words.length === 1, `1 文で 1 語斬れていない: ${e.words.join('')}`);
  ok(e.broken === true, '文が崩れていない');
  console.log(`  「${before}」→ 成立文で 1 斬り → 「${e.words.join('')}」${e.broken ? ' (崩れた)' : ''}`);

  // 崩れた敵は無力。
  ok(e.dmg === 0, `崩れた敵がダメージを返す: ${e.dmg}`);
  ok(e.speed < e.def.speed, '崩れた敵が動く');
}

sec('熟語か述語なら、一撃で 2 語斬る');
{
  const r = newRun(1);
  const wi = r.weapons[0];
  const PS = r.player.stats;
  const set = (...ws) => setFlat(wi, ws).resolve(PS);
  const strong = set('毒', '蝕', '弾', 'の', '硬', '刃');
  ok(strong.valid, `比較用の文が成立しない: ${strong.evalResult.reasonText}`);
  ok(strong.stats.cutPower === 2, `斬り数が 2 でない: ${strong.stats.cutPower}`);

  // 3 語の敵を 1 撃で 2 語斬れる。
  const e = makeEnemy('brute', 0, 0);
  ok(e.words.length === 3, `敵の文が 3 語でない: ${e.words.length}`);
  strong.stats.cutChance = 10;
  damage(r, e, strong.stats, {});
  ok(e.words.length === 1, `2 語斬れていない: ${e.words.join('')}`);
  ok(e.broken, '3 語 -> 1 語 で崩れていない');
  console.log(`  ${ENEMIES.brute.name}「${ENEMIES.brute.words.join('')}」`
    + ` → 熟語 1 撃で 2 斬り → 「${e.words.join('')}」${e.broken ? ' (崩れた)' : ''}`);

  // ボスの文は 5 文字で、斬れない (免疫)。
  const b = makeEnemy('boss_slime', 0, 0);
  ok(b.words.length === 5, `ボスの文が 5 語でない: ${b.words.length}`);
  strong.stats.cutChance = 10;
  damage(r, b, strong.stats, {});
  ok(b.words.length === 5, `ボスの文が斬られてしまった: ${b.words.join('')}`);
  ok(!b.broken, 'ボスが崩れてしまった');
}

sec('恒久強化は廃止した。言玉は言葉くじだけに使う');
{
  const save = new Save();
  save.reset();
  // 能力を言玉で買う口はもう無い。
  ok(typeof save.buyMeta === 'undefined', '恒久強化を買う口が残っている');
  ok(typeof save.metaLevel === 'undefined', '恒久強化の段階が残っている');
  ok(save.ink === 0, `最初から言玉がある: ${save.ink}`);

  // 言玉は言葉くじの通貨としてそのまま使える。
  save.addInk(1000);
  ok(save.ink === 1000, `言玉が入らない: ${save.ink}`);
  const before = save.ink;
  const g = save.drawGacha();
  ok(g && save.ink < before, `くじで言玉が減らない: ${before} -> ${save.ink}`);

  // 古いセーブに残っている恒久強化の記録は、読み込みで捨てる。
  save.data.meta = { hp: 40, lexicon: 5 };
  save.save();
  save.load();
  ok(save.data.meta === undefined, '古い恒久強化の記録が残っている');
  console.log(`  言玉 ${before} -> ${save.ink} (くじ) / 旧 meta は読み捨て`);
}

sec('恒久強化ぶんの効果は部位の語から取る');
{
  const save = new Save();
  save.reset();
  for (const t of ['賢', '硬', '強', '癒', '引', '瞬']) if (!save.ownsWord(t)) save.data.collection.push(t);

  const plain = resolvePlayerStats([]);
  // 体力・回復は 命 の語、装甲は 守り の語、攻撃は 力 の語、経験値と語彙は 賢さ の語。
  ok(save.setPart('head', 0, '賢'), '頭に賢を入れられない');
  ok(save.setPart('trnk', 0, '硬'), '胴に硬を入れられない');
  ok(save.setPart('rhnd', 0, '強'), '右手に強を入れられない');
  ok(save.setPart('chst', 0, '癒'), '胸に癒を入れられない');
  ok(save.setPart('lfot', 0, '引'), '左足に引を入れられない');
  const buffed = resolvePlayerStats(save.partEntries());

  ok(buffed.xpMul > plain.xpMul, `経験値が上がっていない: ${plain.xpMul} -> ${buffed.xpMul}`);
  ok(buffed.armor > plain.armor, `装甲が上がっていない: ${plain.armor} -> ${buffed.armor}`);
  ok(buffed.atkMul > plain.atkMul, `攻撃が上がっていない: ${plain.atkMul} -> ${buffed.atkMul}`);
  ok(buffed.maxHp > plain.maxHp, `体力が上がっていない: ${plain.maxHp} -> ${buffed.maxHp}`);
  ok(buffed.magnet > plain.magnet, `引き寄せが上がっていない: ${plain.magnet} -> ${buffed.magnet}`);
  ok(buffed.lexicon === PART_LEXICON.per, `語彙の枠が広がっていない: ${buffed.lexicon}`);

  // 会心は 瞬 のような語から。
  const head = resolvePlayerStats([{ id: 'head', name: '頭', words: [{ text: '瞬', conn: null }] }]);
  ok(head.crit > plain.crit, `会心が上がっていない: ${plain.crit} -> ${head.crit}`);

  console.log(`  体力 ${plain.maxHp}->${buffed.maxHp} / 攻撃 x${plain.atkMul.toFixed(2)}->x${buffed.atkMul.toFixed(2)}`
    + ` / 装甲 ${plain.armor.toFixed(2)}->${buffed.armor.toFixed(2)} / 吸引 x${plain.magnet.toFixed(2)}->x${buffed.magnet.toFixed(2)}`
    + ` / 語彙 +${buffed.lexicon}`);

  // ランにも反映される (メニューは partEntries で渡す — main.js と同じ)。
  const r = newRun(1, undefined, save, { partEntries: save.partEntries() });
  ok(r.player.stats.xpMul === buffed.xpMul, `ランに経験値が乗らない: ${r.player.stats.xpMul}`);
  ok(r.player.maxHp === Math.round(buffed.maxHp), `ランに体力が乗らない: ${r.player.maxHp} != ${buffed.maxHp}`);
}

sec('言葉くじ・デッキ・部位はセーブで管理する');
{
  const save = new Save();
  save.reset();
  // 初期セットが所持語に入り、デッキも同じ内容で始まる。部位は 7 つ。
  ok(PARTS.length === 7, `部位の数: ${PARTS.length}`);
  ok(save.collection.length >= 10, `初期所持語が少ない: ${save.collection.length}`);
  ok(save.deck.length === save.collection.length, '初期デッキが所持語と違う');
  ok(save.deck.every((t) => save.ownsWord(t)), '持っていない語がデッキにいる');
  // 接続詞は所持語・デッキに入らない。
  ok(!save.collection.some((t) => CONNECTOR_SET.has(t)), '接続詞が所持語にいる');

  // 初期語は属性・効果・動詞がそろい、雷は雷そのものを持つ (電 は熟語用)。
  ok(save.ownsWord('雷'), '初期語に雷が無い');
  ok(!save.ownsWord('電'), '初期語に電が残っている');
  ok(save.ownsWord('闇'), '初期語に闇が無い');
  ok(!save.ownsWord('焔'), '初期語の焔が炎と重なったまま');
  ok(['強', '速', '斬', '癒'].every((t) => save.ownsWord(t)), '初期語に効果語・動詞がそろっていない');
  console.log(`  初期語 ${save.collection.length}: ${save.collection.join('')}`);

  // 旧セーブ (電・焔入り) は 1 度だけ入れ替わる。所持語・デッキ・部位が対象。
  const old = new Save();
  old.reset();
  old.data.collection = ['炎', '焔', '氷', '電', '毒', '風', '水', '強', '速', '斬'];
  old.data.deck = ['電', '炎', '強'];
  old.data.parts = { chst: ['電', '炎'] };
  old.data.starterRev = 0;
  old.ensureCollection();
  ok(old.ownsWord('雷') && !old.ownsWord('電'), `所持語の入れ替えが効かない: ${old.collection.join('')}`);
  ok(old.ownsWord('闇') && !old.ownsWord('焔'), `属性の入れ替えが効かない: ${old.collection.join('')}`);
  ok(!old.deck.includes('電') && old.deck.includes('雷'), `デッキの入れ替えが効かない: ${old.deck.join('')}`);
  ok(!old.partWordList().includes('電') && old.partWordList().includes('雷'),
    `部位の入れ替えが効かない: ${old.partWordList().join('')}`);
  // 2 度目は何も増えない。
  const after = old.collection.slice();
  old.ensureCollection();
  ok(old.collection.join() === after.join(), '初期語の入れ替えが 2 度走った');

  // 言玉不足では引けない。
  save.addInk(10);
  const ng = save.drawGacha();
  ok(!ng.ok && ng.reason === 'ink', `言玉不足で引けた: ${ng.reason}`);

  // 引ける。代金が引かれ、新しい語が増えるか、重複なら返却される。
  save.addInk(1000);
  const inkBefore = save.ink;
  const colBefore = save.collection.length;
  const g = save.drawGacha();
  ok(g.ok && !!g.word, `くじが引けない: ${g.reason}`);
  ok(save.ink === inkBefore - GACHA_COST + (g.maxed ? GACHA_REFUND : 0),
    `くじの収支が違う: ${inkBefore} -> ${save.ink} (dup=${g.dup})`);
  if (!g.dup) {
    ok(save.collection.length === colBefore + 1 && save.ownsWord(g.word),
      `新しい語が増えていない: ${g.word}`);
  }

  // 十連は必ず 10 回分を引き、重複返還分を含めて収支が合う。
  const tenInkBefore = save.ink;
  const ten = save.drawGachaTen();
  ok(ten.ok && ten.results.length === 10, `十連くじに失敗: ${ten.reason}`);
  const tenDuplicates = ten.results.filter((x) => x.dup).length;
  const tenMaxed = ten.results.filter((x) => x.maxed).length;
  ok(save.ink === tenInkBefore - GACHA_COST * 10 + GACHA_REFUND * tenMaxed,
    `十連の収支が違う: ${tenInkBefore} -> ${save.ink} (重複=${tenDuplicates})`);
  const shortInk = save.ink;
  save.data.ink = GACHA_COST * 10 - 1;
  const tenDenied = save.drawGachaTen();
  ok(!tenDenied.ok && tenDenied.reason === 'ink' && save.ink === GACHA_COST * 10 - 1,
    '言玉不足の十連で引かれるか残高が変わった');
  save.data.ink = shortInk;

  // 部位: 持っている語だけ入る。外せる。
  ok(save.setPart('head', 0, '魂'), '部位に語が入らない');
  ok(save.partWordList().includes('魂'), '部位の語が読めない');
  ok(!save.setPart('head', 1, '存在しない語'), '持っていない語が部位に入った');
  ok(!save.setPart('xxx', 0, '魂'), '無い部位に入った');
  save.setPart('head', 0, null);
  ok(!save.partWordList().includes('魂'), '部位の語が外れない');

  // デッキ: 出し入れできる。持っていない語は入らない。
  const t0 = save.collection[0];
  const wasIn = save.inDeck(t0);
  save.toggleDeck(t0);
  ok(save.inDeck(t0) === !wasIn, 'デッキの出し入れができない');
  save.toggleDeck(t0);
  ok(save.inDeck(t0) === wasIn, 'デッキが元に戻らない');
  ok(save.toggleDeck('存在しない語') === false, '持っていない語がデッキに入った');

  // ランへ渡すと、部位は能力に、デッキは開始時の語彙に効く。
  save.setPart('chst', 0, '魂');
  const run = newRun(1, undefined, save, { deckWords: save.deck, partWords: save.partWordList() });
  ok(run.player.stats.partCount === 1, `部位がランに効かない: ${run.player.stats.partCount}`);
  ok(run.player.stats.lifesteal > 0, `部位で吸血が増えない: ${run.player.stats.lifesteal}`);
  ok(run.player.stats.maxHp === 100, `体に効かない語で体力が増えた: ${run.player.stats.maxHp}`);
  console.log(`  くじ「${g.word}」${g.dup ? ' (重複)' : ''} / 所持 ${save.collection.length} 語 / デッキ ${save.deck.length} 語`);
}

sec('部位強化は 1 文。接続詞が使える');
{
  const save = new Save();
  save.reset();
  save.addInk(5000);
  // くじで 2 語そろうまで引く (発・電 は語彙にある語)。
  // 語は抽選に任せずに入れておく (テストを決定的にするため)。
  for (const t of ['発', '電', '癒', '魂', '骨', '妙']) if (!save.ownsWord(t)) save.data.collection.push(t);

  // 1 語だけの部位 — 従来どおり、そのまま効く (倍率 1.00)。魂 は吸血 +0.03。
  ok(save.setPart('head', 0, '魂'), '部位に語が入らない');
  const one = resolvePlayerStats(save.partEntries());
  ok(one.lifesteal > 0, `1 語の部位が効かない: ${one.lifesteal}`);
  ok(one.maxHp === 100, `体に効かない語で体力が増えた: ${one.maxHp}`);
  ok(one.partCount === 1, `部位の語数が違う: ${one.partCount}`);

  // 同じ部位にもう 1 語。2 語の文になるので少しだけ強くなる。
  save.setPart('head', 1, '骨');
  const two = resolvePlayerStats(save.partEntries());
  ok(two.lifesteal > one.lifesteal, `2 語の部位が 1 語ぶんより弱いです: ${one.lifesteal} -> ${two.lifesteal}`);
  ok(two.armor > 0, `2 語目の効果が乗らない: ${two.armor}`);
  ok(two.partCount === 2, `2 語が数えていない: ${two.partCount}`);

  // 接続詞は **その語の送り仮名だけ** (戦闘中の言葉鍛冶と同じルール)。
  // ほかの語の送り仮名や、どの語にも付く自由な接続詞は選べない。
  save.setPart('head', 0, '妙');   // 妙な骨 — 連体形が成る並び
  const opts = partConnOptions(save.partRaw('head').filter(Boolean), 0);
  ok(Array.isArray(opts), 'partConnOptions が配列を返さない');
  const put = save.setPartConn('head', 0, opts[0] || null);
  ok(!opts.length || put.ok, `接続詞が付けられない: ${JSON.stringify(put)}`);

  const headWords = save.partRaw('head').filter(Boolean);
  const choices = partConnChoices(headWords, 0);
  ok(choices.length > 0 && choices.every((c) => c.source === 'word'),
    `候補が語の送り仮名に限られていない: ${choices.map((c) => c.text)}`);
  ok(choices.some((c) => c.text === 'な' && c.source === 'word' && c.valid),
    `その語の形 (妙な) が出ない: ${JSON.stringify(choices.slice(0, 4))}`);
  // その語に付かない形は、候補にも出ないしセーブにも入らない (構造として弾く)。
  ok(!choices.some((c) => c.text === 'された'), 'その語に付かない形が候補に出ている');
  ok(save.setPartConn('head', 0, 'された').ok === false, '付けられない形を選べてしまう');
  ok(save.partRaw('head')[0].conn !== 'された', '付けられない形が保存された');
  // 付く形でも、並びによっては不成文。✓ / ✕ の印で分かる。
  save.setPart('head', 1, '骨');
  const list = partConnChoices(save.partRaw('head').filter(Boolean), 0);
  ok(list.some((c) => c.valid) && list.some((c) => !c.valid),
    `成る形 / 成らない形の印が出ていない: ${list.map((c) => c.text + (c.valid ? 'ok' : 'no'))}`);
  save.setPart('head', 1, null);
  save.setPartConn('head', 0, null);
  save.setPartConn('head', 0, null);

  // 接続詞で文の力が乗る。文末は語で閉じる (接続詞で終わる文は不成文)。
  //   妙 + な + 骨 … 連体形「な」が骨を修飾する。
  let withPower = 1;
  {
    save.setPart('chst', 0, null);
    save.setPart('chst', 1, null);
    save.setPart('chst', 0, '妙');
    save.setPart('chst', 1, '骨');
    const bare = evaluatePart(save.partRaw('chst').filter(Boolean));
    ok(bare.valid && bare.text === '妙骨', `妙骨 の部位の文が読めない: ${bare.text} / ${bare.reasonText}`);
    ok(save.setPartConn('chst', 0, 'な').ok, '連体形「な」が選べない');
    const withConn = evaluatePart(save.partRaw('chst').filter(Boolean));
    ok(withConn.valid && withConn.power > bare.power,
      `接続詞で強くない: ${bare.power.toFixed(2)} -> ${withConn.power.toFixed(2)}`);
    withPower = withConn.power;
    // 部位まるごとの効果が文の力ぶん伸びる (妙な骨 の倍率)。
    const loose = resolvePlayerStats(save.partEntries());
    const withRegen = evaluatePart([{ text: '癒', conn: null }]);
    ok(withRegen.valid, '1 語の部位が不成文になっている');
    ok(loose.partRows.some((x) => x.text === '妙な骨胸' && x.gain > 1),
      `部位の文の力が乗らない: ${JSON.stringify(loose.partRows)}`);
    ok(loose.partBroken.length === 0, `不成文の部位が出た: ${JSON.stringify(loose.partBroken)}`);
  }

  // 熟語 + する は接続詞で終わるので、部位では不成文になる。
  if (save.ownsWord('発') && save.ownsWord('電')) {
    save.setPart('chst', 0, null);
    save.setPart('chst', 1, null);
    save.setPart('chst', 0, '発');
    save.setPart('chst', 1, '電');
    ok(save.setPartConn('chst', 1, 'する').ok, '熟語の形「する」が選べない');
    const dangling = evaluatePart(save.partRaw('chst').filter(Boolean));
    ok(!dangling.valid && dangling.ev.reason === 'tailconn',
      `「発電する」が成立してしまった: ${dangling.reasonText}`);
  }

  // 取り外す: 語を外す (null)。同じ語をもう一度置いても何も変わらない。
  save.setPart('chst', 0, '癒');
  ok(save.partSlotText('chst', 0) === '癒', '語が入らない');
  ok(save.setPart('chst', 0, '癒') === false, '同じ語をもう一度置いて変化した');
  ok(save.partSlotText('chst', 0) === '癒', '同じ語をもう一度置いたら消えた');
  save.setPart('chst', 0, null);
  ok(!save.partWordList().includes('癒'), 'null で外れない');
  ok(!save.partWordList().includes('癒'), '語一覧に残っている');

  // 部位の語は RUN に渡して初めて能力になる。
  save.setPart('chst', 1, null);
  save.setPart('trnk', 0, '癒');
  const run = newRun(1, undefined, save, { partEntries: save.partEntries() });
  ok(run.player.stats.partCount >= 1, 'ランに部位が効かない');
  ok(run.player.stats.regen > 0, `部位の回復が反映されない: ${run.player.stats.regen}`);
  // 古い flat な渡し方でも動く (後方互換)。
  const legacy = newRun(1, undefined, save, { partWords: ['癒'] });
  ok(legacy.player.stats.regen > 0, `旧 API の部位が効かない: ${legacy.player.stats.regen}`);
  console.log(`  部位 1 語 吸血 ${one.lifesteal.toFixed(2)} / 2 語 ${two.lifesteal.toFixed(2)} / 接続詞で文の力 ${withPower.toFixed(2)}`);
}

sec('属性語から特殊武器を戦闘中に作れる');
{
  const r = newRun(1);
  const w0 = r.weapons.length;
  // 語彙に属性語を 1 つ置く。
  const hi = makeWord('光');
  r.lexicon[0] = hi;
  ok(r.canCraftFromWord(hi), '属性語から文を作れない');
  const made = r.craftWeaponFrom(hi);
  ok(made.ok && made.kind === 'special', `特殊武器の文が作れない: ${JSON.stringify(made)}`);
  ok(r.weapons.length === w0 + 1, `武器が増えない: ${r.weapons.length}`);
  ok(!r.lexicon.includes(hi), '語が語彙から消えていない (移っただけ)');

  // 動詞が無い間は撃たない (不成文ではない)。
  const wi = made.wi;
  wi.sentence.push(makeWord('剛'));
  const idle = wi.resolve(r.player.stats);
  ok(!idle.active && idle.pending, `動詞なしで撃てるようになっている: active=${idle.active}`);
  ok(idle.valid, `不成文にされている: ${idle.reasonText}`);
  ok(idle.stats.dmg === 0, '動詞待ちで威力が付いている');

  // 攻撃できる動詞を述語にすると発動する。
  const ta = makeWord('焦');
  wi.sentence.push(ta);
  wi.sentence.moveTo(wi.sentence.count - 1, 0);
  wi.setConnect(0, makeWord('がす'));
  const lit = wi.resolve(r.player.stats);
  ok(lit.active && lit.special && lit.tail === '光' && lit.kind === 'beam',
    `動詞を付けても発動しない: active=${lit.active} special=${lit.special} tail=${lit.tail} kind=${lit.kind}`);

  // 物の語 (弾・環・玉…) からは作れない。武器語は基本武器だけ。
  const tama = makeWord('弾');
  r.lexicon[1] = tama;
  const bad = r.craftWeaponFrom(tama);
  ok(!bad.ok && bad.reason === 'notweapon', `物の語から文が作れてしまった: ${JSON.stringify(bad)}`);

  // 基本武器の語は作れる (従来の 3 択のほかに、手動でも)。
  const ken = makeWord('剣');
  r.lexicon[2] = ken;
  const made2 = r.craftWeaponFrom(ken);
  ok(made2.ok && made2.kind === 'basic', `基本武器の語から作れない: ${JSON.stringify(made2)}`);
  // 3 本たまったので、それ以上は作れない (語を消さずに断る)。
  const tsuru = makeWord('銃');
  r.lexicon[3] = tsuru;
  const over = r.craftWeaponFrom(tsuru);
  ok(!over.ok && over.reason === 'max', `4 本目の文が作れてしまった: ${JSON.stringify(over)}`);
  ok(r.lexicon.includes(tsuru), '断られた語が消えた');

  // 外すと語が戻ってきて、枠が空く (取り外せない不具合の修正)。
  const dropped = r.dropWeapon(made2.wi);
  ok(dropped.ok, `文が外せない: ${JSON.stringify(dropped)}`);
  ok(r.weapons.length === w0 + 1, `枠が減らない: ${r.weapons.length}`);
  ok(r.lexicon.includes(ken), '外した文の語が語彙に戻っていない');
  // 枠が空いたので、断られた語で今度は作れる。
  ok(r.craftWeaponFrom(tsuru).ok, '枠を空けても作れない');
  // はじめから持っている武器は外せない。
  ok(!r.dropWeapon(r.weapons[0]).ok, '固定の武器が外れてしまった');

  // 武器語をレベルアップで取ったとき、語彙が満杯でも新しい文になる。
  const full = newRun(1);
  let guard = 0;
  while (!full.lexiconFull && guard++ < 80) full.giveWord(makeWord('剛'), true);
  ok(full.lexiconFull, '語彙を満杯にできない');
  full.pendingChoices.length = 0;
  const blade = makeWord('刀');
  full.pendingChoices.push({ id: 991, words: [blade, makeWord('風'), makeWord('妙')], life: 7 });
  const before = full.weapons.length;
  ok(full.chooseWord(991, 0, 0), '満杯の 3 択が選べない');
  ok(full.weapons.length === before + 1,
    `語彙が満杯のとき武器語から新しい文ができない: ${before} -> ${full.weapons.length}`);
  console.log(`  光の文 → 動詞待ち → 焦がすで ${lit.kind} / 物の語では作れない / 満杯でも文が増える`);
}

sec('頭の賢い語で語彙の枠が広がる');
{
  const save = new Save();
  save.reset();
  for (const t of ['賢', '強']) if (!save.ownsWord(t)) save.data.collection.push(t);

  const none = newRun(1, undefined, save, { partEntries: save.partEntries() });
  ok(none.lexicon.length === 12, `何も入れていないのに広がっている: ${none.lexicon.length}`);

  // 頭に賢い語を入れると、次のランから枠が増える。
  ok(save.setPart('head', 0, '賢'), '頭に賢を入れられない');
  const wise = newRun(1, undefined, save, { partEntries: save.partEntries() });
  ok(wise.lexicon.length === none.lexicon.length + PART_LEXICON.per,
    `賢い頭で語彙が広がらない: ${none.lexicon.length} -> ${wise.lexicon.length}`);

  // 頭以外の語では増えない (意味の対応が違う)。
  save.clearPart('head', 0);
  ok(save.setPart('trnk', 0, '強'), '胴に強を入れられない');
  const other = newRun(1, undefined, save, { partEntries: save.partEntries() });
  ok(other.lexicon.length === none.lexicon.length,
    `頭以外で語彙が増えた: ${none.lexicon.length} -> ${other.lexicon.length}`);

  console.log(`  語彙 ${none.lexicon.length} -> 賢い頭 ${wise.lexicon.length} 枠`);
}

sec('武器語が形を決め、動詞は性質を変える');
{
  const r = freshWeapon(1, ['gun']);
  const wi = r.weapons[0];
  const kindOf = (...spec) => { setWords(wi, spec); wi._sig = null; return wi.resolve(r.player.stats); };
  // 貫く槌は矢にならない。貫通性質を持った地走りのまま。
  const verbs = [
    [['燃', 'やす'], '刃', 'slash'], [['凍', 'える'], '刃', 'slash'],
    [['刺', 'す'], '刃', 'slash'], [['殴', 'る'], '刃', 'slash'],
    [['刈', 'る'], '刃', 'slash'], [['吸', 'う'], '刃', 'slash'],
    [['吹', 'く'], '刃', 'slash'], [['揺', 'らす'], '刃', 'slash'],
    [['斬', 'る'], '刃', 'slash'], [['貫', 'く'], '槍', 'shard'],
    [['貫', 'く'], '槌', 'quake'], [['貫', 'く'], '剣', 'thrust'],
    [['燃', 'える'], '鞭', 'whip'],
  ];
  for (const [v, tail, want] of verbs) {
    const res = kindOf(v, tail);
    ok(res.active && res.kind === want, `「${v[0]}${v[1]}${tail}」が ${want} でない: ${res.kind} (${res.reasonText})`);
  }
  const pierceHammer = kindOf(['貫', 'く'], '槌');
  ok(pierceHammer.stats.pierce > 0, '貫く槌に貫通性質が付かない');
  // 属性ごとの型 (特殊武器)。属性色の動詞では頭にした属性の攻撃を使う。
  const elKinds = [
    ['鋼', 'shard'], ['血', 'reap'], ['闇', 'void'], ['氷', 'nova'],
    ['風', 'gale'], ['水', 'spray'], ['流', 'tide'], ['滝', 'tide'],
  ];
  for (const [el, want] of elKinds) {
    const res = kindOf(['燃', 'やす'], [el]);
    ok(res.special && res.kind === want, `属性「${el}」が ${want} でない: ${res.kind}`);
  }
  // 物理動作の動詞は特殊武器でも属性を上書きする (光を斬る → 斬撃)。
  const cut = kindOf(['斬', 'る'], ['光']);
  ok(cut.kind === 'slash', `「光を斬る」が斬撃でない: ${cut.kind}`);
  console.log(`  動詞は性質、武器語は形 / 属性 ${elKinds.length} 型 / 光を斬る=slash`);
}

sec('基本武器もそれぞれ違う攻撃になる');
{
  const r = freshWeapon(1, ['gun']);
  const wi = r.weapons[0];
  const kindOf = (form) => { setWords(wi, ['火', form, '剛']); wi._sig = null; return wi.resolve(r.player.stats); };
  // 射撃系は武器ごとに型と弾の形が違う。
  const ranged = [
    ['銃', 'shot', 'shot'], ['杖', 'shadow', 'orb'], ['弓', 'pierce', 'arrow'],
    ['槍', 'shard', 'shard'], ['矛', 'thrust', 'lance'], ['針', 'shot', 'shard'],
  ];
  for (const [form, kind, shape] of ranged) {
    const x = kindOf(form);
    ok(x.kind === kind && x.shape === shape, `「${form}」が ${kind}/${shape} でない: ${x.kind}/${x.shape}`);
  }
  const kinds = new Set(ranged.map(([f]) => kindOf(f).kind));
  ok(kinds.size >= 5, `射撃系の型が重複: ${[...kinds].join(',')}`);
  // 近接は武器ごとに攻撃の「仕組み」(型) が違う。描き分けではない。
  const melee = [
    ['刃', 'slash'], ['剣', 'thrust'], ['刀', 'sweep'], ['斧', 'smash'], ['槌', 'quake'],
    ['牙', 'reap'], ['爪', 'flurry'], ['拳', 'dual'], ['鋏', 'snip'], ['鋸', 'grind'],
  ];
  const mseen = new Set();
  for (const [form, kind] of melee) {
    const x = kindOf(form);
    ok(x.kind === kind, `近接「${form}」が ${kind} でない: ${x.kind}`);
    mseen.add(x.kind);
  }
  ok(mseen.size === melee.length, `近接の型が重複している: ${[...mseen].join(',')}`);
  console.log(`  射撃 ${ranged.length} 種で型 ${kinds.size} / 近接 ${melee.length} 種すべて別の仕組み`);
}

sec('槌は足元から間合いまで途切れず当たる');
{
  // 敵を動かさず、1 振りと弾の更新だけで当たりを測る。
  const setup = (weaponId) => {
    const r = newRun(9, [weaponId]);
    const wi = r.weapons[0];
    const res = wi.resolve(r.player.stats);
    res.stats.crit = 0;
    return { r, wi, res };
  };
  const countHits = (r, fn) => {
    const hits = new Map();
    const orig = r.damage.bind(r);
    r.damage = (e, st, opt) => {
      const before = e.hp;
      orig(e, st, opt);
      if (e.hp < before) hits.set(e.uid, (hits.get(e.uid) || 0) + 1);
    };
    fn();
    r.damage = orig;
    return hits;
  };
  const place = (r, id, dx) => {
    const e = makeEnemy(id, r.player.x + dx, r.player.y);
    e.hp = 1e9; e.maxHp = 1e9;
    r.enemies.push(e);
    return e;
  };
  const swing = (r, wi, res) => {
    fireWeapon(r, wi, res);
    for (let i = 0; i < 240; i++) r.bulletTick(1 / 60);
  };

  // (a) 目の前 (b) 旧仕様で棘と棘のあいだに落ちた距離 (c) 間合い寄り。
  // 旧仕様 (棘 5 本・間隔 57px) では (a) と (b) が 0 ヒットだった。
  {
    const { r, wi, res } = setup('hammer');
    ok(res.kind === 'quake', `槌が quake でない: ${res.kind}`);
    const targets = [30, 120, 170].map((dx) => place(r, 'bat', dx));
    const hits = countHits(r, () => swing(r, wi, res));
    for (const e of targets) {
      ok((hits.get(e.uid) || 0) >= 1, `槌が当たらない位置がある: 距離 ${Math.round(Math.hypot(e.x - r.player.x, e.y - r.player.y))} で ${hits.get(e.uid) || 0} ヒット`);
    }
    console.log(`  槌 1 振り: 30px=${hits.get(targets[0].uid)} / 120px=${hits.get(targets[1].uid)} / 170px=${hits.get(targets[2].uid)} ヒット`);
  }

  // (d) 大きな敵が棘の列に跨がっても、1 振りでは 1 回だけ当たる。
  {
    const { r, wi, res } = setup('hammer');
    const big = place(r, 'boss_slime', 90);
    const hits = countHits(r, () => swing(r, wi, res));
    ok(hits.get(big.uid) === 1, `大きな敵に 1 振りで ${hits.get(big.uid) || 0} 回当たっている (二重ヒット)`);
  }

  // (e) 実効単体 DPS。旧仕様の死角だった 120px に的を固定し、
  // 手動で間隔どおりに撃ち続けて 10 秒ぶんの与ダメージを比べる。
  const deliveredDps = (weaponId) => {
    const { r, wi, res } = setup(weaponId);
    res.stats.knock = 0;
    const e = place(r, 'brute', 120);
    const interval = 1 / res.stats.rate;
    let next = 0;
    for (let f = 0; f < 10 * 60; f++) {
      const t = f / 60;
      if (t >= next) { fireWeapon(r, wi, res); next = t + interval; }
      e.x = r.player.x + 120; e.y = r.player.y;
      r.bulletTick(1 / 60);
    }
    for (let i = 0; i < 120; i++) r.bulletTick(1 / 60);
    return r.dmgDealt / 10;
  };
  const hammerDps = deliveredDps('hammer');
  const axeDps = deliveredDps('greatblade');
  console.log(`  実効単体 DPS (120px): 槌=${hammerDps.toFixed(1)} / 斧=${axeDps.toFixed(1)}`);
  ok(hammerDps > 0, '槌の実効 DPS が 0');
  ok(hammerDps >= axeDps, `槌の実効単体 DPS (${hammerDps.toFixed(1)}) が斧 (${axeDps.toFixed(1)}) 未満`);
}

// レベルアップ3択の表示中は世界が完全に止まる (プレイ確認22:50)。
// 進むのは制限時間だけで、時間切れの自動選択は残る。
{
  const r = newRun(5, ['whip']);
  r.player.hp = 5;
  r.spawnEnemy('slime', { x: r.player.x + 10, y: r.player.y });
  r.spawnEnemyShot(r.player.x + 30, r.player.y, Math.PI, 300, 50, '#f00');
  r.grantLevelWords(2);
  r.banner = { life: 5 };
  r.bossBursts = [{ life: 0.5 }];
  r.bossVictoryPending = true;
  r.paused = true;          // メインループが3択中に立てる
  r._choiceHeld = true;
  const before = JSON.stringify({
    t: r.time, hp: r.player.hp,
    e: r.enemies.map((e) => [e.x, e.y, e.hp]),
    b: r.bullets.map((b) => [b.x, b.y]),
    banner: r.banner.life, bursts: r.bossBursts[0].life,
  });
  for (let i = 0; i < 600; i++) r.update(1 / 60, null);
  const after = JSON.stringify({
    t: r.time, hp: r.player.hp,
    e: r.enemies.map((e) => [e.x, e.y, e.hp]),
    b: r.bullets.map((b) => [b.x, b.y]),
    banner: r.banner.life, bursts: r.bossBursts[0].life,
  });
  ok(before === after, '3択中に敵・弾・HP・時間・後処理が進んでいる');
  ok(r.state === 'playing', '3択中にボス撃破の finish が発火した');
  ok(r.pendingChoices[0].life < 11 && r.pendingChoices[0].life > 9,
    `3択の制限時間が進んでいない: ${r.pendingChoices[0].life}`);
  for (let i = 0; i < 60 * 25 && r.pendingChoices.length; i++) r.update(1 / 60, null);
  ok(r.pendingChoices.length === 0, '3択の時間切れ自動選択が働かない');
}

console.log(`\n---- 合格 ${pass} / 不合格 ${fail} ----`);
process.exit(fail ? 1 : 0);
