// ============================================================================
// ワードローグ — 戦闘
//
// 武器ごとに「どう撃つか」をここへ集約する。
// resolve() が active=false を返した武器は、ここには届かない。
// ============================================================================

import { TAU, clamp, dist2, rng } from '../core/util.js';
import { makeBullet, makeField, ensureHitSet, hitsEnemy, cutEnemyWords, applyKnock } from './entities.js';
import { ELEMENTS, elementPalette } from '../data/words.js?v=3.69';
import { VERB_SLASH_STYLE, KIND_SHAPE, SUB_ACTION_MUL, SUB_ACTION_DELAY } from '../data/weapons.js?v=3.69';
import { startWeaponMotion, syncMotionShape } from './motions.js?v=3.69';

/** 秒間あたりの攻撃回数からクールダウンを計算。 */
const cdOf = (rate) => 1 / Math.max(0.05, rate);

/**
 * 武器の攻撃が届く形 (半径と扇の角度)。モーションはこの値だけを見て描くので、
 * 見た目と当たり判定は必ず一致する。
 *   斬撃 … 扇 (st.arc) を半径 st.range × 大きさ
 *   薙ぎ … 全方位を半径 st.range + 範囲
 * @param {object} st 武器ステータス
 * @param {object} [stats] プレイヤー能力 (大きさを持つ)
 * @returns {{reach:number, arc:number}}
 */
export function attackShape(st, stats = {}) {
  const size = (stats && stats.size) || 1;
  if (st.kind === 'whip') {
    return { reach: (st.range + (st.area || 0)) * size, arc: 0 };
  }
  return {
    reach: (st.range || 100) * size * (st.size || 1),
    arc: st.arc || 0,
  };
}

/**
 * 属性ごとの当たりの粒。形そのものが属性の意味になる。
 *   wind → 風の弧、fire → 火の粉、ice → 氷片、thunder → 稲妻…
 * 物理 (grav / drag / curl) も物質ごとに変える (1.78)。色と形だけでは
 * 「らしさ」が出ない — 炎は軽くて昇り、氷片と土塊は重くて落ち、水滴は
 * 放物線を描いて落ち、毒の泡はゆっくり昇り、闇の煙は渦を巻いて残る。
 *   grav … 重力 (px/s^2)。負なら浮き上がる。
 *   drag … 空気抵抗。粒の既定 (3.2) より小さいほど遠くまで飛ぶ。
 *   curl … 速度の回転 (rad/s)。渦巻き・ひらひらの表現に使う。
 */
const ELEM_FX = {
  fire:    { shape: 'ember',   n: 7, spd: 190, life: 0.5,  r: 1.7, grav: -175, drag: 2.4 },
  ice:     { shape: 'crystal', n: 6, spd: 215, life: 0.5,  r: 2.1, grav: 540,  drag: 1.6 },
  thunder: { shape: 'spark',   n: 9, spd: 340, life: 0.22, r: 1.6, grav: 60,   drag: 5.0 },
  poison:  { shape: 'bubble',  n: 6, spd: 95,  life: 0.7,  r: 2.4, grav: -118, drag: 2.2 },
  light:   { shape: 'spark',   n: 7, spd: 250, life: 0.3,  r: 1.5, grav: 30,   drag: 4.4 },
  dark:    { shape: 'smoke',   n: 5, spd: 80,  life: 0.72, r: 3.0, grav: -12,  drag: 2.0, curl: 1.7 },
  wind:    { shape: 'gust',    n: 5, spd: 260, life: 0.34, r: 2.4, grav: 0,    drag: 3.4 },
  water:   { shape: 'dot',     n: 7, spd: 185, life: 0.46, r: 2.0, grav: 660,  drag: 2.6 },
  nature:  { shape: 'leaf',    n: 5, spd: 140, life: 0.72, r: 2.2, grav: 48,   drag: 1.8, curl: 1.1 },
  steel:   { shape: 'shard',   n: 6, spd: 240, life: 0.36, r: 2.0, grav: 520,  drag: 1.7 },
  blood:   { shape: 'ink',     n: 5, spd: 180, life: 0.46, r: 2.5, grav: 400,  drag: 2.4 },
  earth:   { shape: 'shard',   n: 6, spd: 175, life: 0.44, r: 2.4, grav: 700,  drag: 1.8 },
  gold:    { shape: 'spark',   n: 7, spd: 260, life: 0.32, r: 1.6, grav: 60,   drag: 4.4 },
  none:    { shape: 'spark',   n: 5, spd: 180, life: 0.28, r: 1.8, grav: 120,  drag: 4.2 },
};

/** 命中の粒を属性の形で散らす。会心は輪も足す。粒は el を持ち、描画側が
 *  3 層パレット (芯/体/縁) で層にして描く。elSub は副属性 (複合) で、
 *  風の粒は渦巻きながら流れ (curl)、副の象徴を運ぶ。 */
function elementHitFx(run, e, el, crit, elSub = null) {
  if (!run || !run.burst) return;
  const fx = ELEM_FX[el] || ELEM_FX.none;
  const info = ELEMENTS[el] || ELEMENTS.none;
  const pal = elementPalette(el);
  const curlK = fx.shape === 'gust' ? 2.8 : (fx.curl || 0);
  const drag = fx.drag ?? 4.2;
  run.burst(e.x, e.y, crit ? fx.n + 3 : fx.n, info.color, {
    spd: fx.spd, spdMin: fx.spd * 0.25, life: fx.life, r: fx.r,
    shape: fx.shape, drag, grav: fx.grav || 0, el, elSub: elSub || null, curl: curlK,
  });
  // 芯の色の小さな粒を重ねる。単色の散らしに「熱い中心」を作る。
  if (el !== 'none') {
    run.burst(e.x, e.y, crit ? 4 : 3, pal.core, {
      spd: fx.spd * 0.55, spdMin: fx.spd * 0.15, life: fx.life * 0.7, r: fx.r * 0.62,
      shape: fx.shape === 'smoke' ? 'smoke' : 'dot', drag: drag + 0.4, grav: fx.grav || 0, el,
      elSub: elSub || null, curl: curlK,
    });
  }
  // 土は塊が落ちたあとに粉塵が残る。重い一撃ほど「土煙」が立つ。
  if (el === 'earth') {
    run.burst(e.x, e.y + e.r * 0.4, crit ? 5 : 3, info.color, {
      spd: 60, spdMin: 15, life: 0.6, r: 3.2, shape: 'smoke', drag: 2.2, grav: -30, el,
      elSub: elSub || null,
    });
  }
  // 白い芯。紙の上でも「当たった」瞬間が読める。
  run.burst(e.x, e.y, crit ? 3 : 2, '#fffdf7', {
    spd: 110, spdMin: 30, life: 0.16, r: 1.3, shape: 'dot', drag: 7,
  });
  if (crit && run.rings) {
    run.rings.push({
      x: e.x, y: e.y, r: 24, life: 0.22, maxLife: 0.22,
      color: info.color, hit: new Set(), thin: true,
    });
  }

  // 風は「斬った風が抜ける」輪をひとつ。属性の意味を形にする。
  if (el === 'wind' && run.rings) {
    run.rings.push({
      x: e.x, y: e.y, r: e.r * 3.2, life: 0.24, maxLife: 0.24,
      color: info.color, el, elSub: elSub || null, hit: new Set(), dash: true,
    });
  }
}

/**
 * 属性は色替えではなく挙動を変える。武器の形はそのままに、
 * 属性らしい追加の振る舞いを小さく重ねる (威力は主攻撃の数割まで)。
 * 風=突風で押し出す+小竜巻 / 炎=炎柱の場 / 氷=凍結+氷片 / 雷=落雷連鎖 /
 * 水=押し波 / 闇=吸い込む渦 / 聖=光柱 / 毒=毒霧 / 土=衝撃波 / 鉄=鉄片 /
 * 血=吸血の飛沫 / 草=根の減速場 / 金=硬貨の跳弾。
 */
function elementBehavior(run, wi, st, aim, kind, el, elInfo) {
  if (!el || el === 'none') return;
  const p = run.player;
  const tgt = run.nearestEnemy(p.x, p.y);
  const fx = tgt ? tgt.x : p.x + Math.cos(aim) * 130;
  const fy = tgt ? tgt.y : p.y + Math.sin(aim) * 130;
  const small = { ...st, dmg: st.dmg * 0.35 };
  switch (el) {
    case 'wind': {
      for (const e of run.enemies) {
        if (e.dead) continue;
        const d = Math.hypot(e.x - p.x, e.y - p.y);
        if (d > 220) continue;
        const a = Math.atan2(e.y - p.y, e.x - p.x);
        e.vx += Math.cos(a) * 260; e.vy += Math.sin(a) * 260;
      }
      const b = makeBullet({ x: p.x, y: p.y, vx: Math.cos(aim) * 230, vy: Math.sin(aim) * 230,
        r: 15 * st.size, size: st.size, dmg: st.dmg * 0.3, life: 1.1, pierce: 99,
        continuous: true, element: el, color: elInfo.color, shape: 'gust', kindName: 'gale' });
      b.st = small; b.wi = wi; b.tickCd = 0; run.bullets.push(b);
      break;
    }
    case 'fire':
      run.fields.push(makeField(fx, fy, 62 * st.size, st.dmg * 0.45,
        { wid: st.wid, wname: st.wname, life: 1.6, element: el, burn: Math.max(st.burn || 0, 2), heal: st.heal, enemyHeal: st.enemyHeal }));
      run.burst(fx, fy, 14, elInfo.color, { spd: 90, spdMin: 20, life: 0.55, r: 3, shape: 'ember', drag: 2, grav: -160 });
      break;
    case 'ice':
      for (const e of run.enemies) {
        if (!e.dead && dist2(e.x, e.y, fx, fy) < 110 ** 2) {
          run.damage(e, { ...small, freeze: 0.45, chill: 0.4 }, { element: el });
        }
      }
      run.burst(fx, fy, 12, elInfo.color, { spd: 230, spdMin: 60, life: 0.45, r: 2.2, shape: 'crystal', drag: 3, grav: 420 });
      break;
    case 'thunder': {
      run.lightnings.push({ x1: fx, y1: fy - 300, x2: fx, y2: fy, life: 0.2, maxLife: 0.2, color: elInfo.color, el });
      const near = run.enemies.filter((e) => !e.dead && dist2(e.x, e.y, fx, fy) < 240 ** 2)
        .sort((a, b) => dist2(a.x, a.y, fx, fy) - dist2(b.x, b.y, fx, fy)).slice(0, 3);
      let px = fx, py = fy;
      for (const e of near) {
        run.lightnings.push({ x1: px, y1: py, x2: e.x, y2: e.y, life: 0.18, maxLife: 0.18, color: elInfo.color, el });
        run.damage(e, { ...small, shock: 0.25 }, { element: el });
        px = e.x; py = e.y;
      }
      break;
    }
    case 'water': {
      const b = makeBullet({ x: p.x, y: p.y, vx: Math.cos(aim) * 270, vy: Math.sin(aim) * 270,
        r: 20 * st.size, size: st.size, dmg: st.dmg * 0.4, life: 1.0, pierce: 99,
        knock: (st.knock || 0) + 160, element: el, color: elInfo.color, shape: 'wave', kindName: 'tide' });
      b.st = small; b.wi = wi; run.bullets.push(b);
      break;
    }
    case 'dark':
      run.rings.push({ x: fx, y: fy, spiral: true, inward: true, turns: 2.2, baseAim: aim,
        reach: 130 * st.size, life: 0.55, maxLife: 0.55, color: elInfo.color, el, st: { ...small }, hit: new Set() });
      break;
    case 'light':
      run.lightnings.push({ x1: fx, y1: fy - 340, x2: fx, y2: fy, life: 0.26, maxLife: 0.26, color: elInfo.color, el });
      run.rings.push({ x: fx, y: fy, r: 54 * st.size, life: 0.3, maxLife: 0.3, color: elInfo.color, el, hit: new Set(), thin: true });
      for (const e of run.enemies) {
        if (!e.dead && dist2(e.x, e.y, fx, fy) < 80 ** 2) run.damage(e, small, { element: el });
      }
      break;
    case 'poison':
      run.fields.push(makeField(fx, fy, 66 * st.size, st.dmg * 0.4,
        { wid: st.wid, wname: st.wname, life: 2.2, element: el, poison: Math.max(st.poison || 0, 2), heal: st.heal, enemyHeal: st.enemyHeal }));
      break;
    case 'earth':
      run.rings.push({ x: p.x, y: p.y, r: 120 * st.size, life: 0.32, maxLife: 0.32, color: elInfo.color, el, hit: new Set(), thin: true });
      for (const e of run.enemies) {
        if (e.dead) continue;
        const d = Math.hypot(e.x - p.x, e.y - p.y);
        if (d < 150) { const a = Math.atan2(e.y - p.y, e.x - p.x); e.vx += Math.cos(a) * 300; e.vy += Math.sin(a) * 300; }
      }
      run.shake(2.5);
      break;
    case 'steel':
      for (let i = 0; i < 4; i++) {
        const a = aim + (i - 1.5) * 0.16;
        const b = makeBullet({ x: p.x, y: p.y, vx: Math.cos(a) * 620, vy: Math.sin(a) * 620,
          r: 3 * st.size, size: st.size, dmg: st.dmg * 0.25, life: 0.7, pierce: 2,
          element: el, color: elInfo.color, shape: 'shard', kindName: 'shot' });
        b.st = small; b.wi = wi; run.bullets.push(b);
      }
      break;
    case 'blood':
      if (tgt) run.damage(tgt, { ...small, lifesteal: Math.max(st.lifesteal || 0, 0.08) }, { element: el });
      run.burst(fx, fy, 10, elInfo.color, { spd: 190, spdMin: 50, life: 0.45, r: 2.6, shape: 'ink', drag: 3, grav: 320 });
      break;
    case 'nature':
      run.fields.push(makeField(fx, fy, 70 * st.size, st.dmg * 0.3,
        { wid: st.wid, wname: st.wname, life: 1.8, element: el, chill: 0.45, heal: st.heal, enemyHeal: st.enemyHeal }));
      break;
    case 'gold':
      for (let i = 0; i < 3; i++) {
        const a = aim + (i - 1) * 0.3;
        const b = makeBullet({ x: p.x, y: p.y, vx: Math.cos(a) * 520, vy: Math.sin(a) * 520,
          r: 4 * st.size, size: st.size, dmg: st.dmg * 0.3, life: 1.0, pierce: 0, bounce: 2, bounceLeft: 2,
          element: el, color: elInfo.color, shape: 'orb', kindName: 'shot' });
        b.st = small; b.wi = wi; run.bullets.push(b);
      }
      break;
    default: break;
  }
}

