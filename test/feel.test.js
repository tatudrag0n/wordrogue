// 手応え (1.78 グラフィック/演出改修) のテスト。
//   node test/feel.test.js
//
// 数値バランスは変えないことが前提。ここで見るのは「演出の物理」だけ:
//   ・ノックバック … 瞬間移動ではなく速度+減衰。総移動量は旧仕様と一致。
//   ・突風の押し戻し … 死にコードだった e.vx が実際に敵を運ぶこと。
//   ・ヒットストップ … 一撃の重さ (体力比) で長さが変わり、撃破で伸び、
//                      reduceFlash で弱まること。
//   ・属性の粒の物理 … 炎は昇り、氷片と水滴は落ちる (grav の向きと大きさ)。
//   ・凍結撃破 … 氷の結晶片が砕けること。
//   ・貫通 … 弾が敵を突き抜けた軌跡 (見た目の thrust) が残ること。
//
// 乱数は最初に固定する。必ず先頭に置くこと。
import './seed.mjs';
import { Run } from '../js/game/run.js';
import { Save } from '../js/core/save.js';
import { makeRng } from '../js/core/util.js';
import { ENEMIES } from '../js/data/enemies.js';
import { makeEnemy, makeBullet, updateEnemy, applyKnock, KB_RATE } from '../js/game/entities.js';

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
const baseSt = (dmg, extra = {}) => ({
  dmg, crit: 0, critDmg: 1.5, lifesteal: 0, knock: 0, el: 'none', ...extra,
});

// ── ノックバックの慣性 ──────────────────────────────────────────────────────
sec('ノックバック (速度+減衰、総移動量は旧仕様と一致)');
{
  const e = makeEnemy(NORMAL_ID, 0, 0, 1, 1, () => 0.5);
  e.freeze = 10;   // AI の移動を止め、ノックバックだけを測る
  const w = { player: { x: 500, y: 0 }, t: 0 };
  applyKnock(e, 0, 12);
  ok(Math.abs(e.vx - 12 * KB_RATE) < 1e-9, `初速が変換式と違う: ${e.vx}`);
  const x0 = e.x;
  for (let i = 0; i < 90; i++) updateEnemy(e, w, 1 / 60);   // 1.5 秒
  const moved = e.x - x0;
  ok(moved > 12 * 0.9 && moved < 12 * 1.02,
    `総移動量が旧仕様 (12px) からずれた: ${moved.toFixed(2)}`);
  ok(Math.abs(e.vx) < 2, `速度が減衰しきっていない: ${e.vx}`);

  // 突風が足していた e.vx も、同じ積分で実際に敵を運ぶ (旧・死にコード)。
  const g = makeEnemy(NORMAL_ID, 0, 0, 1, 1, () => 0.5);
  g.freeze = 10;
  g.vx += 90 * 2.2;
  const gx0 = g.x;
  for (let i = 0; i < 90; i++) updateEnemy(g, w, 1 / 60);
  ok(g.x - gx0 > 20, `突風の押し戻しが効いていない: ${(g.x - gx0).toFixed(1)}`);
}

// ── ヒットストップの重み ────────────────────────────────────────────────────
sec('ヒットストップ (一撃の重さで変わる)');
{
  const run = newRun();
  run.reducedMotion = false;
  run.reduceFlash = false;
  const spawn = () => {
    const e = makeEnemy(NORMAL_ID, run.player.x + 60, run.player.y, 1, 1, () => 0.5);
    run.enemies.push(e);
    return e;
  };
  let e = spawn();
  run.hitstop = 0;
  run.damage(e, baseSt(Math.max(1, e.maxHp * 0.02)), { direct: true, crit: false });
  const light = run.hitstop;
  ok(light >= 0.03 && light <= 0.042, `軽い一撃の止めが想定外: ${light}`);

  e = spawn();
  run.hitstop = 0;
  run.damage(e, baseSt(e.maxHp * 0.6), { direct: true, crit: false });
  const heavy = run.hitstop;
  ok(heavy > light + 0.015, `重い一撃ほど長く止まらない: light=${light} heavy=${heavy}`);

  e = spawn();
  run.hitstop = 0;
  run.damage(e, baseSt(e.maxHp * 2), { direct: true, crit: false });
  const kill = run.hitstop;
  ok(kill >= 0.085, `撃破の一撃で止めが伸びない: ${kill}`);

  run.reduceFlash = true;
  e = spawn();
  run.hitstop = 0;
  run.damage(e, baseSt(e.maxHp * 0.6), { direct: true, crit: false });
  ok(run.hitstop < heavy * 0.75,
    `reduceFlash でヒットストップが弱まらない: ${run.hitstop} vs ${heavy}`);

  run.reducedMotion = true;
  e = spawn();
  run.hitstop = 0;
  run.damage(e, baseSt(e.maxHp * 0.6), { direct: true, crit: false });
  ok(run.hitstop === 0, `reducedMotion で止めてしまっている: ${run.hitstop}`);
}

