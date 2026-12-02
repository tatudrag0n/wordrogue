// マテリアル (1.80 テクスチャ根本改修) のテスト。
//   node test/materials.test.js
//
// 見るのは「見た目の仕組み」の純粋な部分だけ:
//   ・色ユーティリティ … 混合と陰影が決定的で、端が正しいこと。
//   ・素材の割り当て … 全 19 ステージに素材が決まり、場所の性格と合うこと。
//   ・生成の決定性 … 同じシード・同じ条件では、記録した描画命令列が
//     完全に一致すること。違うシードでは違う絵になること。
//   ・品質連動 … 段階が下がるほどタイルが小さく・密度が下がること。
//   ・墨の計画 … 同じシードでは同じ計画、輪郭は入り (左下) が太く
//     抜け (右上) が細いこと、かすれ (飛白) が混ざること。
//
// Canvas は記録用の偽物に差し替える (render.test.js と同じ流儀)。
import './seed.mjs';
import {
  parseHex, mixColor, shadeColor, materialPalette,
  GROUND_KINDS, STAGE_MATERIALS, groundMaterialFor, materialSeedFor,
  materialDetailFor, inkPlan, generateGroundTexture,
} from '../js/ui/materials.js';
import { STAGES } from '../js/data/stages.js';
import { QUALITY_MAX } from '../js/core/quality.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL:', m); } };
const sec = (t) => console.log(`\n== ${t} ==`);

/** 描画命令を文字列として記録する偽 Canvas。 */
function recorder() {
  const ops = [];
  const grad = { addColorStop: (...a) => ops.push(`stop(${a.join(',')})`) };
  const ctx = new Proxy({}, {
    get(target, key) {
      if (key in target) return target[key];
      if (typeof key === 'symbol') return undefined;
      const fn = (...args) => {
        ops.push(`${String(key)}(${args.map((v) => typeof v === 'number' ? v.toFixed(3) : String(v)).join(',')})`);
        if (key === 'createRadialGradient' || key === 'createLinearGradient') return grad;
        if (key === 'createPattern') return {};
        return undefined;
      };
      target[key] = fn;
      return fn;
    },
    set(target, key, v) { ops.push(`set ${String(key)}=${String(v)}`); target[key] = v; return true; },
  });
  const makeCanvas = (w, h) => ({ width: w, height: h, getContext: () => ctx });
  return { ops, makeCanvas };
}

function genOps(opts) {
  const { ops, makeCanvas } = recorder();
  const c = generateGroundTexture({ ...opts, makeCanvas });
  return { ops, canvas: c };
}

sec('色ユーティリティ');
{
  ok(JSON.stringify(parseHex('#ff8000')) === '[255,128,0]', 'parseHex が分解できる');
  ok(JSON.stringify(parseHex('変な値')) === '[232,226,210]', '不正な色は紙色に倒れる');
  ok(mixColor('#000000', '#ffffff', 0) === '#000000', 'mix t=0 は元の色');
  ok(mixColor('#000000', '#ffffff', 1) === '#ffffff', 'mix t=1 は相手の色');
  ok(mixColor('#000000', '#ffffff', 0.5) === '#808080', 'mix t=0.5 は中間');
  ok(shadeColor('#808080', 0) === '#808080', 'shade 0 は不変');
  const dark = parseHex(shadeColor('#808080', -0.5));
  const light = parseHex(shadeColor('#808080', 0.5));
  ok(dark[0] < 128 && light[0] > 128, 'shade の負は暗く、正は明るくなる');
  const P = materialPalette('#dfe7cb', '#3f6b3a');
  ok(P.base === '#dfe7cb' && P.accent === '#3f6b3a', 'パレットに地色とアクセントが入る');
  ok(parseHex(P.dark)[0] < parseHex(P.base)[0], 'パレットの dark は地色より暗い');
}