/**
 * 武器を 1 回発動させる。
 * @param {object} run
 * @param {object} wi WeaponInst
 * @param {object} res resolve() の結果
 */
export function fireWeapon(run, wi, res) {
  const st = { ...res.stats, dmg: (res.stats.dmg || 0) * (wi.chargeMul || 1) };
  wi.chargeMul = 1;
  if (res.heal) st.heal = true;
  // 結算画面の「武器ごとの与ダメージ」用。発射元の武器を st に刻む。
  // 名前は文面フルネーム (業火を斬る刃 など)。基本武器名だけだとどれか分からない。
  st.wid = wi.uid;
  st.wname = wi.title;
  const p = run.player;
  // 攻撃の種類は文中の武器語 (基本武器) が決めている (無ければ武器の既定)。
  const kind = res.kind || wi.def.kind;

  wi.flash = 1;
  wi.phase += 0.6;
  wi.attackCount = (wi.attackCount || 0) + 1;

  // 照準。敵がいれば最寄りを向く。angle を返す (敵オブジェクトではない)。
  const tgt = run.nearestEnemy(p.x, p.y);
  const aim = tgt ? Math.atan2(tgt.y - p.y, tgt.x - p.x) : p.face;
  const el = res.element || 'none';
  const elInfo = ELEMENTS[el] || ELEMENTS.none;

  // 撃つ瞬間の身体の動き。描画側がこれを見て、僅かに反って光る。
  p.castFlash = 0.18;
  p.castDir = aim;
  p.castColor = elInfo.color;
  p.castEl = el;
  p.castElSub = res.subElement || null;
  p.castKind = kind;
  // 攻撃SEは打撃フレームで1回だけ。doX 内の音は止めて二重鳴りを防ぐ。
  run.audio.weapon?.(kind, res.tail || wi.def.tail || '', el);

  // 攻撃の見た目。weaponTick が予備動作を先に始めていれば、それを
  // 打撃の瞬間へ進める。直接 fireWeapon を呼ぶテストでは、その場で
  // 振り始める。どちらも当たり判定・威力・間隔は変えない。
  const interval = 1 / Math.max(0.05, st.rate || 1);
  // 見た目の扇と間合いを、これから当てる範囲に合わせる。
  const shape = attackShape(st, p.stats);
  if (!wi.motion || wi.motion.seq < (wi.motionSeq || 0)) {
    const m = startWeaponMotion(wi, res, aim, {
      interval, elapsed: 0, reach: shape.reach, arc: shape.arc,
    });
    // 予備動作を先に始めていない直接攻撃は、打撃の瞬間から見せる。
    m.elapsed = m.impactAt;
  } else {
    wi.aim = aim;
    wi.motion.aim = aim;
    wi.motion.baseAim = aim;
    syncMotionShape(wi.motion, shape.reach, shape.arc);
    wi.motion.elapsed = Math.max(wi.motion.elapsed, wi.motion.impactAt);
  }

  run.audio.suppress = true;
  try { dispatchKind(run, wi, st, aim, kind, el, elInfo); } finally { run.audio.suppress = false; }
  // 文中の属性は全部発動する (主属性だけでなく副・3つ目以降も)。
  // 「雷燃える氷」なら落雷連鎖・炎柱・凍結が全部見える。
  const els = [...new Set([...((st.els && st.els.length) ? st.els : [el]),
    ...(st.burn > 0 ? ['fire'] : []), ...(st.poison > 0 ? ['poison'] : []),
    ...(st.freeze > 0 ? ['ice'] : []), ...(st.shock > 0 ? ['thunder'] : [])])];
  for (const e2 of els) elementBehavior(run, wi, st, aim, kind, e2, ELEMENTS[e2] || elInfo);

  // 属性融合。主攻撃のあと、融合した振る舞いが続く (蒸気の雲・爆発・
  // 広がる感電・炎や冷気の場)。融合の定義は data/fusion.js、主攻撃側の
  // 再配分は weapon.js の applyFusionStats。
  if (st.fusion) applyFusion(run, wi, st, aim, kind, el, elInfo);

  // 動作合成。副動作は同じ攻撃サイクルの中で少し遅れて実行する。
  // 間隔 (rate) は変えない。実行は run.pendingTick が担う。
  if (st.subKind && Array.isArray(run.pendingActions)) {
    run.pendingActions.push({
      delay: Math.min(SUB_ACTION_DELAY, interval * 0.45),
      wi, aim, subKind: st.subKind,
    });
    // 予告。副動作の字が薄く浮かぶ — 「斬ってから、貫く」が先に読める。
    verbGlyphFx(run, st.subKind, elInfo, false);
  }

  // 反動。プレイヤー自身が押し戻される。
  if (st.recoil) {
    p.vx -= Math.cos(aim) * st.recoil * 2.6;
    p.vy -= Math.sin(aim) * st.recoil * 2.6;
  }
}

/**
 * 攻撃の型ごとに実行関数へ振り分ける。主動作・副動作で共有する。
 */
function dispatchKind(run, wi, st, aim, kind, el, elInfo) {
  switch (kind) {
    case 'slash': doSlash(run, wi, st, aim, el, elInfo); break;
    case 'dual': doDual(run, wi, st, aim, el, elInfo); break;
    case 'shot':  doShot(run, wi, st, aim, false, el, elInfo); break;
    case 'pierce': doShot(run, wi, st, aim, false, el, elInfo); break;
    case 'bomb':  doBomb(run, wi, st, aim, el, elInfo); break;
    case 'chain': doChain(run, wi, st, aim, el); break;
    case 'boomerang': doShot(run, wi, st, aim, true, el, elInfo); break;
    case 'whip':  doWhip(run, wi, st, aim, el, elInfo); break;
    case 'aura':  doAura(run, wi, st, el); break;
    case 'beam':  doBeam(run, wi, st, aim, el, elInfo); break;
    case 'flame': doFlame(run, wi, st, aim, el, elInfo); break;
    case 'spray': doSpray(run, wi, st, aim, el, elInfo); break;
    case 'gust': doGust(run, wi, st, aim, el, elInfo); break;
    case 'bolt': doBolt(run, wi, st, aim, el, elInfo); break;
    case 'rain': doRain(run, wi, st, aim, el, elInfo); break;
    case 'shadow': doShadow(run, wi, st, aim, el, elInfo); break;
    case 'wave': doWave(run, wi, st, aim, el, elInfo); break;
    case 'meteor': doMeteor(run, wi, st, el, elInfo); break;
    case 'thrust': doThrust(run, wi, st, aim, el, elInfo); break;
    case 'smash': doSmash(run, wi, st, aim, el, elInfo); break;
    case 'sweep': doSweep(run, wi, st, aim, el, elInfo); break;
    case 'vortex': doVortex(run, wi, st, aim, el, elInfo); break;
    case 'nova': doNova(run, wi, st, aim, el, elInfo); break;
    case 'blaze': doBlaze(run, wi, st, aim, el, elInfo); break;
    case 'venom': doVenom(run, wi, st, aim, el, elInfo); break;
    case 'gale': doGale(run, wi, st, aim, el, elInfo); break;
    case 'tide': doTide(run, wi, st, aim, el, elInfo); break;
    case 'void': doVoid(run, wi, st, aim, el, elInfo); break;
    case 'quake': doQuake(run, wi, st, aim, el, elInfo); break;
    case 'shard': doShard(run, wi, st, aim, el, elInfo); break;
    case 'reap': doReap(run, wi, st, aim, el, elInfo); break;
    case 'flurry': doFlurry(run, wi, st, aim, el, elInfo); break;
    case 'snip': doSnip(run, wi, st, aim, el, elInfo); break;
    case 'grind': doGrind(run, wi, st, aim, el, elInfo); break;
    default: break;
  }
}

/** 副動作の動詞を表す字。合成の順序 (主→副) を目で追うための目印。 */
const SUB_GLYPH = {
  slash: '斬', pierce: '貫', thrust: '突', sweep: '薙', smash: '砕', shot: '射',
};

/**
 * 副動作の字の残像。予約された瞬間に薄く浮かび (予告)、実行の瞬間に
 * 濃く弾ける。文の意味が「絵の順序」として読めるようにするための演出で、
 * 威力・間隔・当たり判定には一切触らない。
 */