// ── 属性の粒の物理 ──────────────────────────────────────────────────────────
sec('属性ヒットの粒の物理 (物質らしい動き)');
{
  const run = newRun();
  const hitWith = (el) => {
    run.particles.length = 0;
    const e = makeEnemy(NORMAL_ID, run.player.x + 60, run.player.y, 1, 1, () => 0.5);
    run.damage(e, baseSt(1, { el }), { element: el });
    return run.particles.filter((p) => p.el === el);
  };
  const fire = hitWith('fire').filter((p) => p.shape === 'ember');
  ok(fire.length > 0 && fire.every((p) => p.grav <= -100),
    `炎の粉が昇っていない: ${fire.map((p) => p.grav).join(',')}`);
  const ice = hitWith('ice').filter((p) => p.shape === 'crystal');
  ok(ice.length > 0 && ice.every((p) => p.grav >= 400),
    `氷片が落ちていない: ${ice.map((p) => p.grav).join(',')}`);
  const water = hitWith('water').filter((p) => p.shape === 'dot');
  ok(water.length > 0 && water.every((p) => p.grav >= 500),
    `水滴が放物線で落ちていない: ${water.map((p) => p.grav).join(',')}`);
  const earth = hitWith('earth');
  ok(earth.some((p) => p.shape === 'shard' && p.grav >= 600),
    '土の塊が重く落ちていない');
  ok(earth.some((p) => p.shape === 'smoke'), '土の粉塵 (煙) が出ていない');
  const poison = hitWith('poison').filter((p) => p.shape === 'bubble');
  ok(poison.length > 0 && poison.every((p) => p.grav <= -80),
    `毒の泡が昇っていない: ${poison.map((p) => p.grav).join(',')}`);
}

// ── 凍結撃破の破砕 ──────────────────────────────────────────────────────────
sec('凍結した敵を倒すと氷が砕ける');
{
  const run = newRun();
  const e = makeEnemy(NORMAL_ID, run.player.x + 60, run.player.y, 1, 1, () => 0.5);
  e.hp = 5;
  e.freeze = 1;
  run.enemies.push(e);
  run.particles.length = 0;
  run.damage(e, baseSt(50), {});
  ok(e.dead, '敵が倒れていない');
  ok(run.particles.some((p) => p.shape === 'crystal' && p.el === 'ice' && p.grav >= 400),
    '凍結破砕の結晶片が出ていない');
}

// ── 貫通の軌跡 ──────────────────────────────────────────────────────────────
sec('貫通弾が敵を突き抜けた軌跡を残す');
{
  const run = newRun();
  const e = makeEnemy(NORMAL_ID, run.player.x + 60, run.player.y, 1, 1, () => 0.5);
  e.spawned = 1;
  run.enemies.push(e);
  const b = makeBullet({
    x: e.x, y: e.y, vx: 300, vy: 0, r: 5, pierce: 1,
    element: 'fire', color: '#e8762a', kindName: 'shot',
  });
  b.st = baseSt(3, { el: 'fire', pierce: 1 });
  run.bullets.push(b);
  run.bulletTick(1 / 60);
  ok(run.slashes.some((s) => s.thrust), '貫通の軌跡 (thrust) が残っていない');
  ok(!b.dead && run.bullets.includes(b), '貫通した弾が消えてしまった');
}

console.log(`\n== 結果 ==\n  合格 ${pass} / 不合格 ${fail}`);
process.exit(fail ? 1 : 0);
