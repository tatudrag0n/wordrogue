// リアルさ (1.79 グラフィック改修) のテスト。
//   node test/realism.test.js
//
// 数値バランスは変えないことが前提。ここで見るのは「見た目の仕組み」だけ:
//   ・デカール上限とライト予算 … 品質段階ごとに決まった数を返し、
//     段階が下がるほど単調に減ること。
//   ・Run.addDecal … 痕跡が積まれ、上限で古いものから消えること。
//     座標が壊れた痕跡は受け付けないこと。
//   ・撃破の痕跡の種類 … とどめの属性で kind が変わること (炎=焦げ跡、
//     氷=結晶、毒=染み、それ以外=墨)。状態異常からの推定も含む。
//
// 乱数は最初に固定する。必ず先頭に置くこと。
import './seed.mjs';
import { Run } from '../js/game/run.js';
import { Save } from '../js/core/save.js';
import { makeRng } from '../js/core/util.js';
import { ENEMIES } from '../js/data/enemies.js';
import { makeEnemy } from '../js/game/entities.js';
import { decalCapFor, lightBudgetFor, clampQuality, QUALITY_MAX } from '../js/core/quality.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL:', m); } };
const sec = (t) => console.log(`\n== ${t} ==`);

const audio = new Proxy({}, { get: () => () => {} });
function freshSave() {
  const s = new Save();
  s.d.unlockedWeapons = ['longsword', 'gun'];
  return s;
}
function newRun() {
  return new Run({
    stageId: 1, audio, save: freshSave(), weaponIds: ['longsword'],
    lexiconSize: 12, rng: makeRng(1234),
  });
}
const NORMAL_ID = Object.entries(ENEMIES).find(([, d]) => !d.boss && !d.midBoss)[0];

sec('デカール上限 (品質連動)');
{
  ok(decalCapFor(0) === 180, `最高品質は 180 (実際 ${decalCapFor(0)})`);
  ok(decalCapFor(QUALITY_MAX) === 48, `最軽量は従来どおり 48 (実際 ${decalCapFor(QUALITY_MAX)})`);
  let mono = true;
  for (let i = 1; i <= QUALITY_MAX; i++) if (decalCapFor(i) > decalCapFor(i - 1)) mono = false;
  ok(mono, '段階が下がるほど上限は増えない');
  ok(decalCapFor(-3) === decalCapFor(0) && decalCapFor(99) === decalCapFor(QUALITY_MAX),
    '範囲外の段階は丸められる');
}

sec('ライト予算 (品質連動)');
{
  ok(lightBudgetFor(0) === 26, `最高品質は 26 (実際 ${lightBudgetFor(0)})`);
  ok(lightBudgetFor(QUALITY_MAX) === 0, '最軽量では光を止める');
  let mono = true;
  for (let i = 1; i <= QUALITY_MAX; i++) if (lightBudgetFor(i) > lightBudgetFor(i - 1)) mono = false;
  ok(mono, '段階が下がるほど予算は増えない');
  ok(clampQuality(2) === 2, 'clampQuality は素通し');
}

sec('Run.addDecal');
{
  const run = newRun();
  run.decalCap = 5;
  const d = run.addDecal({ x: 10, y: 20, r: 12, color: '#123456', life: 8 });
  ok(d && run.decals.length === 1, '痕跡が 1 件積まれる');
  ok(d.kind === 'ink', `kind 未指定は ink (実際 ${d.kind})`);
  ok(d.maxLife === 8 && d.life === 8, 'life と maxLife がそろう');
  for (let i = 0; i < 9; i++) run.addDecal({ x: i * 3, y: i, r: 5, life: 3 });
  ok(run.decals.length === 5, `上限 5 で頭打ち (実際 ${run.decals.length})`);
  ok(run.decals[0].x === 12, `古いものから消える (先頭 x=${run.decals[0].x})`);
  ok(run.addDecal({ x: NaN, y: 0, r: 5 }) === null, '座標が NaN の痕跡は受け付けない');
  ok(run.decals.length === 5, '受け付けなかった痕跡は積まれない');
}

sec('撃破の痕跡の種類');
{
  const kill = (setup, st) => {
    const run = newRun();
    const e = makeEnemy(NORMAL_ID, run.player.x + 60, run.player.y, 1, 1, () => 0.5);
    run.enemies.push(e);
    if (setup) setup(e);
    const before = run.decals.length;
    run.killEnemy(e, st);
    return run.decals.slice(before).at(-1);
  };
  const fire = kill(null, { el: 'fire', dmg: 1 });
  ok(fire && fire.kind === 'scorch', `炎で倒すと焦げ跡 (実際 ${fire?.kind})`);
  ok(fire && fire.life >= 12, `焦げ跡は長く残る (life=${fire?.life})`);
  const ice = kill(null, { el: 'ice', dmg: 1 });
  ok(ice && ice.kind === 'frost', `氷で倒すと結晶化 (実際 ${ice?.kind})`);
  const poison = kill(null, { el: 'poison', dmg: 1 });
  ok(poison && poison.kind === 'poison', `毒で倒すと毒の染み (実際 ${poison?.kind})`);
  const plain = kill(null, { el: 'none', dmg: 1 });
  ok(plain && plain.kind === 'ink', `属性なしは墨の染み (実際 ${plain?.kind})`);
  const frozen = kill((e) => { e.freeze = 1; }, null);
  ok(frozen && frozen.kind === 'frost', `凍った敵を倒すと結晶化 (実際 ${frozen?.kind})`);
  const burning = kill((e) => { e.burnT = 1; e.burn = 1; }, null);
  ok(burning && burning.kind === 'scorch', `燃えている敵を倒すと焦げ跡 (実際 ${burning?.kind})`);
}

console.log(`\nrealism: ${pass} pass / ${fail} fail`);
process.exit(fail ? 1 : 0);