function verbGlyphFx(run, kind, elInfo, strong) {
  const ch = SUB_GLYPH[kind];
  if (!ch || !run || !Array.isArray(run.particles)) return;
  const p = run.player;
  run.particles.push({
    x: p.x, y: p.y - 30,
    vx: 0, vy: strong ? -64 : -40,
    r: strong ? 9 : 6.5,
    life: strong ? 0.5 : 0.85, maxLife: strong ? 0.5 : 0.85,
    color: elInfo ? elInfo.color : '#c9971f', grav: -30, drag: 2,
    shape: 'glyph', char: ch, rot: 0,
  });
  run.trimParticles?.();
  if (strong && run.rings) {
    run.rings.push({
      x: p.x, y: p.y, r: 30, life: 0.24, maxLife: 0.24,
      color: elInfo ? elInfo.color : '#c9971f', hit: new Set(), thin: true,
    });
  }
}

/**
 * 動作合成の副動作を実行する (run.pendingTick から呼ばれる)。
 * その時点の文で再解決し、合成が続いているときだけ、威力を落とした
 * ステータスで副動作の型を実行する。モーションも副動作の型で起こす
 * (突きなら突きの所作が、斬撃の振りのあとに続いて描かれる)。
 * @param {object} run
 * @param {object} wi WeaponInst
 * @param {number} aim 主動作の照準
 * @param {string} subKind 予約された副動作の型
 */
export function fireSubAction(run, wi, aim, subKind) {
  const res = wi.resolve(run.player.stats);
  if (!res.active || res.stats.subKind !== subKind) return;
  const st = res.stats;
  const st2 = {
    ...st,
    dmg: st.dmg * (st.subMul || SUB_ACTION_MUL),
    subKind: null,
    fusion: null,
    shape: KIND_SHAPE[subKind] || st.shape,
  };
  const el = res.element || 'none';
  const elInfo = ELEMENTS[el] || ELEMENTS.none;
  const interval = 1 / Math.max(0.05, st.rate || 1);
  const shape = attackShape(st2, run.player.stats);
  const m = startWeaponMotion(wi, { ...res, kind: subKind }, aim, {
    interval, elapsed: 0, reach: shape.reach, arc: shape.arc,
  });
  // 予備動作を待たず、打撃の瞬間から見せる (主動作の直後なので間を置かない)。
  if (m) m.elapsed = m.impactAt;
  wi.flash = 1;
  // 実行の合図。予告で浮かんだ字が、今度は濃く弾ける。
  verbGlyphFx(run, subKind, elInfo, true);
  dispatchKind(run, wi, st2, aim, subKind, el, elInfo);
}

// ─────────────────────────────────────────────────────────────────────────────
// 属性融合の振る舞い
// ─────────────────────────────────────────────────────────────────────────────

/** 融合効果の焦点。最も近い敵の位置。いなければ照準の先。 */
function fusionFocus(run, st, aim) {
  const p = run.player;
  const tgt = run.nearestEnemy(p.x, p.y);
  if (tgt) return { x: tgt.x, y: tgt.y };
  const reach = attackShape(st, p.stats).reach;
  return {
    x: p.x + Math.cos(aim) * reach * 0.6,
    y: p.y + Math.sin(aim) * reach * 0.6,
  };
}

/**
 * 融合の「場」を置く。中にいる敵へ tick 秒ごとに当て直す継続型。
 * 描画ラベル (f.el) は融合 ID にし、render が融合パレットで描く。
 * ダメージと状態異常の判定は element (実属性) で行う。
 */
function fusionField(run, st, x, y, r, tickDmg, life, element, status, fusionId) {
  const f = makeField(x, y, r, tickDmg, {
    wid: st.wid, wname: st.wname,
    life, tick: 0.5, element, elSub: st.elSub || null, fusion: fusionId, ...status,
  });
  f.el = fusionId;
  run.fields.push(f);
  return f;
}

/**
 * 融合した攻撃の追加の振る舞い。主攻撃 (dispatchKind) のあとに続く。
 * どの融合も「範囲・継続・伝播」の形で効き、単体火力は weapon.js 側の
 * 再配分 (主攻撃の微減) で相殺する。
 */
function applyFusion(run, wi, st, aim, kind, el, elInfo) {
  const p = run.player;
  const size = st.size || 1;
  const area = st.area || 0;
  const focus = fusionFocus(run, st, aim);

  switch (st.fusion) {
    case 'steam': {
      // 蒸気。攻撃の届く場所に白い雲が残り、中の敵を蒸し続ける。
      const r = (56 + area * 0.5) * size;
      fusionField(run, st, focus.x, focus.y, r, st.dmg * 0.10, 2.4, 'fire',
        { burn: Math.max(1, (st.burn || 0) * 0.5) }, 'steam');
      run.burst(focus.x, focus.y, 10, '#eaf4fb', {
        spd: 60, spdMin: 15, life: 0.7, r: 3.4, shape: 'smoke', drag: 2.5, grav: -26,
        el: 'steam', elSub: null,
      });
      run.audio.tone({ freq: 480, type: 'sine', dur: 0.16, vol: 0.04, slide: -0.7 });
      break;
    }
    case 'steamblast': {
      // 蒸気爆発。熱衝撃で焦点が爆裂し、周囲を吹き飛ばす。
      const r = (58 + area * 0.5) * size;
      const st2 = { ...st, dmg: st.dmg * 0.45, fusion: null };
      run.rings.push({
        x: focus.x, y: focus.y, r, life: 0.3, maxLife: 0.3,
        color: '#ffd8a8', el: 'steamblast', hit: new Set(), star: true,
      });
      run.burst(focus.x, focus.y, 14, '#ffe9c9', {
        spd: 300, spdMin: 90, life: 0.4, r: 2.6, shape: 'smoke', drag: 3.2,
        el: 'steamblast', elSub: null,
      });
      run.burst(focus.x, focus.y, 8, '#f76707', {
        spd: 340, spdMin: 120, life: 0.3, r: 1.8, shape: 'spark', drag: 5,
        el: 'fire', elSub: null,
      });
      for (const e of run.enemies) {
        if (e.dead || dist2(e.x, e.y, focus.x, focus.y) > (r + e.r) ** 2) continue;
        run.damage(e, st2, { direct: true, crit: rollCrit(st2), knock: (st.knock || 0) + 150, element: 'fire', burn: 1 });
      }
      run.audio.tone({ freq: 140, type: 'square', dur: 0.18, vol: 0.08, slide: 0.5 });
      run.shake(3);
      break;
    }
    case 'conduct': {
      // 感電。連鎖する攻撃は resolve 側で跳躍と感電が伸びている。
      // それ以外の攻撃では、濡れた敵から小さな稲妻が跳ねる。
      if (kind === 'chain') break;
      const st2 = {
        ...st, dmg: st.dmg * 0.45, fusion: null,
        shock: Math.max(st.shock || 0, 0.25), chain: 3,
      };
      chainOnce(run, st2, 'thunder', focus.x, focus.y);
      break;
    }
    case 'firestorm': {
      // 炎嵐。炎が風に運ばれて広がり、焦点に燃える場が残る。
      const r = (58 + area * 0.5) * size;
      fusionField(run, st, focus.x, focus.y, r, st.dmg * 0.13, 2.0, 'fire',
        { burn: Math.max(2, st.burn || 0) }, 'firestorm');
      run.burst(focus.x, focus.y, 10, elInfo.color, {
        spd: 190, spdMin: 50, life: 0.45, r: 2.6, shape: 'ember', drag: 2.4, grav: -30,
        el: 'fire', elSub: 'wind',
      });
      break;
    }
    case 'blizzard': {
      // 吹雪。冷気の場が残り、中の敵を減速させる。
      const r = (60 + area * 0.5) * size;
      fusionField(run, st, focus.x, focus.y, r, st.dmg * 0.085, 2.2, 'ice',
        { chill: Math.max(0.35, st.chill || 0) }, 'blizzard');
      run.burst(focus.x, focus.y, 10, '#e8fbff', {
        spd: 170, spdMin: 50, life: 0.4, r: 2.0, shape: 'crystal', drag: 3.4,
        el: 'ice', elSub: 'wind',
      });
      break;
    }
    case 'mud': {
      // 泥。足を取る場が残る (撃退の弱体化は resolve 側)。
      const r = (56 + area * 0.5) * size;
      fusionField(run, st, focus.x, focus.y, r, st.dmg * 0.09, 3.0, 'earth',
        { chill: 0.3 }, 'mud');
      run.burst(focus.x, focus.y, 8, '#8a6f42', {
        spd: 150, spdMin: 40, life: 0.4, r: 2.6, shape: 'shard', drag: 4,
        el: 'earth', elSub: 'water',
      });
      break;
    }
    case 'pollution': {
      // 汚染。毒が水に溶けて広がり、場の中の敵を毒し続ける。
      const r = (56 + area * 0.5) * size;
      fusionField(run, st, focus.x, focus.y, r, st.dmg * 0.11, 3.0, 'poison',
        { poison: Math.max(2.5, st.poison || 0) }, 'pollution');
      run.burst(focus.x, focus.y, 8, '#57ab5a', {
        spd: 90, spdMin: 20, life: 0.6, r: 2.6, shape: 'bubble', drag: 3, grav: -18,
        el: 'poison', elSub: 'water',
      });
      break;
    }
    default: break;
  }
}

// 炎を前方へ扇状に吹きつける。近距離の敵をまとめて焼く。
function doFlame(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const reach = st.range * 1.35 * st.size;
  const arc = Math.min(2.0, 1.15 + (st.area || 0) / 100);
  run.slashes.push({ x: p.x, y: p.y, a: aim, r: reach, arc, life: 0.38, maxLife: 0.38, color: elInfo.color, el, elSub: st.elSub || null, flame: true, hit: new Set() });
  run.burst(p.x + Math.cos(aim) * reach * 0.55, p.y + Math.sin(aim) * reach * 0.55, 20, elInfo.color, {
    a: aim, spread: arc, spd: 180, spdMin: 40, life: 0.5, r: 3, shape: 'ember', drag: 2, grav: -35,
  });
  for (const e of run.enemies) {
    if (e.dead || dist2(e.x, e.y, p.x, p.y) > (reach + e.r) ** 2) continue;
    let d = Math.atan2(e.y - p.y, e.x - p.x) - aim;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    if (Math.abs(d) <= arc / 2) run.damage(e, st, { direct: true, crit: rollCrit(st), knock: st.knock, element: el, burn: st.burn });
  }
  run.audio.tone({ freq: 180, type: 'sawtooth', dur: 0.18, vol: 0.08, slide: 2.5 });
  run.shake(1.8);
}

// 隕石は敵の頭上から落とし、着弾で通常の爆発処理に入れる。
function doMeteor(run, wi, st, el, elInfo) {
  const p = run.player;
  const target = run.nearestEnemy(p.x, p.y);
  if (!target) return;
  const x = target.x + (run.rand() - 0.5) * 52;
  const y = target.y - 300;
  const b = makeBullet({ x, y, vx: (target.x - x) * 0.25, vy: 620, r: 12 * st.size, size: st.size,
    life: 1.1, pierce: 99, explode: Math.max(st.explode, 44 + (st.area || 0)), burn: st.burn,
    knock: st.knock || 90, element: el, color: elInfo.color, shape: 'bomb', kindName: 'bomb' });
  b.st = st; b.wi = wi; run.bullets.push(b);
  run.burst(x, y, 8, elInfo.color, { spd: 95, spdMin: 25, life: 0.35, r: 3, shape: 'ember', grav: 40 });
}