sec('素材の割り当て');
{
  ok(STAGES.length === 19, `ステージは 19 (実際 ${STAGES.length})`);
  for (const st of STAGES) {
    const k = groundMaterialFor(st);
    ok(GROUND_KINDS.includes(k), `ステージ ${st.id} の素材が有効 (${k})`);
    ok(STAGE_MATERIALS[st.id] === k, `ステージ ${st.id} は ID 表どおり (${k})`);
  }
  ok(groundMaterialFor(STAGES[9]) === 'moss', '苔庭は苔');
  ok(groundMaterialFor(STAGES[12]) === 'sand', '枯山水は砂');
  ok(groundMaterialFor(STAGES[6]) === 'wood', '語書庫は木床');
  ok(groundMaterialFor(STAGES[3]) === 'stone', '地下墓場は石畳');
  ok(groundMaterialFor(STAGES[18]) === 'paper', '言葉の庭は紙');
  ok(groundMaterialFor({ id: 999, garden: ['tiles'] }) === 'stone', '未知 ID は意匠から推定 (tiles→石)');
  ok(groundMaterialFor({ id: 999, garden: ['gravel'] }) === 'sand', '未知 ID は意匠から推定 (gravel→砂)');
  ok(groundMaterialFor({ id: 999, garden: ['grove'] }) === 'moss', '未知 ID は意匠から推定 (grove→苔)');
  ok(groundMaterialFor({ id: 999, garden: [] }) === 'earth', '未知 ID の既定は土');
  ok(groundMaterialFor({ id: 1, material: 'wood', garden: [] }) === 'wood', 'material 指定が最優先');
  ok(groundMaterialFor(null) === 'earth', 'null は土に倒れる');
  const kinds = new Set(STAGES.map((s) => groundMaterialFor(s)));
  ok(kinds.size === GROUND_KINDS.length, `全素材がどこかのステージで使われる (${[...kinds].join(' ')})`);
}

sec('生成の決定性');
{
  const base = { kind: 'stone', base: '#dfe0e6', accent: '#4c5169', seed: 12345, size: 256, density: 1 };
  const a = genOps(base);
  const b = genOps(base);
  ok(a.canvas && a.canvas.width === 256, 'タイルが指定サイズで作られる');
  ok(a.ops.length > 200, `石畳は十分な描画量がある (${a.ops.length} 命令)`);
  ok(JSON.stringify(a.ops) === JSON.stringify(b.ops), '同じ条件では命令列が完全に一致する');
  const c = genOps({ ...base, seed: 999 });
  ok(JSON.stringify(a.ops) !== JSON.stringify(c.ops), 'シードが違えば絵が変わる');
  const d = genOps({ ...base, base: '#e9dcc0' });
  ok(JSON.stringify(a.ops) !== JSON.stringify(d.ops), '地色が違えば絵が変わる');
  for (const kind of GROUND_KINDS) {
    const r = genOps({ kind, base: '#e8e2d2', accent: '#3f6b3a', seed: 42, size: 192, density: 0.8 });
    ok(r.canvas && r.ops.length > 100, `${kind} が生成できる (${r.ops.length} 命令)`);
  }
  ok(generateGroundTexture({ kind: 'earth', makeCanvas: null }) === null, 'makeCanvas が無ければ null');
  ok(generateGroundTexture({ kind: 'earth', makeCanvas: () => null }) === null, 'canvas が作れなければ null');
  ok(generateGroundTexture({ kind: '知らない素材', base: '#e8e2d2', seed: 1, size: 128, density: 1, makeCanvas: recorder().makeCanvas }) !== null,
    '未知の素材は土に倒れて生成できる');
}

