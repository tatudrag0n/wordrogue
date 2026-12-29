// 全武器を実際に撃って、敵に当たるかを見る。 node test/all-weapons.mjs
import './seed.mjs';
import { Run } from '../js/game/run.js';
import { WEAPONS } from '../js/data/weapons.js';
import { makeRng } from '../js/core/util.js';
import { WeaponInst } from '../js/game/weapon.js';
import { makeWord } from '../js/data/words.js';

const audio = new Proxy({}, { get: () => () => {} });
const input = { ax: 0, ay: 0, moving: false, angle: 0, autoFire: true };
let fail = 0;

for (const [id, def] of Object.entries(WEAPONS)) {
  const run = new Run({
    stageId: 1, audio, save: { d: {}, unlockWeapon() {} },
    weaponIds: [id], lexiconSize: 12, rng: makeRng(42),
  });
  // ステージで選べない武器も直接装備して撃つ
  const wi = new WeaponInst(id, 1);
  const seed = wi.def.seed || (wi.def.tail ? [wi.def.tail] : null);
  if (seed) for (const t of seed) wi.sentence.push(makeWord(t));
  run.weapons = [wi];
  const res = wi.resolve(run.player.stats);
  // 敵を周囲に置く
  let spawned = 0;
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const e = run.spawnEnemy('slime', { x: Math.cos(a) * 90, y: Math.sin(a) * 90 });
    if (e) { e.spawned = 1; e.hp = 9999; e.maxHp = 9999; spawned++; }
  }
  run.player.hp = 99999; run.player.maxHp = 99999;
  const targets = [...run.enemies];
  const hpBefore = targets.reduce((s, e) => s + e.hp, 0);
  let sawProjectile = 0, sawRing = 0, sawSlash = 0;
  for (let f = 0; f < 60 * 6; f++) {
    run.update(1 / 60, input);
    sawProjectile = Math.max(sawProjectile, run.bullets?.length || 0);
    sawRing = Math.max(sawRing, run.rings?.length || 0);
    sawSlash = Math.max(sawSlash, run.slashes?.length || 0);
    if (run.state !== 'playing') break;
  }
  const hpAfter = targets.reduce((s, e) => s + Math.max(0, e.hp), 0);
  const dmg = hpBefore - hpAfter;
  const ok = res.valid && dmg > 0;
  if (!ok) fail++;
  console.log(`${ok ? 'OK ' : 'FAIL'} ${def.name} (${id}) 文=「${res.fullText}」 valid=${res.valid} 与ダメ=${dmg.toFixed(0)} 弾=${sawProjectile} 輪=${sawRing} 斬撃=${sawSlash}`);
}
console.log(fail ? `\n不合格 ${fail}` : '\n全武器合格');
process.exit(fail ? 1 : 0);