// 水鉄砲。細い水の筋をまっすぐ飛ばす。連射が効き、count で水流が増える。
function doSpray(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const n = Math.max(1, Math.round(st.count || 1));
  const speed = Math.max(500, st.speed || 300);
  for (let i = 0; i < n; i++) {
    const a = aim + (run.rand() - 0.5) * 0.14;
    const b = makeBullet({
      x: p.x + Math.cos(a) * 14, y: p.y + Math.sin(a) * 14,
      vx: Math.cos(a) * speed, vy: Math.sin(a) * speed,
      r: 4 * st.size, size: st.size, dmg: st.dmg * 0.6,
      life: 0.5, pierce: st.pierce, element: el, color: elInfo.color,
      kindName: 'shot',
    });
    b.st = st; b.wi = wi;
    run.bullets.push(b);
  }
  run.burst(p.x + Math.cos(aim) * 14, p.y + Math.sin(aim) * 14, 4, elInfo.color, {
    a: aim, spread: 0.3, spd: 200, life: 0.2, r: 2, shape: 'dot', drag: 6,
  });
  run.audio.shoot();
}

// 落雷。敵の頭上から稲妻を落とす。
function doBolt(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const n = Math.max(1, Math.round(st.count || 1));
  const near = run.enemies
    .filter((e) => !e.dead && dist2(e.x, e.y, p.x, p.y) < 420 * 420)
    .sort((a, b) => dist2(a.x, a.y, p.x, p.y) - dist2(b.x, b.y, p.x, p.y));
  for (let i = 0; i < n; i++) {
    const e = near[i % Math.max(1, near.length)] || null;
    const x = e ? e.x : p.x + Math.cos(aim) * 120;
    const y = e ? e.y : p.y + Math.sin(aim) * 120;
    run.lightnings.push({
      x1: x, y1: y - 320, x2: x, y2: y,
      life: 0.22, maxLife: 0.22,
      color: elInfo.color, el, elSub: st.elSub || null,
    });
    run.burst(x, y, 6, elInfo.color, {
      spd: 160, spdMin: 40, life: 0.24, r: 2, shape: 'spark', drag: 5,
    });
    for (const t of run.enemies) {
      if (t.dead || dist2(t.x, t.y, x, y) > (26 + t.r) ** 2) continue;
      run.damage(t, st, { direct: true, crit: rollCrit(st), element: el });
    }
  }
  run.audio.tone({ freq: 1400, type: 'sawtooth', dur: 0.1, vol: 0.07, slide: 0.4 });
  run.shake(2);
}

// 突風。広い範囲を吹き抜け、敵を押し戻す。
function doGust(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const reach = st.range * 1.4 * st.size;
  const arc = Math.min(2.4, 1.3 + (st.area || 0) / 90);
  run.slashes.push({
    x: p.x, y: p.y, a: aim, r: reach, arc,
    life: 0.3, maxLife: 0.3,
    color: elInfo.color, el, elSub: st.elSub || null, hit: new Set(),
  });
  run.burst(p.x + Math.cos(aim) * reach * 0.5, p.y + Math.sin(aim) * reach * 0.5, 8, elInfo.color, {
    a: aim, spread: arc, spd: 240, life: 0.34, r: 2.6, shape: 'gust', drag: 4,
  });
  for (const e of run.enemies) {
    if (e.dead) continue;
    const d = Math.hypot(e.x - p.x, e.y - p.y);
    if (d > reach + e.r) continue;
    const diff = Math.atan2(Math.sin(Math.atan2(e.y - p.y, e.x - p.x) - aim), Math.cos(Math.atan2(e.y - p.y, e.x - p.x) - aim));
    if (Math.abs(diff) > arc / 2) continue;
    const push = 90 + (st.knock || 0);
    e.vx += Math.cos(aim) * push * 2.2;
    e.vy += Math.sin(aim) * push * 2.2;
    run.damage(e, st, { direct: true, crit: rollCrit(st), knock: st.knock, element: el });
  }
  run.audio.tone({ freq: 520, type: 'noise', dur: 0.22, vol: 0.06, slide: -0.6 });
  run.shake(1.2);
}

// 雨。前方の帯に小さな水滴を降らせる。
function doRain(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const n = Math.max(6, Math.round(6 + (st.count || 1) * 2));
  const dist = st.range * 1.2;
  for (let i = 0; i < n; i++) {
    const off = (run.rand() - 0.5) * dist * 1.6;
    const x = p.x + Math.cos(aim) * dist + Math.cos(aim + Math.PI / 2) * off;
    const y = p.y + Math.sin(aim) * dist + Math.sin(aim + Math.PI / 2) * off - 240;
    const b = makeBullet({
      x, y, vx: 0, vy: 420,
      r: 3 * st.size, size: st.size, dmg: st.dmg * 0.45,
      life: 1.2, pierce: 0, element: el, color: elInfo.color,
      kindName: 'shot',
    });
    b.st = st; b.wi = wi;
    run.bullets.push(b);
  }
  run.audio.tone({ freq: 720, type: 'sine', dur: 0.2, vol: 0.05, slide: -0.8 });
}

// 暗黒球。ゆっくり敵を追う闇の玉。
function doShadow(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const n = Math.max(1, Math.round(st.count || 1));
  for (let i = 0; i < n; i++) {
    const a = aim + (i - (n - 1) / 2) * 0.3;
    const b = makeBullet({
      x: p.x + Math.cos(a) * 16, y: p.y + Math.sin(a) * 16,
      vx: Math.cos(a) * 200, vy: Math.sin(a) * 200,
      r: 7 * st.size, size: st.size, dmg: st.dmg,
      life: 1.6, pierce: 99, homing: 0.5,
      // 暗黒球の専用描画 (drawVoidBullet) を使う。'shot' のままだと
      // 属性なしの杖は灰色の汎用弾に見え、名前と絵が食い違う。
      // 'void' にすると消滅時の縮退 (voidImplode) まで付いて性能が変わるので分ける。
      element: el, color: elInfo.color, shape: 'orb', kindName: 'shadow',
    });
    b.st = st; b.wi = wi;
    run.bullets.push(b);
  }
  run.audio.tone({ freq: 220, type: 'sine', dur: 0.18, vol: 0.06, slide: -0.5 });
}

// 波動。プレイヤーを中心に広がる環。触れた敵を巻き込む。
function doWave(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const reach = st.range * 1.5 * st.size;
  run.rings.push({
    x: p.x, y: p.y,
    spiral: true,
    turns: 1,
    baseAim: aim,
    reach,
    life: 0.45, maxLife: 0.45,
    color: elInfo.color, el, elSub: st.elSub || null,
    st: { ...st },
    hit: new Set(),
  });
  run.rings.push({
    x: p.x, y: p.y,
    r: 30, life: 0.3, maxLife: 0.3,
    color: elInfo.color, hit: new Set(), thin: true,
  });
  run.audio.tone({ freq: 300, type: 'sine', dur: 0.3, vol: 0.07, slide: 1.6 });
}

// ─────────────────────────────────────────────────────────────────────────────
// 意味ごとの攻撃。違う動詞・属性は違う挙動と違う演出になる。
// ─────────────────────────────────────────────────────────────────────────────

// 突き。細長い槍で正面を一直線に穿つ。斬撃の扇でも射撃の弾でもない。
function doThrust(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const isDragon = (wi.tail || wi.def.tail) === '矛';
  const reach = st.range * (isDragon ? 1.9 : 1.5) * st.size;
  const speed = Math.max(600, st.speed || 400) * 1.4;
  const b = makeBullet({
    x: p.x + Math.cos(aim) * 12, y: p.y + Math.sin(aim) * 12,
    vx: Math.cos(aim) * speed, vy: Math.sin(aim) * speed,
    r: (isDragon ? 7 : 4) * st.size, size: st.size, dmg: st.dmg,
    life: 0.7, pierce: st.pierce + 3, element: el, color: elInfo.color,
    shape: 'lance', kindName: 'shot',
  });
  b.st = st; b.wi = wi; run.bullets.push(b);
  // 踏み込みの細い弧。突いた軌道を読ませる (モーションがあればその軌跡)。
  const motion = wi.motion || null;
  if (motion) syncMotionShape(motion, reach * 0.6, 0.5);
  run.slashes.push({ x: p.x, y: p.y, a: aim, r: reach * 0.6, arc: 0.5, life: 0.2, maxLife: 0.2, color: elInfo.color, el, elSub: st.elSub || null, thrust: true, sword: (wi.tail || wi.def.tail) === '剣', motion, hit: new Set() });
  hitSector(run, p.x, p.y, aim, reach * 0.6, 0.5, st, el, run.slashes.at(-1).hit);
  if (isDragon) {
    // 龍撃。穂先の先で衝撃の輪が開く。
    run.rings.push({ x: p.x + Math.cos(aim) * reach * 0.8, y: p.y + Math.sin(aim) * reach * 0.8,
      r: 46 * st.size, life: 0.3, maxLife: 0.3, color: elInfo.color, el, hit: new Set(), thin: true });
    run.burst(p.x + Math.cos(aim) * reach * 0.8, p.y + Math.sin(aim) * reach * 0.8, 12, elInfo.color,
      { a: aim, spread: 0.9, spd: 300, spdMin: 80, life: 0.35, r: 2.4, shape: 'spark', drag: 5 });
  }
  p.vx += Math.cos(aim) * 60; p.vy += Math.sin(aim) * 60;
  run.burst(p.x + Math.cos(aim) * reach * 0.5, p.y + Math.sin(aim) * reach * 0.5, 5, elInfo.color, { a: aim, spread: 0.3, spd: 300, spdMin: 100, life: 0.2, r: 1.6, shape: 'spark', drag: 6 });
  run.audio.tone({ freq: 700, type: 'triangle', dur: 0.1, vol: 0.06, slide: 1.8 });
}

// 打撃。前方の一点を叩き割り、衝撃波で吹き飛ばす。
function doSmash(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const reach = st.range * 0.8 * st.size;
  const cx = p.x + Math.cos(aim) * reach, cy = p.y + Math.sin(aim) * reach;
  const rad = (st.range * 0.55 + (st.area || 0)) * st.size;
  run.rings.push({ x: cx, y: cy, r: rad, life: 0.3, maxLife: 0.3, color: elInfo.color, el, elSub: st.elSub || null, star: true, hit: new Set() });
  // 叩き割った場所にはひびが残る (1.79)。
  run.addDecal({ x: cx, y: cy, r: rad * 0.6, color: elInfo.color, kind: 'crack', life: 13, maxLife: 13, seed: (cx * 0.013 + cy * 0.017) % 1 });
  const fx = ELEM_FX[el] || ELEM_FX.none;
  run.burst(cx, cy, 12, elInfo.color, { spd: fx.spd * 1.3, spdMin: 60, life: 0.4, r: fx.r, shape: 'shard', drag: 4 });
  for (const e of run.enemies) {
    if (e.dead || dist2(e.x, e.y, cx, cy) > (rad + e.r) ** 2) continue;
    run.damage(e, st, { direct: true, crit: rollCrit(st), knock: (st.knock || 0) + 90, element: el });
  }
  run.audio.tone({ freq: 120, type: 'square', dur: 0.16, vol: 0.09, slide: 0.5 });
  run.shake(4);
}