sec('品質連動');
{
  const d0 = materialDetailFor(0);
  const dMax = materialDetailFor(QUALITY_MAX);
  ok(d0.size === 512 && d0.density === 1, `最高品質は 512px・密度 1 (実際 ${d0.size}/${d0.density})`);
  ok(dMax.size < d0.size && dMax.density < d0.density, '最軽量は小さく・薄くなる');
  let mono = true;
  for (let i = 1; i <= QUALITY_MAX; i++) {
    const p = materialDetailFor(i - 1), q = materialDetailFor(i);
    if (q.size > p.size || q.density > p.density) mono = false;
  }
  ok(mono, '段階が下がるほど単調に小さく・薄くなる');
  ok(materialDetailFor(-2).size === d0.size && materialDetailFor(99).size === dMax.size, '範囲外の段階は丸められる');
  const hi = genOps({ kind: 'earth', base: '#dfe7cb', accent: '#3f6b3a', seed: 7, size: d0.size, density: d0.density });
  const lo = genOps({ kind: 'earth', base: '#dfe7cb', accent: '#3f6b3a', seed: 7, size: dMax.size, density: dMax.density });
  ok(hi.ops.length > lo.ops.length, `密度が下がると描画量が減る (${hi.ops.length} > ${lo.ops.length})`);
  ok(materialSeedFor(3, 'stone') === materialSeedFor(3, 'stone'), 'シードは決定的');
  ok(materialSeedFor(3, 'stone') !== materialSeedFor(4, 'stone'), 'ステージが違えばシードが違う');
  ok(materialSeedFor(3, 'stone') !== materialSeedFor(3, 'wood'), '素材が違えばシードが違う');
}

sec('墨の計画');
{
  const p1 = inkPlan(0.37 * 12, 20);
  const p2 = inkPlan(0.37 * 12, 20);
  ok(JSON.stringify(p1) === JSON.stringify(p2), '同じシードでは計画が一致する');
  const p3 = inkPlan(0.37 * 13, 20);
  ok(JSON.stringify(p1) !== JSON.stringify(p3), 'シードが違えば計画が変わる');
  ok(p1.pools.length === 5 && p1.flecks.length === 2 && p1.outline.length === 18,
    `計画の件数 (溜まり ${p1.pools.length} / 抜け ${p1.flecks.length} / 輪郭 ${p1.outline.length})`);
  ok(p1.pools.every((p) => p.dy > 0), '墨の溜まりは下半分に寄る');
  ok(p1.flecks.every((f) => f.dy < 0), '抜けは上半分に寄る');
  ok(p1.pools.every((p) => Math.hypot(p.dx, p.dy) + p.rr < 20 * 1.35), '溜まりは体の内側に収まる');
  // 輪郭の太さ: 入り (左下, 角度 ≒ 2.35) 付近と抜け (右上, ≒ -0.79) 付近を比べる。
  const near = (plan, ang) => plan.outline.reduce((best, s) => {
    const mid = (s.a0 + s.a1) / 2;
    let d = Math.abs(mid - ang) % (Math.PI * 2);
    if (d > Math.PI) d = Math.PI * 2 - d;
    return d < best.d ? { d, w: s.w } : best;
  }, { d: 1e9, w: 0 }).w;
  let entryWins = 0, trials = 0;
  for (let seed = 1; seed <= 24; seed++) {
    const plan = inkPlan(seed * 0.731, 18);
    trials++;
    if (near(plan, 2.35) > near(plan, -0.79)) entryWins++;
  }
  ok(entryWins >= trials * 0.75, `入りは抜けより太い (${entryWins}/${trials} 件)`);
  let drySeen = 0;
  for (let seed = 1; seed <= 40; seed++) {
    if (inkPlan(seed * 1.37, 18).outline.some((s) => s.a <= 0.3)) drySeen++;
  }
  ok(drySeen > 10, `かすれ (飛白) のある計画が十分に出る (${drySeen}/40)`);
  ok(p1.outline.every((s) => s.w >= 0.3 && s.w <= 1.6 && s.a0 < s.a1), '輪郭の各弧が健全な範囲');
}

console.log(`\nmaterials: ${pass} pass / ${fail} fail`);
process.exit(fail ? 1 : 0);
