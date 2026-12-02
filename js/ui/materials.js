// ============================================================================
// ワードローグ — マテリアル (素材の手続きテクスチャ)
//
// 1.79 までは「ベタ塗り + 薄い紙タイル 1 枚」だった地面と、「均一な輪郭の
// ベタ塗り」だった墨の体を、素材単位の生成に置き換える (1.80)。
//
//   ・地面 … ステージごとに素材が変わる (土・石畳・木床・苔・砂・紙)。
//     素材ごとに「地色 + 多層のムラ (大・中・細) + 素材固有の構造模様
//     (石の割れ目、木目と節、土の小石と草、苔の斑、砂の耙目、紙の繊維) +
//     縁の陰影」を 1 枚のタイルへ焼く。タイルは継ぎ目なく繰り返せる形に
//     作り、静的レイヤーへ敷くので毎フレームの費用は増えない。
//   ・墨 … 体の輪郭と塗りを「筆」で引くための計画 (inkPlan) を純粋関数で
//     作る。輪郭は入り (左下) で太く抜け (右上) で細く、ところどころ
//     かすれる (飛白)。面には墨の溜まり (濃淡のムラ) が入る。
//
// 生成はすべてシード固定の決定的処理。同じステージ・同じ品質なら
// いつ生成しても同じ絵になる (テストで固定する)。
// 外部画像は使わない。Canvas 2D の実行時生成のみ。
// ============================================================================

import { TAU, clamp, makeRng } from '../core/util.js';
import { clampQuality } from '../core/quality.js';

// ─────────────────────────────────────────────────────────────────────────────
// 色ユーティリティ (純粋関数)
// ─────────────────────────────────────────────────────────────────────────────