// 薙ぎ払い。広く薄い三日月で横一帯を刈る。
function doSweep(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const reach = st.range * 1.2 * st.size;
  const arc = clamp((st.arc || 1.8) * 1.9, 2.6, 3.6);
  const motion = wi.motion || null;
  if (motion) syncMotionShape(motion, reach, arc);
  run.slashes.push({ x: p.x, y: p.y, a: aim, r: reach, arc, life: 0.3, maxLife: 0.3, color: elInfo.color, el, elSub: st.elSub || null, wide: true, motion, hit: new Set() });
  const fx = ELEM_FX[el] || ELEM_FX.none;
  run.burst(p.x + Math.cos(aim) * reach * 0.8, p.y + Math.sin(aim) * reach * 0.8, 8, elInfo.color, { a: aim, spread: arc, spd: fx.spd * 1.3, spdMin: 60, life: fx.life, r: fx.r, shape: fx.shape, drag: 5 });
  hitSector(run, p.x, p.y, aim, reach, arc, st, el, run.slashes.at(-1).hit);
  run.audio.slash();
}

// 吸引。敵を手元へ引き寄せる inward 渦。
function doVortex(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const reach = st.range * 1.6 * st.size;
  run.rings.push({ x: p.x, y: p.y, spiral: true, inward: true, turns: 2.4, baseAim: aim, reach, life: 0.6, maxLife: 0.6, color: elInfo.color, el, elSub: st.elSub || null, st: { ...st }, hit: new Set() });
  run.audio.tone({ freq: 240, type: 'sine', dur: 0.3, vol: 0.06, slide: -0.8 });
}

// 氷結。広がる六角の凍結陣。触れた敵を凍らせる。
function doNova(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const reach = st.range * 1.5 * st.size;
  run.rings.push({ x: p.x, y: p.y, nova: true, reach, life: 0.5, maxLife: 0.5, color: elInfo.color, el, elSub: st.elSub || null, st: { ...st, freeze: Math.max(st.freeze || 0, 0.5), chill: Math.max(st.chill || 0, 0.3) }, hit: new Set() });
  run.burst(p.x, p.y, 12, elInfo.color, { spd: 220, spdMin: 60, life: 0.4, r: 2.2, shape: 'crystal', drag: 4 });
  run.audio.tone({ freq: 900, type: 'sine', dur: 0.2, vol: 0.06, slide: -1.2 });
}

// 燃焼。火炎扇 + 地面に残る燃焼フィールド。
function doBlaze(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const reach = st.range * 1.35 * st.size;
  const arc = Math.min(2.0, 1.15 + (st.area || 0) / 100);
  run.slashes.push({ x: p.x, y: p.y, a: aim, r: reach, arc, life: 0.38, maxLife: 0.38, color: elInfo.color, el, elSub: st.elSub || null, flame: true, hit: new Set() });
  const cx = p.x + Math.cos(aim) * reach * 0.6, cy = p.y + Math.sin(aim) * reach * 0.6;
  run.fields.push(makeField(cx, cy, reach * 0.5, st.dmg * 0.5, { wid: st.wid, wname: st.wname, life: 2.2, element: el, elSub: st.elSub || null, burn: Math.max(st.burn || 0, 2) }));
  // 燃やした地面は焦げ跡として残る (1.79)。
  run.addDecal({ x: cx, y: cy, r: reach * 0.4, color: elInfo.color, kind: 'scorch', life: 13, maxLife: 13, seed: (cx * 0.011 + cy * 0.013) % 1 });
  run.burst(cx, cy, 16, elInfo.color, { a: aim, spread: arc, spd: 160, spdMin: 40, life: 0.5, r: 2.6, shape: 'ember', drag: 2, grav: -30 });
  for (const e of run.enemies) {
    if (e.dead || dist2(e.x, e.y, p.x, p.y) > (reach + e.r) ** 2) continue;
    let d = Math.atan2(e.y - p.y, e.x - p.x) - aim;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    if (Math.abs(d) <= arc / 2) run.damage(e, st, { direct: true, crit: rollCrit(st), knock: st.knock, element: el, burn: st.burn });
  }
  run.audio.tone({ freq: 180, type: 'sawtooth', dur: 0.2, vol: 0.08, slide: 2.5 });
  run.shake(1.8);
}

// 毒霧。敵の 위치에毒の雲を置く (プレイヤーには纏わない)。
function doVenom(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const tgt = run.nearestEnemy(p.x, p.y);
  const cx = tgt ? tgt.x : p.x + Math.cos(aim) * st.range;
  const cy = tgt ? tgt.y : p.y + Math.sin(aim) * st.range;
  const rad = (st.range * 0.5 + (st.area || 0)) * st.size;
  run.fields.push(makeField(cx, cy, rad, st.dmg * 0.5, { wid: st.wid, wname: st.wname, life: 2.6, element: el, elSub: st.elSub || null, poison: Math.max(st.poison || 0, 2) }));
  run.burst(cx, cy, 10, elInfo.color, { spd: 90, spdMin: 20, life: 0.7, r: 2.6, shape: 'bubble', drag: 3, grav: -20 });
  run.audio.tone({ freq: 320, type: 'sine', dur: 0.2, vol: 0.05, slide: -0.6 });
}

// 竜巻。前方へ進む渦。巻き込んだ敵を引き寄せて刻む。
function doGale(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const b = makeBullet({
    x: p.x + Math.cos(aim) * 14, y: p.y + Math.sin(aim) * 14,
    vx: Math.cos(aim) * 240, vy: Math.sin(aim) * 240,
    r: 16 * st.size, size: st.size, dmg: st.dmg * 0.5,
    life: 1.4, pierce: 99, continuous: true, element: el, color: elInfo.color,
    shape: 'gust', kindName: 'gale',
  });
  b.st = st; b.wi = wi; b.tickCd = 0; run.bullets.push(b);
  run.audio.tone({ freq: 520, type: 'noise', dur: 0.3, vol: 0.06, slide: -0.6 });
}

// 押し波。広く進む水の壁。敵を押し流す。
function doTide(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const b = makeBullet({
    x: p.x + Math.cos(aim) * 14, y: p.y + Math.sin(aim) * 14,
    vx: Math.cos(aim) * 260, vy: Math.sin(aim) * 260,
    r: 20 * st.size, size: st.size, dmg: st.dmg,
    life: 1.2, pierce: 99, knock: (st.knock || 0) + 120, element: el, color: elInfo.color,
    shape: 'wave', kindName: 'tide',
  });
  b.st = st; b.wi = wi; run.bullets.push(b);
  run.burst(p.x + Math.cos(aim) * 14, p.y + Math.sin(aim) * 14, 8, elInfo.color, { a: aim, spread: 1.2, spd: 180, spdMin: 60, life: 0.3, r: 2, shape: 'dot', drag: 5 });
  run.audio.tone({ freq: 400, type: 'sine', dur: 0.25, vol: 0.07, slide: -0.8 });
}

// 暗黒。ゆっくり追う闇の玉。消えるときに縮退して引き込む。
function doVoid(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const b = makeBullet({
    x: p.x + Math.cos(aim) * 16, y: p.y + Math.sin(aim) * 16,
    vx: Math.cos(aim) * 160, vy: Math.sin(aim) * 160,
    r: 8 * st.size, size: st.size, dmg: st.dmg,
    life: 1.6, pierce: 99, homing: 0.6, element: el, color: elInfo.color,
    shape: 'orb', kindName: 'void',
  });
  b.st = st; b.wi = wi; run.bullets.push(b);
  run.audio.tone({ freq: 220, type: 'sine', dur: 0.2, vol: 0.06, slide: -0.5 });
}

// 地走り。正面へ地面の亀裂が順に走る。
// 棘は足元近くから間合いまで、直径以下の間隔で連続させる。以前は棘 5 本を
// 間隔 57px ほどで置いていたので、棘と棘のあいだに立つ敵にも、最初の棘より
// 手前にいる敵にも当たらず、「重いだけの武器」になっていた。
// 起点には槌の叩きつけ (arc の扇) を置き、足元を埋める。叩きつけと棘は
// hit セットを共有するので、1 振りで同じ敵に二度当たることもない。
function doQuake(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const reach = st.range * st.size;
  const spikeR = 10 * st.size;
  const hit = new Set();
  // 起点の叩きつけ。arc のステータスはここの扇で効く。
  hitSector(run, p.x, p.y, aim, spikeR * 2.4, st.arc || 2.2, st, el, hit);
  // 亀裂の節の列。間隔は節の直径 (2 * spikeR) 以下に収め、一本に繋げる。
  const n = Math.max(3, Math.ceil(reach / (spikeR * 1.6)));
  for (let i = 0; i < n; i++) {
    const d = (reach * (i + 1)) / n;
    const b = makeBullet({
      x: p.x + Math.cos(aim) * d, y: p.y + Math.sin(aim) * d,
      vx: 0, vy: 0, r: spikeR, size: st.size, dmg: st.dmg,
      life: 0.9, maxLife: 0.9, delay: i * 0.05, angle: aim, segFrac: n > 1 ? i / (n - 1) : 0, pierce: 0, element: el, color: elInfo.color,
      shape: 'spike', kindName: 'spike', hitIds: hit,
    });
    b.st = st; b.wi = wi; run.bullets.push(b);
  }
  run.audio.tone({ freq: 90, type: 'square', dur: 0.2, vol: 0.08, slide: 0.4 });
  run.shake(2.5);
}

// 鉄片。貫通する金属の針を扇状に放つ。
function doShard(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const n = Math.max(3, Math.round(st.count || 1) + 2);
  const spread = Math.max(0.5, st.spread || 0.6);
  const speed = Math.max(500, st.speed || 300) * 1.2;
  for (let i = 0; i < n; i++) {
    const a = aim + (i / (n - 1) - 0.5) * spread;
    const b = makeBullet({
      x: p.x + Math.cos(a) * 12, y: p.y + Math.sin(a) * 12,
      vx: Math.cos(a) * speed, vy: Math.sin(a) * speed,
      r: 3 * st.size, size: st.size, dmg: st.dmg * 0.6,
      life: 1.2, pierce: st.pierce + 2, element: el, color: elInfo.color,
      shape: 'shard', kindName: 'shot',
    });
    b.st = st; b.wi = wi; run.bullets.push(b);
  }
  run.audio.shoot();
}

// 血刃。赤い弧で斬り、返りの帯で吸血する。
function doReap(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const reach = st.range * 1.2 * st.size;
  const arc = st.arc || 1.9;
  // 牙の所作 (顎の開閉と小さな二連の三日月) を描くため、モーションを載せる。
  // 当たり判定・威力・間隔は従来どおり (見た目だけ)。
  const motion = wi.motion || null;
  if (motion) syncMotionShape(motion, reach, arc);
  run.slashes.push({ x: p.x, y: p.y, a: aim, r: reach, arc, life: 0.3, maxLife: 0.3, color: elInfo.color, el, elSub: st.elSub || null, reap: true, motion, hit: new Set() });
  run.rings.push({ x: p.x, y: p.y, reap: true, reach, life: 0.5, maxLife: 0.5, color: elInfo.color, el, elSub: st.elSub || null, st: { ...st, lifesteal: Math.max(st.lifesteal || 0, 0.05) }, hit: new Set() });
  const fx = ELEM_FX[el] || ELEM_FX.none;
  run.burst(p.x + Math.cos(aim) * reach * 0.7, p.y + Math.sin(aim) * reach * 0.7, 7, elInfo.color, { a: aim, spread: arc, spd: fx.spd, spdMin: 60, life: fx.life, r: fx.r, shape: 'ink', drag: 5 });
  hitSector(run, p.x, p.y, aim, reach, arc, st, el, run.slashes.at(-1).hit);
  run.audio.slash();
}

