// WebGL 描画方式 (1.81) のテスト。  node test/gl.test.js
//
// ブラウザなしで確かめられる範囲:
//   ・方式決定の純粋関数 (設定の正規化 / 可用性との合成)
//   ・ポストプロファイルが品質段階と光過敏配慮で単調に弱まること
//   ・シェーダソースの健全性 (void main と必要な uniform の宣言)
//   ・GLPresenter が WebGL の無い環境で安全に失敗すること (ok=false)
import './seed.mjs';
import {
  RENDER_MODES, normalizeRenderMode, decideRenderMode, postProfileFor,
} from '../js/core/rendermode.js';
import { GLPresenter, GL_SHADERS, hexToRgb } from '../js/ui/glpresenter.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL:', m); } };
const sec = (t) => console.log(`\n== ${t} ==`);

sec('設定の正規化');
ok(RENDER_MODES.join(',') === 'auto,gl,2d', '方式は auto/gl/2d の 3 つ');
for (const v of RENDER_MODES) ok(normalizeRenderMode(v) === v, `${v} はそのまま通る`);
for (const v of [undefined, null, '', 'webgl', 'GL', 0, {}]) {
  ok(normalizeRenderMode(v) === 'auto', `不正な値 ${String(v)} は auto に倒れる`);
}

sec('方式の決定');
ok(decideRenderMode('auto', true) === 'gl', 'auto + GL 可用 → gl');
ok(decideRenderMode('auto', false) === '2d', 'auto + GL 不可 → 2d (フォールバック)');
ok(decideRenderMode('gl', true) === 'gl', 'gl 指定 + 可用 → gl');
ok(decideRenderMode('gl', false) === '2d', 'gl 指定でも不可なら 2d に落ちる');
ok(decideRenderMode('2d', true) === '2d', '2d 指定は GL があっても 2d');
ok(decideRenderMode('2d', false) === '2d', '2d 指定 + 不可 → 2d');

sec('ポストプロファイル');
const p0 = postProfileFor(0, false);
const p1 = postProfileFor(1, false);
const p2 = postProfileFor(2, false);
const p3 = postProfileFor(3, false);
ok(p0.bloom && p1.bloom, '高〜中品質ではブルームあり');
ok(!p2.bloom && !p3.bloom, '低品質ではブルームなし');
ok(p0.bloomK > p1.bloomK && p1.bloomK > 0, 'ブルームは段階で単調に弱まる');
ok(p0.grain > p1.grain && p1.grain > p2.grain && p2.grain > p3.grain, '紙目は単調に弱まる');
ok(p3.grain === 0, '最軽量では紙目なし');
ok(p0.inkEdge > p3.inkEdge && p3.inkEdge > 0, '墨の陰影は最軽量でも少し残る');
ok(p0.lights && p1.lights && p2.lights && !p3.lights, '光の加算は最軽量で止まる');
// 光過敏配慮: ブルームは常に素より弱く、他の要素は壊さない。
for (let q = 0; q <= 3; q++) {
  const rf = postProfileFor(q, true);
  const nm = postProfileFor(q, false);
  ok(rf.bloomK <= nm.bloomK * 0.4 + 1e-9, `段階${q}: 配慮時はブルームが 4 割以下`);
  ok(rf.grain === nm.grain && rf.inkEdge === nm.inkEdge && rf.lights === nm.lights,
    `段階${q}: 配慮で変わるのはブルームだけ`);
  ok(rf.bloom === nm.bloom, `段階${q}: 配慮でもブルーム有無は段階で決まる`);
}
// 範囲外の段階は丸める。
ok(JSON.stringify(postProfileFor(-1, false)) === JSON.stringify(p0), '負の段階は 0 に丸める');
ok(JSON.stringify(postProfileFor(99, false)) === JSON.stringify(p3), '大きな段階は 3 に丸める');
ok(JSON.stringify(postProfileFor(NaN, false)) === JSON.stringify(p0), 'NaN は 0 に丸める');

sec('色変換');
ok(JSON.stringify(hexToRgb('#e8762a')) === JSON.stringify([232 / 255, 118 / 255, 42 / 255]), '16進カラーを変換');
ok(JSON.stringify(hexToRgb('fff')) === JSON.stringify([1, 1, 1]), '不正な色は白');

sec('シェーダソースの健全性');
for (const [name, src] of Object.entries(GL_SHADERS)) {
  ok(typeof src === 'string' && src.includes('void main'), `${name} に main がある`);
  ok(!/texture2D\s*\(\s*\)/.test(src), `${name} に空の texture2D がない`);
}
ok(GL_SHADERS.postFs.includes('uBloomK') && GL_SHADERS.postFs.includes('uGrain')
  && GL_SHADERS.postFs.includes('uInkEdge'), 'ポストに強さの uniform が揃う');
ok(GL_SHADERS.brightFs.includes('smoothstep'), 'ブライトパスに閾値がある');

sec('GLPresenter の安全な失敗');
{
  // getContext が null を返す = WebGL が無い環境。
  const fakeCanvas = { getContext: () => null, addEventListener: () => {}, width: 0, height: 0 };
  const p = new GLPresenter(fakeCanvas);
  ok(p.ok === false, 'WebGL が無いと ok=false');
  ok(p.present({ width: 4, height: 4 }, { lights: [], camX: 0, camY: 0, cssW: 4, cssH: 4, quality: 0, reduceFlash: true }) === false,
    'present は false を返し、呼び出し側が 2D に落とせる');
  // getContext が例外を投げても生成で落ちない。
  const throwCanvas = { getContext: () => { throw new Error('no gl'); }, addEventListener: () => {} };
  const p2 = new GLPresenter(throwCanvas);
  ok(p2.ok === false, '例外環境でも ok=false で済む');
}

console.log(`\ngl: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