/** '#rrggbb' を [r, g, b] にする。不正な値は紙色に倒す。 */
export function parseHex(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return [232, 226, 210];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex(r, g, b) {
  const c = (v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** 2 色を t (0..1) で混ぜる。 */
export function mixColor(a, b, t) {
  const [r1, g1, b1] = parseHex(a);
  const [r2, g2, b2] = parseHex(b);
  const k = clamp(t, 0, 1);
  return toHex(r1 + (r2 - r1) * k, g1 + (g2 - g1) * k, b1 + (b2 - b1) * k);
}

/** amt > 0 で白へ、amt < 0 で黒へ寄せる (-1..1)。 */
export function shadeColor(hex, amt) {
  return amt >= 0 ? mixColor(hex, '#ffffff', amt) : mixColor(hex, '#000000', -amt);
}

/** 素材の描画に使う色一式を地色から作る。 */
export function materialPalette(base, accent) {
  const b = base || '#e8e2d2';
  return {
    base: b,
    dark: shadeColor(b, -0.14),
    darker: shadeColor(b, -0.28),
    light: shadeColor(b, 0.13),
    lighter: shadeColor(b, 0.27),
    accent: accent || '#3f6b3a',
    accentDark: shadeColor(accent || '#3f6b3a', -0.3),
    stone: mixColor(b, '#8d8577', 0.55),
    stoneDark: mixColor(b, '#5d574c', 0.6),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 地面マテリアルの割り当て
// ─────────────────────────────────────────────────────────────────────────────

export const GROUND_KINDS = ['earth', 'stone', 'wood', 'moss', 'sand', 'paper'];

/** ステージ ID → 地面素材。場所の性格が質感で読めるように割り当てる。 */
export const STAGE_MATERIALS = {
  1: 'earth',   // 村の外れ
  2: 'moss',    // 森の奥
  3: 'earth',   // 廃村 (乾いた土)
  4: 'stone',   // 地下墓場
  5: 'stone',   // 城塞外壁
  6: 'stone',   // 深淵の魔王城
  7: 'wood',    // 語書庫
  8: 'stone',   // 韻律の塔
  9: 'paper',   // 言葉の根源
  10: 'moss',   // 苔庭
  11: 'moss',   // 竹林の間
  12: 'sand',   // 水鏡の池 (岸の砂)
  13: 'sand',   // 枯山水
  14: 'stone',  // 灯籠の路
  15: 'moss',   // 霧の苑
  16: 'earth',  // 花筏の野
  17: 'stone',  // 月見の壇
  18: 'wood',   // 静寂の間
  19: 'paper',  // 言葉の庭
};

/**
 * ステージの地面素材を決める。ステージ側に material 指定があれば最優先、
 * 次に ID 表、最後に庭の意匠からの推定 (未知のステージ向け)。
 */
export function groundMaterialFor(stage) {
  if (!stage) return 'earth';
  if (stage.material && GROUND_KINDS.includes(stage.material)) return stage.material;
  if (STAGE_MATERIALS[stage.id]) return STAGE_MATERIALS[stage.id];
  const g = stage.garden || [];
  if (g.includes('tiles')) return 'stone';
  if (g.includes('gravel')) return 'sand';
  if (g.includes('grove') || g.includes('bamboo')) return 'moss';
  return 'earth';
}

/** ステージと素材から決まる生成シード。同じ組み合わせでは常に同じ値。 */
export function materialSeedFor(stageId, kind) {
  const s = `${stageId | 0}:${kind || 'earth'}`;
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) || 1;
}

/**
 * 品質段階ごとの生成詳細。タイルの一辺と模様の密度。
 * 段階が下がるほどタイルは小さく・模様は薄くなる (生成はステージ開始時
 * だけなので、効くのは主にメモリと焼き込み時間)。
 */
export const MATERIAL_SIZES = [512, 448, 320, 256];
export const MATERIAL_DENSITIES = [1, 0.85, 0.6, 0.4];
export function materialDetailFor(level) {
  const q = clampQuality(level);
  return { size: MATERIAL_SIZES[q], density: MATERIAL_DENSITIES[q] };
}

// ─────────────────────────────────────────────────────────────────────────────
// 墨の計画 (純粋関数)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 墨の玉 1 個ぶんの「筆の計画」を作る。
 *   pools   … 面の内側に置く墨の溜まり (濃いムラ)。下半分に寄る。
 *   flecks  … 上側の薄い抜け (乾いた部分)。
 *   outline … 輪郭を分割した弧。入り (左下) で太く、抜け (右上) で細い。
 *             一部は dry (かすれ) で薄くなる。
 * seed と r が同じなら計画は完全に一致する (個体ごとに固定し、ちらつかせない)。
 */
export function inkPlan(seed, r) {
  const s = (Math.floor(Math.abs(Number(seed) || 0) * 9973) + 17) >>> 0;
  const rng = makeRng(s || 1);
  const R = Math.max(1, r || 1);

  const pools = [];
  for (let i = 0; i < 5; i++) {
    const a = Math.PI * (0.12 + rng() * 0.76);       // 下半分 (y 下向き)
    const d = (0.12 + rng() * 0.46) * R;
    pools.push({
      dx: Math.cos(a) * d,
      dy: Math.sin(a) * d * 0.92,
      rr: (0.3 + rng() * 0.3) * R,
      a: 0.09 + rng() * 0.1,
    });
  }
  const flecks = [];
  for (let i = 0; i < 2; i++) {
    const a = -Math.PI * (0.15 + rng() * 0.7);       // 上半分
    const d = (0.2 + rng() * 0.4) * R;
    flecks.push({
      dx: Math.cos(a) * d,
      dy: Math.sin(a) * d * 0.9,
      rr: (0.2 + rng() * 0.22) * R,
      a: 0.08 + rng() * 0.07,
    });
  }
  const outline = [];
  const N = 18;
  for (let i = 0; i < N; i++) {
    const mid = ((i + 0.5) / N) * TAU;
    // 筆の入りは左下 (角度 ≒ 2.35)。そこで最も太く、反対側で細くなる。
    const entry = 0.5 + 0.5 * Math.cos(mid - 2.35);
    const w = clamp(0.55 + 0.85 * entry + (rng() - 0.5) * 0.3, 0.3, 1.6);
    outline.push({
      a0: (i / N) * TAU,
      a1: ((i + 1.04) / N) * TAU,
      w,
      a: rng() < 0.16 ? 0.22 : 0.8,   // 飛白: ところどころ薄く切れる
    });
  }
  return { pools, flecks, outline };
}

// ─────────────────────────────────────────────────────────────────────────────
// タイル生成の共通部品
// ─────────────────────────────────────────────────────────────────────────────

/** 点 (px, py) 半径 r の図形がタイルの縁にかかるときの折り返しオフセット。 */
function wrapOffsets(S, px, py, r) {
  const xs = [0], ys = [0];
  if (px - r < 0) xs.push(S);
  if (px + r > S) xs.push(-S);
  if (py - r < 0) ys.push(S);
  if (py + r > S) ys.push(-S);
  const out = [];
  for (const ox of xs) for (const oy of ys) out.push([ox, oy]);
  return out;
}

/** 柔らかい円 (放射グラデーション)。縁にかかるものは折り返して描く。 */
function softBlob(x, S, px, py, r, color, alpha) {
  for (const [ox, oy] of wrapOffsets(S, px, py, r)) {
    const cx = px + ox, cy = py + oy;
    const rg = x.createRadialGradient(cx, cy, 0, cx, cy, r);
    rg.addColorStop(0, color);
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    x.save();
    x.globalAlpha = alpha;
    x.fillStyle = rg;
    x.fillRect(cx - r, cy - r, r * 2, r * 2);
    x.restore();
  }
}

/** 大きな色ムラ (多層ノイズの大スケール)。 */
function largeMottle(x, S, P, rng, density) {
  const n = Math.round(9 * density);
  for (let i = 0; i < n; i++) {
    const px = rng() * S, py = rng() * S;
    const r = 46 + rng() * 110;
    softBlob(x, S, px, py, r, rng() < 0.55 ? P.dark : P.light, 0.05 + rng() * 0.06);
  }
}

/** 細かい粒 (多層ノイズの細スケール)。全素材共通の仕上げ。 */
function fineGrain(x, S, rng, n, dark, light) {
  for (let i = 0; i < n; i++) {
    const px = rng() * S, py = rng() * S;
    const isDark = rng() > 0.42;
    x.fillStyle = isDark ? dark : light;
    const s = 0.8 + rng() * 1.3;
    for (const [ox, oy] of wrapOffsets(S, px, py, 2)) {
      x.fillRect(px + ox, py + oy, s, 1);
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 素材ごとの描き手
// ─────────────────────────────────────────────────────────────────────────────

function paintEarth(x, S, P, rng, density) {
  largeMottle(x, S, P, rng, density);
  // 土の塊。暗い楕円の寄せ集めで「掘り返した土」の凹凸を作る。
  const clumps = Math.round(30 * density);
  for (let i = 0; i < clumps; i++) {
    const px = rng() * S, py = rng() * S;
    const n = 3 + Math.floor(rng() * 3);
    for (let j = 0; j < n; j++) {
      const cx = px + (rng() - 0.5) * 16, cy = py + (rng() - 0.5) * 10;
      const r = 3 + rng() * 7;
      for (const [ox, oy] of wrapOffsets(S, cx, cy, r)) {
        x.save();
        x.globalAlpha = 0.1 + rng() * 0.08;
        x.fillStyle = rng() < 0.6 ? P.darker : P.dark;
        x.beginPath();
        x.ellipse(cx + ox, cy + oy, r, r * 0.62, rng() * TAU, 0, TAU);
        x.fill();
        x.restore();
      }
    }
  }
  // 小石。左上に光、下に影の 2 描きで「置かれている物」にする。
  const pebbles = Math.round(85 * density);
  for (let i = 0; i < pebbles; i++) {
    const px = rng() * S, py = rng() * S;
    const r = 1.4 + rng() * 2.4;
    for (const [ox, oy] of wrapOffsets(S, px, py, r + 1)) {
      x.save();
      x.globalAlpha = 0.35;
      x.fillStyle = P.darker;
      x.beginPath(); x.arc(px + ox, py + oy + r * 0.45, r * 0.9, 0, TAU); x.fill();
      x.globalAlpha = 0.8;
      x.fillStyle = mixColor(P.stone, '#ffffff', 0.18);
      x.beginPath(); x.arc(px + ox, py + oy, r, 0, TAU); x.fill();
      x.globalAlpha = 0.5;
      x.fillStyle = '#ffffff';
      x.beginPath(); x.arc(px + ox - r * 0.3, py + oy - r * 0.3, r * 0.38, 0, TAU); x.fill();
      x.restore();
    }
  }
  // 草の fleck。短い 3 本線の束をアクセント色で。
  const tufts = Math.round(64 * density);
  x.lineCap = 'round';
  for (let i = 0; i < tufts; i++) {
    const px = rng() * S, py = rng() * S;
    const col = mixColor(P.accent, P.base, 0.25 + rng() * 0.3);
    for (const [ox, oy] of wrapOffsets(S, px, py, 7)) {
      x.save();
      x.globalAlpha = 0.32;
      x.strokeStyle = col;
      x.lineWidth = 1.1;
      x.beginPath();
      for (let j = -1; j <= 1; j++) {
        const lean = j * 2 + (rng() - 0.5) * 2;
        x.moveTo(px + ox + j * 1.6, py + oy);
        x.quadraticCurveTo(px + ox + j * 1.6 + lean * 0.4, py + oy - 3.4,
          px + ox + j * 1.6 + lean, py + oy - 5.6 - rng() * 2);
      }
      x.stroke();
      x.restore();
    }
  }
}

function paintStone(x, S, P, rng, density) {
  // 石畳。4 列 × 8 行の敷石を、行ごとに半分ずらす。タイル幅が石幅の
  // 整数倍なので、敷き詰めても継ぎ目が合う。
  const cols = 4, rows = 8;
  const cw = S / cols, ch = S / rows;
  x.save();
  x.beginPath(); x.rect(0, 0, S, S); x.clip();
  for (let row = -1; row <= rows; row++) {
    const off = (row % 2 === 0) ? 0 : cw / 2;
    for (let col = -1; col <= cols; col++) {
      const sx = col * cw + off, sy = row * ch;
      const tone = (rng() - 0.5) * 0.15;
      const fill = shadeColor(mixColor(P.base, '#8d8577', 0.42), tone);
      const grout = 2.5 + rng() * 2;
      // 角を少しずらした四角で「切り出した石」に見せる。
      const j = () => (rng() - 0.5) * 3;
      x.fillStyle = fill;
      x.beginPath();
      x.moveTo(sx + grout + j(), sy + grout + j());
      x.lineTo(sx + cw - grout + j(), sy + grout + j());
      x.lineTo(sx + cw - grout + j(), sy + ch - grout + j());
      x.lineTo(sx + grout + j(), sy + ch - grout + j());
      x.closePath();
      x.fill();
      // 縁の陰影。上が明るく、下が沈む。
      x.globalAlpha = 0.16;
      x.strokeStyle = '#ffffff';
      x.lineWidth = 1.4;
      x.beginPath();
      x.moveTo(sx + grout, sy + grout + 1);
      x.lineTo(sx + cw - grout, sy + grout + 1);
      x.stroke();
      x.globalAlpha = 0.22;
      x.strokeStyle = P.stoneDark;
      x.beginPath();
      x.moveTo(sx + grout, sy + ch - grout - 1);
      x.lineTo(sx + cw - grout, sy + ch - grout - 1);
      x.stroke();
      x.globalAlpha = 1;
      // 割れ目。3 割の石に、折れた線を 1 本。
      if (rng() < 0.3) {
        x.save();
        x.globalAlpha = 0.28;
        x.strokeStyle = P.darker;
        x.lineWidth = 1;
        x.beginPath();
        let cxp = sx + cw * (0.15 + rng() * 0.3);
        let cyp = sy + 3;
        x.moveTo(cxp, cyp);
        for (let k = 0; k < 3; k++) {
          cxp += (rng() - 0.5) * cw * 0.3;
          cyp += ch / 3.4;
          x.lineTo(cxp, Math.min(cyp, sy + ch - 3));
        }
        x.stroke();
        x.restore();
      }
      // 石肌の斑点。
      const sp = Math.round(7 * density);
      for (let k = 0; k < sp; k++) {
        x.save();
        x.globalAlpha = 0.1 + rng() * 0.1;
        x.fillStyle = rng() < 0.5 ? P.darker : P.lighter;
        x.beginPath();
        x.arc(sx + rng() * cw, sy + rng() * ch, 0.8 + rng() * 1.6, 0, TAU);
        x.fill();
        x.restore();
      }
    }
  }
  x.restore();
  // 目地の影。石と石の間が沈んで見えるよう、格子に薄く暗を引く。
  x.save();
  x.globalAlpha = 0.13;
  x.strokeStyle = P.darker;
  x.lineWidth = 3;
  x.beginPath();
  for (let i = 0; i <= cols; i++) { x.moveTo(i * cw, 0); x.lineTo(i * cw, S); }
  for (let i = 0; i <= rows; i++) { x.moveTo(0, i * ch); x.lineTo(S, i * ch); }
  x.stroke();
  x.restore();
  largeMottle(x, S, P, rng, density * 0.7);
}

function paintWood(x, S, P, rng, density) {
  const planks = 8;
  const ph = S / planks;
  const woodBase = mixColor(P.base, '#9a6b3f', 0.34);
  for (let p = 0; p < planks; p++) {
    const y0 = p * ph;
    const tone = (rng() - 0.5) * 0.11;
    x.fillStyle = shadeColor(woodBase, tone);
    x.fillRect(0, y0, S, ph);
    // 木目。幅ちょうど整数周期の波線なので、左右の端で高さが一致する。
    const lines = Math.round((4 + Math.floor(rng() * 3)) * density) + 2;
    for (let j = 0; j < lines; j++) {
      const baseY = y0 + ((j + 0.5) / lines) * ph + (rng() - 0.5) * 3;
      const cycles = 2 + Math.floor(rng() * 3);
      const amp = 0.8 + rng() * 1.8;
      const phase = rng() * TAU;
      x.save();
      x.globalAlpha = 0.1 + rng() * 0.1;
      x.strokeStyle = rng() < 0.72 ? P.darker : P.lighter;
      x.lineWidth = 0.9;
      x.beginPath();
      for (let sx = 0; sx <= S; sx += 16) {
        const yy = baseY + Math.sin(phase + (sx / S) * TAU * cycles) * amp;
        if (sx === 0) x.moveTo(sx, yy); else x.lineTo(sx, yy);
      }
      x.stroke();
      x.restore();
    }
    // 節。板の途中に同心の楕円。
    if (rng() < 0.5) {
      const kx = 26 + rng() * (S - 52), ky = y0 + ph * (0.3 + rng() * 0.4);
      for (const [ox] of wrapOffsets(S, kx, ky, 12)) {
        x.save();
        x.strokeStyle = P.darker;
        for (let k = 3; k >= 1; k--) {
          x.globalAlpha = 0.16 + (3 - k) * 0.05;
          x.lineWidth = 1;
          x.beginPath();
          x.ellipse(kx + ox, ky, k * 3.4, k * 2.1, 0, 0, TAU);
          x.stroke();
        }
        x.globalAlpha = 0.4;
        x.fillStyle = P.darker;
        x.beginPath(); x.ellipse(kx + ox, ky, 2.2, 1.4, 0, 0, TAU); x.fill();
        x.restore();
      }
    }
    // 板の継ぎ目 (横) と突き合わせ (縦)。
    x.save();
    x.globalAlpha = 0.4;
    x.fillStyle = P.darker;
    x.fillRect(0, y0, S, 1.8);
    x.globalAlpha = 0.16;
    x.fillStyle = '#ffffff';
    x.fillRect(0, y0 + 1.8, S, 1.2);
    if (rng() < 0.65) {
      const jx = 24 + rng() * (S - 48);
      x.globalAlpha = 0.3;
      x.fillStyle = P.darker;
      x.fillRect(jx, y0, 1.6, ph);
    }
    x.restore();
  }
  largeMottle(x, S, P, rng, density * 0.6);
}

function paintMoss(x, S, P, rng, density) {
  // 地の土を少し見せてから、苔の斑を重ねる。
  x.save();
  x.globalAlpha = 0.5;
  x.fillStyle = mixColor(P.base, '#42592f', 0.5);
  x.fillRect(0, 0, S, S);
  x.restore();
  largeMottle(x, S, P, rng, density * 0.8);
  // 苔の斑。暗い下地 → 明るい面の順で重ねると、盛り上がって見える。
  const greens = ['#39512c', '#4a6a35', '#5d8140', '#6f9450'].map((c) => mixColor(c, P.base, 0.22));
  const blobs = Math.round(150 * density);
  for (let i = 0; i < blobs; i++) {
    const px = rng() * S, py = rng() * S;
    const r = 5 + rng() * 24;
    const col = greens[Math.floor(rng() * greens.length)];
    softBlob(x, S, px, py, r, col, 0.12 + rng() * 0.13);
  }
  // 胞子の点。苔の表面の細かい起伏。
  const spore = Math.round(320 * density);
  for (let i = 0; i < spore; i++) {
    const px = rng() * S, py = rng() * S;
    x.fillStyle = rng() < 0.6 ? '#7fae56' : '#2f4423';
    x.globalAlpha = 0.16 + rng() * 0.16;
    for (const [ox, oy] of wrapOffsets(S, px, py, 2)) {
      x.fillRect(px + ox, py + oy, 1.4, 1.4);
    }
  }
  x.globalAlpha = 1;
  // 土ののぞく場所。全面が緑だと単調になる。
  for (let i = 0; i < 6 * density; i++) {
    softBlob(x, S, rng() * S, rng() * S, 12 + rng() * 26, P.dark, 0.13);
  }
}

function paintSand(x, S, P, rng, density) {
  // 明るい地に、耙目 (波線) と粒で砂の面を作る。
  x.save();
  x.globalAlpha = 0.45;
  x.fillStyle = P.lighter;
  x.fillRect(0, 0, S, S);
  x.restore();
  largeMottle(x, S, P, rng, density * 0.7);
  // 耙目。水平の波線を等間隔に。木目と同じく整数周期で端が合う。
  const gap = 15;
  x.save();
  x.strokeStyle = P.dark;
  x.lineWidth = 1.1;
  for (let y = gap / 2, row = 0; y < S; y += gap, row++) {
    const cycles = 3;
    const amp = 1.6 + (row % 3) * 0.5;
    const phase = row * 1.7;
    x.globalAlpha = 0.1 + (row % 2) * 0.03;
    x.beginPath();
    for (let sx = 0; sx <= S; sx += 14) {
      const yy = y + Math.sin(phase + (sx / S) * TAU * cycles) * amp;
      if (sx === 0) x.moveTo(sx, yy); else x.lineTo(sx, yy);
    }
    x.stroke();
  }
  x.restore();
  // 砂粒。明暗の小さな点を密に。
  const grains = Math.round(2300 * density);
  for (let i = 0; i < grains; i++) {
    const px = rng() * S, py = rng() * S;
    x.fillStyle = rng() > 0.45 ? 'rgba(70, 58, 36, 0.13)' : 'rgba(255, 252, 240, 0.15)';
    for (const [ox, oy] of wrapOffsets(S, px, py, 2)) {
      x.fillRect(px + ox, py + oy, 1.1, 1.1);
    }
  }
  // 小さな小石がところどころ。
  const peb = Math.round(16 * density);
  for (let i = 0; i < peb; i++) {
    const px = rng() * S, py = rng() * S, r = 1.6 + rng() * 2.2;
    for (const [ox, oy] of wrapOffsets(S, px, py, r + 1)) {
      x.save();
      x.globalAlpha = 0.55;
      x.fillStyle = P.stone;
      x.beginPath(); x.arc(px + ox, py + oy, r, 0, TAU); x.fill();
      x.restore();
    }
  }
}

function paintPaper(x, S, P, rng, density) {
  // 紙。繊維と粒と薄い染み。1.79 の紙タイルの発展形で、地の色に染まる。
  largeMottle(x, S, P, rng, density * 0.8);
  // 繊維。短い線をばらばらな角度で。
  const fibers = Math.round(250 * density);
  x.lineWidth = 0.7;
  for (let i = 0; i < fibers; i++) {
    const px = rng() * S, py = rng() * S;
    const a = rng() * TAU;
    const len = 3 + rng() * 9;
    const dx = Math.cos(a) * len, dy = Math.sin(a) * len;
    x.strokeStyle = rng() > 0.5 ? 'rgba(96, 76, 44, 0.09)' : 'rgba(255, 250, 235, 0.1)';
    for (const [ox, oy] of wrapOffsets(S, px, py, len)) {
      x.beginPath();
      x.moveTo(px + ox, py + oy);
      x.lineTo(px + ox + dx, py + oy + dy);
      x.stroke();
    }
  }
  // 簀の目。横に薄い帯が等間隔に走る (和紙の簀目)。
  x.save();
  x.globalAlpha = 0.035;
  x.fillStyle = P.darker;
  for (let y = 0; y < S; y += 7) x.fillRect(0, y, S, 1);
  x.restore();
  // 薄い染み。
  for (let i = 0; i < 6; i++) {
    softBlob(x, S, rng() * S, rng() * S, 24 + rng() * 46, '#78643a', 0.05);
  }
}

const PAINTERS = {
  earth: paintEarth,
  stone: paintStone,
  wood: paintWood,
  moss: paintMoss,
  sand: paintSand,
  paper: paintPaper,
};

/**
 * 地面マテリアルのタイルを 1 枚生成する。
 * @param {{kind:string, base:string, accent:string, seed:number,
 *          size:number, density:number,
 *          makeCanvas:(w:number,h:number)=>any}} opts
 * @returns {any} 生成した canvas (作れない環境では null)
 */
export function generateGroundTexture(opts) {
  const { kind, base, accent, seed, size, density, makeCanvas } = opts || {};
  if (typeof makeCanvas !== 'function') return null;
  const S = Math.max(64, Math.round(size) || 256);
  const c = makeCanvas(S, S);
  if (!c) return null;
  const x = typeof c.getContext === 'function' ? c.getContext('2d') : null;
  if (!x) return null;
  const P = materialPalette(base, accent);
  const rng = makeRng((seed >>> 0) || 1);
  const d = clamp(density == null ? 1 : density, 0.1, 1);
  x.fillStyle = P.base;
  x.fillRect(0, 0, S, S);
  (PAINTERS[kind] || PAINTERS.earth)(x, S, P, rng, d);
  // 仕上げの細粒。全素材で共通に敷き、面の「のっぺり」を消す。
  fineGrain(x, S, rng, Math.round(650 * d),
    'rgba(60, 46, 24, 0.1)', 'rgba(255, 252, 240, 0.1)');
  return c;
}