// 連撃 (爪)。短い引っ掻きを 3 つ連続で叩き込む。1 回の力は軽い。
function doFlurry(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const reach = st.range * st.size;
  const arc = Math.max(0.9, (st.arc || 1.8) * 0.6);
  const motion = wi.motion || null;
  const fx = ELEM_FX[el] || ELEM_FX.none;
  for (let i = 0; i < 3; i++) {
    const a = aim + (i - 1) * 0.22;
    const r = reach * (0.8 + i * 0.12);
    run.slashes.push({ x: p.x, y: p.y, a, r, arc, life: 0.22, maxLife: 0.22, color: elInfo.color, el, elSub: st.elSub || null, motion, hit: new Set() });
    hitSector(run, p.x, p.y, a, r, arc, { ...st, dmg: st.dmg * 0.45 }, el, run.slashes.at(-1).hit);
  }
  run.burst(p.x + Math.cos(aim) * reach * 0.7, p.y + Math.sin(aim) * reach * 0.7, 6, elInfo.color, { a: aim, spread: arc, spd: fx.spd * 1.2, spdMin: 60, life: fx.life, r: fx.r, shape: fx.shape, drag: 5 });
  run.audio.slash();
}

// 挟み切り (鋏)。両側から狭い弧で挟み、急所を抜く。会心が高い。
function doSnip(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const reach = st.range * st.size;
  const arc = 0.7;
  const motion = wi.motion || null;
  const st2 = { ...st, crit: Math.min(1, (st.crit || 0) + 0.25) };
  for (const side of [-1, 1]) {
    const a = aim + side * 0.5;
    run.slashes.push({ x: p.x, y: p.y, a, r: reach, arc, life: 0.24, maxLife: 0.24, color: elInfo.color, el, elSub: st.elSub || null, motion, hit: new Set() });
    hitSector(run, p.x, p.y, a, reach, arc, st2, el, run.slashes.at(-1).hit);
  }
  run.burst(p.x + Math.cos(aim) * reach * 0.8, p.y + Math.sin(aim) * reach * 0.8, 6, elInfo.color, { a: aim, spread: 0.6, spd: 260, spdMin: 80, life: 0.2, r: 1.6, shape: 'spark', drag: 6 });
  run.audio.slash();
}

// 挽き切り (鋸)。広い弧に持続する挽き傷を残し、触れた敵を削り続ける。
function doGrind(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const reach = st.range * 1.1 * st.size;
  const arc = clamp((st.arc || 1.8) * 1.4, 2.0, 3.0);
  const motion = wi.motion || null;
  if (motion) syncMotionShape(motion, reach, arc);
  run.slashes.push({ x: p.x, y: p.y, a: aim, r: reach, arc, life: 0.4, maxLife: 0.4, color: elInfo.color, el, elSub: st.elSub || null, wide: true, motion, hit: new Set() });
  const cx = p.x + Math.cos(aim) * reach * 0.6, cy = p.y + Math.sin(aim) * reach * 0.6;
  run.fields.push(makeField(cx, cy, reach * 0.55, st.dmg * 0.4, { wid: st.wid, wname: st.wname, life: 1.2, element: el, elSub: st.elSub || null, knock: st.knock }));
  hitSector(run, p.x, p.y, aim, reach, arc, st, el, run.slashes.at(-1).hit);
  run.audio.tone({ freq: 140, type: 'sawtooth', dur: 0.2, vol: 0.06, slide: 0.6 });
}
// ─────────────────────────────────────────────────────────────────────────────
// 近接
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 扇形 (arc が TAU なら円の全体) の内側の敵に 1 回ずつ当てる。
 * hit に入っていない敵だけ。doSlash / doDual で同じ判定を使うので、
 * 見た目と当たり判定がずれる場所が 1 つも生まれない。
 * @returns {number} 当たった数
 */
function hitSector(run, x, y, aim, reach, arc, st, el, hit) {
  let n = 0;
  const full = arc >= TAU - 1e-6;
  for (const e of run.enemies) {
    if (e.dead || (hit && hit.has(e.uid))) continue;
    const d2 = dist2(e.x, e.y, x, y);
    if (d2 > reach * reach) continue;
    if (!full) {
      const a = Math.atan2(e.y - y, e.x - x);
      let diff = (a - aim) % TAU;
      if (diff > Math.PI) diff -= TAU;
      if (diff < -Math.PI) diff += TAU;
      if (Math.abs(diff) > arc / 2) continue;
    }
    if (hit) hit.add(e.uid);
    run.damage(e, st, { direct: true, crit: rollCrit(st), knock: st.knock, element: el });
    // 斬った跡が地面に残る (1.79)。見た目だけの痕跡で、判定は持たない。
    run.addDecal({
      kind: 'slash', x: e.x, y: e.y, r: Math.max(10, e.r * 1.05), a: aim,
      color: (ELEMENTS[el] || ELEMENTS.none).color, life: 9, maxLife: 9,
      seed: (e.x * 0.019 + e.y * 0.023) % 1,
    });
    n++;
  }
  return n;
}

/** 攻撃 3 回ごとの特別な振り。def.pattern に入っている武器だけが持つ。 */
const SLASH_PATTERNS = { cross: 0.65, spin: 0.72 };

function doSlash(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  // 当たる範囲と、描く扇は同じ値から作る。ここがずれると
  // 「見えていない敵に当たる」「見えている敵に当たらない」が起きる。
  const shape = attackShape(st, p.stats);
  let reach = shape.reach;
  let arc = shape.arc > 0.02 ? shape.arc : Math.PI * 2 / 3;
  // 常に同じ攻撃をしない。3 回に 1 回、十字 (前後) か旋回 (円の全体) になる。
  const patKey = wi.def.pattern && (wi.attackCount % 3 === 0) ? wi.def.pattern : null;
  const patMul = patKey ? SLASH_PATTERNS[patKey] : 1;
  const pst = patMul < 1 ? { ...st, dmg: st.dmg * patMul } : st;
  let aim2 = aim;
  let extra = null;
  if (patKey === 'cross') {
    extra = aim + Math.PI;
  } else if (patKey === 'spin') {
    arc = Math.PI * 2;
    reach *= 1.06;
  }
  // 動詞ごとの振り方。同じ斬撃でも言葉が違えば軌跡と当たり方が変わる。
  const vstyle = wi._res?.verbStyle || null;
  let dmgMul = 1;
  if (vstyle === 'cross') extra = aim + Math.PI;
  else if (vstyle === 'heavy') { reach *= 1.15; dmgMul = 1.1; }
  else if (vstyle === 'wide') { arc = Math.min(3.4, arc * 1.5); }
  else if (vstyle === 'exec') { dmgMul = 1.12; }
  else if (vstyle === 'flurry') { dmgMul = 0.55; }
  const vst = dmgMul !== 1 ? { ...pst, dmg: pst.dmg * dmgMul, knock: (pst.knock || 0) + (vstyle === 'heavy' ? 60 : 0) } : pst;
  // 旋回攻撃の輪。回った範囲を読ませる。
  if (patKey === 'spin') {
    run.rings.push({
      x: p.x, y: p.y, r: reach * 0.9, life: 0.28, maxLife: 0.28,
      color: elInfo.color, hit: new Set(), thin: true,
    });
  }
  // 刃の軌跡は、モーションの打撃〜振り抜けのあいだだけ描く。
  const motion = wi.motion || null;
  if (motion) syncMotionShape(motion, reach, arc);
  const life = motion
    ? Math.max(0.28, motion.duration - motion.windup + 0.08)
    : 0.32;
  const mk = (a, m, hitOwn) => {
    run.slashes.push({
      x: p.x, y: p.y, a,
      r: reach,
      arc,
      life, maxLife: life,
      color: elInfo.color,
      el, elSub: st.elSub || null,
      motion: m,
      vstyle,
      hit: hitOwn ? new Set() : null,
    });
    return run.slashes.at(-1);
  };
  // 数増やす系の語 (count) で斬撃が扇状に増える。幅は arc を基準に少し広げるだけ。
  // 刻 (flurry) は短い連撃を 3 つ。
  const n = vstyle === 'flurry' ? 3 : Math.max(1, Math.min(6, Math.round(st.count || 1)));
  const fan = n === 1 ? 0 : Math.min(arc * 0.6, 0.22 * (n - 1));
  const slashes = [];
  for (let i = 0; i < n; i++) {
    slashes.push(mk(aim2 + (n === 1 ? 0 : (i / (n - 1) - 0.5) * fan), motion, true));
  }
  run.audio.slash();
  // 刃の先で属性が弾ける。風なら風の弧、炎なら火の粉。
  const fx = ELEM_FX[el] || ELEM_FX.none;
  run.burst(p.x + Math.cos(aim2) * reach * 0.72, p.y + Math.sin(aim2) * reach * 0.72, 6, elInfo.color, {
    a: aim2, spread: Math.min(Math.PI, arc) * 0.9, spd: fx.spd * 1.4, spdMin: fx.spd * 0.4,
    life: fx.life, r: fx.r, shape: fx.shape, drag: 5,
  });
  for (const s of slashes) hitSector(run, p.x, p.y, s.a, reach, arc, vst, el, s.hit);
  if (extra != null) {
    // 反対側。同じ軌道の鏡写し。モーションは角度だけ裏返す。
    const back = motion ? { ...motion, baseAim: extra } : null;
    const sb = mk(extra, back, true);
    run.burst(p.x + Math.cos(extra) * reach * 0.72, p.y + Math.sin(extra) * reach * 0.72, 5, elInfo.color, {
      a: extra, spread: Math.min(Math.PI, arc) * 0.9, spd: fx.spd * 1.4, spdMin: fx.spd * 0.4,
      life: fx.life, r: fx.r, shape: fx.shape, drag: 5,
    });
    hitSector(run, p.x, p.y, extra, reach, arc, vst, el, sb.hit);
  }
}

// ── 鞭。渦を描きながら手元から外へ伸びていき、通ったところをなぎ払う。 ─────
// 当たりは run.spiralTick が渦の先端の位置で刻む (見えた渦がそのまま当たる)。
function doWhip(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const reach = attackShape(st, p.stats).reach;
  // 渦が手元から外周まで走る時間。間合いが長いほどゆっくり。
  const life = clamp(0.5 + (st.range || 100) / 420, 0.5, 0.95);
  // 数増やす系の語 (count) で薙ぎの渦が増える。向きは扇状にずらす。
  const n = Math.max(1, Math.min(4, Math.round(st.count || 1)));
  const fan = n === 1 ? 0 : Math.min(1.4, 0.5 * (n - 1));
  for (let i = 0; i < n; i++) {
    run.rings.push({
      x: p.x, y: p.y,
      spiral: true,
      turns: 2.2,
      baseAim: aim + (n === 1 ? 0 : (i / (n - 1) - 0.5) * fan),
      reach,
      life, maxLife: life,
      color: elInfo.color, el, elSub: st.elSub || null,
      st: { ...st },
      hit: new Set(),
    });
  }
  // 鎖は鞭と違い、巻き込んだ敵を手元へ引き寄せる (鎖縛)。
  if ((wi.tail || wi.def.tail) === '鎖') {
    for (const e of run.enemies) {
      if (e.dead) continue;
      const d = Math.hypot(e.x - p.x, e.y - p.y);
      if (d > reach || d < 60) continue;
      const a = Math.atan2(p.y - e.y, p.x - e.x);
      e.vx += Math.cos(a) * 340; e.vy += Math.sin(a) * 340;
    }
  }
  run.audio.slash();
  // 渦の口火。手元がふくらんでから、鞭が伸びていく。
  run.rings.push({
    x: p.x, y: p.y, r: 18, life: 0.2, maxLife: 0.2,
    color: elInfo.color, hit: new Set(), thin: true,
  });
  run.shake(1.2);
  const fx = ELEM_FX[el] || ELEM_FX.none;
  run.burst(p.x + Math.cos(aim) * reach * 0.2, p.y + Math.sin(aim) * reach * 0.2, 5, elInfo.color, {
    a: aim, spread: 1.2, spd: fx.spd, spdMin: 60, life: fx.life, r: fx.r, shape: fx.shape, drag: 5,
  });
}

// ── 双剣。左右交互の二刀斬り。2 回斬ったあとの 3 回目は体ごと回る全面斬り。 ──
function doDual(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const shape = attackShape(st, p.stats);
  const n = wi.attackCount || 0;
  const spin = n % 3 === 0;
  const motion = wi.motion || null;
  const fx = ELEM_FX[el] || ELEM_FX.none;
  if (spin) {
    // 全面斬り。その場で体ごと回り、周囲ぜんぶを薙ぐ。1 回の力は少し落ちる。
    const st2 = { ...st, dmg: st.dmg * 0.72, knock: st.knock };
    const reach = shape.reach * 1.08;
    const arc = Math.PI * 2;
    if (motion) syncMotionShape(motion, reach, arc);
    const life = motion ? Math.max(0.34, motion.duration - motion.windup + 0.12) : 0.36;
    run.slashes.push({
      x: p.x, y: p.y, a: aim, r: reach, arc,
      life, maxLife: life,
      color: elInfo.color, el, elSub: st.elSub || null, motion,
      hit: new Set(),
      spin: true,
    });
    run.audio.slash();
    run.audio.tone?.({ freq: 320, type: 'sawtooth', dur: 0.16, vol: 0.05, slide: 1.8 });
    run.shake(2.4);
    // 全面斬りの輪。回った範囲がそのまま広がっていく。
    run.rings.push({
      x: p.x, y: p.y, r: reach * 0.92, life: 0.3, maxLife: 0.3,
      color: elInfo.color, hit: new Set(), thin: true,
    });
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * TAU;
      run.burst(p.x + Math.cos(a) * reach * 0.88, p.y + Math.sin(a) * reach * 0.88, 1, elInfo.color, {
        a, spread: 0.4, spd: fx.spd * 1.2, spdMin: 60, life: fx.life, r: fx.r, shape: fx.shape, drag: 5,
      });
    }
    hitSector(run, p.x, p.y, aim, reach, arc, st2, el, run.slashes.at(-1).hit);
    return;
  }
  // 通常の 2 回は、左右交互の二刀斬り。振る側を攻撃ごとに変える。
  const side = n % 2 === 1 ? 1 : -1;
  const a0 = aim + side * 0.46;
  const arc = Math.max(0.9, shape.arc * 0.72);
  const reach = shape.reach;
  if (motion) syncMotionShape(motion, reach, arc);
  const life = motion ? Math.max(0.24, motion.duration - motion.windup + 0.06) : 0.28;
  run.slashes.push({
    x: p.x, y: p.y, a: a0, r: reach, arc,
    life, maxLife: life,
    color: elInfo.color, el, elSub: st.elSub || null, motion,
    hit: new Set(),
  });
  run.audio.slash();
  run.burst(p.x + Math.cos(a0) * reach * 0.72, p.y + Math.sin(a0) * reach * 0.72, 5, elInfo.color, {
    a: a0, spread: arc * 0.9, spd: fx.spd * 1.4, spdMin: fx.spd * 0.4,
    life: fx.life, r: fx.r, shape: fx.shape, drag: 5,
  });
  hitSector(run, p.x, p.y, a0, reach, arc, st, el, run.slashes.at(-1).hit);
}

// ─────────────────────────────────────────────────────────────────────────────
// 射撃
// ─────────────────────────────────────────────────────────────────────────────
function doShot(run, wi, st, aim, boomerang, el, elInfo) {
  const p = run.player;
  // 同じ射撃でも武器で形を変える。銃=3点バースト / 針=多重針の扇 /
  // 玉=跳弾 / 球=分裂する大玉 / 弓=貫通矢 (kind pierce)。
  const tail = wi.tail || wi.def.tail || '';
  let n = Math.max(1, Math.round(st.count || 1));
  let spread = st.spread || 0;
  let dmgMul = 1, shapeOverride = null, bounceAdd = 0, pierceAdd = 0, rMul = 1;
  if (!boomerang && tail === '銃') { n = Math.max(3, n); spread = Math.max(spread, 0.09); dmgMul = 0.5; shapeOverride = 'tracer'; }
  else if (!boomerang && tail === '針') { n = Math.max(5, n + 3); spread = Math.max(spread, 0.55); dmgMul = 0.42; shapeOverride = 'needle'; pierceAdd = 2; rMul = 0.55; }
  else if (!boomerang && tail === '玉') { bounceAdd = 3; shapeOverride = 'orb'; }
  else if (!boomerang && tail === '球') { shapeOverride = 'orb'; rMul = 1.7; }
  const speed = Math.max(500, st.speed || 300);

  for (let i = 0; i < n; i++) {
    const off = n === 1 ? 0 : (i / (n - 1) - 0.5) * spread;
    const a = aim + off;
    const b = makeBullet({
      x: p.x + Math.cos(a) * 14,
      y: p.y + Math.sin(a) * 14,
      vx: Math.cos(a) * speed,
      vy: Math.sin(a) * speed,
      r: 5 * st.size * rMul,
      size: st.size,
      dmg: st.dmg * dmgMul,
      life: boomerang ? 4 : 2.2,
      pierce: st.pierce + pierceAdd,
      explode: st.explode,
      burn: st.burn, poison: st.poison, chill: st.chill, shock: st.shock, freeze: st.freeze,
      knock: st.knock,
      split: st.split, splitDmg: st.dmg,
      bounce: (st.bounce || 0) + bounceAdd, bounceLeft: (st.bounce || 0) + bounceAdd,
      homing: st.homing,
      boomerang,
      range: boomerang ? 260 : 0,
      element: el,
      shape: boomerang ? 'blade' : (shapeOverride || st.shape || 'shot'),
      color: elInfo.color,
      kindName: boomerang ? 'boomerang' : 'shot',
    });
    b.ret = false;
    b.st = st;
    b.wi = wi;
    run.bullets.push(b);
  }
  // 口火。銃口から広がる細い輪と、進行方向へ走る火花。
  const mx = p.x + Math.cos(aim) * 12, my = p.y + Math.sin(aim) * 12;
  run.rings.push({
    x: mx, y: my, r: 13 * st.size, life: 0.14, maxLife: 0.14,
    color: elInfo.color, hit: new Set(), thin: true,
  });
  run.burst(mx, my, 5, elInfo.color, {
    a: aim, spread: 0.5, spd: 320, spdMin: 120, life: 0.14, r: 1.6, shape: 'spark', drag: 7,
  });
  run.audio.shoot();
  run.shake(1.4);
}

// ─────────────────────────────────────────────────────────────────────────────
// 爆弾
// ─────────────────────────────────────────────────────────────────────────────
function doBomb(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const speed = Math.max(500, st.speed || 200);
  // 数増やす系の語 (count) で爆弾が扇状に増える。
  const n = Math.max(1, Math.min(6, Math.round(st.count || 1)));
  const fan = n === 1 ? 0 : Math.min(0.9, 0.24 * (n - 1));
  for (let i = 0; i < n; i++) {
    const a = aim + (n === 1 ? 0 : (i / (n - 1) - 0.5) * fan);
    const b = makeBullet({
      x: p.x, y: p.y,
      vx: Math.cos(a) * speed,
      vy: Math.sin(a) * speed,
      r: 8 * st.size,
      size: st.size,
      life: 1.5,
      pierce: 99,
      explode: st.explode,
      burn: st.burn, poison: st.poison, chill: st.chill,
      knock: st.knock,
      element: el,
      color: elInfo.color,
      kindName: 'bomb',
    });
    b.st = st; b.wi = wi;
    run.bullets.push(b);
  }
  // 投げの口火。手元がほんのり明くなって、弾が飛んでいく。
  run.rings.push({
    x: p.x + Math.cos(aim) * 10, y: p.y + Math.sin(aim) * 10,
    r: 10 * st.size, life: 0.16, maxLife: 0.16,
    color: elInfo.color, hit: new Set(), thin: true,
  });
  run.burst(p.x + Math.cos(aim) * 12, p.y + Math.sin(aim) * 12, 4, elInfo.color, {
    a: aim, spread: 0.7, spd: 240, spdMin: 80, life: 0.16, r: 1.6, shape: 'ember', drag: 6,
  });
  run.audio.tone({ freq: 200, type: 'square', dur: 0.1, vol: 0.05, slide: 0.6 });
}

// ─────────────────────────────────────────────────────────────────────────────
// 連鎖 (稲光)
// ─────────────────────────────────────────────────────────────────────────────
function doChain(run, wi, st, aim, el) {
  // 数増やす系の語で連鎖の本数を増やす。
  const c = Math.max(1, Math.min(3, Math.round(st.count || 1)));
  for (let k = 0; k < c; k++) chainOnce(run, st, el);
  run.audio.tone({ freq: 1600, type: 'sawtooth', dur: 0.09, vol: 0.07, slide: 0.35 });
  run.shake(2);
}

function chainOnce(run, st, el, sx, sy) {
  const n = Math.max(1, Math.round(st.chain));
  const hit = [];
  let ex = sx !== undefined ? sx : run.player.x;
  let ey = sy !== undefined ? sy : run.player.y;

  for (let i = 0; i < n; i++) {
    const tgt = run.nearestEnemy(ex, ey, hit, 340);
    if (!tgt) break;
    hit.push(tgt.uid);
    run.lightnings.push({
      x1: ex, y1: ey, x2: tgt.x, y2: tgt.y,
      life: 0.24, maxLife: 0.24,
      color: (ELEMENTS[el] || {}).color || '#1b6ca8',
      el, elSub: st.elSub || null,
    });
    run.damage(tgt, st, {
      direct: true,
      crit: rollCrit(st),
      knock: st.knock,
      element: el,
      shock: st.shock,
    });
    ex = tgt.x; ey = tgt.y;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 光線
// ─────────────────────────────────────────────────────────────────────────────
function doBeam(run, wi, st, aim, el, elInfo) {
  const p = run.player;
  const len = st.range;
  const wdt = 10 * st.size;
  // 数増やす系の語 (count) で光線が並んで増える。
  const n = Math.max(1, Math.min(5, Math.round(st.count || 1)));
  const gap = 16 * st.size;
  const beams = [];
  for (let i = 0; i < n; i++) {
    const off = n === 1 ? 0 : (i / (n - 1) - 0.5) * (n - 1) * gap;
    const ox = p.x + Math.cos(aim + Math.PI / 2) * off;
    const oy = p.y + Math.sin(aim + Math.PI / 2) * off;
    run.beams.push({
      x: ox, y: oy, a: aim, len, w: wdt,
      life: 0.3, maxLife: 0.3,
      color: elInfo?.color || '#e8a30a',
      el, elSub: st.elSub || null,
    });
    beams.push({ ox, oy });
  }
  const hit = new Set();

  const dx = Math.cos(aim), dy = Math.sin(aim);
  // 口火。光の出るところが白くはじける。
  run.rings.push({
    x: p.x + dx * 14, y: p.y + dy * 14, r: 16 * st.size, life: 0.18, maxLife: 0.18,
    color: elInfo?.color || '#e8a30a', hit: new Set(), thin: true,
  });
  run.burst(p.x + dx * 14, p.y + dy * 14, 6, elInfo?.color || '#e8a30a', {
    a: aim, spread: 0.6, spd: 300, spdMin: 100, life: 0.16, r: 1.8, shape: 'spark', drag: 7,
  });
  for (const e of run.enemies) {
    if (e.dead || hit.has(e.uid)) continue;
    // 並んだ光線のいずれか 1 本でも拾えば当たり。
    for (const bm of beams) {
      const t = clamp((e.x - bm.ox) * dx + (e.y - bm.oy) * dy, 0, len);
      const cxp = bm.ox + dx * t, cyp = bm.oy + dy * t;
      if (dist2(e.x, e.y, cxp, cyp) > (e.r + wdt / 2) ** 2) continue;
      hit.add(e.uid);
      run.damage(e, st, { direct: true, crit: rollCrit(st), knock: st.knock, element: el });
      break;
    }
  }
  run.audio.tone({ freq: 900, type: 'sine', dur: 0.14, vol: 0.08, slide: 2.2 });
  run.shake(3);
}

// ─────────────────────────────────────────────────────────────────────────────
// 棘壁 (プレイヤー中心のフィールド)
// ─────────────────────────────────────────────────────────────────────────────
function doAura(run, wi, st, el) {
  const p = run.player;
  const reach = st.range * (p.stats.size || 1) * st.size;
  run.fields.push(makeField(p.x, p.y, reach, st.dmg, { wid: st.wid, wname: st.wname,
    life: 0.5,
    element: el,
    burn: st.burn, poison: st.poison, chill: st.chill, shock: st.shock,
    freeze: st.freeze,
    attached: true, heal: st.heal, enemyHeal: st.enemyHeal,
  }));
  // 数増やす系の語でオーラを重ねる (半径を段階的に広げる)。
  const n = Math.max(1, Math.min(3, Math.round(st.count || 1)));
  for (let i = 1; i < n; i++) {
    run.fields.push(makeField(p.x, p.y, reach * (1 + i * 0.28), st.dmg, { wid: st.wid, wname: st.wname,
      life: 0.5,
      element: el,
      burn: st.burn, poison: st.poison, chill: st.chill, shock: st.shock,
      freeze: st.freeze,
      attached: true, heal: st.heal, enemyHeal: st.enemyHeal,
    }));
  }
  // 少し回復。
  if (st.regen) run.healPlayer(st.regen * 0.35 * n);
}

const rollCrit = (st) => rng() < (st.crit || 0);

/**
 * 武器の文で敵の文を斬る。
 *   斬る量は 成立 1 語、熟語 +1、述語 +1。確率は文の良し悪しで変わる。
 *   毎回斬るとボスでも数秒で崩れてしまうので、確率を賭ける。
 *   ボスは文が長いぶん斬りにくい (0.3 倍にする)。
 * 崩れた敵は止まる。ボスは攻撃パターンだけが落ちる。
 * @param {object} e 敵
 * @param {object} st 武器ステータス
 * @param {object} run
 */
function cutByWeapon(e, st, run) {
  if (!e.words || e.broken || e.boss || e.midBoss) return;
  const power = st.cutPower || 0;
  if (power <= 0) return;
  const chance = st.cutChance || 0;
  if (chance <= 0 || rng() >= chance) return;

  const r = cutEnemyWords(e, power);
  if (r.cut > 0) {
    e.cutFlash = 1;
    run.dmgTexts.push({
      x: e.x, y: e.y - e.r - 12, v: 0, crit: false,
      life: 0.7, maxLife: 0.7, vy: -30, text: `−${r.text}`,
      color: '#c1432b',
    });
    // 斬った語が飛ぶ。火花を少しだけ散らす。
    run.burst?.(e.x, e.y, 5, '#c1432b', {
      spd: 170, spdMin: 40, life: 0.34, r: 1.6, shape: 'spark', drag: 5,
    });
  }
  if (r.broken) {
    // 崩れた。止める。
    // ただしボスは倒れない。接触ダメージは残して、攻撃パターンだけ落とす。
    e.atkCd = 99;
    e.charging = 0;
    if (!e.boss) {
      e.dmg = 0;
      e.speed = e.def.speed * 0.4;
    }
    run.brokenCount = (run.brokenCount || 0) + 1;
  }
}

/**
 * 敵にダメージを与える。文の効果がすべてここで効く。
 * @param {object} e 敵
 * @param {object} st 武器ステータス
 * @param {object} opt {crit, knock, element, shock, extra}
 */
export function damage(run, e, st, opt = {}) {
  if (!e || e.dead) return 0;
  // 「敵を癒す拳」はダメージの代わりに当たった敵を回復させる。
  // 過剰回復は最大HPで切り捨てる。回復量は威力の半分。
  if (st.heal) {
    const amt = Math.max(0, Math.min(
      Math.max(1, Math.round((st.dmg || 0) * 0.5)),
      Math.ceil((e.maxHp || e.hp) - e.hp),
    ));
    if (amt > 0) {
      e.hp += amt;
      if (run && run.dmgTexts) {
        run.dmgTexts.push({
          x: e.x, y: e.y - e.r - 12, v: 0, crit: false,
          life: 0.7, maxLife: 0.7, vy: -30, text: '+' + amt,
          color: '#37b24d',
        });
      }
    }
    return 0;
  }
  // 「敵を癒して斬る剣」は回復と斬撃の両方が起きる。先に回復させてから斬る。
  if (st.enemyHeal) {
    const amt = Math.max(0, Math.min(
      Math.max(1, Math.round((st.dmg || 0) * 0.5 * st.enemyHeal)),
      Math.ceil((e.maxHp || e.hp) - e.hp),
    ));
    if (amt > 0) {
      e.hp += amt;
      if (run && run.dmgTexts) {
        run.dmgTexts.push({
          x: e.x, y: e.y - e.r - 12, v: 0, crit: false,
          life: 0.7, maxLife: 0.7, vy: -30, text: '+' + amt,
          color: '#37b24d',
        });
      }
    }
  }

  let dmg = st.dmg;
  const crit = opt.crit;
  if (crit) dmg *= (st.critDmg || 1.5);
  dmg = Math.max(1, Math.round(dmg));

  // 文が崩れた敵は脆い。斬る方が楽になる。
  // ボスは倒れない。止まるのは攻撃パターンだけ。
  if (e.broken) dmg = Math.max(1, Math.round(dmg * (e.boss ? 1.5 : 2.5)));

  const hpBefore = Math.max(0, e.hp);
  e.hp -= dmg;
  e.flash = 1;
  // 被弾の潰れの軸。一撃が来た向きに体が潰れて伸びる (描画側が flash と
  // 組み合わせて使う)。向きは攻撃者 (プレイヤー) から敵への方向。
  if (run && run.player) {
    e.squashA = Math.atan2(e.y - run.player.y, e.x - run.player.x);
  }

  // ヒットの火花。属性の形で散らす (風は流線、氷は粒、雷は稲妻)。
  const hitEl = opt.element || st.el || 'none';
  elementHitFx(run, e, hitEl, !!crit, hitEl === st.el ? (st.elSub || null) : null);
  run?.audio?.elemHit?.(hitEl);
  // 会心の手応え。白い弾ける輪と火花で「効いた」を出す (点滅ではなく形)。
  if (crit && run) {
    run.rings?.push({ x: e.x, y: e.y, r: e.r * 1.9, life: 0.2, maxLife: 0.2, color: '#fffdf7', hit: new Set(), thin: true });
    run.burst?.(e.x, e.y, 6, '#fffdf7', { spd: 260, spdMin: 90, life: 0.25, r: 1.6, shape: 'spark', drag: 6 });
  }

  // 手の部位に属性語があると、接触する近接武器 (斬撃・薙ぎ) がその属性を纏う。
  // 武器側に属性が無いときだけ。手の属性は部位強化が由来。
  if (st.el === 'none' && run.player && run.player.stats && run.player.stats.handElement) {
    st.el = run.player.stats.handElement;
    if (run.player.stats.handStatus) {
      for (const [k, v] of Object.entries(run.player.stats.handStatus)) {
        st[k] = (st[k] || 0) + v;
      }
    }
  }

  // 敵の文を斬る。プレイヤーの文がよいほど多く斬れる。
  if (!opt.noCut) cutByWeapon(e, st, run);

  // 状態異常。
  const el = opt.element || 'none';
  const info = ELEMENTS[el];

  // 着弾の形（1.86）。系統ごとに 1 つだけ残す。表示用で、計算には関与しない。
  if (run) {
    if (!run.impactMarks) run.impactMarks = [];
    run.impactMarks.push({
      x: e.x, y: e.y,
      kind: st.kind || 'slash',
      color: info?.color || '#b8381f',
      born: run.t || 0,
      scale: opt.crit ? 1.35 : 1,
    });
    if (run.impactMarks.length > 40) run.impactMarks.shift();
  }
  if (info?.status) {
    switch (info.status) {
      case 'burn':
        e.burn = Math.max(e.burn, (opt.burn ?? st.burn) || 2);
        e.burnT = Math.max(e.burnT, 3);
        break;
      case 'chill':
        e.chill = Math.max(e.chill, (opt.chill ?? st.chill) || 0.15);
        e.chillT = Math.max(e.chillT, 2.5);
        break;
      case 'poison':
        e.poison = Math.max(e.poison, (opt.poison ?? st.poison) || 2);
        e.poisonT = Math.max(e.poisonT, 4);
        break;
      case 'shock':
        if (rng() < ((opt.shock ?? st.shock) || 0)) e.stun = Math.max(e.stun, 0.5);
        break;
    }
  }
  if ((st.freeze || opt.freeze) && rng() < 0.35) e.freeze = Math.max(e.freeze, 0.8);

  // 吸血。
  const ls = st.lifesteal || 0;
  if (ls > 0) run.healPlayer(dmg * ls * 0.5);

  // 撃退。旧実装は位置を直接ずらす瞬間移動で重さが無かった。
  // 速度として与え、減衰しながら運ぶ (総移動量は旧仕様 kn*0.12 と一致)。
  const kn = opt.knock ?? st.knock ?? 0;
  if (kn > 0) {
    const a = Math.atan2(e.y - run.player.y, e.x - run.player.x);
    applyKnock(e, a, kn * 0.12);
  }

  // ボスの装甲。貫通や光線が主力。
  if (e.def.armor && !st.pierce && !st.area) dmg *= 0.7;

  if (st.wid && run.weaponDmg) {
    // 過剰ダメージは数えない (全体の与ダメージと合計を揃える)。
    const counted = Math.min(dmg, hpBefore);
    const rec = run.weaponDmg.get(st.wid);
    // 文を組み替えると武器名 (文面) が変わる。初回ダメージ時の名前で固定すると
    // 結果画面が「弓」のままになり、作った文「速弓」が残らない。
    if (rec) { rec.dmg += counted; if (st.wname) rec.name = st.wname; }
    else run.weaponDmg.set(st.wid, { name: st.wname || st.wid, dmg: counted });
  }

  run.damageNumbers?.(e.x, e.y, dmg, crit);
  run.onDamaged?.(e, dmg);

  if (e.hp <= 0) run.killEnemy(e, st);
  return dmg;
}

export { cdOf, rollCrit };
