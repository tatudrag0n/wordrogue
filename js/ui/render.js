// ============================================================================
// ワードローグ — 画面描画 (Canvas 2D)
//
// 外部画像ファイルを一切使わない。全部その場で描く。
// ============================================================================

import { TAU, clamp, lerp, dist2 } from '../core/util.js';
import { ELEMENTS, blendElementPalette } from '../data/words.js?v=3.54';
import { FUSION_PALETTES } from '../data/fusion.js?v=3.54';
import { KIND_GLYPH } from '../data/weapons.js?v=3.54';
import { motionPose, crescentGeom, wrapAngle } from '../game/motions.js?v=3.54';
import { initialQuality, decideQuality, effectiveDpr, particleCapFor, decorFor, decalCapFor, lightBudgetFor } from '../core/quality.js?v=3.54';
import { groundMaterialFor, materialDetailFor, materialSeedFor, generateGroundTexture, inkPlan } from './materials.js?v=3.54';

const NO_GHOSTS = [];

// 武器スプライト (assets/weapons.webp, 6列x3行) の並び。
const WEAPON_CELLS = {
  刃: 0, 剣: 1, 刀: 2, 斧: 3, 槌: 4, 牙: 5,
  爪: 6, 拳: 7, 鋏: 8, 鋸: 9, 銃: 10, 杖: 11,
  弓: 12, 槍: 13, 矛: 14, 針: 15, 鞭: 16, 鎖: 17,
};

export class Renderer {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.dpr = 1;
    this.w = 0;
    this.h = 0;
    this.camX = 0;
    this.camY = 0;
    // 適応品質。タッチ/小画面では初期段階を抑え、FPS が落ちたら段階を下げる。
    const coarse = (typeof window !== 'undefined' && typeof window.matchMedia === 'function')
      ? window.matchMedia('(pointer: coarse)').matches
      : (typeof window !== 'undefined' && 'ontouchstart' in window);
    this.qualityLevel = initialQuality({
      touch: coarse,
      smallScreen: (typeof window !== 'undefined' && (window.innerWidth || 9999) <= 820),
    });
    this._qualityFloor = this.qualityLevel; // 初期段階より上 (重い側) には戻さない
    this._fpsAcc = 0;
    this._fpsFrames = 0;
    this.frameLights = [];    // 直近フレームの動的な光 (WebGL 提示側が使う)
    this._static = null;      // 静的レイヤー (地面+庭+壁) の事前描画
    this._shadowSprite = undefined;
    this._glowSprites = new Map();
    // 主人公 (弟) の立ち絵。読み込めるまでは従来の墨玉で代替する。
    this._heroImg = null;
    if (typeof Image !== 'undefined') {
      const img = new Image();
      img.onload = () => { this._heroImg = img; };
      img.src = 'assets/hero.webp?v=3.54';
      const wimg = new Image();
      wimg.onload = () => { this._weaponImg = wimg; };
      wimg.src = 'assets/weapons.webp?v=3.54';
      const rimg = new Image();
      rimg.onload = () => { this._heroRunImg = rimg; };
      rimg.src = 'assets/hero-run.webp?v=3.54';
      const aimg = new Image();
      aimg.onload = () => { this._heroAttackImg = aimg; };
      aimg.src = 'assets/hero-attack.webp?v=3.54';
      const eimg = new Image();
      eimg.onload = () => { this._enemyImg = eimg; };
      eimg.src = 'assets/enemies.webp?v=3.54';
      const eimg2 = new Image();
      eimg2.onload = () => { this._enemyImg2 = eimg2; };
      eimg2.src = 'assets/enemies2.webp?v=3.54';
      const bimg = new Image();
      bimg.onload = () => { this._bossImg = bimg; };
      bimg.src = 'assets/bosses.webp?v=3.54';
      const fbimg = new Image();
      fbimg.onload = () => { this._finalBossImg = fbimg; };
      fbimg.src = 'assets/finalbosses.webp?v=3.54';
      this._heroSheets = {};
      for (const [key, file] of [['back', 'hero-attack-back'], ['side', 'hero-attack-side'],
        ['thrust', 'hero-thrust'], ['ranged', 'hero-ranged'], ['heavy', 'hero-heavy'], ['whip', 'hero-whip'], ['claw', 'hero-claw'], ['tool', 'hero-tool'], ['staff', 'hero-staff']]) {
        const im = new Image();
        im.onload = () => { this._heroSheets[key] = im; };
        im.src = 'assets/' + file + '.webp?v=3.54';
      }
    }
    this.resize();
  }

  /** 描画品質の段階 (0=最高 .. 3=最軽量)。 */
  get quality() { return this.qualityLevel; }

  /** 装飾レベル ('full' | 'reduced' | 'off')。配慮フラグとは独立。 */
  get decor() { return decorFor(this.qualityLevel); }

  /**
   * 実フレーム時間を FPS 計測に渡す (main ループから呼ぶ)。
   * 約 0.75 秒ごとに平均 FPS を出し、段階を 1 つだけ動かす。
   */
  noteFrame(dt) {
    if (!(dt > 0) || !Number.isFinite(dt)) return;
    this._fpsAcc += dt;
    this._fpsFrames++;
    if (this._fpsAcc < 0.75 || this._fpsFrames < 8) return;
    const fps = this._fpsFrames / this._fpsAcc;
    this._fpsAcc = 0;
    this._fpsFrames = 0;
    const next = Math.max(this._qualityFloor, decideQuality(this.qualityLevel, fps));
    if (next !== this.qualityLevel) {
      this.qualityLevel = next;
      this._static = null;
      this.resize();
    }
  }

  /** 残像 (ゴースト) の表示リスト。品質が下がったら間引く/止める。 */
  ghostList(pose) {
    const ghosts = pose.ghosts || NO_GHOSTS;
    const d = this.decor;
    if (d === 'off') return NO_GHOSTS;
    if (d === 'reduced') return ghosts.length > 1 ? ghosts.slice(0, 1) : ghosts;
    return ghosts;
  }

  _makeCanvas(w, h) {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
    try {
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      return c;
    } catch { return null; }
  }

  /** 足元の柔らかい影スプライト (放射グラデーションを 1 度だけ焼く)。 */
  shadowSprite() {
    if (this._shadowSprite !== undefined) return this._shadowSprite;
    const c = this._makeCanvas(96, 96);
    if (c) {
      const x = c.getContext('2d');
      if (x) {
        const rg = x.createRadialGradient(48, 48, 2, 48, 48, 46);
        rg.addColorStop(0, 'rgba(18,22,30,0.55)');
        rg.addColorStop(0.55, 'rgba(18,22,30,0.26)');
        rg.addColorStop(1, 'rgba(18,22,30,0)');
        x.fillStyle = rg;
        x.fillRect(0, 0, 96, 96);
      }
    }
    this._shadowSprite = c;
    return c;
  }

  /** 色付きの光スプライト (色ごとに 1 度だけ焼く)。 */
  glowSprite(color) {
    if (this._glowSprites.has(color)) return this._glowSprites.get(color);
    const c = this._makeCanvas(64, 64);
    if (c) {
      const x = c.getContext('2d');
      if (x) {
        const rg = x.createRadialGradient(32, 32, 1, 32, 32, 30);
        rg.addColorStop(0, 'rgba(255,253,247,0.9)');
        rg.addColorStop(0.35, color);
        rg.addColorStop(1, 'rgba(0,0,0,0)');
        x.globalAlpha = 0.85;
        x.fillStyle = rg;
        x.fillRect(0, 0, 64, 64);
      }
    }
    if (this._glowSprites.size > 16) this._glowSprites.clear();
    this._glowSprites.set(color, c);
    return c;
  }

  /**
   * 地面マテリアルのタイル (1.80)。ステージの素材 (土・石畳・木床・苔・
   * 砂・紙) ごとに materials.js が手続き生成する。生成はステージと品質
   * 段階が変わったときだけ。静的レイヤーへ敷くので毎フレームは重くならない。
   * 作れない環境では null を返し、呼び出し側はベタ塗りに倒す。
   */
  groundTexture(run) {
    const st = run.stage;
    const kind = groundMaterialFor(st);
    const detail = materialDetailFor(this.qualityLevel);
    const key = `${st.id}:${kind}:${this.qualityLevel}`;
    if (this._groundTex && this._groundTex.key === key) return this._groundTex.canvas;
    const canvas = generateGroundTexture({
      kind,
      base: mixHex(st.ground, '#ffffff', 0.64), // 墨ポスターの白地へ寄せる (2.82)
      accent: st.accent,
      seed: materialSeedFor(st.id, kind),
      size: detail.size,
      density: detail.density,
      makeCanvas: (w, h) => this._makeCanvas(w, h),
    });
    this._groundTex = { key, canvas };
    return canvas;
  }

  /** 柔らかい楕円の影をスプライトで描く (shadowBlur は使わない)。 */
  drawSoftShadow(g, x, y, rx, ry, alpha) {
    const s = this.shadowSprite();
    if (!s) {
      g.save();
      g.globalAlpha = alpha * 0.5;
      g.fillStyle = '#1c2331';
      g.beginPath();
      g.ellipse(x, y, rx, ry, 0, 0, TAU);
      g.fill();
      g.restore();
      return;
    }
    g.save();
    g.globalAlpha = alpha;
    g.drawImage(s, x - rx, y - ry, rx * 2, ry * 2);
    g.restore();
  }

  // ── 属性パレットと属性の形 (1.67) ─────────────────────────────────────
  // 属性は単色ベタではなく「芯が明るく、外が濃い」3 層で描く。
  // 副属性がある文では、芯と縁に副属性の色が混ざる (blendElementPalette)。
  // パレットは (主|副) の組でキャッシュし、毎フレーム生成しない。

  /** 属性パレット (主+副の複合込み)。結果はキャッシュする。
   *  融合 ID (蒸気・吹雪…) は融合専用パレットをそのまま返す。 */
  palFor(el, sub) {
    if (el && FUSION_PALETTES[el]) {
      const p = FUSION_PALETTES[el];
      return { el, sub: null, core: p.core, mid: p.mid, outer: p.outer, color: p.color, edge: p.outer };
    }
    if (!this._palCache) this._palCache = new Map();
    const key = `${el || 'none'}|${sub || ''}`;
    let pal = this._palCache.get(key);
    if (!pal) {
      pal = blendElementPalette(el || 'none', sub || null);
      if (this._palCache.size > 40) this._palCache.clear();
      this._palCache.set(key, pal);
    }
    return pal;
  }

  /** 属性装飾の層数。適応品質と連動: full=3層 / reduced=2層 / off=1層。 */
  elLayers() {
    const d = this.decor;
    return d === 'full' ? 3 : d === 'reduced' ? 2 : 1;
  }

  /** 属性装飾の個数。品質が下がったら間引く (最低 1)。 */
  elCount(base) {
    const d = this.decor;
    if (d === 'full') return base;
    if (d === 'reduced') return Math.max(1, Math.ceil(base * 0.6));
    return Math.max(1, Math.ceil(base * 0.35));
  }

  /** 点滅の強さ。reduceFlash では明度の振れ幅を抑える (描画側の共通係数)。 */
  get flashK() { return this._flashK == null ? 1 : this._flashK; }

  /**
   * 炎の舌のパス。基点 (x,y) から ang 方向へ len 伸び、幅 wid。
   * sway は横方向への揺れ (位相は呼び出し側が t と uid から決定的に作る)。
   */
  flamePath(g, x, y, len, wid, ang, sway) {
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const px = -sa, py = ca;
    const tipX = x + ca * len + px * sway, tipY = y + sa * len + py * sway;
    g.beginPath();
    g.moveTo(x + px * wid, y + py * wid);
    g.quadraticCurveTo(x + ca * len * 0.45 + px * wid * 0.7 + px * sway * 0.4,
      y + sa * len * 0.45 + py * wid * 0.7 + py * sway * 0.4, tipX, tipY);
    g.quadraticCurveTo(x + ca * len * 0.45 - px * wid * 0.7 + px * sway * 0.4,
      y + sa * len * 0.45 - py * wid * 0.7 + py * sway * 0.4, x - px * wid, y - py * wid);
    g.closePath();
  }

  /** 層状の炎。外 (outer) → 体 (mid) → 芯 (core) の 3 枚の舌を重ねる。 */
  drawFlame(g, x, y, len, wid, ang, pal, alpha, sway = 0) {
    const layers = this.elLayers();
    g.save();
    g.globalAlpha = alpha * 0.85;
    g.fillStyle = pal.outer;
    this.flamePath(g, x, y, len, wid, ang, sway);
    g.fill();
    if (layers >= 2) {
      g.globalAlpha = alpha * 0.95;
      g.fillStyle = pal.mid;
      this.flamePath(g, x + Math.cos(ang) * len * 0.08, y + Math.sin(ang) * len * 0.08,
        len * 0.72, wid * 0.62, ang, sway * 0.7);
      g.fill();
    }
    if (layers >= 3) {
      g.globalAlpha = alpha;
      g.fillStyle = pal.core;
      this.flamePath(g, x + Math.cos(ang) * len * 0.14, y + Math.sin(ang) * len * 0.14,
        len * 0.44, wid * 0.34, ang, sway * 0.45);
      g.fill();
    }
    g.restore();
  }

  /** ギザギザの稲妻パス。seed で形が決定的に決まる (乱数は使わない)。 */
  boltPoints(x0, y0, x1, y1, seed, jag = 0.16, seg = 5) {
    const pts = [[x0, y0]];
    const dx = x1 - x0, dy = y1 - y0;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len, ny = dx / len;
    for (let i = 1; i < seg; i++) {
      const f = i / seg;
      const off = Math.sin(seed * 12.9898 + i * 78.233) * len * jag * (i % 2 ? 1 : -0.6);
      pts.push([x0 + dx * f + nx * off, y0 + dy * f + ny * off]);
    }
    pts.push([x1, y1]);
    return pts;
  }

  /** 稲妻を 3 層 (外の滲み→体の黄→白い芯) で描く。 */
  strokeBolt(g, x0, y0, x1, y1, pal, alpha, seed, width = 2) {
    const pts = this.boltPoints(x0, y0, x1, y1, seed);
    const layers = this.elLayers();
    const trace = () => {
      g.beginPath();
      g.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
    };
    g.save();
    g.lineCap = 'round';
    g.lineJoin = 'round';
    trace();
    g.globalAlpha = alpha * 0.35;
    g.strokeStyle = pal.outer;
    g.lineWidth = width * 3.2;
    g.stroke();
    if (layers >= 2) {
      trace();
      g.globalAlpha = alpha * 0.9;
      g.strokeStyle = pal.mid;
      g.lineWidth = width * 1.5;
      g.stroke();
    }
    if (layers >= 3) {
      trace();
      g.globalAlpha = alpha;
      g.strokeStyle = pal.core;
      g.lineWidth = Math.max(0.8, width * 0.6);
      g.stroke();
    }
    g.restore();
    return pts;
  }

  /** 角張った氷の結晶片。外→体→芯の層で描く三角柱。 */
  drawCrystal(g, x, y, len, wid, ang, pal, alpha) {
    const layers = this.elLayers();
    g.save();
    g.translate(x, y);
    g.rotate(ang);
    g.globalAlpha = alpha * 0.9;
    g.fillStyle = pal.outer;
    g.beginPath();
    g.moveTo(len, 0); g.lineTo(0, -wid); g.lineTo(-len * 0.55, 0); g.lineTo(0, wid);
    g.closePath();
    g.fill();
    if (layers >= 2) {
      g.globalAlpha = alpha;
      g.fillStyle = pal.mid;
      g.beginPath();
      g.moveTo(len * 0.78, 0); g.lineTo(0, -wid * 0.6); g.lineTo(-len * 0.4, 0); g.lineTo(0, wid * 0.6);
      g.closePath();
      g.fill();
    }
    if (layers >= 3) {
      g.globalAlpha = alpha;
      g.fillStyle = pal.core;
      g.beginPath();
      g.moveTo(len * 0.55, 0); g.lineTo(len * 0.05, -wid * 0.3); g.lineTo(len * 0.05, wid * 0.3);
      g.closePath();
      g.fill();
    }
    g.restore();
  }

  /** 十字のきらめき (光・金の共通言語)。4 本の光条 + 中心の芯。 */
  drawCrossSparkle(g, x, y, r, pal, alpha, rot = 0) {
    g.save();
    g.translate(x, y);
    g.rotate(rot);
    g.globalAlpha = alpha * 0.85;
    g.strokeStyle = pal.mid;
    g.lineWidth = Math.max(1, r * 0.22);
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(-r, 0); g.lineTo(r, 0);
    g.moveTo(0, -r); g.lineTo(0, r);
    g.stroke();
    if (this.elLayers() >= 3) {
      g.globalAlpha = alpha;
      g.fillStyle = pal.core;
      g.beginPath();
      g.moveTo(r * 0.5, 0); g.lineTo(0, -r * 0.18); g.lineTo(-r * 0.5, 0); g.lineTo(0, r * 0.18);
      g.closePath();
      g.fill();
      g.beginPath();
      g.arc(0, 0, Math.max(0.8, r * 0.16), 0, TAU);
      g.fill();
    }
    g.restore();
  }

  /** 雫のパス (水・血の共通言語)。基点から ang 方向が尖る。 */
  drawDrop(g, x, y, len, wid, ang, pal, alpha) {
    const layers = this.elLayers();
    g.save();
    g.translate(x, y);
    g.rotate(ang);
    g.globalAlpha = alpha * 0.9;
    g.fillStyle = pal.outer;
    g.beginPath();
    g.moveTo(len, 0);
    g.quadraticCurveTo(0, -wid, -len * 0.7, 0);
    g.quadraticCurveTo(0, wid, len, 0);
    g.fill();
    if (layers >= 2) {
      g.globalAlpha = alpha;
      g.fillStyle = pal.mid;
      g.beginPath();
      g.moveTo(len * 0.72, 0);
      g.quadraticCurveTo(0, -wid * 0.62, -len * 0.5, 0);
      g.quadraticCurveTo(0, wid * 0.62, len * 0.72, 0);
      g.fill();
    }
    if (layers >= 3) {
      g.globalAlpha = alpha * 0.95;
      g.fillStyle = pal.core;
      g.beginPath();
      g.arc(len * 0.18, -wid * 0.22, Math.max(0.7, wid * 0.2), 0, TAU);
      g.fill();
    }
    g.restore();
  }

  // ── 風の言語 (1.72)。風は「記号の弧」ではなく「動く空気」で描く。
  //    流線 (下流へ波が旅する線の束) + 先端の渦 + 流れに運ばれる粒。
  //    強さは突風でうねり、形はすべて T と seed で決定的に決まる。

  /** 突風のうねり (0.2..1)。風の強さは一定でなく周期的に強弱する。 */
  windGust(T, seed = 0) {
    const rm = this._rmK == null ? 1 : this._rmK;
    const s = Math.sin(T * (1.6 + rm * 0.7) + seed * 2.39) * 0.62
      + Math.sin(T * 0.53 + seed * 1.17) * 0.38;
    return clamp(0.62 + 0.38 * s * (0.3 + 0.7 * rm), 0.2, 1);
  }

  /**
   * 流線の点列。基点 (x,y) から ang 方向へ len 伸びる。
   * 横波の位相は時刻で下流へ旅し (流れが見える)、振幅は両端で 0 に
   * なるので先端がほどけて消える。bend は全体の曲がり (内側への巻き)。
   */
  windStreamPoints(x, y, ang, len, seed, T, o = {}) {
    const seg = o.seg || 7;
    const amp = o.amp == null ? len * 0.15 : o.amp;
    const bend = o.bend || 0;
    const rm = this._rmK == null ? 1 : this._rmK;
    const travel = (o.travel == null ? 7 : o.travel) * (0.35 + 0.65 * rm);
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const px = -sa, py = ca;
    const pts = [];
    for (let i = 0; i <= seg; i++) {
      const f = i / seg;
      const env = Math.pow(Math.sin(f * Math.PI), 0.75);
      const w = Math.sin(f * 5.4 - T * travel + seed * 6.13) * amp * env;
      const b = bend * len * f * f;
      pts.push([x + ca * len * f + px * (w + b), y + sa * len * f + py * (w + b)]);
    }
    return pts;
  }

  /** 流線を 3 層 (outer の太い滲み → mid → core の細い芯) でなぞる。 */
  strokeWindStream(g, pts, pal, alpha, width = 1.6) {
    if (!pts || pts.length < 2) return;
    const layers = this.elLayers();
    const trace = () => {
      g.beginPath();
      g.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
    };
    g.save();
    g.lineCap = 'round';
    g.lineJoin = 'round';
    trace();
    g.globalAlpha = alpha * 0.3;
    g.strokeStyle = pal.outer;
    g.lineWidth = width * 2.6;
    g.stroke();
    if (layers >= 2) {
      trace();
      g.globalAlpha = alpha * 0.8;
      g.strokeStyle = pal.mid;
      g.lineWidth = width * 1.35;
      g.stroke();
    }
    if (layers >= 3) {
      trace();
      g.globalAlpha = alpha;
      g.strokeStyle = pal.core;
      g.lineWidth = Math.max(0.7, width * 0.62);
      g.stroke();
    }
    g.restore();
  }

  /** 渦の芯。内へ巻き込む らせんを、流線と同じ 3 層で描く。 */
  drawWindVortex(g, x, y, r, pal, T, seed, alpha, width = 1.3) {
    if (!(r > 0.5)) return;
    const rm = this._rmK == null ? 1 : this._rmK;
    const rot = T * 2.4 * (0.3 + 0.7 * rm) + seed * 4.71;
    const pts = [];
    const N = 14;
    for (let i = 0; i <= N; i++) {
      const f = i / N;
      const a = rot + f * Math.PI * 3.1;
      const rad = r * (1 - f * 0.8);
      pts.push([x + Math.cos(a) * rad, y + Math.sin(a) * rad]);
    }
    this.strokeWindStream(g, pts, pal, alpha, width);
  }

  /**
   * 風の流れ一式。基点から ang 方向へ、流線の束 + 先端の渦 +
   * 流れに運ばれる粒 (モート) を描く。風の描画の共通部品。
   * モートは副属性 (pal.sub) があれば副の象徴 (光なら十字) を運び、
   * 無ければ塵の粒を運ぶ — 「聖なる風」は白金の流線に十字が流れる。
   * 個数と層は適応品質で間引かれ、off では流線 1 本だけが残る。
   */
  drawWindFlow(g, x, y, ang, len, pal, T, seed, alpha, o = {}) {
    if (!(len > 2)) return;
    const gust = this.windGust(T, seed);
    const n = this.elCount(o.n || 3);
    const px = -Math.sin(ang), py = Math.cos(ang);
    let headPts = null;
    for (let i = 0; i < n; i++) {
      const off = (i - (n - 1) / 2) * len * 0.13;
      const li = len * (1 - i * 0.15) * (0.82 + 0.28 * gust);
      const pts = this.windStreamPoints(x + px * off, y + py * off, ang, li, seed + i * 1.71, T,
        { amp: len * 0.12, bend: (o.bend || 0) * (i % 2 ? -0.7 : 1) });
      if (i === 0) headPts = pts;
      this.strokeWindStream(g, pts, pal,
        alpha * (0.5 + 0.5 * gust) * (1 - i * 0.16), (o.width || 1.6) * (1 - i * 0.18));
    }
    // 先端の渦。流れの行き先で空気が巻く。
    if (o.vortex !== false && this.decor !== 'off') {
      const vx = x + Math.cos(ang) * len * (0.86 + 0.1 * gust);
      const vy = y + Math.sin(ang) * len * (0.86 + 0.1 * gust);
      this.drawWindVortex(g, vx, vy, (o.vortexR || len * 0.15) * (0.7 + 0.5 * gust),
        pal, T, seed + 0.53, alpha * 0.75);
    }
    // 流れに運ばれる粒。流線の途中を位相で進み、ほどける端で消える。
    const motes = o.motes == null ? 2 : o.motes;
    if (motes > 0 && this.decor !== 'off' && headPts) {
      const nm = this.elCount(motes);
      for (let i = 0; i < nm; i++) {
        const ph = (T * 0.45 + i / Math.max(1, nm) + seed * 0.317) % 1;
        const fi = ph * (headPts.length - 1);
        const i0 = Math.min(headPts.length - 2, Math.floor(fi));
        const fr = fi - i0;
        const mx = headPts[i0][0] + (headPts[i0 + 1][0] - headPts[i0][0]) * fr;
        const my = headPts[i0][1] + (headPts[i0 + 1][1] - headPts[i0][1]) * fr;
        const ma = alpha * Math.sin(ph * Math.PI) * (0.45 + 0.55 * gust);
        if (ma <= 0.02) continue;
        if (pal.sub) {
          this.drawElementAccent(g, mx, my, Math.max(1.7, len * 0.055), ang,
            this.palFor(pal.sub), T, seed + i * 2.31, ma);
        } else {
          g.save();
          g.globalAlpha = ma * 0.85;
          g.fillStyle = pal.core;
          g.beginPath();
          g.arc(mx, my, Math.max(0.8, len * 0.022), 0, TAU);
          g.fill();
          g.restore();
        }
      }
    }
  }

  /**
   * 属性の小さな象徴を 1 つ描く (斬撃の刃先・詠唱の手元などの共通部品)。
   * el ごとに形が違う: 炎=舌、氷=結晶、雷=稲妻、光=十字、毒=泡、闇=渦、
   * 土=岩片、風=流線、草=葉、鉄=閃光、水=雫、血=雫、金=十字。
   */
  drawElementAccent(g, x, y, r, ang, pal, T, seed, alpha) {
    const el = pal.el;
    g.save();
    switch (el) {
      case 'fire': {
        const sway = Math.sin(T * 11 + seed * 7) * r * 0.35;
        this.drawFlame(g, x, y, r * 2.4, r * 0.8, ang, pal, alpha, sway);
        break;
      }
      case 'ice':
        this.drawCrystal(g, x, y, r * 1.9, r * 0.62, ang, pal, alpha);
        break;
      case 'thunder': {
        const fk = 0.65 + 0.35 * Math.sin(T * 34 + seed * 9) * this.flashK;
        this.strokeBolt(g, x, y, x + Math.cos(ang) * r * 2.2, y + Math.sin(ang) * r * 2.2,
          pal, alpha * fk, seed, Math.max(1, r * 0.4));
        break;
      }
      case 'light':
        this.drawCrossSparkle(g, x, y, r * 1.5, pal, alpha, T * 0.7 + seed);
        break;
      case 'gold':
        this.drawCrossSparkle(g, x, y, r * 1.2, pal, alpha, seed);
        break;
      case 'poison': {
        g.globalAlpha = alpha * 0.8;
        g.strokeStyle = pal.mid;
        g.lineWidth = 1.1;
        g.beginPath(); g.arc(x, y, r * 0.8, 0, TAU); g.stroke();
        g.globalAlpha = alpha * 0.6;
        g.fillStyle = pal.core;
        g.beginPath(); g.arc(x - r * 0.25, y - r * 0.25, r * 0.22, 0, TAU); g.fill();
        break;
      }
      case 'dark': {
        g.globalAlpha = alpha * 0.55;
        g.strokeStyle = pal.mid;
        g.lineWidth = Math.max(1.2, r * 0.4);
        g.beginPath(); g.arc(x, y, r * 1.1, T * 3 + seed, T * 3 + seed + 4.2); g.stroke();
        g.globalAlpha = alpha * 0.8;
        g.fillStyle = pal.outer;
        g.beginPath(); g.arc(x, y, r * 0.55, 0, TAU); g.fill();
        break;
      }
      case 'earth': {
        g.globalAlpha = alpha * 0.95;
        g.fillStyle = pal.mid;
        g.beginPath();
        g.moveTo(x + r, y + r * 0.3); g.lineTo(x + r * 0.2, y - r * 0.8);
        g.lineTo(x - r * 0.8, y - r * 0.2); g.lineTo(x - r * 0.4, y + r * 0.8);
        g.closePath(); g.fill();
        g.fillStyle = pal.core;
        g.beginPath();
        g.moveTo(x + r * 0.4, y - r * 0.1); g.lineTo(x + r * 0.1, y - r * 0.55); g.lineTo(x - r * 0.3, y - r * 0.05);
        g.closePath(); g.fill();
        break;
      }
      case 'wind': {
        // 風の象徴は「流れる線」。短い流線 + 先端の小さな渦で空気の動きにする。
        const pts = this.windStreamPoints(x - Math.cos(ang) * r * 1.1, y - Math.sin(ang) * r * 1.1,
          ang, r * 2.2, seed, T, { amp: r * 0.3 });
        this.strokeWindStream(g, pts, pal, alpha * 0.9, Math.max(0.9, r * 0.3));
        this.drawWindVortex(g, x + Math.cos(ang) * r * 1.15, y + Math.sin(ang) * r * 1.15,
          r * 0.62, pal, T, seed + 0.31, alpha * 0.8, Math.max(0.8, r * 0.24));
        break;
      }
      case 'nature': {
        g.globalAlpha = alpha * 0.9;
        g.fillStyle = pal.mid;
        g.save();
        g.translate(x, y);
        g.rotate(ang + Math.sin(T * 6 + seed) * 0.4);
        g.beginPath(); g.ellipse(0, 0, r * 1.25, r * 0.5, 0, 0, TAU); g.fill();
        g.strokeStyle = pal.core;
        g.lineWidth = 0.9;
        g.beginPath(); g.moveTo(-r, 0); g.lineTo(r, 0); g.stroke();
        g.restore();
        break;
      }
      case 'steel': {
        g.globalAlpha = alpha;
        g.strokeStyle = pal.core;
        g.lineWidth = Math.max(1, r * 0.3);
        g.beginPath();
        g.moveTo(x - Math.cos(ang) * r * 1.3, y - Math.sin(ang) * r * 1.3);
        g.lineTo(x + Math.cos(ang) * r * 1.3, y + Math.sin(ang) * r * 1.3);
        g.stroke();
        g.strokeStyle = pal.mid;
        g.lineWidth = Math.max(0.8, r * 0.18);
        g.beginPath();
        g.moveTo(x - Math.cos(ang + 1.57) * r * 0.7, y - Math.sin(ang + 1.57) * r * 0.7);
        g.lineTo(x + Math.cos(ang + 1.57) * r * 0.7, y + Math.sin(ang + 1.57) * r * 0.7);
        g.stroke();
        break;
      }
      case 'water':
        this.drawDrop(g, x, y, r * 1.5, r * 0.85, ang, pal, alpha);
        break;
      case 'blood':
        this.drawDrop(g, x, y, r * 1.5, r * 0.8, ang + Math.PI / 2, pal, alpha);
        break;
      default:
        break;
    }
    g.restore();
  }

  resize() {
    const dpr = effectiveDpr(this.qualityLevel, window.devicePixelRatio || 1);
    const w = this.cv.clientWidth || window.innerWidth;
    const h = this.cv.clientHeight || window.innerHeight;
    this.dpr = dpr;
    this.w = w;
    this.h = h;
    // 画面が広いほど世界を拡大して見せる。PC の大きな窓で個体が
    // 米粒のように小さくなるのを防ぎ、紙と墨の描き込みを見せる。
    // 小さい画面では 1 倍のまま (スマホで視界を狭めすぎない)。
    this.zoom = zoomFor(w, h);
    this.cv.width = Math.round(w * dpr);
    this.cv.height = Math.round(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // サイズ依存のグラデーションキャッシュは作り直す。
    this._flashGrad = null;
    this._vignetteGrad = null;
  }

  /** 画面フラッシュ用の放射グラデーション (サイズが同じ間は再利用)。 */
  flashGradient() {
    if (this._flashGrad) return this._flashGrad;
    const rg = this.ctx.createRadialGradient(
      this.w / 2, this.h / 2, 0, this.w / 2, this.h / 2, this.viewR,
    );
    rg.addColorStop(0, 'rgba(255, 253, 247, .5)');
    rg.addColorStop(0.65, 'rgba(255, 253, 247, 0)');
    rg.addColorStop(1, 'rgba(28, 35, 49, .05)');
    this._flashGrad = rg;
    return rg;
  }

  /** 画面端のビネット (中立色) グラデーション (再利用)。 */
  vignetteGradient() {
    if (this._vignetteGrad) return this._vignetteGrad;
    const rg = this.ctx.createRadialGradient(
      this.w / 2, this.h / 2, Math.min(this.w, this.h) * 0.36,
      this.w / 2, this.h / 2, this.viewR,
    );
    rg.addColorStop(0, 'rgba(24,18,10,0)');
    rg.addColorStop(0.78, 'rgba(24,18,10,0.05)');
    rg.addColorStop(1, 'rgba(24,18,10,0.26)');
    this._vignetteGrad = rg;
    return rg;
  }

  /** 画面中心から端までの距離 (ワールド座標)。湧き位置の計算に使う。 */
  get viewR() { return Math.hypot(this.w / (this.zoom || 1), this.h / (this.zoom || 1)) / 2; }
  /** 画面に見えている世界の幅・高さ (ワールド座標)。 */
  get viewW() { return this.w / (this.zoom || 1); }
  get viewH() { return this.h / (this.zoom || 1); }

  begin() {
    const g = this.ctx;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, this.w, this.h);
  }

  /**
   * 1 フレーム分を描く。
   * 個別のエフェクトで例外が出ても、描画全体が止まってプレイヤーが
   * 消えないように 1 段ずつ try で包む。
   * @param {object} run
   * @param {object} stick タッチスティックの表示状態
   */
  draw(run, stick) {
    const g = this.ctx;
    this.frameLights.length = 0;
    run.particleCap = particleCapFor(this.qualityLevel);
    run.decalCap = decalCapFor(this.qualityLevel);
    // 属性の点滅 (雷など) の振れ幅。光過敏配慮を描画ヘルパー全体で共有する。
    this._flashK = run.reduceFlash ? 0.3 : 1;
    // 動きの配慮 (reducedMotion)。風のうねり・回転の振れ幅を弱める係数。
    this._rmK = run.reducedMotion ? 0.35 : 1;

    // カメラ (画面シェイク込み)。
    // 基準のカメラは少しだけ遅れて追う。動いた瞬間の「重さ」が出て、
    // シェイクはその上に別で足すので、揺れが smoothing に殺されない。
    const p = run.player;
    let sx = 0, sy = 0;
    if (run.shakeAmt > 0) {
      // 画面振動は 4px まで（契約）。強さは情報、揺れすぎは読めなさ。
      const s = Math.min(4, run.shakeAmt * 0.32);
      sx = (Math.random() - 0.5) * s;
      sy = (Math.random() - 0.5) * s;
    }
    // 庭の外へはカメラが出さない。庭が画面より小さければ、庭を丸ごと
    // 中央に見せる (箱庭としての外形が最初から見える)。
    const a = stageArena(run);
    const z = this.zoom || 1;
    const vw = this.w / z, vh = this.h / z;
    // 向いている方向へ、ほんの少しだけ先を見せる。視界の中心が
    // 常に体の上だと窮屈で、前方の敵が見えにくい。
    const lead = 18;
    const tx = p.x - vw / 2 + Math.cos(p.faceVis) * lead;
    // 上部HUD+武器カード+通知バナーぶん、自機を画面中央より下に置く (カード裏に隠れない)。
    const topInset = Math.min(175, this.h * 0.2) / z;
    const ty = p.y - vh / 2 - topInset + Math.sin(p.faceVis) * lead;
    if (this._camBX == null) { this._camBX = tx; this._camBY = ty; }
    this._camBX += (tx - this._camBX) * 0.28;
    // 上へ動くときは追従を速くする。遅れると自機が武器カード帯へ潜り込む。
    this._camBY += (ty - this._camBY) * (ty < this._camBY ? 0.45 : 0.28);
    const edgePad = 56 / z;
    this._camBX = clampCam(this._camBX, a.w, vw, edgePad, edgePad);
    // 上端では通常の追従より余分にカメラを上げ、自機が上部HUD・武器カード・
    // 通知バナーに隠れないようにする (立ち絵の頭まで含めて下げる)。
    this._camBY = clampCam(this._camBY, a.h, vh, topInset + Math.min(155, this.h * 0.18) / z, edgePad);
    this.camX = this._camBX + sx;
    this.camY = this._camBY + sy;

    this.begin();
    g.save();
    g.scale(z, z);
    g.translate(-this.camX, -this.camY);
    // 壁より外側は描かない。外は闇なので、壁の帯までが世界の限界。
    g.beginPath();
    g.rect(-a.w / 2 - WALL, -a.h / 2 - WALL, a.w + WALL * 2, a.h + WALL * 2);
    g.clip();

    this.step('ground', () => this.drawStaticGround(run));
    /*off*/ void('decals', () => this.drawDecals(run));
    this.step('field', () => this.drawField(run));
    this.step('corpses', () => this.drawCorpses(run));
    this.step('fields', () => this.drawFields(run));
    /*off*/ void('lights', () => this.drawLights(run));
    this.step('pickups', () => this.drawPickups(run));
    this.step('slashes', () => this.drawSlashes(run));
    this.step('rings', () => this.drawRings(run));
    this.step('beams', () => this.drawBeams(run));
    this.step('enemies', () => this.drawEnemies(run));
    this.step('bullets', () => this.drawBullets(run));
    /*off*/ void('impacts', () => this.drawImpacts(run));
    /*off*/ void('wind', () => this.drawWind(run));
    this.step('player', () => this.drawPlayer(run));
    /*off*/ void('weapon-spirits', () => this.drawWeaponSpirits(run));
    /*off*/ void('motion-casters', () => this.drawMotionCasters(run));
    this.step('helpers', () => this.drawHelpers(run));
    this.step('lightnings', () => this.drawLightnings(run));
    this.step('texts', () => this.drawDamageTexts(run));
    /*off*/ void('canopy', () => this.drawCanopy(run));

    g.restore();

    /*off*/ void('screen-flash', () => this.drawScreenFlash(run));
    if (this.decor === 'full') /*off*/ void('grain', () => this.drawGrain(run));
    /*off*/ void('vignette', () => this.drawVignette(run));
    this.step('banner', () => this.drawBanner(run));
    if (this.decor === 'full') /*off*/ void('motes', () => this.drawMotes(run));
    this.step('boss-dir', () => this.drawBossDirection(run));
    this.step('stick', () => this.drawStickUI(stick));
  }

  /**
   * レベルアップ・ボス出現の一瞬の色。画面全体をうっすら染める。
   * 加算はしない。紙に色が乗って、すぐ乾くように。
   */
  drawScreenFlash(run) {
    const f = run.screenFlash;
    if (!f || f.life <= 0) return;
    const t = Math.max(0, f.life / (f.maxLife || 1));
    // 光過敏配慮: 点滅抑制時は全体の色被りをさらに薄く。
    const k = run.reduceFlash ? 0.45 : 1;
    const g = this.ctx;
    g.save();
    g.globalAlpha = 0.16 * t * k;
    g.fillStyle = f.color;
    g.fillRect(0, 0, this.w, this.h);
    g.globalAlpha = 0.22 * t * k;
    g.fillStyle = this.flashGradient();
    g.fillRect(0, 0, this.w, this.h);
    g.restore();
  }

  /**
   * ボス / 中ボスが画面外にいるとき、居場所の方向を画面端に示す。
   * HPバーだけ出ていて本体が見えないと、どこへ行けばいいか分からない。
   * 自機からボスへの向きの矢印と「ボス」札を、画面端に寄せて出す。
   * 本体が少しでも見えている間は出さない。
   */
  drawBossDirection(run) {
    const b = run.boss || run.midBoss;
    if (!b || b.dead) return;
    const z = this.zoom || 1;
    const bx = (b.x - this.camX) * z;
    const by = (b.y - this.camY) * z;
    const body = Math.max(44, (b.r || 30) * z);
    if (bx > -body && bx < this.w + body && by > -body && by < this.h + body) return;
    const p = run.player;
    const px = (p.x - this.camX) * z;
    const py = (p.y - this.camY) * z;
    const ang = Math.atan2(by - py, bx - px);
    // 上端はHUD・武器カード・ボスHPバーに隠れるので、その下に寄せる。
    const top = Math.min(175, this.h * 0.2) + 40;
    // 矢印の先 (札から52px) まで画面内に収まる余白を取る。
    const x = Math.max(76, Math.min(this.w - 76, bx));
    const y = Math.max(top, Math.min(this.h - 68, by));
    const g = this.ctx;
    const pulse = run.reducedMotion ? 1 : 0.82 + 0.18 * Math.sin(run.t * 5);
    g.save();
    g.globalAlpha = pulse;
    g.translate(x, y);
    // 札 (墨地に白文字) と、その外側を指す朱の矢印。
    g.fillStyle = '#111';
    g.fillRect(-30, -15, 60, 30);
    g.strokeStyle = '#fff';
    g.lineWidth = 2;
    g.strokeRect(-30, -15, 60, 30);
    g.fillStyle = '#fff';
    g.font = '900 15px sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(run.boss ? 'ボス' : '中ボス', 0, 1);
    g.rotate(ang);
    g.fillStyle = '#b8381f';
    g.strokeStyle = '#fff';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(52, 0);
    g.lineTo(34, -11);
    g.lineTo(34, 11);
    g.closePath();
    g.fill();
    g.stroke();
    g.restore();
  }

  /**
   * 大きな告知の帯。ボス出現は暗い帯のカットインとして画面中央に出す。
   * 点滅抑制・視差低減のときは透明度と表示を穏やかにする。
   */
  drawBanner(run) {
    return;
    const b = run.banner;
    if (!b || b.life <= 0) return;
    const g = this.ctx;
    const t = Math.max(0, b.life / (b.maxLife || 1));
    const aIn = t > 0.85 ? (1 - t) / 0.15 : 1;
    const aOut = t < 0.3 ? t / 0.3 : 1;
    const a = Math.min(aIn, aOut) * (run.reduceFlash ? 0.88 : 1);
    if (a <= 0.01) return;
    const boss = b.kind === 'boss';
    const hgt = boss ? 96 : 74;
    const y = this.h * (boss ? 0.34 : 0.28);
    g.save();
    g.globalAlpha = 0.88 * a;
    g.fillStyle = boss ? '#2a1210' : '#1c2331';
    g.fillRect(0, y - hgt / 2, this.w, hgt);
    g.globalAlpha = a;
    g.fillStyle = boss ? '#e0482d' : '#c9971f';
    g.fillRect(0, y - hgt / 2, this.w, 3);
    g.fillRect(0, y + hgt / 2 - 3, this.w, 3);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = '#fffdf7';
    g.font = `900 ${boss ? 36 : 28}px sans-serif`;
    g.fillText(b.text || '', this.w / 2, b.sub ? y - 13 : y);
    if (b.sub) {
      g.font = '700 16px sans-serif';
      g.fillStyle = boss ? '#f3c1b6' : '#f6d878';
      g.fillText(b.sub, this.w / 2, y + 20);
    }
    g.restore();
  }

  /**
   * 描画を 1 段進める。例外は記録するだけで致命的にしない。
   * ここで握り潰さないと、1 つのエフェクトの記述ミスで
   * 後ろの drawPlayer まで実行されずプレイヤーが消える。
   */
  step(name, fn) {
    try {
      fn();
    } catch (err) {
      if (!this._drawErrors) this._drawErrors = new Map();
      const n = (this._drawErrors.get(name) || 0) + 1;
      this._drawErrors.set(name, n);
      if (n === 1 && typeof console !== 'undefined') {
        console.error('[render] ' + name + ' の描画に失敗:', err);
      }
      // 状態を戻しておかないと以降の描画が全部濁る。
      this.ctx.globalAlpha = 1;
      this.ctx.globalCompositeOperation = 'source-over';
    }
  }

  /** 描画に失敗した回数。テストから監視する。 */
  get drawErrorCount() {
    let n = 0;
    if (this._drawErrors) for (const v of this._drawErrors.values()) n += v;
    return n;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 背景
  // ───────────────────────────────────────────────────────────────────────────
  /**
   * 静的レイヤー (地面+庭+壁) をステージ開始時に 1 度だけオフスクリーンへ焼き、
   * 毎フレームは drawImage で転送する。ステージ/品質が変わったら作り直す。
   * オフスクリーンを作れない環境では従来どおり毎フレーム描く。
   */
  drawStaticGround(run) {
    const g = this.ctx;
    const a = stageArena(run);
    const key = `${run.stage.id}:${groundMaterialFor(run.stage)}:${a.w}x${a.h}:${this.dpr}:q${this.qualityLevel}`;
    if (!this._static || this._static.key !== key) {
      this._static = this._buildStatic(run, a, key) || { key, canvas: null };
    }
    const s = this._static;
    if (!s.canvas) { this.drawGround(run); return; }
    g.drawImage(s.canvas, s.x, s.y, s.w, s.h);
  }

  _buildStatic(run, a, key) {
    const pad = WALL + 16;
    const w = a.w + pad * 2, h = a.h + pad * 2;
    // 焼き込み解像度は実効 DPR に合わせるが、巨大ステージでも上限を付ける。
    const scale = Math.min(this.dpr, 1.5);
    const cv = this._makeCanvas(Math.round(w * scale), Math.round(h * scale));
    if (!cv) return null;
    const sg = cv.getContext('2d');
    if (!sg) return null;
    const saved = {
      ctx: this.ctx, camX: this.camX, camY: this.camY, w: this.w, h: this.h,
      camBX: this._camBX, camBY: this._camBY, garden: this._garden,
    };
    try {
      this.ctx = sg;
      sg.setTransform(scale, 0, 0, scale, -(-a.w / 2 - pad) * scale, -(-a.h / 2 - pad) * scale);
      // drawGround はカメラ視界ぶんを描くので、視界を庭全体に広げて焼く。
      this.camX = -a.w / 2 - pad;
      this.camY = -a.h / 2 - pad;
      this.w = w;
      this.h = h;
      this._camBX = this.camX;
      this._camBY = this.camY;
      this.drawGround(run);
    } catch {
      return null;
    } finally {
      this.ctx = saved.ctx; this.camX = saved.camX; this.camY = saved.camY;
      this.w = saved.w; this.h = saved.h;
      this._camBX = saved.camBX; this._camBY = saved.camBY;
      this._garden = saved.garden;
    }
    return { key, canvas: cv, x: -a.w / 2 - pad, y: -a.h / 2 - pad, w, h };
  }

  drawGround(run) {
    const g = this.ctx;
    const st = run.stage;
    const a = stageArena(run);
    const x0 = -a.w / 2, y0 = -a.h / 2, x1 = a.w / 2, y1 = a.h / 2;

    // 庭の外は闇。箱庭が「囲われている」ことをまず見せる。
    g.fillStyle = mixHex(st.accent || '#3f6b3a', '#0f0c09', 0.74);
    g.fillRect(this.camX, this.camY, this.w, this.h);

    g.save();
    g.beginPath();
    g.rect(x0, y0, a.w, a.h);
    g.clip();

    g.fillStyle = mixHex(st.ground, '#ffffff', 0.64);
    g.fillRect(x0, y0, a.w, a.h);

    // 地面マテリアル (1.80)。ステージの素材 (土・石畳・木床・苔・砂・紙)
    // ごとの手続きテクスチャをタイル状に敷く。地色込みで生成してあるので
    // 不透明に敷いてよい。パターンはワールド座標に固定され、素材の構造
    // (石の目地・板目・耙目) が継ぎ目なく続く。静的レイヤーに焼かれる。
    const mat = this.groundTexture(run);
    if (mat) {
      const pat = g.createPattern(mat, 'repeat');
      if (pat) {
        g.save();
        g.fillStyle = pat;
        g.fillRect(this.camX, this.camY, this.w, this.h);
        g.restore();
      }
    }

    // グリッド。庭の座標に固定して引くので、壁までずっと続いている。
    const size = 96;
    g.strokeStyle = 'rgba(70, 55, 30, .055)';
    g.lineWidth = 1;
    g.beginPath();
    for (let x = Math.ceil(x0 / size) * size; x < x1; x += size) { g.moveTo(x, y0); g.lineTo(x, y1); }
    for (let y = Math.ceil(y0 / size) * size; y < y1; y += size) { g.moveTo(x0, y); g.lineTo(x1, y); }
    g.stroke();


    // 和紙の染み。視点に合わせたタイルから選ぶので、スクロールしても
    // 同じ場所に留まる。地面の色を少しだけ濁らせる。
    const tile = 620;
    const tx0 = Math.floor(this.camX / tile) * tile;
    const ty0 = Math.floor(this.camY / tile) * tile;
    const nx = Math.ceil(this.w / tile) + 1;
    const ny = Math.ceil(this.h / tile) + 1;
    for (let ix = 0; ix <= nx; ix++) {
      for (let iy = 0; iy <= ny; iy++) {
        const cellX = tx0 / tile + ix;
        const cellY = ty0 / tile + iy;
        const seed = st.id * 19.7 + cellX * 7.13 + cellY * 3.71;
        for (let k = 0; k < 2; k++) {
          const pick = hash01(seed + k * 5.3);
          if (pick > 0.7) continue;
          const x = tx0 + ix * tile + hash01(seed + k * 9.1) * tile;
          const y = ty0 + iy * tile + hash01(seed + k * 13.7) * tile;
          const r = 24 + hash01(seed + k * 17.3) * 58;
          g.save();
          g.translate(x, y);
          g.rotate(hash01(seed + k * 23.9) * TAU);
          g.globalAlpha = 0.03 + hash01(seed + k * 29.1) * 0.045;
          g.fillStyle = st.accent || '#3f6b3a';
          g.beginPath();
          g.ellipse(0, 0, r, r * (0.4 + hash01(seed + k * 31.7) * 0.32), 0, 0, TAU);
          g.fill();
          // 跳ねた墨の粒をひとつ。染みの縁を不揃いにする。
          g.beginPath();
          g.arc(r * (0.62 + pick * 0.5), -r * 0.24, Math.max(1, r * 0.09), 0, TAU);
          g.fill();
          g.restore();
        }
      }
    }

    // 大きな色ムラはマテリアル側のモトルと上の染みが担う (1.80)。
    // ここでは素材の上に乗る庭の意匠へ進む。

    // 庭の意匠。畝・花・木・池・石・垣・砂・灯籠・骨・石畳を床に描く。
    // 当たり判定は持たない景色 (壁だけが当たり判定を持つ)。
    this.drawGarden(run, a);

    // 画面全体で統一した光の向き (1.79)。光は左上から差すことにする。
    // 左上は薄く明るく、右下は薄く落とす。個体の影・照りも同じ向きに
    // そろえてある (影は右下へずらす)。静的レイヤーに焼くので費用は一度きり。
    {
      const lg = g.createLinearGradient(x0, y0, x1, y1);
      lg.addColorStop(0, 'rgba(255, 248, 224, 0.13)');
      lg.addColorStop(0.45, 'rgba(255, 248, 224, 0)');
      lg.addColorStop(1, 'rgba(26, 19, 10, 0.14)');
      g.fillStyle = lg;
      g.fillRect(x0, y0, a.w, a.h);
    }

    // 壁の内側に落ちる影。床が壁に埋まっているように見せる。
    const shadeW = 74;
    const gTop = g.createLinearGradient(0, y0, 0, y0 + shadeW);
    gTop.addColorStop(0, 'rgba(24, 18, 12, .34)');
    gTop.addColorStop(1, 'rgba(24, 18, 12, 0)');
    g.fillStyle = gTop; g.fillRect(x0, y0, a.w, shadeW);
    const gBot = g.createLinearGradient(0, y1, 0, y1 - shadeW);
    gBot.addColorStop(0, 'rgba(24, 18, 12, .34)');
    gBot.addColorStop(1, 'rgba(24, 18, 12, 0)');
    g.fillStyle = gBot; g.fillRect(x0, y1 - shadeW, a.w, shadeW);
    const gL = g.createLinearGradient(x0, 0, x0 + shadeW, 0);
    gL.addColorStop(0, 'rgba(24, 18, 12, .34)');
    gL.addColorStop(1, 'rgba(24, 18, 12, 0)');
    g.fillStyle = gL; g.fillRect(x0, y0, shadeW, a.h);
    const gR = g.createLinearGradient(x1, 0, x1 - shadeW, 0);
    gR.addColorStop(0, 'rgba(24, 18, 12, .34)');
    gR.addColorStop(1, 'rgba(24, 18, 12, 0)');
    g.fillStyle = gR; g.fillRect(x1 - shadeW, y0, shadeW, a.h);

    // 紙の端がわずかに焼ける。暗闇ではなく「遠くが少し沈む」程度に。
    const rg = g.createRadialGradient(
      this.camX + this.w / 2, this.camY + this.h / 2, 0,
      this.camX + this.w / 2, this.camY + this.h / 2, this.viewR,
    );
    rg.addColorStop(0, 'rgba(255, 253, 246, .34)');
    rg.addColorStop(0.55, 'rgba(255, 253, 246, 0)');
    rg.addColorStop(1, 'rgba(88, 68, 38, .16)');
    g.fillStyle = rg;
    g.fillRect(x0, y0, a.w, a.h);

    g.restore();

    this.drawWall(run, a);
  }

  /**
   * 箱庭の壁。床の外側半分と内側半分にまたがる帯を描く。
   * 四隅には柱。壁の内側は床の影で沈んでいる (drawGround)。
   */
  drawWall(run, a) {
    const g = this.ctx;
    const st = run.stage;
    const x0 = -a.w / 2, y0 = -a.h / 2;
    const dark = mixHex(st.accent || '#3f6b3a', '#0d0a07', 0.5);
    const body = mixHex(st.accent || '#3f6b3a', '#231c13', 0.28);
    const cap = mixHex(st.accent || '#3f6b3a', '#fff4e2', 0.42);

    // 外側へ落ちる影。
    g.save();
    g.globalAlpha = 0.5;
    g.strokeStyle = 'rgba(0, 0, 0, .55)';
    g.lineWidth = WALL * 2 + 14;
    g.strokeRect(x0, y0, a.w, a.h);
    g.restore();

    // 帯 (壁そのもの)。
    g.strokeStyle = dark;
    g.lineWidth = WALL * 2;
    g.strokeRect(x0, y0, a.w, a.h);
    g.strokeStyle = body;
    g.lineWidth = WALL * 1.2;
    g.strokeRect(x0, y0, a.w, a.h);

    // 内側と外側の縁を明るく走らせる。帯に厚みが出る。
    g.strokeStyle = cap;
    g.globalAlpha = 0.5;
    g.lineWidth = 2;
    g.strokeRect(x0 + WALL / 2, y0 + WALL / 2, a.w - WALL, a.h - WALL);
    g.globalAlpha = 1;
    g.strokeStyle = 'rgba(0, 0, 0, .45)';
    g.lineWidth = 2;
    g.strokeRect(x0 - WALL / 2, y0 - WALL / 2, a.w + WALL, a.h + WALL);

    // 四隅の柱。
    const r = WALL * 1.15;
    for (const [cx, cy] of [[x0, y0], [x0 + a.w, y0], [x0, y0 + a.h], [x0 + a.w, y0 + a.h]]) {
      g.beginPath();
      g.arc(cx, cy, r, 0, TAU);
      g.fillStyle = dark;
      g.fill();
      g.beginPath();
      g.arc(cx - r * 0.2, cy - r * 0.2, r * 0.58, 0, TAU);
      g.fillStyle = cap;
      g.globalAlpha = 0.55;
      g.fill();
      g.globalAlpha = 1;
    }

    // 壁の継ぎ目。一定間隔の縦の刻みで、帯に素材感と尺度感を出す。
    g.save();
    g.globalAlpha = 0.20;
    g.strokeStyle = 'rgba(10, 8, 5, .8)';
    g.lineWidth = 1.4;
    g.beginPath();
    for (let x = x0 + 128; x < x0 + a.w - 8; x += 128) {
      g.moveTo(x, y0 - WALL * 0.7); g.lineTo(x, y0 + WALL * 0.7);
      g.moveTo(x, y0 + a.h - WALL * 0.7); g.lineTo(x, y0 + a.h + WALL * 0.7);
    }
    for (let y = y0 + 128; y < y0 + a.h - 8; y += 128) {
      g.moveTo(x0 - WALL * 0.7, y); g.lineTo(x0 + WALL * 0.7, y);
      g.moveTo(x0 + a.w - WALL * 0.7, y); g.lineTo(x0 + a.w + WALL * 0.7, y);
    }
    g.stroke();
    g.restore();

    // 壁の内側に沿って一本、明るい縁。床と壁の境をはっきりさせる。
    g.strokeStyle = 'rgba(255, 250, 236, .3)';
    g.lineWidth = 2;
    g.strokeRect(x0 + WALL + 1, y0 + WALL + 1, a.w - (WALL + 1) * 2, a.h - (WALL + 1) * 2);
  }

  /**
   * 庭の意匠。ステージごとに 1 度だけ配置を決め、以後は同じ庭を描く。
   * 乱数はステージ ID から引くので、起動するたびに庭が変わりません。
   */
  gardenItems(run) {
    const st = run.stage;
    if (this._garden && this._garden.id === st.id) return this._garden.items;
    const a = stageArena(run);
    const items = [];
    const area = (a.w * a.h) / (1600 * 1100);
    let k = 0;
    for (const kind of st.garden || []) {
      const n = Math.max(4, Math.round((GARDEN_COUNT[kind] || 14) * area));
      for (let i = 0; i < n; i++) {
        const s = st.id * 13.7 + k * 91.3 + i * 7.77 + 3.1;
        const pad = 90;
        const x = (hash01(s + 1.1) - 0.5) * (a.w - pad * 2);
        const y = (hash01(s + 2.3) - 0.5) * (a.h - pad * 2);
        items.push({ kind, x, y, s });
      }
      k++;
    }
    this._garden = { id: st.id, items };
    return items;
  }

  /** 床に描く景色。どれも足場ではなく、床の模様として置く。 */
  drawGarden(run, a) {
    const g = this.ctx;
    const st = run.stage;
    const accent = st.accent || '#3f6b3a';
    const deep = mixHex(accent, '#14110c', 0.4);
    const pale = mixHex(st.ground || '#e8e2d2', '#ffffff', 0.55);
    for (const it of this.gardenItems(run)) {
      const r0 = hash01(it.s + 4.7);
      const r1 = hash01(it.s + 8.9);
      const r2 = hash01(it.s + 12.3);
      g.save();
      g.translate(it.x, it.y);
      g.rotate(r0 * TAU);
      switch (it.kind) {
        case 'rows': { // 畝。短い線を並べる。
          g.strokeStyle = deep; g.globalAlpha = 0.07; g.lineWidth = 3;
          g.beginPath();
          for (let i = -2; i <= 2; i++) { g.moveTo(-46, i * 15); g.lineTo(46, i * 15); }
          g.stroke();
          // 畝の肩の照り。溝と畝の立体感を出す。
          g.strokeStyle = pale; g.globalAlpha = 0.1; g.lineWidth = 1.2;
          g.beginPath();
          for (let i = -2; i <= 2; i++) { g.moveTo(-46, i * 15 - 3); g.lineTo(46, i * 15 - 3); }
          g.stroke();
          break;
        }
        case 'flower': { // 花。小さな点の群れ。
          const col = mixHex(st.color || '#c9971f', '#fff3f6', 0.35);
          g.fillStyle = col; g.globalAlpha = 0.55;
          for (let i = 0; i < 9; i++) {
            const a1 = hash01(it.s + i * 3.7) * TAU;
            const d = 8 + hash01(it.s + i * 5.1) * 52;
            g.beginPath();
            g.arc(Math.cos(a1) * d, Math.sin(a1) * d, 2.6 + hash01(it.s + i) * 2.4, 0, TAU);
            g.fill();
          }
          break;
        }
        case 'grove': { // 木。濃い円と、その下に出る影。
          g.globalAlpha = 0.26;
          g.fillStyle = '#1e2a18';
          g.beginPath(); g.ellipse(14, 16, 44, 30, 0, 0, TAU); g.fill();
          g.globalAlpha = 0.5;
          g.fillStyle = deep;
          g.beginPath(); g.arc(0, 0, 34 + r1 * 14, 0, TAU); g.fill();
          g.globalAlpha = 0.3;
          g.fillStyle = pale;
          g.beginPath(); g.arc(-9, -9, 14, 0, TAU); g.fill();
          // 樹冠の重なり。もう一枚、小さく濃い葉群をずらして乗せる。
          g.globalAlpha = 0.34;
          g.fillStyle = deep;
          g.beginPath(); g.arc(13, 7, 17 + r2 * 6, 0, TAU); g.fill();
          g.globalAlpha = 0.22;
          g.fillStyle = pale;
          g.beginPath(); g.arc(9, 2, 7, 0, TAU); g.fill();
          break;
        }
        case 'bamboo': { // 竹林。太さと傾きの違う稈を束ね、節と葉を付ける。等間隔の平行線は梯子に見えるので使わない。
          g.rotate(-r0 * TAU + (r1 - 0.5) * 0.35); // 稈は上向きに立てる (庭全体の回転を打ち消す)
          g.globalAlpha = 0.2; g.fillStyle = '#1e2a18';
          g.beginPath(); g.ellipse(14, 30, 54, 30, 0, 0, TAU); g.fill();
          for (let i = 0; i < 6; i++) {
            const cx = -38 + i * 15 + (hash01(it.s + i * 3.1) - 0.5) * 10;
            const len = 74 + hash01(it.s + i * 5.7) * 44;
            const tilt = (hash01(it.s + i * 7.3) - 0.5) * 22;
            const w = 9 + hash01(it.s + i * 9.9) * 5;
            const x0 = cx, y0 = 34, x1 = cx + tilt, y1 = 34 - len;
            // 稈。丸い端の太線で描き、左に照りを入れる。
            g.globalAlpha = 0.58; g.strokeStyle = deep; g.lineCap = 'round';
            g.lineWidth = w;
            g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
            g.globalAlpha = 0.45; g.strokeStyle = pale; g.lineWidth = Math.max(2, w * 0.32);
            g.beginPath(); g.moveTo(x0 - w * 0.22, y0 - 4); g.lineTo(x1 - w * 0.22, y1 + 6); g.stroke();
            // 節。稈を横切る短い線を不規則な間隔で。
            g.globalAlpha = 0.65; g.strokeStyle = deep; g.lineWidth = 2;
            for (let j = 1; j <= 3; j++) {
              const t = j / 4 + (hash01(it.s + i * 13.7 + j) - 0.5) * 0.08;
              const jx = x0 + (x1 - x0) * t, jy = y0 + (y1 - y0) * t;
              g.beginPath(); g.moveTo(jx - w * 0.55, jy); g.lineTo(jx + w * 0.55, jy); g.stroke();
            }
            // 葉。稈の先から細長く垂らす。
            g.globalAlpha = 0.42; g.fillStyle = deep;
            for (let j = 0; j < 2; j++) {
              const la = -0.9 + j * 1.1 + (hash01(it.s + i * 17.3 + j) - 0.5) * 0.5;
              g.save(); g.translate(x1, y1 + 4); g.rotate(la);
              g.beginPath(); g.ellipse(15, 0, 16, 3.4, 0, 0, TAU); g.fill();
              g.restore();
            }
            g.lineCap = 'butt';
          }
          break;
        }
        case 'rock': { // 石。角のある塊と影。
          g.globalAlpha = 0.24; g.fillStyle = '#241d15';
          g.beginPath(); g.ellipse(8, 9, 30, 21, 0, 0, TAU); g.fill();
          g.globalAlpha = 0.62; g.fillStyle = mixHex(accent, '#8d8577', 0.55);
          g.beginPath();
          const rr = 22 + r2 * 14;
          polyPath(g, 5 + Math.floor(r1 * 3), rr, rr * 0.78);
          g.fill();
          g.globalAlpha = 0.3; g.fillStyle = pale;
          g.beginPath(); g.ellipse(-6, -7, 9, 6, 0, 0, TAU); g.fill();
          break;
        }
        case 'hedge': { // 生け垣。半透明の円の列だと毒の跡や芋虫に見えるので、実体のある一つの塊として描く。
          const hedgeDeep = '#2f4a2a';
          const hedgeMid = '#47663c';
          const hedgePale = '#7fa36b';
          const hw = 78, hh = 27;
          // 輪郭。上下に不規則なうねりを持たせ、端は丸く閉じる。
          const edge = (sign) => {
            const pts = [];
            for (let i = 0; i <= 10; i++) {
              const x = -hw + (2 * hw * i) / 10;
              const taper = Math.sin((i / 10) * Math.PI);
              const y = sign * hh * (0.45 + 0.55 * taper)
                + (hash01(it.s + i * 3.3 + sign * 7) - 0.5) * 7 * taper;
              pts.push([x, y]);
            }
            return pts;
          };
          const top = edge(-1), bot = edge(1).reverse();
          const silhouette = () => {
            g.beginPath();
            g.moveTo(top[0][0], top[0][1]);
            for (let i = 1; i < top.length; i++) {
              const [x, y] = top[i], [px, py] = top[i - 1];
              g.quadraticCurveTo(px, py, (px + x) / 2, (py + y) / 2);
            }
            for (let i = 0; i < bot.length; i++) {
              const [x, y] = bot[i];
              const [px, py] = i === 0 ? top[top.length - 1] : bot[i - 1];
              g.quadraticCurveTo(px, py, (px + x) / 2, (py + y) / 2);
            }
            g.closePath();
          };
          // 影。
          g.globalAlpha = 0.2; g.fillStyle = '#1e2a18';
          g.beginPath(); g.ellipse(5, hh + 6, hw * 0.95, 12, 0, 0, TAU); g.fill();
          // 本体。上は明るく下は深い縦グラデーションで厚みを出す。
          const grad = g.createLinearGradient(0, -hh, 0, hh);
          grad.addColorStop(0, hedgeMid);
          grad.addColorStop(0.55, hedgeDeep);
          grad.addColorStop(1, '#22371e');
          g.globalAlpha = 0.96; g.fillStyle = grad;
          silhouette(); g.fill();
          g.globalAlpha = 0.55; g.strokeStyle = '#1e2a18'; g.lineWidth = 2;
          silhouette(); g.stroke();
          // 葉の斑。輪郭の中だけに小さな葉形を散らす。
          g.save(); silhouette(); g.clip();
          for (let i = 0; i < 46; i++) {
            const cx = -hw + hash01(it.s + i * 11.7) * 2 * hw;
            const cy = -hh + hash01(it.s + i * 13.9) * 2 * hh;
            const lr = 2.4 + hash01(it.s + i * 17.3) * 2.6;
            g.globalAlpha = 0.5;
            g.fillStyle = i % 3 === 0 ? hedgePale : '#243d20';
            g.beginPath();
            g.ellipse(cx, cy, lr, lr * 0.45, hash01(it.s + i * 19.1) * TAU, 0, TAU);
            g.fill();
          }
          // 上面の照り。刈り込んだ面らしく細く入れる。
          g.globalAlpha = 0.35; g.fillStyle = hedgePale;
          g.beginPath(); g.ellipse(-hw * 0.2, -hh * 0.62, hw * 0.55, 5, -0.04, 0, TAU); g.fill();
          g.restore();
          break;
        }
        case 'gravel': { // 砂。白い面に耙の跡。耙線は砂の面の中だけに収める。
          const grx = 62 + r1 * 14, gry = 44 + r2 * 10;
          g.globalAlpha = 0.42; g.fillStyle = pale;
          g.beginPath(); g.ellipse(0, 0, grx, gry, 0, 0, TAU); g.fill();
          g.save();
          g.beginPath(); g.ellipse(0, 0, grx - 3, gry - 3, 0, 0, TAU); g.clip();
          g.globalAlpha = 0.2; g.strokeStyle = deep; g.lineWidth = 1.6;
          for (let i = -4; i <= 4; i++) {
            g.beginPath();
            g.moveTo(-grx, i * 11);
            g.quadraticCurveTo(0, i * 11 + (r0 - 0.5) * 7, grx, i * 11);
            g.stroke();
          }
          g.restore();
          g.globalAlpha = 0.28; g.strokeStyle = deep; g.lineWidth = 2;
          g.beginPath(); g.ellipse(0, 0, grx, gry, 0, 0, TAU); g.stroke();
          break;
        }
        case 'pond': { // 池。水の色はステージ色に寄せず青に固定し、岸は不規則にうねらせる。
          const prx = 66 + r1 * 24, pry = 45 + r2 * 16;
          const ph1 = r0 * TAU, ph2 = r1 * TAU;
          const shore = (scale) => {
            g.beginPath();
            const pts = [];
            for (let i = 0; i < 16; i++) {
              const t = (i / 16) * TAU;
              const f = (1 + 0.15 * Math.sin(3 * t + ph1) + 0.09 * Math.sin(5 * t + ph2)) * scale;
              pts.push([Math.cos(t) * prx * f, Math.sin(t) * pry * f]);
            }
            g.moveTo((pts[15][0] + pts[0][0]) / 2, (pts[15][1] + pts[0][1]) / 2);
            for (let i = 0; i < 16; i++) {
              const p = pts[i], q = pts[(i + 1) % 16];
              g.quadraticCurveTo(p[0], p[1], (p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
            }
            g.closePath();
          };
          // 岸の砂。池より一回り大きく薄く敷く。
          g.globalAlpha = 0.45; g.fillStyle = pale;
          shore(1.09); g.fill();
          // 水面。中心が明るく岸が深い。
          const grad = g.createRadialGradient(-prx * 0.25, -pry * 0.3, 6, 0, 0, prx);
          grad.addColorStop(0, '#8fc3d4');
          grad.addColorStop(0.65, '#4d8aa5');
          grad.addColorStop(1, '#2c647f');
          g.globalAlpha = 0.82; g.fillStyle = grad;
          shore(1); g.fill();
          g.globalAlpha = 0.35; g.strokeStyle = '#1d4557'; g.lineWidth = 2.5;
          shore(1); g.stroke();
          // 波紋。中心に同心円を置かず、ずらした弧だけ描く。
          g.strokeStyle = '#eaf6ff'; g.lineWidth = 1.8;
          for (let i = 0; i < 3; i++) {
            const cx = (hash01(it.s + i * 6.3) - 0.5) * prx * 1.1;
            const cy = (hash01(it.s + i * 8.1) - 0.5) * pry * 1.1;
            const rr = 9 + hash01(it.s + i * 4.9) * 13;
            const a0 = hash01(it.s + i * 2.7) * TAU;
            g.globalAlpha = 0.4;
            g.beginPath(); g.ellipse(cx, cy, rr, rr * 0.62, 0, a0, a0 + 2.4); g.stroke();
            g.globalAlpha = 0.22;
            g.beginPath(); g.ellipse(cx, cy, rr * 1.7, rr * 1.05, 0, a0 + 0.5, a0 + 2.2); g.stroke();
          }
          // 蓮の葉。切り欠きのある円を数枚。
          g.fillStyle = '#4a7d4f';
          for (let i = 0; i < 3; i++) {
            const cx = (hash01(it.s + 21 + i * 5.3) - 0.5) * prx * 1.25;
            const cy = (hash01(it.s + 27 + i * 7.9) - 0.5) * pry * 1.25;
            const rr = 7 + hash01(it.s + 33 + i * 3.3) * 6;
            const a0 = hash01(it.s + 39 + i * 4.1) * TAU;
            g.globalAlpha = 0.75;
            g.beginPath();
            g.moveTo(cx, cy);
            g.arc(cx, cy, rr, a0 + 0.35, a0 + TAU - 0.35);
            g.closePath(); g.fill();
          }
          break;
        }
        case 'tiles': { // 石畳。四角い石を敷く。
          g.globalAlpha = 0.4; g.fillStyle = deep;
          for (let i = -1; i <= 1; i++) {
            for (let j = -1; j <= 1; j++) {
              g.fillRect(i * 40 - 17, j * 40 - 17, 34, 34);
            }
          }
          g.globalAlpha = 0.2; g.fillStyle = pale;
          g.fillRect(-17 - 40, -17, 34, 34); g.fillRect(-17 + 40, -17, 34, 34);
          break;
        }
        case 'bones': { // 骨。白い棒と小さな環。
          g.globalAlpha = 0.5; g.strokeStyle = '#efe7d6'; g.lineWidth = 5; g.lineCap = 'round';
          g.beginPath();
          g.moveTo(-30, -8); g.lineTo(26, 10);
          g.moveTo(-18, 16); g.lineTo(14, -18);
          g.stroke();
          g.beginPath(); g.arc(30, 14, 9, 0, TAU); g.lineWidth = 3; g.stroke();
          g.lineCap = 'butt';
          break;
        }
        case 'lantern': { // 灯籠。円の基壇と、灯の点。
          g.globalAlpha = 0.24; g.fillStyle = '#241d15';
          g.beginPath(); g.ellipse(6, 8, 26, 18, 0, 0, TAU); g.fill();
          g.globalAlpha = 0.7; g.fillStyle = mixHex(accent, '#cfc6b4', 0.6);
          g.beginPath(); g.arc(0, 0, 20, 0, TAU); g.fill();
          g.globalAlpha = 0.8; g.fillStyle = '#3a3128';
          g.beginPath(); g.arc(0, 0, 11, 0, TAU); g.fill();
          g.globalAlpha = 0.9; g.fillStyle = '#f4c04f';
          g.beginPath(); g.arc(0, 0, 5, 0, TAU); g.fill();
          break;
        }
        default: break;
      }
      g.restore();
    }
  }

  // 画面手前を漂う魔力の粒子。固定シードで配置し、時間だけで動かすため
  // フレームごとの乱数ちらつきや追加のゲーム状態を発生させない。
  drawMotes(run) {
    const g = this.ctx;
    const count = Math.min(34, Math.floor((this.w * this.h) / 38000));
    for (let i = 0; i < count; i++) {
      const seed = i * 127.1 + 41.7;
      const x0 = ((Math.sin(seed) * 43758.5) % 1 + 1) % 1;
      const y0 = ((Math.sin(seed * 2.3) * 17631.2) % 1 + 1) % 1;
      const phase = seed % TAU;
      const x = (x0 * this.w + Math.sin(run.t * 0.42 + phase) * 18 + this.w) % this.w;
      const y = (y0 * this.h - run.t * (8 + i % 7) + this.h * 4) % this.h;
      const pulse = 0.3 + (Math.sin(run.t * 2.1 + phase) + 1) * 0.28;
      const r = 1 + (i % 3) * 0.55;
      const col = run.boss ? '#f0a34b' : '#d4a94e';
      const spr = this.glowSprite(col);
      g.save();
      if (spr) {
        g.globalAlpha = pulse * 0.8;
        const gr = r * 5;
        g.drawImage(spr, x - gr, y - gr, gr * 2, gr * 2);
      }
      g.globalAlpha = pulse;
      g.fillStyle = col;
      g.beginPath();
      g.arc(x, y, r, 0, TAU);
      g.fill();
      g.restore();
    }
    // 手前をよぎる大きな粒 (1.79)。カメラのすぐ近くを漂うので速く流れ、
    // ぼんやり大きい。奥の粒との速度差と大きさ差が奥行きを作る。
    // reducedMotion では動かさず、薄く静止させる。
    {
      const rm = run.reducedMotion;
      const near = 7;
      for (let i = 0; i < near; i++) {
        const seed = i * 311.7 + 97.3;
        const fx0 = hash01(seed);
        const fy0 = hash01(seed * 1.7);
        const drift = rm ? 0 : run.t * (26 + (i % 3) * 9);
        const x = ((fx0 * this.w - drift) % this.w + this.w) % this.w;
        const y = ((fy0 * this.h + (rm ? 0 : Math.sin(run.t * 0.5 + seed) * 10) + this.h) % this.h);
        const r = 15 + (i % 3) * 9;
        const spr = this.glowSprite('#e8dcc0');
        if (!spr) continue;
        g.save();
        g.globalAlpha = 0.05 + 0.02 * Math.sin(run.t * 0.9 + seed);
        g.drawImage(spr, x - r, y - r, r * 2, r * 2);
        g.restore();
      }
    }
  }

  drawVignette(run) {
    const g = this.ctx;
    // 一枚絵感を出す中立ビネット。グラデーションは再利用する。
    g.save();
    g.fillStyle = this.vignetteGradient();
    g.fillRect(0, 0, this.w, this.h);
    g.restore();
    const p = run.player;
    // 残り時間の少なさで赤く染める。
    const left = run.stage.time - run.time;
    const danger = run.stage.boss ? (run.boss ? 1 : 0) : clamp(1 - left / 20, 0, 1);
    // 体力が減るほど、鼓動のように赤い縁が脈打つ。
    const low = p.maxHp > 0 ? clamp(1 - p.hp / p.maxHp, 0, 1) : 0;
    const beat = 0.55 + 0.45 * Math.sin(run.t * 5.4);
    const lowGlow = low > 0.55 ? (low - 0.55) / 0.45 * (0.5 + beat * 0.5) : 0;
    // 被弾した瞬間は画面全体をうっすら朱に寄せる。
    const hurt = clamp(p.flash || 0, 0, 1);
    const red = Math.max(danger, lowGlow, hurt * 0.85);

    if (red > 0.02) {
      const rg = g.createRadialGradient(
        this.w / 2, this.h / 2, Math.min(this.w, this.h) * 0.28,
        this.w / 2, this.h / 2, this.viewR,
      );
      rg.addColorStop(0, 'rgba(184,51,43,0)');
      rg.addColorStop(0.72, `rgba(184,51,43,${0.05 * red})`);
      rg.addColorStop(1, `rgba(184,51,43,${0.34 * red})`);
      g.fillStyle = rg;
      g.fillRect(0, 0, this.w, this.h);
    }
    if (hurt > 0.04) {
      g.fillStyle = `rgba(196,64,45,${0.075 * hurt})`;
      g.fillRect(0, 0, this.w, this.h);
    }

    if (run.boss && run.boss.hp / run.boss.maxHp < 0.999) {
      const hp = run.boss.hp / run.boss.maxHp;
      g.fillStyle = 'rgba(184,51,43,.9)';
      g.fillRect(0, 0, this.w * hp, 4);
      g.fillStyle = 'rgba(74,56,28,.18)';
      g.fillRect(this.w * hp, 0, this.w * (1 - hp), 4);
    }
  }

  /**
   * 画面全体に薄い紙の繊維を乗せる。ワールド座標ではなく画面に固定するので、
   * スクロールしてもチラつかない。乱数は使わず、同じ繊維を毎フレーム描く。
   */
  drawGrain(run) {
    const g = this.ctx;
    const w = this.w, h = this.h;
    if (!(w > 0 && h > 0)) return;
    g.save();
    g.globalAlpha = 0.032;
    g.strokeStyle = '#4a3b22';
    g.lineWidth = 1;
    const n = Math.min(150, Math.floor((w * h) / 9000));
    for (let i = 0; i < n; i++) {
      const x = hash01(i * 1.37 + 0.3) * w;
      const y = hash01(i * 2.72 + 1.7) * h;
      const len = 4 + hash01(i * 3.20 + 0.9) * 15;
      const a = hash01(i * 4.7 + 2.1) * TAU;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
      g.stroke();
    }
    g.globalAlpha = 0.045;
    g.fillStyle = '#7a5c2e';
    for (let i = 0; i < 36; i++) {
      const x = hash01(i * 5.13 + 4.1) * w;
      const y = hash01(i * 6.31 + 0.7) * h;
      const r = 0.4 + hash01(i * 7.19) * 0.9;
      g.beginPath();
      g.arc(x, y, r, 0, TAU);
      g.fill();
    }
    g.restore();
    void run;
  }


  // ───────────────────────────────────────────────────────────────────────────
  // 個体
  // ───────────────────────────────────────────────────────────────────────────
  /**
   * 地面に残る戦闘の痕跡 (1.79 で種類別に拡張)。倒した敵の数だけ戦場に
   * 履歴が残る。種類 (kind) で見た目が変わる:
   *   ink    … 墨の染み (通常の撃破)
   *   scorch … 焦げ跡 (炎で倒した・燃やした・爆発した場所)
   *   frost  … 結晶化した地面 (氷で倒した場所)
   *   poison … 毒の染み (泡の粒が残る)
   *   crack  … ひび割れ (叩き割った場所)
   *   slash  … 斬撃痕 (斬った向きに残る切り傷)
   * 紙の上に吸い込まれるように薄く広がり、時間で消える。透明度は
   * 寿命の後半で落ちる (前半は戦場の履歴として読める濃さを保つ)。
   */
  drawDecals(run) {
    const g = this.ctx;
    for (const d of run.decals || []) {
      if (d.r > 90) d.r = 90;
      const k = Math.max(0, d.life / d.maxLife);
      const born = 1 - k;                        // 0 = 出た瞬間, 1 = 消える
      const spread = 1 + born * 0.3;
      const fade = clamp(k * 2.4, 0, 1);         // 後半だけ薄くなる
      const kind = d.kind || 'ink';
      const baseA = (kind === 'scorch' ? 0.17
        : kind === 'frost' ? 0.30
          : kind === 'crack' || kind === 'slash' ? 0.42
            : 0.22) * (d.boss ? 1.2 : 1);
      const a = baseA * fade;
      if (a <= 0.004) continue;
      const seed = (d.seed || 0) * 37 + d.x * 0.011 + d.y * 0.007;
      g.save();
      // 不揃いな輪郭の染み本体 (crack / slash は線で描くので持たない)。
      if (kind !== 'crack' && kind !== 'slash') {
        g.globalAlpha = a;
        g.fillStyle = kind === 'scorch' ? '#2a1c10' : kind === 'frost' ? '#cfe2ec' : d.color;
        g.beginPath();
        const lumps = 10;
        for (let i = 0; i <= lumps; i++) {
          const ang = (i / lumps) * TAU;
          const rr = d.r * spread * (0.72 + hash01(seed + i * 1.71) * 0.5);
          const x = d.x + Math.cos(ang) * rr;
          const y = d.y + Math.sin(ang) * rr * 0.82;
          if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
        }
        g.closePath();
        g.fill();
        // 縁から飛んだ粒。
        g.globalAlpha = a * 0.75;
        for (let i = 0; i < 4; i++) {
          const ang = hash01(seed + i * 5.3) * TAU;
          const dist = d.r * (1.05 + hash01(seed + i * 9.7) * 0.8) * spread;
          g.beginPath();
          g.arc(d.x + Math.cos(ang) * dist, d.y + Math.sin(ang) * dist * 0.8,
            Math.max(0.8, d.r * (0.06 + hash01(seed + i * 3.1) * 0.08)), 0, TAU);
          g.fill();
        }
      }
      if (kind === 'scorch') {
        // 焦げの芯はさらに暗く、出た直後は縁に残り火の色がにじむ。
        g.globalAlpha = a * 0.8;
        g.fillStyle = '#17100a';
        g.beginPath();
        g.ellipse(d.x, d.y, d.r * 0.52 * spread, d.r * 0.42 * spread, seed, 0, TAU);
        g.fill();
        if (born < 0.45) {
          g.globalAlpha = (0.45 - born) * 0.55;
          g.strokeStyle = d.color;
          g.lineWidth = 1.6;
          g.beginPath();
          g.ellipse(d.x, d.y, d.r * 0.86 * spread, d.r * 0.7 * spread, seed, 0, TAU);
          g.stroke();
        }
      } else if (kind === 'frost') {
        // 結晶の棘。中心から数本の枝が伸び、きらめく点が混ざる。
        g.globalAlpha = a * 1.5;
        g.strokeStyle = 'rgba(238, 248, 252, .9)';
        g.lineWidth = 1.3;
        const spokes = 6;
        for (let i = 0; i < spokes; i++) {
          const ang = (i / spokes) * TAU + seed;
          const len = d.r * (0.55 + hash01(seed + i * 3.3) * 0.5) * spread;
          const ex = d.x + Math.cos(ang) * len;
          const ey = d.y + Math.sin(ang) * len * 0.82;
          g.beginPath();
          g.moveTo(d.x, d.y);
          g.lineTo(ex, ey);
          const mx = d.x + Math.cos(ang) * len * 0.55;
          const my = d.y + Math.sin(ang) * len * 0.45;
          g.moveTo(mx, my);
          g.lineTo(mx + Math.cos(ang + 0.7) * len * 0.3, my + Math.sin(ang + 0.7) * len * 0.24);
          g.moveTo(mx, my);
          g.lineTo(mx + Math.cos(ang - 0.7) * len * 0.3, my + Math.sin(ang - 0.7) * len * 0.24);
          g.stroke();
        }
        g.globalAlpha = a * 1.2;
        g.fillStyle = '#ffffff';
        for (let i = 0; i < 3; i++) {
          const ang = hash01(seed + i * 7.9) * TAU;
          const dist = d.r * (0.3 + hash01(seed + i * 4.7) * 0.55) * spread;
          g.beginPath();
          g.arc(d.x + Math.cos(ang) * dist, d.y + Math.sin(ang) * dist * 0.82, 1.1, 0, TAU);
          g.fill();
        }
      } else if (kind === 'poison') {
        // 染みの上に泡の粒。毒がまだそこに残っていると読める。
        g.globalAlpha = a * 1.1;
        g.strokeStyle = d.color;
        g.lineWidth = 1.1;
        for (let i = 0; i < 5; i++) {
          const ang = hash01(seed + i * 6.1) * TAU;
          const dist = d.r * (0.25 + hash01(seed + i * 8.3) * 0.6) * spread;
          g.beginPath();
          g.arc(d.x + Math.cos(ang) * dist, d.y + Math.sin(ang) * dist * 0.82,
            1.6 + hash01(seed + i * 2.9) * 2.6, 0, TAU);
          g.stroke();
        }
      } else if (kind === 'crack') {
        // 放射状のひび。ギザギザに折れながら伸びる線。
        g.globalAlpha = a;
        g.strokeStyle = 'rgba(32, 24, 14, .85)';
        g.lineWidth = 1.7;
        const rays = 5;
        for (let i = 0; i < rays; i++) {
          const ang = (i / rays) * TAU + seed * 1.7;
          const len = d.r * (0.7 + hash01(seed + i * 4.1) * 0.55) * spread;
          g.beginPath();
          g.moveTo(d.x, d.y);
          const segs = 3;
          for (let sIdx = 1; sIdx <= segs; sIdx++) {
            const tt = sIdx / segs;
            const wob = (hash01(seed + i * 9.3 + sIdx * 3.7) - 0.5) * 0.5;
            g.lineTo(
              d.x + Math.cos(ang + wob * (1 - tt)) * len * tt,
              d.y + Math.sin(ang + wob * (1 - tt)) * len * tt * 0.85,
            );
          }
          g.stroke();
        }
        g.globalAlpha = a * 0.55;
        g.fillStyle = 'rgba(32, 24, 14, .8)';
        g.beginPath();
        g.ellipse(d.x, d.y, d.r * 0.2, d.r * 0.16, 0, 0, TAU);
        g.fill();
      } else if (kind === 'slash') {
        // 斬った向きに残る 2 本の切り傷。少し弧を描く。
        const ang = d.a || 0;
        g.globalAlpha = a;
        g.strokeStyle = 'rgba(30, 23, 13, .8)';
        g.lineCap = 'round';
        for (let i = 0; i < 2; i++) {
          const off = (i - 0.5) * d.r * 0.36;
          const px = Math.cos(ang + Math.PI / 2) * off;
          const py = Math.sin(ang + Math.PI / 2) * off;
          const len = d.r * (1.5 - i * 0.35) * spread;
          g.lineWidth = 2.1 - i * 0.7;
          g.beginPath();
          g.moveTo(d.x + px - Math.cos(ang) * len / 2, d.y + py - Math.sin(ang) * len / 2);
          g.quadraticCurveTo(
            d.x + px + Math.cos(ang + Math.PI / 2) * d.r * 0.12,
            d.y + py + Math.sin(ang + Math.PI / 2) * d.r * 0.12,
            d.x + px + Math.cos(ang) * len / 2, d.y + py + Math.sin(ang) * len / 2,
          );
          g.stroke();
        }
      } else if (born < 0.18) {
        // ink: 出た直後だけ、縁が少し明るい。
        g.globalAlpha = (0.18 - born) * 0.5;
        g.strokeStyle = '#fffdf7';
        g.lineWidth = 1.2;
        g.beginPath();
        g.arc(d.x, d.y, d.r * spread * 0.82, 0, TAU);
        g.stroke();
      }
      g.restore();
    }
  }

  drawCorpses(run) {
    return;
    const g = this.ctx;
    for (const c of run.corpses) {
      const k = c.life / c.maxLife;
      const t = 1 - k;
      const spread = 1 + t * 0.85;
      g.globalAlpha = k * 0.55;
      g.fillStyle = c.color;
      // 円ではなく、縁の不揃いな墨の染みとして残す。
      g.beginPath();
      const lumps = 9;
      for (let i = 0; i <= lumps; i++) {
        const a = (i / lumps) * TAU;
        const rr = c.r * spread * (0.8 + hash01(c.x * 0.021 + c.y * 0.013 + i * 1.7) * 0.42);
        const x = c.x + Math.cos(a) * rr;
        const y = c.y + Math.sin(a) * rr;
        if (i === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
      g.closePath();
      g.fill();
      // 飛び散った粒。
      g.globalAlpha = k * 0.42;
      for (let i = 0; i < 3; i++) {
        const a = hash01(c.x + c.y + i * 3.1) * TAU;
        const d = c.r * (1.1 + hash01(c.x + i * 7.7) * 0.9) * spread;
        g.beginPath();
        g.arc(c.x + Math.cos(a) * d, c.y + Math.sin(a) * d, Math.max(0.8, c.r * 0.14), 0, TAU);
        g.fill();
      }
    }
    g.globalAlpha = 1;
  }

  /**
   * 動的な光 (1.79)。属性の場・爆発・燃えている敵が、周囲の地面を
   * その色に染める。光源が「そこにある」ことを地面の色で示す。
   * - 光はスプライトの色染めのみ。強い閃光にはしない (reduceFlash で
   *   さらに弱める。_flashK は draw() で配慮設定から決まる)。
   * - 描く数は品質段階の予算 (lightBudgetFor) で絞る。最軽量では止める。
   * - 光らせる属性は「熱・光・電・蒸気」など発光が自然なものだけ。
   */
  drawLights(run) {
    const budget = lightBudgetFor(this.qualityLevel);
    if (budget <= 0 || this.decor === 'off') return;
    const g = this.ctx;
    const GLOW_ELS = new Set(['fire', 'light', 'thunder', 'steam', 'blood']);
    const k = 0.5 + 0.5 * (this._flashK ?? 1);   // reduceFlash 時は _flashK=0.3 → 0.65 倍
    let used = 0;
    const pool = (x, y, r, color, alpha) => {
      if (used >= budget) return;
      const spr = this.glowSprite(color);
      if (!spr) return;
      used++;
      // WebGL 提示 (1.81) 用に、描いた光をそのまま記録する (ワールド座標)。
      this.frameLights.push({ x, y, r, color, alpha: alpha * k });
      g.save();
      g.globalAlpha = alpha * k;
      g.drawImage(spr, x - r, y - r, r * 2, r * 2);
      g.restore();
    };
    // 属性の場。炎や蒸気は揺らめきながら地面を照らす。
    for (const f of run.fields) {
      if (used >= budget) break;
      const el = f.fusion || f.el || 'none';
      if (!GLOW_ELS.has(el)) continue;
      const t = clamp(f.life / f.maxLife, 0, 1);
      const flick = el === 'fire' || el === 'steam'
        ? 0.82 + 0.18 * Math.sin(run.t * 11 + f.uid * 1.7) : 1;
      const pal = this.palFor(el, f.elSub || null);
      pool(f.x, f.y, f.r * 1.9, pal.mid, 0.30 * t * flick);
    }
    // 爆発の輪。消えゆく一瞬だけ、強く地面を染める。
    if (this.decor === 'full') {
      for (const r of run.rings) {
        if (used >= budget) break;
        if (r.thin || r.spiral || r.nova) continue;
        const el = r.el || 'none';
        if (!GLOW_ELS.has(el) && el !== 'none') continue;
        const t = clamp(r.life / r.maxLife, 0, 1);
        const pal = this.palFor(el, r.elSub || null);
        pool(r.x, r.y, (r.r || 30) * 1.7, pal.mid, 0.26 * t);
      }
    }
    // 燃えている敵。体から漏れる火が足元を照らす。
    if (this.decor === 'full') {
      for (const e of run.enemies) {
        if (used >= budget) break;
        if (e.dead || !(e.burnT > 0)) continue;
        const flick = 0.75 + 0.25 * Math.sin(run.t * 13 + e.uid * 2.3);
        pool(e.x, e.y, e.r * 2.3, '#e8762a', 0.20 * flick);
      }
    }
  }

  /**
   * 木漏れ日の影 (1.79)。画面の手前上方にある木々 (描かれていない) の影が
   * ゆっくり流れる。影の位置はカメラ移動に対して 0.72 倍だけついてくる
   * (視差)。地面と個体の両方に落ちるので、世界の手前に「層」があると
   * 感じられる。reducedMotion では流れも視差も止め、静かな影だけ残す。
   * 最軽量 (decor off) では描かない。
   */
  drawCanopy(run) {
    if (this.decor === 'off') return;
    const g = this.ctx;
    const spr = this.shadowSprite();
    if (!spr) return;
    const rm = run.reducedMotion;
    const par = rm ? 0 : 0.28;                    // 視差ぶんのずれ (小さいほど手前)
    const drift = rm ? 0 : run.t * 3.2;           // ゆっくり流れる
    const cell = 470;
    const ox = this.camX * par + drift;
    const oy = this.camY * par + drift * 0.6;
    const x0 = Math.floor((this.camX - ox) / cell) - 1;
    const y0 = Math.floor((this.camY - oy) / cell) - 1;
    const nx = Math.ceil(this.w / cell) + 3;
    const ny = Math.ceil(this.h / cell) + 3;
    const density = this.decor === 'full' ? 0.62 : 0.4;
    g.save();
    for (let ix = 0; ix < nx; ix++) {
      for (let iy = 0; iy < ny; iy++) {
        const cx = x0 + ix, cy = y0 + iy;
        const pick = hash01(cx * 12.9 + cy * 78.2 + (run.stage?.id || 1) * 3.7);
        if (pick > density) continue;
        const bx = cx * cell + hash01(cx * 5.3 + cy * 9.1) * cell * 0.7 + ox;
        const by = cy * cell + hash01(cx * 7.7 + cy * 4.3) * cell * 0.7 + oy;
        const r = 130 + hash01(cx * 3.1 + cy * 6.9) * 190;
        g.globalAlpha = 0.05 + hash01(cx * 9.7 + cy * 2.9) * 0.045;
        g.drawImage(spr, bx - r, by - r * 0.72, r * 2, r * 1.44);
      }
    }
    g.restore();
  }

  drawFields(run) {
    const g = this.ctx;
    const T = run.t;
    for (const f of run.fields) {
      // 敵の場 (ボスの叩きつけ等) は当たり判定そのものなので半径を
      // 描画側で縮めない。平坦な色塗りではなく、墨の滲み＋朱の境界＋
      // 放射の刻みで「ここが当たる範囲」として読める形にする。
      if (f.hostile) {
        const t = clamp(f.life / f.maxLife, 0, 1);
        g.save();
        g.globalAlpha = t * 0.13;
        g.fillStyle = '#1c2331';
        g.beginPath(); g.arc(f.x, f.y, f.r, 0, TAU); g.fill();
        g.globalAlpha = t * 0.1;
        g.fillStyle = '#b8381f';
        g.beginPath(); g.arc(f.x, f.y, f.r * 0.82, 0, TAU); g.fill();
        // 放射の刻み (墨)。中心から外周へ、範囲の広がりを示す。
        g.strokeStyle = 'rgba(28,35,49,.55)';
        g.lineWidth = 1.4;
        for (let i = 0; i < 16; i++) {
          const aa = (i / 16) * TAU + 0.12;
          g.globalAlpha = t * (i % 2 ? 0.32 : 0.5);
          g.beginPath();
          g.moveTo(f.x + Math.cos(aa) * f.r * 0.3, f.y + Math.sin(aa) * f.r * 0.3);
          g.lineTo(f.x + Math.cos(aa) * f.r * 0.97, f.y + Math.sin(aa) * f.r * 0.97);
          g.stroke();
        }
        // 同心の朱弧と、外周の太い朱境界。
        for (const k of [0.55, 0.78]) {
          g.globalAlpha = t * 0.4;
          g.strokeStyle = '#b8381f';
          g.lineWidth = 1.6;
          g.beginPath(); g.arc(f.x, f.y, f.r * k, 0, TAU); g.stroke();
        }
        g.globalAlpha = t * 0.92;
        g.strokeStyle = '#b8381f';
        g.lineWidth = 3.5;
        g.beginPath(); g.arc(f.x, f.y, f.r, 0, TAU); g.stroke();
        g.globalAlpha = t * 0.65;
        g.strokeStyle = 'rgba(28,35,49,.8)';
        g.lineWidth = 1.4;
        g.beginPath(); g.arc(f.x, f.y, f.r - 3.5, 0, TAU); g.stroke();
        g.restore();
        continue;
      }
      if (f.r > 110) f.r = 110;
      const t = f.life / f.maxLife;
      const el = f.el || 'none';
      const pal = this.palFor(el, f.elSub || null);
      // 内側の滲みは事前生成のグロースプライト (色ごとにキャッシュ) で描く。
      // 毎フレームのグラデーション生成はしない。
      const spr = this.glowSprite(pal.outer);
      if (spr) {
        g.save();
        g.globalAlpha = t * 0.4;
        g.drawImage(spr, f.x - f.r, f.y - f.r, f.r * 2, f.r * 2);
        g.restore();
      } else {
        g.globalAlpha = t * 0.3;
        g.fillStyle = pal.outer;
        g.beginPath();
        g.arc(f.x, f.y, f.r, 0, TAU);
        g.fill();
      }

      g.globalAlpha = t * 0.35;
      g.fillStyle = pal.mid;
      g.beginPath();
      g.arc(f.x, f.y, f.r * 0.55, 0, TAU);
      g.fill();

      g.globalAlpha = t * 0.7;
      g.strokeStyle = pal.mid;
      g.lineWidth = 2;
      g.beginPath();
      g.arc(f.x, f.y, f.r * (1 - t * 0.25), 0, TAU);
      g.stroke();

      if (this.elLayers() >= 3) {
        g.globalAlpha = t * 0.55;
        g.strokeStyle = pal.core;
        g.lineWidth = 1;
        g.beginPath();
        g.arc(f.x, f.y, f.r * (1 - t * 0.25) - 3, 0, TAU);
        g.stroke();
      }

      // 内側をゆっくり回る破線。ただの円ではなく「術の輪」に見せる。
      g.globalAlpha = t * 0.42;
      g.strokeStyle = pal.mid;
      g.lineWidth = 1.4;
      g.setLineDash([Math.max(2, f.r * 0.09), Math.max(4, f.r * 0.13)]);
      g.lineDashOffset = (f.life || 0) * 40;
      g.beginPath();
      g.arc(f.x, f.y, f.r * (1 - t * 0.25) * 0.72, 0, TAU);
      g.stroke();
      g.setLineDash([]);

      // 属性別の内側ディテール。炎は舌、毒は泡、研磨は火花、氷は結晶…。
      const rr = f.r * (1 - t * 0.25);
      if (el === 'fire') {
        const n = this.elCount(6);
        for (let i = 0; i < n; i++) {
          const aa = (i / Math.max(1, n)) * TAU + T * 0.7;
          const x = f.x + Math.cos(aa) * rr * 0.88, y = f.y + Math.sin(aa) * rr * 0.88;
          this.drawFlame(g, x, y, Math.min(16, f.r * 0.22), Math.min(6, f.r * 0.08),
            aa + Math.PI / 2 + Math.sin(T * 3 + i) * 0.3, pal, t * 0.8,
            Math.sin(T * 12 + i * 2.2) * 2);
        }
      } else if (el === 'poison') {
        const n = this.elCount(5);
        for (let i = 0; i < n; i++) {
          const ph = (T * 0.7 + i / Math.max(1, n) + (f.x % 3) * 0.07) % 1;
          const bx = f.x + Math.sin(f.x * 0.1 + i * 2.3) * rr * 0.7;
          const by = f.y + rr * 0.6 - ph * rr * 1.2;
          g.globalAlpha = t * 0.55 * (1 - ph * 0.5);
          g.strokeStyle = pal.mid;
          g.lineWidth = 1;
          g.beginPath(); g.arc(bx, by, 2 + ph * 2.4, 0, TAU); g.stroke();
          g.globalAlpha = t * 0.4 * (1 - ph * 0.5);
          g.fillStyle = pal.core;
          g.beginPath(); g.arc(bx - 0.8, by - 0.8, 0.8, 0, TAU); g.fill();
        }
      } else if (el === 'steel') {
        // 研磨の輪は火花が内側を走る。
        g.strokeStyle = pal.core;
        g.lineWidth = 1.2;
        for (let i = 0; i < this.elCount(4); i++) {
          const aa = T * 2.4 + i * 1.57;
          g.globalAlpha = t * 0.7;
          g.beginPath();
          g.moveTo(f.x + Math.cos(aa) * rr * 0.6, f.y + Math.sin(aa) * rr * 0.6);
          g.lineTo(f.x + Math.cos(aa + 0.25) * rr * 0.92, f.y + Math.sin(aa + 0.25) * rr * 0.92);
          g.stroke();
        }
      } else if (el === 'ice') {
        const n = this.elCount(5);
        for (let i = 0; i < n; i++) {
          const aa = (i / Math.max(1, n)) * TAU + T * 0.3;
          this.drawCrystal(g, f.x + Math.cos(aa) * rr * 0.8, f.y + Math.sin(aa) * rr * 0.8,
            Math.min(9, f.r * 0.14), Math.min(3.4, f.r * 0.05), aa + 0.6, pal, t * 0.75);
        }
      } else if (el === 'light') {
        const n = this.elCount(4);
        for (let i = 0; i < n; i++) {
          const aa = (i / Math.max(1, n)) * TAU + T * 0.5;
          this.drawCrossSparkle(g, f.x + Math.cos(aa) * rr * 0.75, f.y + Math.sin(aa) * rr * 0.75,
            Math.min(8, f.r * 0.12), pal, t * 0.8, T + i);
        }
      } else if (el === 'dark') {
        g.globalAlpha = t * 0.4;
        g.strokeStyle = pal.mid;
        g.lineWidth = 2;
        g.beginPath();
        g.arc(f.x, f.y, rr * 0.55, -T * 0.9, -T * 0.9 + 4.2);
        g.stroke();
      } else if (el === 'water') {
        g.globalAlpha = t * 0.5;
        g.strokeStyle = pal.core;
        g.lineWidth = 1;
        g.beginPath();
        g.arc(f.x, f.y, rr * (0.45 + 0.1 * Math.sin(T * 2)), 0, TAU);
        g.stroke();
      } else if (el === 'wind') {
        // 旋風の場。接線の流線が中心へ巻き込み、真ん中に渦の芯が立つ。
        const n = this.elCount(4);
        for (let i = 0; i < n; i++) {
          const aa = T * 0.9 + (i / Math.max(1, n)) * TAU + (f.x % 5) * 0.4;
          const sx = f.x + Math.cos(aa) * rr * 0.3, sy = f.y + Math.sin(aa) * rr * 0.3;
          const pts = this.windStreamPoints(sx, sy, aa + Math.PI / 2, rr * 0.85,
            i * 1.93 + f.x * 0.01, T, { amp: rr * 0.1, bend: -0.3 });
          this.strokeWindStream(g, pts, pal, t * 0.55, 1.3);
        }
        this.drawWindVortex(g, f.x, f.y, rr * 0.3, pal, T, f.x * 0.01, t * 0.7, 1.2);
      } else if (el === 'steam') {
        // 蒸気の雲。白い湯気がゆっくり立ちのぼり、膨らんで消える。
        const n = this.elCount(5);
        for (let i = 0; i < n; i++) {
          const ph = (T * 0.45 + i / Math.max(1, n) + (f.x % 3) * 0.11) % 1;
          const px = f.x + Math.sin(f.x * 0.1 + i * 2.4 + T * 0.8) * rr * 0.55;
          const py = f.y + rr * 0.55 - ph * rr * 1.25;
          g.globalAlpha = t * 0.5 * (1 - ph * 0.6);
          g.fillStyle = pal.core;
          g.beginPath();
          g.arc(px, py, 3 + ph * Math.min(15, f.r * 0.24), 0, TAU);
          g.fill();
        }
      } else if (el === 'firestorm') {
        // 炎嵐。炎の舌が風に煽られて横へ流れ、流線が炎を運ぶ。
        const n = this.elCount(6);
        for (let i = 0; i < n; i++) {
          const aa = (i / Math.max(1, n)) * TAU + T * 1.1;
          const x = f.x + Math.cos(aa) * rr * 0.85, y = f.y + Math.sin(aa) * rr * 0.85;
          this.drawFlame(g, x, y, Math.min(19, f.r * 0.26), Math.min(6, f.r * 0.08),
            aa + Math.PI / 2 + Math.sin(T * 3 + i) * 0.5, pal, t * 0.85,
            Math.sin(T * 12 + i * 2.2) * 4);
        }
        if (this.elLayers() >= 2) {
          const sx = f.x - rr * 0.6, sy = f.y + Math.sin(T * 1.3) * rr * 0.2;
          const pts = this.windStreamPoints(sx, sy, 0, rr * 1.2,
            f.x * 0.01, T, { amp: rr * 0.12, bend: -0.2 });
          this.strokeWindStream(g, pts, pal, t * 0.4, 1.2);
        }
      } else if (el === 'blizzard') {
        // 吹雪。雪片が横へ流され、合間に小さな氷の結晶が立つ。
        const n = this.elCount(7);
        for (let i = 0; i < n; i++) {
          const ph = (T * 0.9 + i / Math.max(1, n) + (f.y % 3) * 0.07) % 1;
          const px = f.x - rr + ph * rr * 2;
          const py = f.y + Math.sin(f.y * 0.1 + i * 2.1 + T * 2.2) * rr * 0.6;
          g.globalAlpha = t * 0.75;
          g.fillStyle = pal.core;
          g.beginPath();
          g.arc(px, py, 1.6, 0, TAU);
          g.fill();
        }
        if (this.elLayers() >= 3) {
          const aa = T * 0.3;
          this.drawCrystal(g, f.x + Math.cos(aa) * rr * 0.6, f.y + Math.sin(aa) * rr * 0.6,
            Math.min(8, f.r * 0.12), Math.min(3, f.r * 0.045), aa + 0.6, pal, t * 0.7);
        }
      } else if (el === 'mud') {
        // 泥。茶色の塊が底でゆっくり膨らんでは沈む。
        const n = this.elCount(5);
        for (let i = 0; i < n; i++) {
          const aa = (i / Math.max(1, n)) * TAU + (f.x % 5) * 0.3;
          const px = f.x + Math.cos(aa) * rr * 0.55;
          const py = f.y + Math.sin(aa) * rr * 0.4 + rr * 0.25;
          const pr = (2.4 + Math.sin(T * 1.6 + i * 1.7) * 1.1) * Math.max(1, f.r / 40);
          g.globalAlpha = t * 0.6;
          g.fillStyle = pal.mid;
          g.beginPath();
          g.arc(px, py, pr, 0, TAU);
          g.fill();
        }
      } else if (el === 'pollution') {
        // 汚染。毒の泡が水に溶けてゆっくり昇る (毒の場より数が多く、色は融合色)。
        const n = this.elCount(6);
        for (let i = 0; i < n; i++) {
          const ph = (T * 0.6 + i / Math.max(1, n) + (f.x % 3) * 0.09) % 1;
          const bx = f.x + Math.sin(f.x * 0.1 + i * 2.3) * rr * 0.7;
          const by = f.y + rr * 0.6 - ph * rr * 1.2;
          g.globalAlpha = t * 0.55 * (1 - ph * 0.5);
          g.strokeStyle = pal.mid;
          g.lineWidth = 1;
          g.beginPath(); g.arc(bx, by, 2 + ph * 2.4, 0, TAU); g.stroke();
          g.globalAlpha = t * 0.4 * (1 - ph * 0.5);
          g.fillStyle = pal.core;
          g.beginPath(); g.arc(bx - 0.8, by - 0.8, 0.8, 0, TAU); g.fill();
        }
      }
    }
    g.globalAlpha = 1;
  }

  drawPickups(run) {
    const g = this.ctx;
    for (const q of run.pickups) {
      const bob = Math.sin(q.t * 6) * 2;
      // life が 0 (消えないもの) は点滅させない。
      const fade = q.life > 0 && q.life < 3 ? (Math.floor(q.life * 8) % 2 ? 0.3 : 1) : 1;
      const y = q.y + bob;

      // 吸引中は軌道が読めるように尾を引く。
      if (q.pulling) {
        const sp = Math.hypot(q.vx, q.vy);
        g.globalAlpha = fade * 0.5;
        g.strokeStyle = q.type === 'heal' ? '#2f9e44' : '#d9a406';
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(q.x, y);
        g.lineTo(q.x - (q.vx / (sp || 1)) * 16, y - (q.vy / (sp || 1)) * 16);
        g.stroke();
      }

      g.globalAlpha = fade;
      const isHeal = q.type === 'heal';
      const isChest = q.type === 'chest';
      g.fillStyle = isHeal ? '#2f9e44' : '#d9a406';
      if (isChest) {
        // 中ボスの宝箱。蓋と留め具がある箱にして、経験値の星と区別する。
        const s = q.r;
        g.save();
        g.translate(q.x, y);
        g.rotate(-0.05 + Math.sin(q.t * 2.2) * 0.05);
        g.fillStyle = '#b8730a';
        g.fillRect(-s * 1.15, -s * 0.55, s * 2.3, s * 1.45);
        g.fillStyle = '#e8b425';
        g.fillRect(-s * 1.15, -s * 1.05, s * 2.3, s * 0.62);
        g.fillStyle = '#6b4a17';
        g.fillRect(-s * 0.16, -s * 0.22, s * 0.32, s * 0.52);
        g.fillStyle = '#fff3c4';
        g.fillRect(-s * 0.06, -s * 0.05, s * 0.12, s * 0.16);
        g.restore();
      } else if (isHeal) {
        // 回復は十字。ひと目で「拾うと治る」と分かる形にする。
        const s = q.r;
        g.save();
        g.translate(q.x, y);
        g.rotate(0.2 + Math.sin(q.t * 2) * 0.08);
        g.beginPath();
        g.rect(-s * 0.38, -s, s * 0.76, s * 2);
        g.rect(-s, -s * 0.38, s * 2, s * 0.76);
        g.fill();
        g.restore();
      } else {
        // 経験値は回る四芒の星。ただの点より、拾いたくなる形。
        g.save();
        g.translate(q.x, y);
        g.rotate(q.t * 1.6);
        g.beginPath();
        for (let i = 0; i < 8; i++) {
          const ang = i * Math.PI / 4;
          const rr = i % 2 === 0 ? q.r * 1.45 : q.r * 0.62;
          g.lineTo(Math.cos(ang) * rr, Math.sin(ang) * rr);
        }
        g.closePath();
        g.fill();
        g.restore();
      }
      // 紙の上なので縁を墨で締める (金色の粒が地と同化しない)。
      g.globalAlpha = fade * 0.75;
      g.lineWidth = 1.3;
      g.strokeStyle = 'rgba(28, 35, 49, .5)';
      g.beginPath();
      g.arc(q.x, y, isChest ? q.r * 1.55 : q.r, 0, TAU);
      g.stroke();
      g.globalAlpha = fade * 0.3;
      g.beginPath();
      g.arc(q.x, y, isChest ? q.r * 2.1 : q.r * (1.8 + Math.sin(q.t * 4) * 0.2), 0, TAU);
      g.fill();
    }
    g.globalAlpha = 1;
  }

  /**
   * 斬撃。薄い扇形の塗りではなく、刃が走过った軌跡として見せる。
   * 内側ほど濃く、先端に明るい縁を乗せる。
   */
  drawSlashes(run) {
    const g = this.ctx;
    g.save();
    g.globalCompositeOperation = 'source-over';
    // 扇が上部HUD・武器カードの下へ潜ると、範囲が途中で切れて見える。
    // HUDの下端より上は描かず、扇の境界は見える範囲で完結させる。
    {
      const z = this.zoom || 1;
      let hudBottom = Math.min(175, this.h * 0.2);
      try {
        const el = document.querySelector('.hud-weapons');
        const b = el && el.offsetParent ? el.getBoundingClientRect().bottom : 0;
        if (b > 0) hudBottom = b + 4;
      } catch { /* DOMが無い環境では概算値を使う */ }
      const topY = (this.camY || 0) + hudBottom / z;
      g.beginPath();
      g.rect((this.camX || 0) - 80, topY, this.w / z + 160, this.h / z + 160);
      g.clip();
    }
    for (const s of run.slashes) {
      // 新しい攻撃は武器ごとの軌道 (予備動作 → 打撃 → 振り抜け) で描く。
      // 古い形 (モーションを持たないエフェクト) は従来の描画のまま。
      if (s.motion && s.motion.family !== 'ranged' && s.motion.family !== 'cast' && !(s.thrust && s.sword)) {
        this.drawMotionSlash(s, run);
        continue;
      }
      const t = s.life / s.maxLife;
      // 突きは扇ではなく、一直線の槍の軌跡。剣は淡い金色の細片にせず、
      // 当たる扇の境界を墨で示し、軌跡は墨の縁→朱の体→白い芯で太く引く。
      if (s.thrust) {
        g.save();
        g.translate(s.x, s.y);
        g.rotate(s.a);
        const half = (s.arc || 0.5) / 2;
        if (s.sword) {
          g.globalAlpha = t * 0.16;
          g.fillStyle = '#1c2331';
          g.beginPath(); g.moveTo(0, 0); g.arc(0, 0, s.r, -half, half); g.closePath(); g.fill();
          g.globalAlpha = t * 0.82;
          g.strokeStyle = 'rgba(28,35,49,.9)';
          g.lineWidth = 2.6;
          for (const aa of [-half, half]) {
            g.beginPath(); g.moveTo(0, 0);
            g.lineTo(Math.cos(aa) * s.r, Math.sin(aa) * s.r); g.stroke();
          }
          g.strokeStyle = '#b8381f';
          g.lineWidth = 3.4;
          g.beginPath(); g.arc(0, 0, s.r, -half, half); g.stroke();
        }
        const body = s.sword && (!s.el || s.el === 'none') ? '#b8381f' : s.color;
        for (const [w, col, al] of [
          [0.19, 'rgba(28,35,49,.96)', 0.94],
          [0.14, body, 0.99],
          [0.045, 'rgba(255,253,247,.97)', 0.96],
        ]) {
          g.globalAlpha = t * al;
          g.fillStyle = col;
          g.beginPath();
          g.moveTo(s.r, 0); g.lineTo(0, -s.r * w); g.lineTo(-s.r * 0.22, 0); g.lineTo(0, s.r * w);
          g.closePath(); g.fill();
        }
        g.restore();
        continue;
      }
      const a0 = s.a - s.arc / 2;
      const a1 = s.a + s.arc / 2;
      // 広がる軌跡。外周到内に向けて濃くする。
      const rOut = s.r * (1.12 - t * 0.14);
      const rIn = s.r * (0.3 + (1 - t) * 0.14);
      // 攻撃範囲の扇。平坦な赤塗りにはしない。墨の滲みを地にし、
      // 放射の刻みと同心の弧で質感を付け、境界は朱で締める。
      // 範囲そのものは境界線で読める形を保つ。
      g.globalAlpha = t * 0.15;
      g.fillStyle = '#1c2331';
      g.beginPath(); g.moveTo(s.x, s.y); g.arc(s.x, s.y, rOut, a0, a1); g.closePath(); g.fill();
      g.globalAlpha = t * 0.13;
      g.fillStyle = s.color;
      g.beginPath(); g.moveTo(s.x, s.y); g.arc(s.x, s.y, rOut * 0.86, a0, a1); g.closePath(); g.fill();
      {
        const steps = Math.max(3, Math.round((a1 - a0) / 0.14));
        g.strokeStyle = 'rgba(28,35,49,.6)';
        g.lineWidth = 1.3;
        for (let i = 0; i <= steps; i++) {
          const aa = a0 + (a1 - a0) * (i / steps);
          g.globalAlpha = t * (i % 2 ? 0.26 : 0.42);
          g.beginPath();
          g.moveTo(s.x + Math.cos(aa) * rOut * 0.22, s.y + Math.sin(aa) * rOut * 0.22);
          g.quadraticCurveTo(
            s.x + Math.cos(aa + 0.03) * rOut * 0.6, s.y + Math.sin(aa + 0.03) * rOut * 0.6,
            s.x + Math.cos(aa) * rOut * 0.98, s.y + Math.sin(aa) * rOut * 0.98);
          g.stroke();
        }
        for (const k of [0.5, 0.72]) {
          g.globalAlpha = t * 0.34;
          g.strokeStyle = '#b8381f';
          g.lineWidth = 1.5;
          g.beginPath(); g.arc(s.x, s.y, rOut * k, a0, a1); g.stroke();
        }
        // 扇の両端の辺。墨の太線で範囲の境目を立てる。
        g.globalAlpha = t * 0.72;
        g.strokeStyle = 'rgba(28,35,49,.85)';
        g.lineWidth = 2.2;
        for (const aa of [a0, a1]) {
          g.beginPath();
          g.moveTo(s.x, s.y);
          g.lineTo(s.x + Math.cos(aa) * rOut, s.y + Math.sin(aa) * rOut);
          g.stroke();
        }
      }
      // 刃先の縁。紙なので白は飛ばない。墨で引いて形を立てる。
      g.globalAlpha = t * t * 0.8;
      g.strokeStyle = 'rgba(28, 35, 49, .62)';
      g.lineWidth = 1.6;
      g.beginPath();
      g.arc(s.x, s.y, rOut * 0.99, a0, a1);
      g.stroke();
      g.globalAlpha = t * 0.88;
      g.strokeStyle = s.color;
      g.lineWidth = s.vstyle === 'heavy' ? 7 : s.wide ? 3 : 4.5;
      g.beginPath();
      g.arc(s.x, s.y, rOut * 0.97, a0, a1);
      g.stroke();
      // 処刑の斬撃は白い閃きを縁に足す。
      if (s.vstyle === 'exec') {
        g.globalAlpha = t * 0.7;
        g.strokeStyle = 'rgba(255,253,247,.95)';
        g.lineWidth = 1.6;
        g.beginPath();
        g.arc(s.x, s.y, rOut * 0.99, a0, a1);
        g.stroke();
      }
      // 内側の縁を墨で締める。白い紙の上で刃の厚みが出る。
      g.globalAlpha = t * t * 0.4;
      g.strokeStyle = 'rgba(28, 35, 49, .55)';
      g.lineWidth = 1.1;
      g.beginPath();
      g.arc(s.x, s.y, rIn, a0, a1);
      g.stroke();

      // ── 属性の刃 (1.67)。同じ扇でも属性ごとに形が違う。3 層パレットで描き、
      //    副属性がある場合は芯と縁に副の色が混ざる (palFor のブレンド)。
      const el = 'none'; // 属性の散らし演出は廃止。色だけ残す
      const pal = this.palFor(el, s.elSub || s.st?.elSub || null);
      const T = run.t;
      const nA = this.elCount(5);
      if (el === 'wind') {
        // 斬った風が扇の中を抜ける。内側から外周へ流線を走らせ、
        // 行き先に渦を置き、粒を流れに運ばせる (弧の記号にはしない)。
        const nW = this.elCount(3);
        for (let i = 0; i < nW; i++) {
          const f = nW === 1 ? 0.5 : i / (nW - 1);
          const aa = a0 + (a1 - a0) * f;
          const sx = s.x + Math.cos(aa) * rOut * 0.3, sy = s.y + Math.sin(aa) * rOut * 0.3;
          this.drawWindFlow(g, sx, sy, aa + 1.15, rOut * 0.62, pal, T,
            s.x * 0.013 + i * 1.71, t * 0.85, { width: 1.5, vortexR: rOut * 0.07, motes: 1 });
        }
      } else if (el === 'fire') {
        // 刃先に沿って層状の炎の舌が立つ。火炎扇 (flame) は内側を炎の筋が走る。
        for (let i = 0; i < nA; i++) {
          const f = nA === 1 ? 0.5 : i / (nA - 1);
          const aa = a0 + (a1 - a0) * f;
          const rr = rOut * 0.97;
          const x = s.x + Math.cos(aa) * rr, y = s.y + Math.sin(aa) * rr;
          const sway = Math.sin(T * 15 + i * 2.3 + s.x * 0.01) * rOut * 0.03;
          this.drawFlame(g, x, y, rOut * 0.16, rOut * 0.05, aa, pal, t * 0.85, sway);
        }
        if (s.flame) {
          for (let i = 0; i < 9; i++) {
            const f = (i + 0.5) / 9;
            const aa = a0 + (a1 - a0) * f;
            const end = rOut * (0.58 + 0.32 * Math.sin(T * 18 + i * 2.3));
            g.globalAlpha = t * 0.55;
            g.strokeStyle = i % 2 ? pal.core : pal.mid;
            g.lineWidth = 2 + (i % 3);
            g.beginPath();
            g.moveTo(s.x + Math.cos(aa) * rIn, s.y + Math.sin(aa) * rIn);
            g.quadraticCurveTo(s.x + Math.cos(aa + 0.07) * end * 0.55, s.y + Math.sin(aa + 0.07) * end * 0.55,
              s.x + Math.cos(aa - 0.04) * end, s.y + Math.sin(aa - 0.04) * end);
            g.stroke();
          }
          // 根元のグロー。
          const spr = this.glowSprite(pal.outer);
          if (spr && this.elLayers() >= 2) {
            const gx = s.x + Math.cos(s.a) * rOut * 0.4, gy = s.y + Math.sin(s.a) * rOut * 0.4;
            const gr = rOut * 0.55;
            g.save();
            g.globalAlpha = t * 0.4;
            g.drawImage(spr, gx - gr, gy - gr, gr * 2, gr * 2);
            g.restore();
          }
        }
      } else if (el === 'ice') {
        for (let i = 0; i < nA; i++) {
          const f = nA === 1 ? 0.5 : i / (nA - 1);
          const aa = a0 + (a1 - a0) * f;
          const rr = rOut * 0.96;
          this.drawCrystal(g, s.x + Math.cos(aa) * rr, s.y + Math.sin(aa) * rr,
            rOut * 0.11, rOut * 0.035, aa, pal, t * 0.8);
        }
      } else if (el === 'thunder') {
        // 扇の外周をギザギザの稲妻が走る (二重描き)。点滅は flashK で抑制。
        const fk = 0.65 + 0.35 * Math.sin(T * 30) * this.flashK;
        const midA = (a0 + a1) / 2;
        this.strokeBolt(g,
          s.x + Math.cos(a0) * rOut * 0.97, s.y + Math.sin(a0) * rOut * 0.97,
          s.x + Math.cos(midA) * rOut * 1.01, s.y + Math.sin(midA) * rOut * 1.01,
          pal, t * 0.85 * fk, s.x * 0.013 + s.y * 0.007, 1.6);
        this.strokeBolt(g,
          s.x + Math.cos(midA) * rOut * 1.01, s.y + Math.sin(midA) * rOut * 1.01,
          s.x + Math.cos(a1) * rOut * 0.97, s.y + Math.sin(a1) * rOut * 0.97,
          pal, t * 0.85 * fk, s.x * 0.017 + 3.7, 1.6);
      } else if (el === 'light') {
        for (let i = 0; i < nA; i++) {
          const f = nA === 1 ? 0.5 : i / (nA - 1);
          const aa = a0 + (a1 - a0) * f;
          g.globalAlpha = t * 0.55;
          g.strokeStyle = pal.mid;
          g.lineWidth = 1.2;
          g.beginPath();
          g.moveTo(s.x + Math.cos(aa) * rOut * 0.98, s.y + Math.sin(aa) * rOut * 0.98);
          g.lineTo(s.x + Math.cos(aa) * rOut * 1.14, s.y + Math.sin(aa) * rOut * 1.14);
          g.stroke();
          if (i % 2 === 0) {
            this.drawCrossSparkle(g, s.x + Math.cos(aa) * rOut * 1.05, s.y + Math.sin(aa) * rOut * 1.05,
              rOut * 0.05, pal, t * 0.8, T * 0.8 + i);
          }
        }
      } else if (el === 'dark') {
        g.globalAlpha = t * 0.35;
        g.strokeStyle = pal.outer;
        g.lineWidth = 6 * t;
        g.beginPath();
        g.arc(s.x, s.y, rOut * 0.9, a0 + 0.08, a1 + 0.08);
        g.stroke();
        g.globalAlpha = t * 0.5;
        g.strokeStyle = pal.mid;
        g.lineWidth = 2;
        g.beginPath();
        g.arc(s.x, s.y, rOut * 0.97, a0 + Math.sin(T * 3) * 0.03, a1 - 0.05);
        g.stroke();
      } else if (el === 'poison') {
        for (let i = 0; i < nA; i++) {
          const f = nA === 1 ? 0.5 : i / (nA - 1);
          const aa = a0 + (a1 - a0) * f;
          const rr = rOut * (0.9 + 0.07 * Math.sin(T * 6 + i * 2.1));
          const x = s.x + Math.cos(aa) * rr, y = s.y + Math.sin(aa) * rr;
          g.globalAlpha = t * 0.55;
          g.strokeStyle = pal.mid;
          g.lineWidth = 1;
          g.beginPath(); g.arc(x, y, 2 + (i % 3), 0, TAU); g.stroke();
          g.globalAlpha = t * 0.4;
          g.fillStyle = pal.core;
          g.beginPath(); g.arc(x - 0.8, y - 0.8, 0.8, 0, TAU); g.fill();
        }
        // 刃の下縁から毒が滴る。
        this.drawDrop(g, s.x + Math.cos(s.a) * rOut * 0.7, s.y + Math.sin(s.a) * rOut * 0.7 + 3,
          rOut * 0.07, rOut * 0.03, Math.PI / 2, pal, t * 0.75);
      } else if (el === 'water') {
        g.globalAlpha = t * 0.45;
        g.strokeStyle = pal.mid;
        g.lineWidth = 1.4;
        for (let i = 0; i < 2; i++) {
          g.beginPath();
          g.arc(s.x, s.y, rOut * (0.86 + i * 0.13), a0 + 0.06, a1 - 0.06);
          g.stroke();
        }
        for (let i = 0; i < this.elCount(3); i++) {
          const f = (i + 0.5) / 3;
          const aa = a0 + (a1 - a0) * f;
          this.drawDrop(g, s.x + Math.cos(aa) * rOut * 1.0, s.y + Math.sin(aa) * rOut * 1.0,
            rOut * 0.08, rOut * 0.035, aa, pal, t * 0.8);
        }
      } else if (el === 'nature') {
        for (let i = 0; i < nA; i++) {
          const f = nA === 1 ? 0.5 : i / (nA - 1);
          const aa = a0 + (a1 - a0) * f;
          const rr = rOut * 0.94;
          g.save();
          g.translate(s.x + Math.cos(aa) * rr, s.y + Math.sin(aa) * rr);
          g.rotate(aa + Math.sin(T * 7 + i) * 0.6);
          g.globalAlpha = t * 0.6;
          g.fillStyle = i % 2 ? pal.outer : pal.mid;
          g.beginPath();
          g.ellipse(0, 0, rOut * 0.055, rOut * 0.02, 0, 0, TAU);
          g.fill();
          g.restore();
        }
      } else if (el === 'earth') {
        for (let i = 0; i < nA; i++) {
          const f = nA === 1 ? 0.5 : i / (nA - 1);
          const aa = a0 + (a1 - a0) * f;
          this.drawElementAccent(g, s.x + Math.cos(aa) * rOut * 1.0, s.y + Math.sin(aa) * rOut * 1.0,
            rOut * 0.045, aa, pal, T, i + s.x * 0.01, t * 0.8);
        }
      } else if (el === 'steel') {
        g.strokeStyle = pal.core;
        g.lineCap = 'round';
        for (let i = 0; i < this.elCount(3); i++) {
          const f = (i + 0.5) / 3;
          const aa = a0 + (a1 - a0) * f;
          g.globalAlpha = t * 0.7;
          g.lineWidth = 1.3;
          g.beginPath();
          g.moveTo(s.x + Math.cos(aa) * rOut * 0.82, s.y + Math.sin(aa) * rOut * 0.82);
          g.lineTo(s.x + Math.cos(aa) * rOut * 1.12, s.y + Math.sin(aa) * rOut * 1.12);
          g.stroke();
        }
      } else if (el === 'gold') {
        for (let i = 0; i < this.elCount(4); i++) {
          const f = (i + 0.5) / 4;
          const aa = a0 + (a1 - a0) * f;
          const tw = 0.5 + 0.5 * Math.sin(T * 10 + i * 2.2);
          this.drawCrossSparkle(g, s.x + Math.cos(aa) * rOut * 1.02, s.y + Math.sin(aa) * rOut * 1.02,
            rOut * 0.045 * (0.7 + tw * 0.5), pal, t * (0.4 + 0.5 * tw), i);
        }
      } else if (el === 'blood') {
        for (let i = 0; i < this.elCount(3); i++) {
          const f = (i + 0.5) / 3;
          const aa = a0 + (a1 - a0) * f;
          const rr = rOut * 1.01;
          this.drawDrop(g, s.x + Math.cos(aa) * rr, s.y + Math.sin(aa) * rr,
            rOut * 0.07, rOut * 0.03, Math.PI / 2, pal, t * 0.75);
        }
      }
    }
    g.restore();
  }

  drawRings(run) {
    const g = this.ctx;
    g.save();
    g.globalCompositeOperation = 'source-over';
    for (const s of run.rings) {
      if (s.r > 240) s.r = 240;
      // 鞭の渦。手元から外へらせん状に走る鞭の線。
      if (s.spiral) {
        this.drawWhipSpiral(s, run);
        continue;
      }
      if (s.motion && s.motion.family === 'whip') {
        this.drawWhipMotion(s, run);
        continue;
      }
      // 意味ごとの輪。打撃の衝撃星・氷結の六角陣・吸引の収縮渦・血刃の返り帯。
      if (s.star) { this.drawStarRing(s, run); continue; }
      if (s.nova) { this.drawNovaRing(s, run); continue; }
      if (s.inward) { this.drawInwardRing(s, run); continue; }
      if (s.reap) { this.drawReapRing(s, run); continue; }
      if (s.thin) continue;
      const t = s.life / s.maxLife;
      const el = s.el || 'none';
      const thin = true;
      g.save();
      if (s.dash) {
        g.setLineDash([5, 8]);
        g.lineDashOffset = -s.life * 160;
      }
      // 紙の上では「抜印」のように、白い下地へ色を乗せる。
      g.globalAlpha = t * (thin ? 0.8 : 0.85);
      g.strokeStyle = 'rgba(255, 253, 247, .9)';
      g.lineWidth = (thin ? 4 : 9) * t + (thin ? 2 : 6);
      g.beginPath();
      g.arc(s.x, s.y, s.r * (1.04 - t * 0.12), 0, TAU);
      g.stroke();
      g.globalAlpha = t * (thin ? 0.55 : 0.72);
      g.strokeStyle = s.color;
      g.lineWidth = (thin ? 2.5 : 9) * t + (thin ? 1 : 1.5);
      g.beginPath();
      g.arc(s.x, s.y, s.r * (1.04 - t * 0.12), 0, TAU);
      g.stroke();
      g.setLineDash([]);
      g.globalAlpha = t * t * 0.7;
      g.strokeStyle = 'rgba(28, 35, 49, .45)';
      g.lineWidth = 1.6;
      g.beginPath();
      g.arc(s.x, s.y, s.r * (1.04 - t * 0.12), 0, TAU);
      g.stroke();

      // 外へ逃げる二重目の輪。破線を回して余韻を出す。
      if (t > 0.25) {
        g.globalAlpha = (t - 0.25) * 0.55;
        g.strokeStyle = s.color;
        g.lineWidth = 1.2;
        g.setLineDash([Math.max(2, s.r * 0.08), Math.max(3, s.r * 0.11)]);
        g.lineDashOffset = -s.life * 90;
        g.beginPath();
        g.arc(s.x, s.y, s.r * (1.04 - t * 0.12) * 0.82, 0, TAU);
        g.stroke();
        g.setLineDash([]);
      }

      // ── 属性の輪 (1.67)。輪の上にも属性固有の形を載せ、3 層で描く。
      //    副属性がある場合、芯と縁の色に副が混ざる。
      const rr = s.r * (1.04 - t * 0.12);
      const pal = this.palFor(el, s.elSub || s.st?.elSub || null);
      const T = run.t;
      const ta = Math.max(0, t - 0.1);
      if (el === 'wind') {
        // 輪の上を風が回る。接線方向の流線が輪に沿って流れ、粒が運ばれ、
        // 中心には小さな渦が立つ。
        const nW = this.elCount(3);
        for (let i = 0; i < nW; i++) {
          const aa = T * 1.7 + (i / Math.max(1, nW)) * TAU + s.x * 0.01;
          const sx = s.x + Math.cos(aa) * rr, sy = s.y + Math.sin(aa) * rr;
          this.drawWindFlow(g, sx, sy, aa + Math.PI / 2, rr * 0.55, pal, T,
            i * 2.13 + s.y * 0.01, ta * 0.8, { width: 1.3, bend: -0.12, vortex: false, motes: 1 });
        }
        if (this.elLayers() >= 2) {
          this.drawWindVortex(g, s.x, s.y, rr * 0.2, pal, T, s.x * 0.02, ta * 0.5, 1.1);
        }
      } else if (el === 'fire') {
        const n = this.elCount(7);
        for (let i = 0; i < n; i++) {
          const aa = T * 1.1 + i * TAU / Math.max(1, n);
          const x = s.x + Math.cos(aa) * rr, y = s.y + Math.sin(aa) * rr;
          this.drawFlame(g, x, y, 8, 3, aa, pal, ta * 0.8, Math.sin(T * 14 + i * 2.1) * 1.8);
        }
      } else if (el === 'ice') {
        const n = this.elCount(6);
        for (let i = 0; i < n; i++) {
          const aa = i * TAU / Math.max(1, n) + 0.2;
          const x = s.x + Math.cos(aa) * rr, y = s.y + Math.sin(aa) * rr;
          this.drawCrystal(g, x, y, 4.6, 1.7, aa, pal, ta * 0.8);
        }
      } else if (el === 'thunder') {
        const fk = 0.65 + 0.35 * Math.sin(T * 26 + s.x) * this.flashK;
        for (let i = 0; i < this.elCount(3); i++) {
          const a0 = i * 2.1 + T * 3;
          g.globalAlpha = ta * 0.6 * fk;
          g.lineWidth = 1.3;
          for (const [col, rad0] of [[pal.outer, 1], [pal.core, 0]]) {
            g.strokeStyle = col;
            g.beginPath();
            for (let k = 0; k < 4; k++) {
              const aa = a0 + k * 0.09;
              const rad = rr + (k % 2 ? 5 : -2) + rad0 * 0;
              const x = s.x + Math.cos(aa) * rad, y = s.y + Math.sin(aa) * rad;
              if (k === 0) g.moveTo(x, y); else g.lineTo(x, y);
            }
            g.stroke();
            if (this.elLayers() < 3) break;
          }
        }
      } else if (el === 'light') {
        for (let i = 0; i < this.elCount(8); i++) {
          const aa = i * TAU / 8 + T * 0.4;
          g.globalAlpha = ta * 0.4;
          g.strokeStyle = pal.mid;
          g.lineWidth = 1;
          g.beginPath();
          g.moveTo(s.x + Math.cos(aa) * rr, s.y + Math.sin(aa) * rr);
          g.lineTo(s.x + Math.cos(aa) * (rr + 7), s.y + Math.sin(aa) * (rr + 7));
          g.stroke();
          if (i % 2 === 0) {
            this.drawCrossSparkle(g, s.x + Math.cos(aa) * (rr + 4), s.y + Math.sin(aa) * (rr + 4),
              3.6, pal, ta * 0.8, T + i);
          }
        }
      } else if (el === 'water') {
        g.strokeStyle = pal.mid;
        g.lineWidth = 1;
        g.globalAlpha = ta * 0.45;
        g.beginPath();
        g.arc(s.x, s.y, rr + 5 + (1 - t) * 12, 0, TAU);
        g.stroke();
        for (let i = 0; i < this.elCount(3); i++) {
          const aa = i * TAU / 3 + T * 0.7;
          this.drawDrop(g, s.x + Math.cos(aa) * rr, s.y + Math.sin(aa) * rr, 4.6, 2.2, aa, pal, ta * 0.85);
        }
      } else if (el === 'dark') {
        g.strokeStyle = pal.outer;
        g.lineWidth = 5 * t;
        g.globalAlpha = ta * 0.35;
        g.beginPath();
        g.arc(s.x + 3, s.y - 2, rr, 0, TAU);
        g.stroke();
        g.strokeStyle = pal.mid;
        g.lineWidth = 1.6;
        g.globalAlpha = ta * 0.5;
        g.beginPath();
        g.arc(s.x, s.y, rr * 0.92, -T * 0.8, -T * 0.8 + 4);
        g.stroke();
      } else if (el === 'poison') {
        for (let i = 0; i < this.elCount(4); i++) {
          const aa = i * TAU / 4 + T * 0.5;
          const x = s.x + Math.cos(aa) * rr, y = s.y + Math.sin(aa) * rr - Math.sin(T * 3 + i * 1.9) * 2;
          g.globalAlpha = ta * 0.6;
          g.strokeStyle = pal.mid;
          g.lineWidth = 1;
          g.beginPath(); g.arc(x, y, 2.2 + (i % 2), 0, TAU); g.stroke();
          g.globalAlpha = ta * 0.45;
          g.fillStyle = pal.core;
          g.beginPath(); g.arc(x - 0.7, y - 0.7, 0.7, 0, TAU); g.fill();
        }
      } else if (el === 'nature') {
        for (let i = 0; i < this.elCount(5); i++) {
          const aa = i * TAU / 5 + T * 0.6;
          g.save();
          g.translate(s.x + Math.cos(aa) * rr, s.y + Math.sin(aa) * rr);
          g.rotate(aa + Math.sin(T * 6 + i) * 0.5);
          g.globalAlpha = ta * 0.65;
          g.fillStyle = i % 2 ? pal.outer : pal.mid;
          g.beginPath(); g.ellipse(0, 0, 4.4, 1.7, 0, 0, TAU); g.fill();
          g.restore();
        }
      } else if (el === 'earth') {
        for (let i = 0; i < this.elCount(4); i++) {
          const aa = i * TAU / 4 + T * 0.25;
          this.drawElementAccent(g, s.x + Math.cos(aa) * rr, s.y + Math.sin(aa) * rr,
            3.2, aa, pal, T, i + s.x * 0.01, ta * 0.85);
        }
      } else if (el === 'steel') {
        g.globalAlpha = ta * 0.7;
        g.strokeStyle = pal.core;
        g.lineWidth = 1.2;
        for (let i = 0; i < this.elCount(4); i++) {
          const aa = i * TAU / 4 + T * 0.8;
          g.beginPath();
          g.moveTo(s.x + Math.cos(aa) * rr * 0.92, s.y + Math.sin(aa) * rr * 0.92);
          g.lineTo(s.x + Math.cos(aa) * rr * 1.1, s.y + Math.sin(aa) * rr * 1.1);
          g.stroke();
        }
      } else if (el === 'gold') {
        for (let i = 0; i < this.elCount(4); i++) {
          const aa = i * TAU / 4 - T * 0.4;
          const tw = 0.5 + 0.5 * Math.sin(T * 9 + i * 2.3);
          g.globalAlpha = ta * (0.3 + 0.4 * tw);
          g.fillStyle = pal.mid;
          g.beginPath(); g.arc(s.x + Math.cos(aa) * rr, s.y + Math.sin(aa) * rr, 2, 0, TAU); g.fill();
          this.drawCrossSparkle(g, s.x + Math.cos(aa) * rr, s.y + Math.sin(aa) * rr,
            3.4, pal, ta * (0.3 + 0.5 * tw), i);
        }
      } else if (el === 'blood') {
        for (let i = 0; i < this.elCount(4); i++) {
          const aa = i * TAU / 4 + T * 0.3;
          this.drawDrop(g, s.x + Math.cos(aa) * rr, s.y + Math.sin(aa) * rr + 2,
            4.4, 2.1, Math.PI / 2, pal, ta * 0.8);
        }
      }
      g.restore();
    }
    g.restore();
  }

  /** 打撃の衝撃星。叩いた一点からひびが放射する。 */
  drawStarRing(s, run) {
    const g = this.ctx;
    const t = s.life / s.maxLife;
    const p = 1 - t;
    const r = s.r * (0.5 + p * 0.7);
    g.save();
    g.globalAlpha = t * 0.8;
    g.strokeStyle = s.color;
    g.lineWidth = 2.5 * t + 1;
    g.beginPath();
    g.arc(s.x, s.y, r, 0, TAU);
    g.stroke();
    // ひび。8 方向にジグザグの放射線。
    g.lineWidth = 1.6;
    g.globalAlpha = t * 0.7;
    for (let i = 0; i < 8; i++) {
      const a = i * TAU / 8 + (s.seed || 0);
      g.beginPath();
      g.moveTo(s.x + Math.cos(a) * r * 0.2, s.y + Math.sin(a) * r * 0.2);
      g.lineTo(s.x + Math.cos(a + 0.12) * r * 0.6, s.y + Math.sin(a + 0.12) * r * 0.6);
      g.lineTo(s.x + Math.cos(a) * r, s.y + Math.sin(a) * r);
      g.stroke();
    }
    g.restore();
  }

  /** 氷結の六角陣。広がりながら縁に氷晶を立てる。 */
  drawNovaRing(s, run) {
    const g = this.ctx;
    const t = s.life / s.maxLife;
    const p = 1 - t;
    const r = (s.reach || 100) * p;
    g.save();
    g.globalAlpha = t * 0.75;
    g.strokeStyle = s.color;
    g.lineWidth = 2.5;
    g.beginPath();
    for (let i = 0; i <= 6; i++) {
      const a = i * TAU / 6 + run.t * 0.3;
      const x = s.x + Math.cos(a) * r, y = s.y + Math.sin(a) * r;
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.closePath();
    g.stroke();
    // 縁の氷晶。
    g.lineWidth = 1.4;
    g.globalAlpha = t * 0.6;
    for (let i = 0; i < 6; i++) {
      const a = i * TAU / 6 + run.t * 0.3;
      const x = s.x + Math.cos(a) * r, y = s.y + Math.sin(a) * r;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + Math.cos(a) * 7, y + Math.sin(a) * 7);
      g.stroke();
    }
    g.restore();
  }

  /** 吸引の収縮渦。外周から手元へ巻き込むらせん。 */
  drawInwardRing(s, run) {
    const g = this.ctx;
    const t = s.life / s.maxLife;
    const p = 1 - t;
    const reach = s.reach || 100;
    g.save();
    g.strokeStyle = s.color;
    g.lineCap = 'round';
    const turns = s.turns || 2;
    for (let arm = 0; arm < 3; arm++) {
      g.globalAlpha = t * (0.5 - arm * 0.12);
      g.lineWidth = 2.4 - arm * 0.6;
      g.beginPath();
      const steps = 40;
      for (let k = 0; k <= steps; k++) {
        const u = k / steps;
        const rad = reach * (1 - p) * (1 - u * 0.85) + 4;
        const a = (s.baseAim || 0) + arm * TAU / 3 + u * turns * TAU - run.t * 4;
        const x = s.x + Math.cos(a) * rad, y = s.y + Math.sin(a) * rad;
        if (k === 0) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.stroke();
    }
    g.restore();
  }

  /** 血刃の返り帯。斬った弧が手元へ戻って吸血する。 */
  drawReapRing(s, run) {
    const g = this.ctx;
    const t = s.life / s.maxLife;
    const p = 1 - t;
    const r = (s.reach || 100) * (1 - p * 0.8);
    g.save();
    g.strokeStyle = s.color;
    g.lineCap = 'round';
    g.globalAlpha = t * 0.6;
    g.lineWidth = 3 * t + 1;
    g.beginPath();
    g.arc(s.x, s.y, r, run.t * 2, run.t * 2 + 2.2);
    g.stroke();
    g.globalAlpha = t * 0.35;
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(s.x, s.y, r * 0.8, -run.t * 2, -run.t * 2 + 1.8);
    g.stroke();
    g.restore();
  }

  drawParticles(run) {
    const g = this.ctx;
    g.save();
    g.lineCap = 'round';
    for (const p of run.particles || []) {
      const t = clamp(p.life / (p.maxLife || 1), 0, 1);
      const r = Math.max(0.5, p.r * (0.6 + t * 0.4));
      const shape = p.shape || 'dot';
      const ang = Math.atan2(p.vy, p.vx);
      // 属性つきの粒は 3 層パレットで形を描き直す (色だけの粒にしない)。
      const ppal = p.el ? this.palFor(p.el, p.elSub || null) : null;
      // 火花と粒は光として、墨・破片・葉は紙に乗った色として描く。
      g.globalCompositeOperation = (shape === 'spark' || shape === 'dot') ? 'lighter' : 'source-over';
      // 加算の粒は彩度が浮きやすいので少しだけ落とし、ステージ色調に馴染ませる。
      g.globalAlpha = t * 0.78;
      g.fillStyle = p.color;

      if (shape === 'spark') {
        const sp = Math.hypot(p.vx, p.vy);
        const len = clamp(sp * 0.045, 3, 24);
        if (ppal && this.elLayers() >= 2) {
          // 火花は外 (outer) の太い線 + 芯 (core) の細い線の二重描き。
          g.strokeStyle = ppal.outer;
          g.lineWidth = Math.max(1.6, r * 1.5);
          g.globalAlpha = t * 0.45;
          g.beginPath();
          g.moveTo(p.x, p.y);
          g.lineTo(p.x - Math.cos(ang) * len, p.y - Math.sin(ang) * len);
          g.stroke();
          g.strokeStyle = ppal.core;
          g.globalAlpha = t * 0.9;
        } else {
          g.strokeStyle = p.color;
        }
        g.lineWidth = Math.max(1, r * 0.9);
        g.beginPath();
        g.moveTo(p.x, p.y);
        g.lineTo(p.x - Math.cos(ang) * len, p.y - Math.sin(ang) * len);
        g.stroke();
      } else if (shape === 'needle') {
      // 針本体。半径が小さいまま細い菱形だと白地で消える。長く伸ばし、
      // 墨の縁の銀の針に朱の糸を引いて、連射の扇が読めるようにする。
      const L = Math.max(24, r * 10), W = Math.max(3.4, r * 1.5);
      const threadC = el === 'none' ? '#b8381f' : pal.mid;
      g.globalAlpha = 0.9;
      g.strokeStyle = threadC; g.lineWidth = Math.max(2, r * 0.8); g.lineCap = 'round';
      g.beginPath();
      g.moveTo(-L * 0.82, 0);
      g.quadraticCurveTo(-L * 1.45, -W * 2.2, -L * 2.05, W * 0.7);
      g.stroke();
      g.globalAlpha = 1;
      g.fillStyle = el === 'none' ? '#e8ecf2' : pal.core;
      g.strokeStyle = '#1b2333'; g.lineWidth = 1.7; g.lineJoin = 'round';
      g.beginPath();
      g.moveTo(L, 0);
      g.quadraticCurveTo(L * 0.1, -W, -L * 0.85, -W * 0.42);
      g.quadraticCurveTo(-L, 0, -L * 0.85, W * 0.42);
      g.quadraticCurveTo(L * 0.1, W, L, 0);
      g.closePath(); g.fill(); g.stroke();
      // 針穴と芯の照り。
      g.fillStyle = '#1b2333';
      g.beginPath(); g.ellipse(-L * 0.68, 0, Math.max(2.6, r * 1.1), Math.max(1.1, r * 0.45), 0, 0, TAU); g.fill();
      g.globalAlpha = 0.85; g.strokeStyle = '#ffffff'; g.lineWidth = Math.max(1.2, r * 0.5);
      g.beginPath(); g.moveTo(-L * 0.35, -W * 0.28); g.lineTo(L * 0.72, -W * 0.1); g.stroke();
    } else if (shape === 'shard') {
        g.save();
        g.translate(p.x, p.y);
        g.rotate(ang + (p.life || 0) * 3);
        g.beginPath();
        g.moveTo(r * 1.7, 0);
        g.lineTo(-r, -r * 0.8);
        g.lineTo(-r * 0.35, 0);
        g.lineTo(-r, r * 0.8);
        g.closePath();
        g.fill();
        g.restore();
      } else if (shape === 'ink') {
        g.save();
        g.translate(p.x, p.y);
        g.rotate((p.rot || 0) + (p.life || 0) * 1.6);
        if (ppal) g.fillStyle = ppal.outer;
        g.beginPath();
        g.ellipse(0, 0, r * 1.15, r * (0.5 + 0.3 * Math.abs(Math.sin(p.x * 0.05 + p.life * 9))), 0, 0, TAU);
        g.fill();
        if (ppal && this.elLayers() >= 2) {
          // 闇の煙は内側に紫の渦を残す。
          g.globalAlpha = t * 0.5;
          g.strokeStyle = ppal.mid;
          g.lineWidth = Math.max(0.8, r * 0.3);
          g.beginPath();
          g.arc(0, 0, r * 0.6, (p.life || 0) * 3, (p.life || 0) * 3 + 3.8);
          g.stroke();
        }
        g.restore();
      } else if (shape === 'leaf') {
        g.save();
        g.translate(p.x, p.y);
        g.rotate(ang + Math.sin((p.life || 0) * 6 + p.x * 0.02) * 0.7);
        if (ppal) g.fillStyle = ppal.mid;
        g.beginPath();
        g.ellipse(0, 0, r * 1.5, r * 0.55, 0, 0, TAU);
        g.fill();
        if (ppal && this.elLayers() >= 3) {
          g.globalAlpha = t * 0.7;
          g.strokeStyle = ppal.core;
          g.lineWidth = 0.8;
          g.beginPath();
          g.moveTo(-r * 1.3, 0);
          g.lineTo(r * 1.3, 0);
          g.stroke();
        }
        g.restore();
      } else if (shape === 'gust') {
        // 風の粒は「流れる線」。速度の後ろへ波が旅する短い流線で描く。
        // 副属性があれば、その象徴 (光の十字など) が粒の先端に乗って
        // 流れに運ばれる (聖なる風のきらめき)。
        const sp = Math.hypot(p.vx, p.vy);
        const len = clamp(sp * 0.085 + 6, 8, 30);
        const wPal = ppal || { core: p.color, mid: p.color, outer: p.color, sub: null };
        const pts = this.windStreamPoints(p.x, p.y, ang + Math.PI, len,
          (p.rot || 0) * 7.3 + (p.maxLife || 0) * 3.1, run.t, { amp: len * 0.18, seg: 5 });
        this.strokeWindStream(g, pts, wPal, t * 0.8, Math.max(0.9, r * 0.55));
        if (p.elSub && this.elLayers() >= 3) {
          this.drawElementAccent(g, p.x, p.y, Math.max(1.6, r * 0.9), ang,
            this.palFor(p.elSub), run.t, (p.rot || 0) * 3.7, t * 0.85);
        }
      } else if (shape === 'bubble') {
        g.globalAlpha = t * 0.65;
        g.strokeStyle = ppal ? ppal.mid : p.color;
        g.lineWidth = 1;
        g.beginPath();
        g.arc(p.x, p.y, r, 0, TAU);
        g.stroke();
        g.globalAlpha = t * 0.45;
        g.beginPath();
        g.arc(p.x - r * 0.3, p.y - r * 0.3, r * 0.28, 0, TAU);
        g.fillStyle = ppal ? ppal.core : p.color;
        g.fill();
      } else if (shape === 'crystal') {
        if (ppal) {
          this.drawCrystal(g, p.x, p.y, r * 1.6, r * 0.75, ang + (p.life || 0) * 2.5, ppal, t * 0.9);
        } else {
          g.save();
          g.translate(p.x, p.y);
          g.rotate(ang + (p.life || 0) * 2.5);
          g.beginPath();
          g.moveTo(r * 1.5, 0);
          g.lineTo(0, -r * 0.7);
          g.lineTo(-r * 1.5, 0);
          g.lineTo(0, r * 0.7);
          g.closePath();
          g.fill();
          g.restore();
        }
      } else if (shape === 'ember') {
        if (ppal) {
          // 火の粉は小さな層状の炎として描く (丸い点にしない)。
          const flick = 0.75 + 0.25 * Math.sin(p.x * 0.1 + (p.life || 0) * 20);
          this.drawFlame(g, p.x, p.y + r * 0.6, r * 2.1 * flick, r * 0.85, -Math.PI / 2,
            ppal, t * 0.9, Math.sin((p.life || 0) * 12 + p.x * 0.05) * r * 0.3);
        } else {
          g.globalAlpha = t * (0.6 + 0.3 * Math.sin(p.x * 0.1 + (p.life || 0) * 20));
          g.beginPath();
          g.arc(p.x, p.y, r, 0, TAU);
          g.fill();
          g.globalAlpha = t * 0.4;
          g.strokeStyle = p.color;
          g.lineWidth = 1;
          g.beginPath();
          g.moveTo(p.x, p.y);
          g.lineTo(p.x - p.vx * 0.02, p.y - p.vy * 0.02);
          g.stroke();
        }
      } else if (shape === 'glyph') {
        g.save();
        g.translate(p.x, p.y);
        g.rotate(p.rot || 0);
        g.globalCompositeOperation = 'source-over';
        g.globalAlpha = t * 0.96;
        g.font = `900 ${Math.max(11, r * 2.1)}px sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillStyle = p.color;
        g.fillText(p.char || '', 0, 0);
        g.restore();
      } else if (shape === 'smoke') {
        if (ppal) g.fillStyle = ppal.outer;
        g.globalAlpha = t * 0.32;
        g.beginPath();
        g.ellipse(p.x, p.y, r * (1.8 - t * 0.6), r * (1.2 - t * 0.3), ang, 0, TAU);
        g.fill();
        if (ppal && this.elLayers() >= 2) {
          g.globalAlpha = t * 0.4;
          g.strokeStyle = ppal.mid;
          g.lineWidth = Math.max(0.8, r * 0.25);
          g.beginPath();
          g.arc(p.x, p.y, r * 0.8, (p.life || 0) * 2.5, (p.life || 0) * 2.5 + 3.6);
          g.stroke();
        }
      } else if (ppal) {
        // 属性つきの丸粒も 3 層 (縁→体→芯) で描く。
        g.globalAlpha = t * 0.4;
        g.fillStyle = ppal.outer;
        g.beginPath();
        g.arc(p.x, p.y, r * 1.5, 0, TAU);
        g.fill();
        g.globalAlpha = t * 0.8;
        g.fillStyle = ppal.mid;
        g.beginPath();
        g.arc(p.x, p.y, r, 0, TAU);
        g.fill();
        if (this.elLayers() >= 3) {
          g.globalAlpha = t * 0.9;
          g.fillStyle = ppal.core;
          g.beginPath();
          g.arc(p.x - r * 0.25, p.y - r * 0.25, r * 0.4, 0, TAU);
          g.fill();
        }
      } else {
        g.beginPath();
        g.arc(p.x, p.y, r, 0, TAU);
        g.fill();
      }
    }
    g.restore();
  }

  drawBossBursts(run) {
    const g = this.ctx;
    for (const fx of run.bossBursts || []) {
      const t = 1 - fx.life / fx.maxLife;
      const radius = 28 + t * Math.max(this.w, this.h) * 0.72;
      g.save();
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = (1 - t) * 0.75;
      const glow = g.createRadialGradient(fx.x, fx.y, 0, fx.x, fx.y, radius);
      glow.addColorStop(0, 'rgba(255,250,222,.95)');
      glow.addColorStop(.12, fx.color);
      glow.addColorStop(.48, 'rgba(224,138,61,.35)');
      glow.addColorStop(1, 'rgba(224,138,61,0)');
      g.fillStyle = glow;
      g.beginPath(); g.arc(fx.x, fx.y, radius, 0, TAU); g.fill();
      g.globalAlpha = (1 - t) * .9;
      g.strokeStyle = '#ffe7a1';
      g.lineWidth = 8 * (1 - t) + 1;
      g.beginPath(); g.arc(fx.x, fx.y, 20 + t * radius * .72, 0, TAU); g.stroke();
      // 放射状の光条を一斉に走らせる。
      g.globalAlpha = (1 - t) * .7;
      g.strokeStyle = '#fff4cc'; g.lineWidth = 2;
      for (let i = 0; i < 20; i++) {
        const a = i * TAU / 20 + .12;
        const inner = 34 + t * radius * .35;
        const outer = inner + 18 + (i % 4) * 8;
        g.beginPath();
        g.moveTo(fx.x + Math.cos(a) * inner, fx.y + Math.sin(a) * inner);
        g.lineTo(fx.x + Math.cos(a) * outer, fx.y + Math.sin(a) * outer);
        g.stroke();
      }
      g.restore();
    }
  }

  /**
   * 墨の玉の質感。紙を抜く白い縁 → 体 → 下側の陰と上側の照り → 筆の毛 → 墨の縁。
   * ベタ塗りの丸をそのまま置くより、置かれている感が出る。
   * @param {CanvasRenderingContext2D} g
   * @param {number} x 中心
   * @param {number} y
   * @param {number} r 半径
   * @param {string} col 体の色
   * @param {{seed?:number, halo?:number, alpha?:number, shade?:number}} [opt]
   *   seed … 筆の毛の位相。個体で固定する (ちらつかない)。
   */
  inkBlob(g, x, y, r, col, opt = {}) {
    const seed = opt.seed || 0;
    g.save();
    g.translate(x, y);
    // 紙を抜く白い縁。紙地に沈まないように。
    g.globalAlpha = 0.95;
    g.fillStyle = 'rgba(255, 253, 247, .95)';
    g.beginPath();
    g.arc(0, 0, r + (opt.halo ?? 2.6), 0, TAU);
    g.fill();
    // 体。
    g.globalAlpha = opt.alpha ?? 1;
    g.fillStyle = col;
    g.beginPath();
    g.arc(0, 0, r, 0, TAU);
    g.fill();
    // 陰と照り。体の内側にだけ乗せる。
    g.save();
    g.beginPath();
    g.arc(0, 0, r, 0, TAU);
    g.clip();
    g.globalAlpha = (opt.shade ?? 0.2);
    g.fillStyle = '#1c2331';
    g.beginPath();
    g.arc(r * 0.24, r * 0.3, r * 0.98, 0, TAU);
    g.fill();
    g.globalAlpha = 0.3;
    g.fillStyle = 'rgba(255, 253, 247, .55)';
    g.beginPath();
    g.arc(-r * 0.3, -r * 0.34, r * 0.58, 0, TAU);
    g.fill();
    // 墨の溜まりと抜け (1.80)。ベタ塗りの面に濃淡のムラを持たせる。
    // 計画は inkPlan がシードから決定的に作るので、個体ごとに固定される。
    const plan = inkPlan(seed, r);
    const dk = this.decor;
    const pools = dk === 'off' ? [] : dk === 'reduced' ? plan.pools.slice(0, 3) : plan.pools;
    for (const p of pools) {
      g.globalAlpha = p.a;
      g.fillStyle = '#141a26';
      g.beginPath();
      g.arc(p.dx, p.dy, p.rr, 0, TAU);
      g.fill();
    }
    if (dk === 'full') {
      for (const f of plan.flecks) {
        g.globalAlpha = f.a;
        g.fillStyle = '#fffdf7';
        g.beginPath();
        g.arc(f.dx, f.dy, f.rr, 0, TAU);
        g.fill();
      }
    }
    g.restore();
    // 筆の毛。縁の内側に短い弧を 4 本 (個体で位相を固定)。
    g.globalAlpha = 0.32;
    g.strokeStyle = 'rgba(28, 35, 49, .55)';
    g.lineWidth = 1;
    for (let i = 0; i < 4; i++) {
      const a = seed * 2.13 + i * 1.63;
      g.beginPath();
      g.arc(0, 0, r * 0.82, a, a + 0.46);
      g.stroke();
    }
    // 墨の縁 (1.80)。均一な円弧ではなく、筆の入り (左下) で太く
    // 抜け (右上) で細く、ところどころかすれる分割弧で引く。
    // 装飾 off では従来の一筆の輪郭に倒す。
    if (dk === 'off') {
      g.globalAlpha = 1;
      g.strokeStyle = 'rgba(28, 35, 49, .78)';
      g.lineWidth = 1.6;
      g.beginPath();
      g.arc(0, 0, r, 0, TAU);
      g.stroke();
    } else {
      const segs = dk === 'reduced'
        ? plan.outline.filter((_, i) => i % 2 === 0)
        : plan.outline;
      g.strokeStyle = 'rgba(28, 35, 49, 1)';
      g.lineCap = 'round';
      for (const sgm of segs) {
        g.globalAlpha = sgm.a;
        g.lineWidth = 1.6 * sgm.w;
        g.beginPath();
        g.arc(0, 0, r, sgm.a0, sgm.a1);
        g.stroke();
      }
      g.lineCap = 'butt';
    }
    g.restore();
  }

  /**
   * 目。白目 + 瞳 (look の方向へ寄せる) + 照りの点。
   * @param {number} x 白目の中心
   * @param {number} y
   * @param {number} er 白目の半径
   * @param {number} lookA 瞳が向く角度
   * @param {{wide?:number, drowsy?:boolean}} [opt]
   */
  inkEye(g, x, y, er, lookA, opt = {}) {
    g.save();
    g.translate(x, y);
    // まぶた。drowsy なら細い目。
    g.globalAlpha = 1;
    g.fillStyle = '#fdfbf4';
    g.beginPath();
    if (opt.drowsy) {
      g.ellipse(0, 0, er, er * 0.4, 0, 0, TAU);
    } else {
      g.arc(0, 0, er * (opt.wide ?? 1), 0, TAU);
    }
    g.fill();
    g.strokeStyle = 'rgba(28, 35, 49, .55)';
    g.lineWidth = 1;
    g.stroke();
    // 瞳。
    const px = Math.cos(lookA) * er * 0.32, py = Math.sin(lookA) * er * 0.32;
    g.fillStyle = '#1c2331';
    g.beginPath();
    g.arc(px, py, er * 0.46, 0, TAU);
    g.fill();
    // 照り。瞳の左上の一点。生き物らしさの核。
    g.fillStyle = '#fdfbf4';
    g.beginPath();
    g.arc(px - er * 0.16, py - er * 0.18, er * 0.15, 0, TAU);
    g.fill();
    g.restore();
  }

  drawEnemies(run) {
    const g = this.ctx;
    for (const e of run.enemies) {
      if (e.spawned < 1) continue;
      const a = (e.alpha ?? 1) * clamp(e.spawned, 0, 1) * (e.burrowed ? 0.25 : 1);
      g.globalAlpha = a;

      // 足元の影 (事前描画スプライト)。紙の上に個体が「置かれている」ことを示す。
      // 1.79: 光は左上から差すので、影は右下へずらす (画面全体で統一)。
      // 霊系は浮いているので、影は上下動に合わせて小さく・薄く揺れる。
      {
        let shScale = 1, shAlpha = 0.5;
        if (e.def.ai === 'wraith' || e.def.ai === 'ghost') {
          const hov = 0.5 + 0.5 * Math.sin(run.t * 2.1 + e.uid * 1.3);
          shScale = 1 - hov * 0.22;
          shAlpha = 0.5 * (0.72 + hov * 0.28);
        }
        this.drawSoftShadow(g, e.x + e.r * 0.22, e.y + e.r * 0.86,
          e.r * 1.05 * shScale, e.r * 0.38 * shScale, shAlpha * a);
      }

      // 出現中は外へ広がる破線の輪。湧いたことが一目で分かる。
      if (e.spawned < 1) {
        const st = clamp(e.spawned, 0, 1);
        g.globalAlpha = (1 - st) * 0.8;
        g.strokeStyle = e.def.color;
        g.lineWidth = 2;
        g.setLineDash([4, 5]);
        g.lineDashOffset = -run.t * 26;
        g.beginPath();
        g.arc(e.x, e.y, e.r * (1 + (1 - st) * 2.2), 0, TAU);
        g.stroke();
        g.setLineDash([]);
        g.globalAlpha = a;
      }

      // ボスは常に薄い金の環をまとう。
      if (e.boss) {
        const pulse = 0.5 + 0.5 * Math.sin(run.t * 2.6);
        g.globalAlpha = a * (0.16 + pulse * 0.1);
        g.strokeStyle = '#e0a23a';
        g.lineWidth = 2.5;
        g.beginPath();
        g.arc(e.x, e.y, e.r + 11 + pulse * 4, 0, TAU);
        g.stroke();
        g.globalAlpha = a;
      }

      // 状態異常のオーラ。燃えている・凍っているが、色だけでなく形で分かる。
      this.drawEnemyAura(g, e, run);

      // 突進の予兆。止まって狙っている間だけ、薄い朱の線を引く。
      if (e.charging > 0) {
        g.save();
        g.globalAlpha = a * (0.28 + 0.18 * Math.sin(run.t * 20));
        g.strokeStyle = '#c1432b';
        g.lineWidth = 2;
        g.setLineDash([5, 6]);
        g.beginPath();
        g.moveTo(e.x, e.y);
        g.lineTo(e.x + Math.cos(e.face) * (e.r + 96), e.y + Math.sin(e.face) * (e.r + 96));
        g.stroke();
        g.setLineDash([]);
        g.restore();
      }

      // 光過敏配慮: 点滅抑制時は真っ白でなく紙色の明るいトーンに留める。
      const col = e.flash > 0.05 ? (run.reduceFlash ? '#efe6d8' : '#ffffff') : e.def.color;
      // 紙地に輪郭。塗りだけでは明るい地で溶ける。
      // 輪郭は敵の大きさで太さを変え、小さい敵でも地に溶けないようにする。
      g.strokeStyle = 'rgba(24, 29, 41, .62)';
      g.lineWidth = e.r >= 26 ? 2.3 : 1.8;
      g.lineJoin = 'round';
      g.save();
      // 被弾の瞬間は小さく跳ねる。当たった手応えを形にする。
      const fl = clamp(e.flash || 0, 0, 1);
      const jit = fl * (run.reduceFlash ? 0.8 : 1.6);
      g.translate(
        e.x + Math.sin(run.t * 72 + e.uid) * jit,
        e.y + Math.cos(run.t * 61 + e.uid) * jit,
      );
      // 潰れは一撃の向き (e.squashA) に沿わせる (1.78)。当たった方向へ
      // 伸び、直交方向へ潰れる — 「どこから、どれだけ強く」当たったかが
      // 形で読める。一様な拡大だけだった旧描画からの変更。
      // reduceFlash では変形量そのものも弱める。
      const sq = run.reduceFlash ? 0.55 : 1;
      const sa = e.squashA || 0;
      g.rotate(sa);
      g.scale((1 + fl * 0.05) * (1 + fl * 0.17 * sq), (1 + fl * 0.05) * (1 - fl * 0.13 * sq));
      g.rotate(-sa);

      const enemyCell = { bat: 0, slime: 1, skeleton: 2, ghost: 3, goblin: 4, shooter: 5, mole: 6, brush: 7 }[e.def.id];
      const enemyCell2 = { swarm: 0, brute: 1, wraith: 2, inkfiend: 3, rhymer: 4, golem: 5 }[e.def.id];
      const bossCell = { mid_boar:0,mid_treant:1,mid_grave:2,mid_knight:3,mid_wraith:4,mid_demon:5,mid_scribe:6,mid_rhyme:7,mid_origin:8,mid_moss:9,mid_bamboo:10,mid_mirror:11,mid_dry:12,mid_lantern:13,mid_mist:14,mid_bloom:15,mid_moon:16,mid_quiet:17,mid_garden:18,boss_slime:19 }[e.def.id];
      const finalCell = { boss_slime:0,boss_dragon:1,boss_lich:2,boss_demon:3,boss_scribe:4,boss_word:5 }[e.def.id];
      const enemyImg = finalCell != null && e.def.id !== 'boss_slime' ? this._finalBossImg
        : bossCell != null ? this._bossImg
        : enemyCell != null ? this._enemyImg : this._enemyImg2;
      const cell = (finalCell != null && e.def.id !== 'boss_slime') ? finalCell : bossCell ?? enemyCell ?? enemyCell2;
      const cols = enemyImg === this._bossImg ? 5 : enemyImg === this._finalBossImg || enemyImg === this._enemyImg2 ? 3 : 4;
      if (enemyImg && cell != null) {
        const eh = e.r * 3.2, ew = eh;
        const bob = Math.sin(run.t * 6 + e.uid * 2.1) * e.r * 0.12;
        g.drawImage(enemyImg, (cell % cols) * 256, Math.floor(cell / cols) * 256, 256, 256,
          -ew / 2, -eh + e.r + bob, ew, eh);
        if (e.flash > 0.05) {
          g.globalAlpha *= 0.35;
          g.fillStyle = '#b8332b';
          g.beginPath(); g.ellipse(0, -eh * 0.45, ew * 0.3, eh * 0.42, 0, 0, TAU); g.fill();
        }
      } else switch (e.def.ai) {
        case 'shooter':
          g.rotate(e.face);
          g.fillStyle = col;
          g.beginPath();
          g.moveTo(e.r * 1.3, 0);
          g.lineTo(-e.r, -e.r * 0.9);
          g.lineTo(-e.r, e.r * 0.9);
          g.closePath();
          g.fill();
          g.stroke();
          // 砲身の線と、内側の照り。筒の向きが読める。
          g.globalAlpha = 0.5;
          g.strokeStyle = 'rgba(28, 35, 49, .7)';
          g.lineWidth = 1.2;
          g.beginPath();
          g.moveTo(-e.r * 0.2, -e.r * 0.34);
          g.lineTo(e.r * 0.95, -e.r * 0.34);
          g.moveTo(-e.r * 0.2, e.r * 0.34);
          g.lineTo(e.r * 0.95, e.r * 0.34);
          g.stroke();
          g.globalAlpha = 0.3;
          g.fillStyle = '#fdfbf4';
          g.beginPath();
          g.ellipse(-e.r * 0.18, -e.r * 0.42, e.r * 0.5, e.r * 0.16, -0.2, 0, TAU);
          g.fill();
          break;
        case 'charger':
        case 'boss': {
          g.rotate(e.face);
          const rr = e.r;
          g.fillStyle = col;
          polyPath(g, 6, rr, rr * 0.78);
          g.fill();
          g.stroke();
          // 墨の溜まり (1.80)。甲羅の面にも濃淡のムラを入れる。
          if (this.decor !== 'off') {
            const plan = inkPlan(e.uid * 0.61, rr);
            g.save();
            polyPath(g, 6, rr, rr * 0.78);
            g.clip();
            for (const p of plan.pools) {
              g.globalAlpha = p.a;
              g.fillStyle = '#141a26';
              g.beginPath();
              g.arc(p.dx, p.dy, p.rr, 0, TAU);
              g.fill();
            }
            g.restore();
            g.globalAlpha = a;
          }
          // 内側にもう一枚。棘の生きた甲羅のように見せる。
          g.globalAlpha = 0.4;
          g.strokeStyle = 'rgba(28, 35, 49, .65)';
          g.lineWidth = 1.1;
          polyPath(g, 6, rr * 0.66, rr * 0.5);
          g.stroke();
          // 甲羅の照り。上側に薄い紙色。
          g.globalAlpha = 0.32;
          g.fillStyle = '#fdfbf4';
          g.beginPath();
          g.ellipse(-rr * 0.2, -rr * 0.42, rr * 0.52, rr * 0.2, -0.35, 0, TAU);
          g.fill();
          break;
        }
        case 'wraith':
        case 'ghost':
          g.rotate(e.face + Math.PI / 2);
          g.fillStyle = col;
          g.beginPath();
          g.moveTo(0, -e.r * 1.5);
          g.lineTo(e.r, 0);
          g.lineTo(0, e.r * 1.1);
          g.lineTo(-e.r, 0);
          g.closePath();
          g.fill();
          g.stroke();
          // 裾の揺らぎ。霊の体は末端がほどける。
          g.globalAlpha = 0.45;
          g.strokeStyle = 'rgba(28, 35, 49, .5)';
          g.lineWidth = 1.1;
          for (let i = -1; i <= 1; i++) {
            g.beginPath();
            g.moveTo(i * e.r * 0.34, e.r * 1.05);
            g.quadraticCurveTo(
              i * e.r * 0.5, e.r * 1.4 + Math.sin(run.t * 7 + i + e.uid) * 1.6,
              i * e.r * 0.2, e.r * 1.62);
            g.stroke();
          }
          g.globalAlpha = 0.3;
          g.fillStyle = '#fdfbf4';
          g.beginPath();
          g.ellipse(0, -e.r * 0.5, e.r * 0.26, e.r * 0.5, 0, 0, TAU);
          g.fill();
          break;
        default: {
          const sq = e.def.wobble ? 1 + Math.sin(e.wob) * 0.09 : 1;
          this.inkBlob(g, 0, 0, e.r * sq, col, { seed: e.uid * 0.37, halo: 2.2 });
        }
      }
      g.restore();

      // 炎上は体の上にも炎を立てる。足元だけだとスプライトに隠れて
      // 燃えているかどうか判別できない (3.04)。
      if (e.burn > 0) {
        const pal = this.palFor('fire');
        const baseY = e.y + e.r * 0.85;
        const n = this.elCount(5);
        for (let i = 0; i < n; i++) {
          const fx = e.x + (i / Math.max(1, n - 1) - 0.5) * e.r * 1.7
            + Math.sin(e.uid * 3.1 + i * 1.93) * e.r * 0.18;
          const sway = Math.sin(run.t * 14 + i * 2.3 + e.uid) * e.r * 0.22;
          this.drawFlame(g, fx, baseY, e.r * (1.9 + (i % 3) * 0.45), e.r * 0.42,
            -Math.PI / 2, pal, a * 0.92, sway);
        }
        // 火の粉。頭上まで上がって消える。
        g.save();
        g.fillStyle = pal.core;
        for (let i = 0; i < this.elCount(4); i++) {
          const ph = (run.t * 1.5 + i / 4 + (e.uid % 5) * 0.11) % 1;
          g.globalAlpha = a * 0.85 * (1 - ph);
          g.beginPath();
          g.arc(e.x + Math.sin(e.uid * 2 + i * 2.4) * e.r * 0.8,
            baseY - ph * e.r * 3.1, 2.2 * (1 - ph * 0.5), 0, TAU);
          g.fill();
        }
        g.restore();
      }

      // 目・眉の上描きは全廃 (2.86)。イラスト自体の目だけ残す。

      // 状態異常の印。色の点だけだと意味が読めないので、一字を添える。
      const marks = [];
      if (e.burn > 0) marks.push(['#cf4a12', '燃']);
      if (e.poison > 0) marks.push(['#3f7d24', '毒']);
      if (e.chill > 0) marks.push(['#1b6ca8', '氷']);
      if (e.freeze > 0) marks.push(['#155e94', '凍']);
      if (e.stun > 0) marks.push(['#b8860b', '痺']);
      for (let i = 0; i < marks.length; i++) {
        const [c, glyph] = marks[i];
        const mx = e.x - e.r + i * 11;
        const my = e.y - e.r - 7;
        g.globalAlpha = 0.45 + 0.4 * Math.abs(Math.sin(e.t * 8 + i));
        g.fillStyle = '#fffdf7';
        g.beginPath();
        g.arc(mx, my, 5.2, 0, TAU);
        g.fill();
        g.fillStyle = c;
        g.font = '700 7px "Hiragino Sans", "Noto Sans JP", system-ui, sans-serif';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(glyph, mx, my + 0.5);
      }
      g.globalAlpha = 1;

      // 傷ついた通常敵には、頭上の文と被らない位置に細い HP バー。
      if (!e.boss && e.hp < e.maxHp && dist2(e.x, e.y, run.player.x, run.player.y) < 260 * 260) {
        const bw = Math.max(20, e.r * 2);
        const hpk = clamp(e.hp / e.maxHp, 0, 1);
        g.globalAlpha = a * 0.5;
        g.fillStyle = 'rgba(74,56,28,.28)';
        g.fillRect(e.x - bw / 2, e.y + e.r + 5, bw, 2.4);
        g.fillStyle = hpk > 0.5 ? '#3f7d24' : hpk > 0.25 ? '#c2870a' : '#b8332b';
        g.fillRect(e.x - bw / 2, e.y + e.r + 5, bw * hpk, 2.4);
      }

      // ボス HP バー。
      if (e.boss) {
        // スプライト頭上 (札の下) に置く。体の上に重ねない。
        // 画面端ではバーごと切れないよう画面内へ寄せる (体自体は世界座標のまま)。
        const w = e.r * 2.2;
        const by = e.y - e.r * 2.2 - 12;
        const vw = this.w / (this.zoom || 1);
        const lo = this.camX + w / 2 + 6;
        const hi = this.camX + vw - w / 2 - 6;
        const bx = hi > lo ? clamp(e.x, lo, hi) : e.x;
        g.fillStyle = 'rgba(74,56,28,.22)';
        g.fillRect(bx - w / 2, by, w, 4);
        g.fillStyle = '#b8332b';
        g.fillRect(bx - w / 2, by, w * clamp(e.hp / e.maxHp, 0, 1), 4);
      }

    }
    g.globalAlpha = 1;

    // 文の札は、体の上から別の工程で描く。敵の体に札が隠れない。
    // 近い敵から順に置き、重なる札は省く (群れても読める札だけが残る)。
    this.drawEnemySentences(run);
  }

  /**
   * 見えている敵の文の札を、近い順にまとめて描く。
   * 札どうしが重なると読めなくなるので、先に置いた札と重なるものは省く。
   * 画面が狭い (電話の縦) ときは、出す枚数と範囲を絞る。
   */
  drawEnemySentences(run) {
    const p = run.player;
    const vw = this.w / (this.zoom || 1);
    const range = clamp(vw * 0.55, 320, 440);
    const list = [];
    for (const e of run.enemies) {
      if (e.spawned < 1 || !e.words || !e.words.length) continue;
      const d = Math.hypot(e.x - p.x, e.y - p.y);
      const always = e.boss || e.midBoss;
      if (!always && d > range) continue;
      list.push({ e, d: e.boss ? -2 : e.midBoss ? -1 : d });
    }
    if (!list.length) return;
    list.sort((a, b) => a.d - b.d);
    this._tagRects = [];
    // 札は多く出すと群れで読めなくなる。いま攻撃している敵 (最寄り) を
    // 含めて数枚だけ。ボス・中ボスは必ず出す。
    const maxTags = 3;
    this._tagTarget = run.nearestEnemy?.(p.x, p.y) || null;
    let drawn = 0;
    for (let i = 0; i < list.length && drawn < maxTags; i++) {
      if (this.drawEnemySentence(list[i].e, run) !== false) drawn++;
    }
    this._tagTarget = null;
  }

  /**
   * 状態異常を、色ではなく形で見せる。
   *   燃 = 揺れる炎の舌 / 毒 = 浮かぶ泡 / 氷 = 霜の結晶 / 凍 = 氷の膜
   *   痺 = 走る電気 / 不成文 = ひび割れ
   * 乱数は使わず、e.uid と run.t で決めるので毎フレーム同じ形が動く。
   */
  drawEnemyAura(g, e, run) {
    const a = clamp((e.alpha ?? 1) * clamp(e.spawned, 0, 1), 0, 1);
    if (a <= 0.01) return;
    const t = run.t;
    g.save();
    g.globalAlpha = a;

    if (e.burn > 0) {
      // 燃焼は足元から立つ層状の炎 (弾・斬撃と同じ炎の言語)。
      const pal = this.palFor('fire');
      const n = this.elCount(4);
      const baseY = e.y + e.r * 0.75;
      for (let i = 0; i < n; i++) {
        const fx = e.x + Math.sin(e.uid * 3.1 + i * 1.93) * e.r * 0.75;
        const sway = Math.sin(t * 13 + i * 2.1 + e.uid) * e.r * 0.16;
        this.drawFlame(g, fx, baseY, e.r * (0.85 + (i % 3) * 0.22), e.r * 0.3,
          -Math.PI / 2, pal, a * 0.85, sway);
      }
      g.save();
      g.fillStyle = pal.core;
      for (let i = 0; i < this.elCount(3); i++) {
        const ph = (t * 1.3 + i / 3 + (e.uid % 5) * 0.11) % 1;
        g.globalAlpha = a * 0.7 * (1 - ph);
        g.beginPath();
        g.arc(e.x + Math.sin(e.uid * 2 + i * 2.4) * e.r * 0.6, baseY - ph * e.r * 1.7,
          1.6 * (1 - ph * 0.5), 0, TAU);
        g.fill();
      }
      g.restore();
    }

    if (e.poison > 0) {
      // 毒は上昇する泡と足元の緑の霧。
      const pal = this.palFor('poison');
      g.globalAlpha = a * 0.3;
      g.fillStyle = pal.outer;
      g.beginPath();
      g.ellipse(e.x, e.y + e.r * 0.8, e.r * 1.05, e.r * 0.38, 0, 0, TAU);
      g.fill();
      const n = this.elCount(4);
      for (let i = 0; i < n; i++) {
        const ph = (t * 0.8 + i / Math.max(1, n) + (e.uid % 4) * 0.13) % 1;
        const bx = e.x + Math.sin(e.uid * 1.7 + i * 2.3) * e.r * 0.8;
        const by = e.y + e.r * 0.6 - ph * e.r * 1.5;
        g.globalAlpha = a * 0.6 * (1 - ph * 0.5);
        g.strokeStyle = pal.mid;
        g.lineWidth = 1;
        g.beginPath(); g.arc(bx, by, 2 + ph * 2.2, 0, TAU); g.stroke();
        g.globalAlpha = a * 0.45 * (1 - ph * 0.5);
        g.fillStyle = pal.core;
        g.beginPath(); g.arc(bx - 0.8, by - 0.8, 0.8, 0, TAU); g.fill();
      }
    }

    if (e.chill > 0) {
      // 冷気は霜の膜 + 角張った結晶。
      const pal = this.palFor('ice');
      g.globalAlpha = a * 0.26;
      g.fillStyle = pal.mid;
      g.beginPath();
      g.ellipse(e.x, e.y, e.r * 1.12, e.r * 1.05, 0, 0, TAU);
      g.fill();
      for (let i = 0; i < this.elCount(4); i++) {
        const ang = t * 0.6 + i * TAU / 4 + e.uid;
        const x = e.x + Math.cos(ang) * e.r * 0.92;
        const y = e.y + Math.sin(ang) * e.r * 0.92;
        this.drawCrystal(g, x, y, e.r * 0.28, e.r * 0.1, ang + 0.5, pal, a * 0.7);
      }
      if (this.elLayers() >= 3) {
        this.drawCrossSparkle(g, e.x + e.r * 0.5, e.y - e.r * 0.6, e.r * 0.2, pal,
          a * (0.4 + 0.25 * Math.sin(t * 6 + e.uid)), t);
      }
    }

    if (e.freeze > 0) {
      // 凍結は氷の膜 (淡シアン) + 外周の結晶。輪郭だけだった旧描画から層化。
      const pal = this.palFor('ice');
      g.globalAlpha = a * 0.3;
      g.fillStyle = pal.outer;
      g.beginPath();
      const n = 8;
      for (let i = 0; i <= n; i++) {
        const ang = i / n * TAU;
        const rr = e.r * (1.28 + 0.05 * Math.sin(i * 3.3 + e.uid));
        const x = e.x + Math.cos(ang) * rr;
        const y = e.y + Math.sin(ang) * rr;
        if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.closePath();
      g.fill();
      g.globalAlpha = a * 0.35;
      g.fillStyle = pal.mid;
      g.beginPath();
      g.ellipse(e.x, e.y, e.r * 1.02, e.r * 0.95, 0, 0, TAU);
      g.fill();
      for (let i = 0; i < this.elCount(3); i++) {
        const ang = i * 2.1 + e.uid;
        this.drawCrystal(g, e.x + Math.cos(ang) * e.r * 0.9, e.y + Math.sin(ang) * e.r * 0.85,
          e.r * 0.34, e.r * 0.12, ang + 0.6, pal, a * 0.85);
      }
    }

    if (e.stun > 0) {
      // 感電/気絶は小稲妻がバチバチ走る。点滅は flashK で抑制する。
      const pal = this.palFor('thunder');
      const fk = 0.6 + 0.4 * Math.sin(t * 30 + e.uid * 2) * this.flashK;
      const n = this.elCount(4);
      for (let i = 0; i < n; i++) {
        const ang = Math.floor(t * 7) * 0.7 + i * 1.6 + e.uid;
        const x0 = e.x + Math.cos(ang) * e.r * 0.8, y0 = e.y + Math.sin(ang) * e.r * 0.8;
        this.strokeBolt(g, x0, y0,
          x0 + Math.cos(ang + 0.4) * e.r * 0.6, y0 + Math.sin(ang + 0.4) * e.r * 0.6,
          pal, a * 0.8 * fk, e.uid * 0.31 + Math.floor(t * 7) + i * 5, 1.1);
      }
    }

    if (e.broken) {
      g.globalAlpha = a * 0.55;
      g.strokeStyle = 'rgba(28, 35, 49, .64)';
      g.lineWidth = 1.2;
      for (let i = 0; i < 2; i++) {
        const ang = i * 1.9 + e.uid * 0.3;
        g.beginPath();
        g.moveTo(e.x + Math.cos(ang) * e.r * 0.9, e.y + Math.sin(ang) * e.r * 0.9);
        g.lineTo(e.x + Math.cos(ang + 0.5) * e.r * 0.35, e.y + Math.sin(ang + 0.5) * e.r * 0.35);
        g.lineTo(e.x + Math.cos(ang + 0.9) * e.r * 0.15, e.y + Math.sin(ang + 0.9) * e.r * 0.15);
        g.stroke();
      }
    }
    g.restore();
  }

  /**
   * 敵が持つ文を、頭上の「紙札」に描く。斬られるたびに短くなっていく。
   * 崩れた敵は札が破れて「不成文」と出る。
   *
   * 言葉そのものが敵の正体なので、ただの小さい文字ではなく、
   * 墨で書いた札として見せる。遠くの敵は省略し、近い敵ほど大きく読める。
   */
  drawEnemySentence(e, run) {
    if (!e.words || !e.words.length) return false;

    const g = this.ctx;
    const text = e.words.join('');
    const size = e.boss ? 19 : e.midBoss ? 16 : 13;
    const font = (px) => `800 ${px}px "Hiragino Sans", "Noto Sans JP", system-ui, sans-serif`;
    g.save();

    // 突進の予備動作。赤い輪で「来る」ことを先に伝える。
    if (e.windup > 0 || e.charging > 0) {
      g.globalAlpha = e.windup > 0 ? 0.85 : 0.5;
      g.strokeStyle = '#c1432b';
      g.lineWidth = 2.2;
      g.beginPath();
      g.arc(e.x, e.y, e.r + 7 + Math.sin(e.t * 18) * 1.5, 0, TAU);
      g.stroke();
      g.globalAlpha = 1;
    }

    const padX = size * 0.34;
    const padY = size * 0.2;
    const tw = Math.max(size + padX * 2, text.length * size * 1.02 + padX * 2);
    const th = size + padY * 2;
    // スプライトは足元基準で高さ e.r*3.2 (頭は e.y-2.2e.r)。札は頭の上に置く。
    // ボスは HP バーの分だけさらに上げる。
    let tagY = e.y - e.r * 2.2 - (e.boss ? 20 : 8) - th / 2;
    // 画面上端では札ごと切れないよう下へ寄せる。
    tagY = Math.max(tagY, (this.camY || 0) + th / 2 + 6);
    // 札がプレイヤーの体に重なると、自機が見えなくなる。そのときは
    // 敵の下側へ回す (糸は下向きにつなぎ直す)。
    const pl = run.player;
    // 自機は立ち絵全体 (頭から足まで) を避ける。当たり判定の半径だけ見ると
    // 札が頭と体にかぶって自機が見えなくなる。札は自機より後ろに描かれるが、
    // 重なった札自体が視界を塞ぐので、避けられない札は下の判定で省く。
    const plTop = pl.y - pl.r * 3.50;
    const plBottom = pl.y + pl.r * 1.12;
    const coversPlayer = (cy, cx = e.x) => Math.abs(pl.x - cx) < tw / 2 + pl.r * 1.3 + 4
      && cy + th / 2 > plTop - 4 && cy - th / 2 < plBottom + 4;
    let belowTag = false;
    if (coversPlayer(tagY)) {
      const below = e.y + e.r + 10 + th / 2;
      if (!coversPlayer(below)) { tagY = below; belowTag = true; }
    }
    // 画面下端でも札ごと切れないよう上へ寄せる (下側へ回した札と
    // 下端の敵で起きていた)。寄せて自機にかぶる札は下の判定で省く。
    tagY = Math.min(tagY, (this.camY || 0) + this.viewH - th / 2 - 6);
    const tilt = Math.sin(e.uid * 1.7) * 0.045
      + (e.cutFlash > 0.02 ? Math.sin(run.t * 70) * 0.03 * e.cutFlash : 0);
    // 画面の端の敵でも、札ごと切れないように横位置を画面内へ寄せる。
    // 札は傾くので、傾きぶんの張り出しと落款まで含めて余白を取る
    // (実機で右端の落款が切れていた)。
    let tagX = e.x;
    {
      const vw = this.w / (this.zoom || 1);
      const half = tw / 2 + Math.abs(Math.sin(tilt)) * th / 2 + 14;
      const lo = this.camX + half;
      const hi = this.camX + vw - half;
      if (hi > lo) tagX = clamp(tagX, lo, hi);
    }

    // すでに置いた札と重なるなら、この札は省く (重なった文は読めない)。
    // ボスと中ボスは、重なっても必ず見せる。
    // 重なったら上へずらして逃がす。2段ずらしても重なる札だけ省く。
    let rect = { x: tagX - tw / 2 - 2, y: tagY - th / 2 - 2, w: tw + 4, h: th + 4 };
    if (!e.boss && !e.midBoss) {
      const hits = (rc) => (this._tagRects || []).some((r) =>
        rc.x < r.x + r.w && rc.x + rc.w > r.x && rc.y < r.y + r.h && rc.y + rc.h > r.y);
      for (let i = 0; i < 2 && hits(rect); i++) {
        tagY -= th + 3;
        rect = { ...rect, y: tagY - th / 2 - 2 };
      }
      if (hits(rect)) { g.restore(); return false; }
    }
    // ずらしても自機にかぶる札は省く (ボスの名は上部バーにも出る)。
    if (coversPlayer(tagY, tagX)) { g.restore(); return false; }
    if (!this._tagRects) this._tagRects = [];
    this._tagRects.push(rect);

    // 札と体をつなぐ糸。札が「浮いている紙」であることを示す。
    g.globalAlpha *= 0.55;
    g.strokeStyle = 'rgba(28, 35, 49, .55)';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(e.x, belowTag ? e.y + e.r + 2 : e.y - e.r * 2.2 - 2);
    g.lineTo(tagX, belowTag ? tagY - th / 2 - 2 : tagY + th / 2 + 2);
    g.stroke();
    g.globalAlpha = (g.globalAlpha / 0.55);

    g.translate(tagX, tagY);
    g.rotate(tilt);

    // 紙の札。少し焼けた縁と、右下の折れ。
    // いま攻撃している敵の札は、金の縁で「狙っている相手」だと示す。
    const isTarget = !!this._tagTarget && this._tagTarget === e;
    const broken = !!e.broken;
    g.fillStyle = broken ? 'rgba(244, 226, 220, .96)' : 'rgba(255, 252, 242, .97)';
    g.strokeStyle = isTarget ? '#c99b2e'
      : broken ? 'rgba(184, 51, 43, .8)' : 'rgba(28, 35, 49, .42)';
    g.lineWidth = isTarget ? 2.2 : broken ? 1.6 : 1.1;
    g.beginPath();
    g.rect(-tw / 2, -th / 2, tw, th);
    g.fill();
    g.stroke();
    // 紙の繊維を 2 本。札らしさを出す。
    if (this.decor !== 'off') {
      g.globalAlpha *= 0.18;
      g.strokeStyle = '#8a6a3a';
      g.lineWidth = 0.8;
      for (let i = 0; i < 2; i++) {
        const fy = (-0.2 + i * 0.42) * th;
        g.beginPath();
        g.moveTo(-tw / 2 + 3, fy);
        g.lineTo(tw / 2 - 3, fy + 1.5);
        g.stroke();
      }
      g.globalAlpha = (g.globalAlpha / 0.18);
    }
    // 朱の落款。崩れたら × に変わる。
    g.globalAlpha *= 0.9;
    g.fillStyle = broken ? '#b8332b' : '#c1432b';
    const sh = Math.min(th * 0.5, 9);
    // 落款は札の内側に収める (右端からはみ出すと画面端で切れて見える)。
    const sx = tw / 2 - sh - 2;
    g.beginPath();
    g.rect(sx, -sh / 2, sh, sh);
    g.fill();
    g.fillStyle = '#fffdf7';
    if (broken) {
      g.strokeStyle = '#fffdf7';
      g.lineWidth = 1.2;
      g.beginPath();
      g.moveTo(sx + sh * 0.28, -sh * 0.22);
      g.lineTo(sx + sh * 0.72, sh * 0.22);
      g.moveTo(sx + sh * 0.72, -sh * 0.22);
      g.lineTo(sx + sh * 0.28, sh * 0.22);
      g.stroke();
    } else {
      // 落款の中は、白い菱。文字を描くと 9px では潰れて読めない。
      g.beginPath();
      g.moveTo(sx + sh * 0.5, -sh * 0.26);
      g.lineTo(sx + sh * 0.76, 0);
      g.lineTo(sx + sh * 0.5, sh * 0.26);
      g.lineTo(sx + sh * 0.24, 0);
      g.closePath();
      g.fill();
    }
    g.globalAlpha = (g.globalAlpha / 0.9);

    // 本文。斬った瞬間は朱に染まる。
    g.font = font(size);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = broken ? '#b8332b'
      : e.cutFlash > 0.02 ? '#c1432b' : '#1c2331';
    g.fillText(text, -sh * 0.35, 0.5);

    if (broken) {
      // 札の端を破れた鋸歯にする。
      g.strokeStyle = 'rgba(184, 51, 43, .9)';
      g.lineWidth = 1.8;
      g.beginPath();
      g.moveTo(-tw * 0.18, th / 2);
      g.lineTo(-tw * 0.10, th / 2 - 4);
      g.lineTo(-tw * 0.02, th / 2 + 2);
      g.lineTo(tw * 0.08, th / 2 - 4);
      g.stroke();
      // 「不成文」の小札。
      g.font = font(Math.max(9, size - 5));
      g.fillStyle = '#b8332b';
      g.textBaseline = 'top';
      g.fillText('不成文', 0, th / 2 + 3);
    }
    g.restore();
    return true;
  }

  /**
   * 着弾の形（1.86）。系統ごとに 1 つだけ。
   * 斬 = 三日月の切れ / 打 = 放射ひび / 突 = 一文字の穴 / 射 = 薬莢と閃光 /
   * 鞭 = 先端のしなり / 術 = 紋の輪。色だけでなく形で当たりを伝える。
   */
  drawImpacts(run) {
    const list = run.impactMarks;
    if (!list || !list.length) return;
    const g = this.ctx;
    const LIFE = 0.3;
    let w = 0;
    for (const m of list) {
      const age = (run.t || 0) - (m.born || 0);
      if (age < 0 || age > LIFE) continue;
      list[w++] = m;
      const k = 1 - age / LIFE;
      const a = k * k;
      const s = (m.scale || 1) * (0.7 + k * 0.6);
      const kind = m.kind;
      g.save();
      g.translate(m.x, m.y);
      g.globalAlpha = a;
      g.lineCap = 'round';
      if (kind === 'pierce') {
        // 突 = 一文字の穴。
        g.strokeStyle = 'rgba(28, 35, 49, .9)';
        g.lineWidth = 2.2;
        g.beginPath(); g.moveTo(-18 * s, 0); g.lineTo(18 * s, 0); g.stroke();
        g.strokeStyle = '#fffdf7';
        g.lineWidth = 0.9;
        g.beginPath(); g.moveTo(-14 * s, 0); g.lineTo(14 * s, 0); g.stroke();
        g.fillStyle = m.color;
        g.beginPath(); g.arc(0, 0, 2.2 * s, 0, TAU); g.fill();
      } else if (kind === 'shot' || kind === 'chain') {
        // 射 = 薬莢と閃光 / 連鎖 = 稲妻。
        if (kind === 'shot') {
          g.fillStyle = '#fffdf7';
          g.beginPath(); g.arc(0, 0, 6 * s, 0, TAU); g.fill();
          g.strokeStyle = 'rgba(28, 35, 49, .8)';
          g.lineWidth = 1.2;
          g.beginPath(); g.arc(0, 0, 7 * s, 0, TAU); g.stroke();
          g.strokeStyle = m.color;
          g.lineWidth = 1.6;
          for (const dx of [-10, 10]) {
            g.beginPath(); g.moveTo(dx * s, -3 * s); g.lineTo(dx * s, 3 * s); g.stroke();
          }
        } else {
          g.strokeStyle = m.color;
          g.lineWidth = 1.8;
          g.beginPath();
          g.moveTo(-14 * s, -4 * s); g.lineTo(-4 * s, 1 * s); g.lineTo(-8 * s, 5 * s); g.lineTo(12 * s, -2 * s);
          g.stroke();
        }
      } else if (kind === 'bomb' || kind === 'aura') {
        // 爆 = 放射ひび / 術 = 紋の輪。
        if (kind === 'bomb') {
          g.strokeStyle = 'rgba(28, 35, 49, .85)';
          g.lineWidth = 1.4;
          for (let i = 0; i < 6; i++) {
            const aa = (i / 6) * TAU + 0.3;
            g.beginPath();
            g.moveTo(Math.cos(aa) * 5 * s, Math.sin(aa) * 5 * s);
            g.lineTo(Math.cos(aa) * 15 * s, Math.sin(aa) * 15 * s);
            g.stroke();
          }
        } else {
          g.strokeStyle = m.color;
          g.lineWidth = 1.4;
          g.beginPath(); g.arc(0, 0, 12 * s, 0, TAU); g.stroke();
          g.beginPath(); g.arc(0, 0, 6 * s, 0, TAU); g.stroke();
        }
      } else if (kind === 'whip') {
        // 鞭 = 先端のしなり。
        g.strokeStyle = m.color;
        g.lineWidth = 1.8;
        g.beginPath();
        g.moveTo(-14 * s, 6 * s);
        g.quadraticCurveTo(0, -10 * s, 14 * s, 4 * s);
        g.stroke();
      } else {
        // 斬 = 三日月の切れ。
        g.strokeStyle = 'rgba(28, 35, 49, .9)';
        g.lineWidth = 2.4;
        g.beginPath(); g.arc(0, 0, 14 * s, -1.1, 1.1); g.stroke();
        g.strokeStyle = '#fffdf7';
        g.lineWidth = 1.2;
        g.beginPath(); g.arc(0, 0, 14 * s, -0.9, 0.9); g.stroke();
        g.strokeStyle = m.color;
        g.lineWidth = 0.9;
        g.beginPath(); g.arc(0, 0, 11 * s, -0.8, 0.8); g.stroke();
      }
      g.restore();
    }
    list.length = w;
  }

  drawBullets(run) {
    const g = this.ctx;
    // 弾が多いときは細部を落として矩形描画にフォールバックする。
    const detail = run.bullets.length <= 150;
    g.save();
    g.globalCompositeOperation = 'source-over';
    for (const b of run.bullets) {
      if (b.kindName === 'orbit') {
        g.save();
        g.translate(b.x, b.y);
        g.rotate(b.spin);
        g.fillStyle = b.color || '#6b7383';
        g.globalAlpha = 0.95;
        const r = Math.max(2, b.r);
        g.beginPath();
        g.moveTo(r, 0);
        g.lineTo(0, r * 0.45);
        g.lineTo(-r, 0);
        g.lineTo(0, -r * 0.45);
        g.closePath();
        g.fill();
        g.restore();
        continue;
      }
      this.drawProjectile(g, b, run.t, detail);
    }
    g.restore();
  }

  /**
   * 弾を 1 発描く。属性と形状で絵柄を変える。
   * 貫通する数だけ尾が伸び、拡散は扇状に並ぶ。
   */

  drawProjectile(g, b, t, detail) {
    const el = b.element || 'none';
    const pal = this.palFor(el, b.elSub || b.st?.elSub || null);
    const c = el === 'none' ? (b.color || '#6b7383') : pal.mid;
    const r = Math.max(2, b.r);
    const sp = Math.hypot(b.vx, b.vy);
    const ang = sp > 1 ? Math.atan2(b.vy, b.vx) : (b.angle || 0);
    const shape = b.shape || (b.kindName === 'bomb' ? 'bomb' : 'shot');
    const pierce = Math.min(3, b.pierce > 0 ? b.pierce : 0);
    const layers = this.elLayers();

    // 竜巻と暗黒球は専用の絵。尾も頭もまとめて描く。
    if (b.kindName === 'eshot') {
      // 敵弾: 墨玉に朱の輪。味方弾と一目で区別できる危険表示。
      g.save();
      g.translate(b.x, b.y);
      const pr = r * (1 + Math.sin(t * 14 + (b.uid || 0)) * 0.12);
      g.globalAlpha = 0.35; g.fillStyle = '#b8381f';
      g.beginPath(); g.arc(0, 0, pr * 1.7, 0, TAU); g.fill();
      g.globalAlpha = 1; g.fillStyle = '#1c2331';
      g.beginPath(); g.arc(0, 0, pr, 0, TAU); g.fill();
      g.lineWidth = 2.2; g.strokeStyle = '#e4572e';
      g.beginPath(); g.arc(0, 0, pr, 0, TAU); g.stroke();
      g.fillStyle = '#fff7f3';
      g.beginPath(); g.arc(-pr * 0.3, -pr * 0.3, pr * 0.28, 0, TAU); g.fill();
      g.restore();
      return;
    }
    if (b.kindName === 'gale') { this.drawGaleBullet(g, b, t); return; }
    if (b.kindName === 'void' || b.kindName === 'shadow') { this.drawVoidBullet(g, b, t); return; }

    // ── 尾。3 層 (縁の滲み→体の色→芯) で引き、属性で形を変える。
    //    炎は尾そのものが層状の炎の舌になる。
    if (sp > 20 && b.kindName !== 'bomb' && shape !== 'arrow' && shape !== 'lance' && shape !== 'needle' && shape !== 'tracer') {
      const wild = (el === 'fire' || el === 'thunder') ? 1.9
        : (el === 'poison' || el === 'blood' || el === 'nature') ? 1.3 : 1;
      const len = r * (shape === 'arrow' ? 7 : 3.4) * wild
        * (1 + pierce * 0.4) * (1 + (b.size - 1) * 0.5);
      if (el === 'fire') {
        const n = this.elCount(3);
        for (let i = 0; i < n; i++) {
          const sway = Math.sin(t * 16 + b.uid * 1.3 + i * 2.2) * r * 0.55;
          const bx = b.x - Math.cos(ang) * r * (0.4 + i * 0.75);
          const by = b.y - Math.sin(ang) * r * (0.4 + i * 0.75);
          this.drawFlame(g, bx, by, r * (2.6 - i * 0.5), r * (0.85 - i * 0.14),
            ang + Math.PI, pal, 0.75 - i * 0.16, sway);
        }
      } else if (el === 'wind') {
        // 風の尾は菱形ではなく流れそのもの。弾の後ろへ流線の束を引き、
        // 粒 (副属性の象徴を含む) を流れに運ばせる。
        this.drawWindFlow(g, b.x, b.y, ang + Math.PI, len * 1.2, pal, t,
          (b.uid || 0) * 0.613, 0.8,
          { width: Math.max(1.1, r * 0.42), vortex: false, motes: 2 });
      } else {
        g.save();
        g.translate(b.x, b.y);
        g.rotate(ang);
        g.globalAlpha = 0.2;
        g.fillStyle = pal.outer;
        g.beginPath();
        g.moveTo(r * 0.6, 0);
        g.lineTo(0, -r * 1.7);
        g.lineTo(-len * 1.25, 0);
        g.lineTo(0, r * 1.7);
        g.closePath();
        g.fill();
        g.globalAlpha = 0.5;
        g.fillStyle = pal.mid;
        g.beginPath();
        g.moveTo(r * 0.8, 0);
        g.lineTo(0, -r * 0.95);
        g.lineTo(-len, 0);
        g.lineTo(0, r * 0.95);
        g.closePath();
        g.fill();
        if (layers >= 3) {
          g.globalAlpha = 0.75;
          g.fillStyle = pal.core;
          g.beginPath();
          g.moveTo(r * 0.7, 0);
          g.lineTo(0, -r * 0.4);
          g.lineTo(-len * 0.62, 0);
          g.lineTo(0, r * 0.4);
          g.closePath();
          g.fill();
        }
        g.restore();
      }
    }

    // ── 頭部。形状で絵を替える。体の色は pal.mid、照りは pal.core。──
    g.save();
    g.translate(b.x, b.y);
    g.rotate(ang);

    if (shape === 'tracer') {
      // 銃の曳光。細い橙線は混戦で消える。墨の縁→朱の体→白い芯の
      // 3層を太く濃く引き、弾頭は墨の玉に朱の照りで締める。
      const L = Math.max(34, r * 7);
      g.globalAlpha = 1;
      g.lineCap = 'round';
      g.strokeStyle = '#17130f'; g.lineWidth = Math.max(7, r * 1.35);
      g.beginPath(); g.moveTo(-L, 0); g.lineTo(r * 0.8, 0); g.stroke();
      g.strokeStyle = '#b8381f'; g.lineWidth = Math.max(4.2, r * 0.82);
      g.beginPath(); g.moveTo(-L * 0.97, 0); g.lineTo(r * 0.9, 0); g.stroke();
      g.strokeStyle = '#fffdf7'; g.lineWidth = Math.max(1.8, r * 0.36);
      g.beginPath(); g.moveTo(-L * 0.9, 0); g.lineTo(r * 1.0, 0); g.stroke();
      g.fillStyle = '#17130f';
      g.beginPath(); g.arc(r * 0.9, 0, Math.max(3.4, r * 0.66), 0, TAU); g.fill();
      g.fillStyle = '#e4572e';
      g.beginPath(); g.arc(r * 1.05, -r * 0.18, Math.max(1.5, r * 0.3), 0, TAU); g.fill();
      g.restore();
      return;
    }
    if (shape === 'arrow') {
      // 矢は細い線だと密集時に消える。軸を太くし、白い縁で背景から浮かせ、
      // 鏃と羽根と尾を属性の色にする (無属性は墨と朱)。
      const L = Math.max(26, r * 5.6), W = Math.max(7, r * 1.5);
      const headC = el === 'none' ? '#212a3a' : pal.mid;
      const fletchC = el === 'none' ? '#b8381f' : pal.mid;
      // 属性の尾。矢の後ろに色の帯を引いて、属性と進行方向を一目で読ませる。
      if (el !== 'none') {
        g.globalAlpha = 0.45;
        g.fillStyle = pal.outer;
        g.beginPath();
        g.moveTo(-L * 0.9, 0); g.lineTo(-L * 2.3, -W * 0.55);
        g.lineTo(-L * 2.05, 0); g.lineTo(-L * 2.3, W * 0.55);
        g.closePath(); g.fill();
        g.globalAlpha = 0.8;
        g.fillStyle = pal.core;
        g.beginPath();
        g.moveTo(-L * 0.9, 0); g.lineTo(-L * 1.8, -W * 0.28);
        g.lineTo(-L * 1.62, 0); g.lineTo(-L * 1.8, W * 0.28);
        g.closePath(); g.fill();
      }
      g.globalAlpha = 1;
      g.lineCap = 'round'; g.lineJoin = 'round';
      // 暗いステージでも埋もれないよう、矢全体の輪郭に白い縁を先に引く。
      // 軸・鏃・羽根すべて白縁 → 本体の順で描く。
      const headPath = () => { g.beginPath(); g.moveTo(L * 1.3, 0); g.lineTo(L * 0.5, -W * 0.95); g.lineTo(L * 0.68, 0); g.lineTo(L * 0.5, W * 0.95); g.closePath(); };
      const fletchPath = () => { g.beginPath(); g.moveTo(-L * 0.78, 0); g.lineTo(-L * 1.32, -W * 1.35); g.lineTo(-L * 1.08, 0); g.lineTo(-L * 1.32, W * 1.35); g.closePath(); };
      g.strokeStyle = 'rgba(255,253,247,.98)';
      g.lineWidth = Math.max(7.5, r * 1.55);
      g.beginPath(); g.moveTo(-L * 1.05, 0); g.lineTo(L * 0.72, 0); g.stroke();
      g.lineWidth = Math.max(5, r * 1.0);
      headPath(); g.stroke();
      fletchPath(); g.stroke();
      // 軸 (茶) と白い芯
      g.strokeStyle = '#5a4632'; g.lineWidth = Math.max(3.6, r * 0.78);
      g.beginPath(); g.moveTo(-L, 0); g.lineTo(L * 0.72, 0); g.stroke();
      g.strokeStyle = 'rgba(255,253,247,.9)'; g.lineWidth = Math.max(1.4, r * 0.3);
      g.beginPath(); g.moveTo(-L * 0.92, 0); g.lineTo(L * 0.6, 0); g.stroke();
      // 鏃 (属性色 + 墨の縁)。無属性の墨鏃は白い照りを足して暗地から浮かせる。
      g.fillStyle = headC;
      g.strokeStyle = '#212a3a'; g.lineWidth = 1.6;
      headPath(); g.fill(); g.stroke();
      g.strokeStyle = 'rgba(255,253,247,.95)'; g.lineWidth = Math.max(1.6, r * 0.34);
      g.beginPath(); g.moveTo(L * 1.18, 0); g.lineTo(L * 0.66, 0); g.stroke();
      // 羽根 (属性色、大きめ)
      g.fillStyle = fletchC;
      g.strokeStyle = '#212a3a'; g.lineWidth = 1.6;
      fletchPath(); g.fill(); g.stroke();
      g.restore();
      return;
    }
    if (false) {
      const L = r * 3.6, W = r * 0.95;
      g.globalAlpha = 0.3;
      g.fillStyle = pal.outer;
      g.beginPath();
      g.moveTo(L * 1.5, 0);
      g.lineTo(-L * 0.9, -W * 2.1);
      g.lineTo(-L * 1.25, 0);
      g.lineTo(-L * 0.9, W * 2.1);
      g.closePath();
      g.fill();
      g.globalAlpha = 1;
      g.fillStyle = c;
      g.beginPath();
      g.moveTo(L, 0);
      g.lineTo(L * 0.15, -W);
      g.lineTo(-L * 0.75, -W * 0.42);
      g.lineTo(-L * 0.95, 0);
      g.lineTo(-L * 0.75, W * 0.42);
      g.lineTo(L * 0.15, W);
      g.closePath();
      g.fill();
      g.globalAlpha = 0.8;
      g.fillStyle = pal.core;
      g.beginPath();
      g.moveTo(L * 0.95, 0);
      g.lineTo(L * 0.3, -W * 0.42);
      g.lineTo(L * 0.2, 0);
      g.lineTo(L * 0.3, W * 0.42);
      g.closePath();
      g.fill();
    } else if (shape === 'blade') {
      const L = r * 2.8, W = r * 0.6;
      g.globalAlpha = 1;
      g.fillStyle = c;
      g.beginPath();
      g.moveTo(L, 0);
      g.lineTo(0, -W);
      g.lineTo(-L, 0);
      g.lineTo(0, W);
      g.closePath();
      g.fill();
      if (layers >= 3) {
        g.globalAlpha = 0.7;
        g.fillStyle = pal.core;
        g.beginPath();
        g.moveTo(L * 0.8, 0);
        g.lineTo(0, -W * 0.4);
        g.lineTo(-L * 0.5, 0);
        g.lineTo(0, W * 0.4);
        g.closePath();
        g.fill();
      }
    } else if (shape === 'orb') {
      g.globalAlpha = 0.45;
      g.fillStyle = pal.outer;
      g.beginPath();
      g.arc(0, 0, r * 1.9, 0, TAU);
      g.fill();
      g.globalAlpha = 1;
      g.fillStyle = c;
      g.beginPath();
      g.arc(0, 0, r, 0, TAU);
      g.fill();
      g.globalAlpha = 0.9;
      g.fillStyle = pal.core;
      g.beginPath();
      g.arc(-r * 0.25, -r * 0.25, r * 0.42, 0, TAU);
      g.fill();
    } else if (shape === 'bomb') {
      g.globalAlpha = 0.4;
      g.fillStyle = pal.outer;
      g.beginPath();
      g.arc(0, 0, r * 2, 0, TAU);
      g.fill();
      g.globalAlpha = 1;
      g.fillStyle = '#2a2028';
      g.beginPath();
      g.arc(0, 0, r, 0, TAU);
      g.fill();
      // 導火線の火花は炎の言語で (層状の小さな舌)。
      g.rotate(-ang);
      this.drawFlame(g, 0, -r * 1.35, r * 1.15, r * 0.5, -Math.PI / 2, this.palFor('fire'), 0.95,
        Math.sin(t * 18 + b.uid) * r * 0.2);
    } else if (shape === 'lance') {
      // 矛本体。細い破線に見えないよう、太い柄＋葉型の穂先＋墨の輪郭で描く。
      const L = r * 5.2, W = r * 1.05;
      g.globalAlpha = 0.3;
      g.fillStyle = pal.outer;
      g.beginPath();
      g.moveTo(L * 1.25, 0); g.lineTo(-L * 0.9, -W * 1.9); g.lineTo(-L * 1.15, 0); g.lineTo(-L * 0.9, W * 1.9);
      g.closePath(); g.fill();
      g.globalAlpha = 1;
      // 柄。後ろまで太く通す。
      g.strokeStyle = '#4a3421';
      g.lineWidth = Math.max(3.2, r * 0.62);
      g.lineCap = 'round';
      g.beginPath(); g.moveTo(-L, 0); g.lineTo(L * 0.45, 0); g.stroke();
      // 穂先。葉型に膨らませ、属性色で塗って墨で縁取る。
      g.fillStyle = c;
      g.strokeStyle = '#1b2333';
      g.lineWidth = Math.max(1.6, r * 0.22);
      g.beginPath();
      g.moveTo(L, 0);
      g.quadraticCurveTo(L * 0.62, -W, L * 0.28, -W * 0.55);
      g.lineTo(L * 0.28, W * 0.55);
      g.quadraticCurveTo(L * 0.62, W, L, 0);
      g.closePath(); g.fill(); g.stroke();
      // 芯の照りと石突。
      g.globalAlpha = 0.95; g.fillStyle = pal.core;
      g.beginPath(); g.moveTo(L * 0.96, 0); g.lineTo(L * 0.5, -W * 0.42); g.lineTo(L * 0.5, W * 0.42); g.closePath(); g.fill();
      g.globalAlpha = 1; g.fillStyle = '#1b2333';
      g.beginPath(); g.arc(-L, 0, Math.max(2.2, r * 0.34), 0, TAU); g.fill();
    } else if (shape === 'wave') {
      const R = r * 1.6;
      g.globalAlpha = 0.4; g.fillStyle = pal.outer;
      g.beginPath(); g.arc(0, 0, R * 1.5, -1.2, 1.2); g.lineTo(0, 0); g.closePath(); g.fill();
      g.globalAlpha = 0.9; g.fillStyle = c;
      g.beginPath(); g.arc(0, 0, R, -1.1, 1.1); g.lineTo(R * 0.2, 0); g.closePath(); g.fill();
      g.globalAlpha = 0.85; g.fillStyle = pal.core;
      for (let i = 0; i < 3; i++) {
        const a = -0.8 + i * 0.8;
        g.beginPath(); g.arc(Math.cos(a) * R, Math.sin(a) * R, r * 0.28, 0, TAU); g.fill();
      }
    } else if (shape === 'spike') {
      // 槌の地走り。隆起する岩塊ではなく、平らな地面に亀裂が走る。
      // 墨の割れ目が衝撃の向き (局所 +x) へ伸び、割れ目から朱が光る。
      // 土煙は薄く平らに、破片は地面の上に小さく散るだけ。
      // 属性差: 雷は亀裂を稲妻が伝い、風は割れ目の上を流れが走る。
      const seed = (b.uid || 1) * 0.6180339887;
      const j = (k) => Math.sin(seed * (k + 3) * 7.13) * 0.5;
      const prog = b.maxLife ? Math.min(1, Math.max(0, 1 - b.life / b.maxLife)) : 0.3;
      const open = Math.min(1, prog / 0.18);            // 割れ目が開く
      const fade = prog > 0.7 ? Math.max(0, 1 - (prog - 0.7) / 0.3) : 1;
      const L = r * 1.25;                               // 隣の節と重なって一本の亀裂になる
      const W = r * (0.27 + Math.abs(j(1)) * 0.1) * open * (1.5 - 0.7 * (b.segFrac || 0)); // 起点で太く先へ細る
      g.globalAlpha = fade;
      // 土煙。平らで薄い楕円を割れ目の両脇にだけ置く (盛り上げない)。
      g.globalAlpha = 0.16 * fade; g.fillStyle = '#8a8378';
      g.beginPath(); g.ellipse(-L * 0.3, -r * 0.55, L * 0.85, r * 0.3, 0, 0, TAU); g.fill();
      g.beginPath(); g.ellipse(L * 0.35, r * 0.55, L * 0.75, r * 0.26, 0, 0, TAU); g.fill();
      g.globalAlpha = 0.1 * fade;
      g.beginPath(); g.ellipse(0, 0, L * 1.15, r * 0.85, 0, 0, TAU); g.fill();
      // 枝亀裂。本線から斜めに細く走る平らな線。
      g.globalAlpha = 0.65 * fade; g.strokeStyle = '#17130f'; g.lineCap = 'round';
      for (let i = 0; i < 2; i++) {
        const sx = -L * 0.45 + i * L * 0.8 + j(i + 10) * r * 0.3;
        const dir = i % 2 ? 1 : -1;
        const bl = r * (0.7 + Math.abs(j(i + 20)) * 0.55);
        g.lineWidth = Math.max(0.8, r * 0.06);
        g.beginPath();
        g.moveTo(sx, j(i + 30) * W * 0.6);
        g.lineTo(sx + bl * 0.45, dir * bl * 0.55);
        g.lineTo(sx + bl * (0.7 + j(i + 40) * 0.2), dir * bl);
        g.stroke();
        g.lineWidth = Math.max(0.7, r * 0.05);
        g.beginPath();
        g.moveTo(sx + bl * 0.45, dir * bl * 0.55);
        g.lineTo(sx + bl * 0.85, dir * bl * 0.72);
        g.stroke();
      }
      // 割れ目本体。ぎざぎざの黒い裂け目を地面に平らに描く。
      const pts = [];
      const seg = 6;
      for (let i = 0; i <= seg; i++) {
        const x = -L + (2 * L * i) / seg;
        const taper = Math.sin((i / seg) * Math.PI) * 0.7 + 0.3;
        pts.push([x, j(i + 50) * W * 0.9, W * taper * (0.75 + Math.abs(j(i + 60)) * 0.5)]);
      }
      g.globalAlpha = fade; g.fillStyle = '#17130f';
      g.beginPath();
      pts.forEach(([x, y, w], i) => { if (i === 0) g.moveTo(x, y - w); else g.lineTo(x, y - w); });
      for (let i = seg; i >= 0; i--) g.lineTo(pts[i][0], pts[i][1] + pts[i][2]);
      g.closePath(); g.fill();
      // 朱の光。割れ目の芯を折れ線で光らせる。氷だけ白く凍る。
      const glow = el === 'ice' ? '#dceef8' : '#d63a1f';
      g.globalAlpha = 0.9 * fade; g.strokeStyle = glow;
      g.lineWidth = Math.max(1.1, W * 0.75); g.lineJoin = 'round';
      g.beginPath();
      pts.forEach(([x, y], i) => { if (i === 0) g.moveTo(x, y); else g.lineTo(x, y); });
      g.stroke();
      g.globalAlpha = 0.95 * fade;
      g.strokeStyle = el === 'ice' ? '#ffffff' : '#ff8a5c';
      g.lineWidth = Math.max(0.6, W * 0.3);
      g.beginPath();
      pts.forEach(([x, y], i) => { if (i === 0) g.moveTo(x, y); else g.lineTo(x, y); });
      g.stroke();
      // 破片。地面の上に平らに散る小さい墨片だけ (跳ね上がらせない)。
      g.globalAlpha = 0.85 * fade; g.fillStyle = '#2a241c';
      for (let i = 0; i < 6; i++) {
        const dx = j(i + 70) * L * 2.1;
        const dy = (i % 2 ? 1 : -1) * r * (0.45 + Math.abs(j(i + 80)) * 0.55);
        const ds = r * (0.07 + Math.abs(j(i + 90)) * 0.09);
        g.save(); g.translate(dx, dy); g.rotate(j(i + 100) * 2);
        g.beginPath();
        g.moveTo(-ds * 1.6, 0); g.lineTo(-ds * 0.3, -ds); g.lineTo(ds * 1.6, -ds * 0.2); g.lineTo(ds * 0.4, ds * 0.8);
        g.closePath(); g.fill();
        g.restore();
      }
      // 雷の槌: 稲妻が亀裂の上を伝って走る。
      if (el === 'thunder') {
        const fk = 0.65 + 0.35 * Math.sin(t * 40 + (b.uid || 0) * 1.7) * this.flashK;
        this.strokeBolt(g, -L * 0.9, j(3) * W, L * 0.95, j(4) * W,
          pal, 0.85 * fk * fade, (b.uid || 0) * 0.37 + Math.floor(t * 9), Math.max(0.8, r * 0.07));
      }
      // 炎の槌: 割れ目から炎の舌が立つ。朱の光だけでは炎に見えない。
      if (el === 'fire') {
        for (let i = 0; i < 4; i++) {
          const fx = -L * 0.75 + i * L * 0.5 + j(i + 120) * r * 0.2;
          this.drawFlame(g, fx, j(i + 130) * W * 0.5, r * (0.85 + Math.abs(j(i + 140)) * 0.5),
            r * 0.3, -Math.PI / 2 + j(i + 150) * 0.35, pal, 0.95 * fade,
            Math.sin(t * 14 + i * 2.1 + (b.uid || 0)) * 2);
        }
        g.globalAlpha = 0.55 * fade; g.fillStyle = '#ffb347';
        for (let i = 0; i < 5; i++) {
          g.beginPath();
          g.arc(j(i + 160) * L * 1.7, -r * (0.5 + Math.abs(j(i + 170)) * 0.7), 1.6 + (i % 3), 0, TAU);
          g.fill();
        }
      }
      // 風の槌: 割れ目の上を流れが衝撃の向きへ走る。
      if (el === 'wind') {
        g.globalAlpha = 0.8 * fade; g.strokeStyle = pal.mid || '#3a9a8c';
        g.lineWidth = Math.max(1.1, r * 0.12); g.lineCap = 'round';
        for (let i = 0; i < 3; i++) {
          const yy = (i - 1) * r * 0.5 + j(i + 110) * r * 0.2;
          const ph = ((t * 2.2 + (b.uid || 0) * 0.37 + i * 0.33) % 1);
          const sx = -L + ph * L * 1.1;
          g.beginPath();
          g.moveTo(sx, yy);
          g.quadraticCurveTo(sx + L * 0.45, yy - r * 0.22, sx + L * 0.9, yy);
          g.stroke();
        }
      }
    } else if (shape === 'shard') {
      const L = r * 3.2, W = r * 0.4;
      g.globalAlpha = 1; g.fillStyle = c;
      g.beginPath(); g.moveTo(L, 0); g.lineTo(0, -W); g.lineTo(-L, 0); g.lineTo(0, W); g.closePath(); g.fill();
      g.globalAlpha = 0.85; g.fillStyle = pal.core;
      g.beginPath(); g.moveTo(L * 0.8, 0); g.lineTo(0, -W * 0.4); g.lineTo(-L * 0.4, 0); g.closePath(); g.fill();
    } else {
      const L = r * 1.7;
      g.globalAlpha = 0.4;
      g.fillStyle = pal.outer;
      g.beginPath();
      g.ellipse(0, 0, L * 1.5, r * 1.9, 0, 0, TAU);
      g.fill();
      g.globalAlpha = 1;
      g.fillStyle = c;
      g.beginPath();
      g.ellipse(0, 0, L, r, 0, 0, TAU);
      g.fill();
      if (detail) {
        g.globalAlpha = 0.6;
        g.fillStyle = pal.core;
        g.beginPath();
        g.ellipse(L * 0.25, 0, r * 0.5, r * 0.44, 0, 0, TAU);
        g.fill();
      }
    }
    g.restore();

    if (!detail || shape === 'spike') return;

    // ── 属性ごとの効果。全属性が固有の「形」を持ち、3 層で描く。
    //    副属性がある場合、芯 (pal.core) と縁 (pal.edge) に副の色が混ざる。
    switch (el) {
      case 'fire': {
        // 根元のグロー + 上昇する火の粉 (火は弾の後ろでも上へ逃げる)。
        const spr = this.glowSprite(pal.outer);
        if (spr && layers >= 2) {
          g.save();
          g.globalAlpha = 0.5;
          const gr = r * 3.4;
          g.drawImage(spr, b.x - gr, b.y - gr, gr * 2, gr * 2);
          g.restore();
        }
        g.save();
        g.fillStyle = pal.core;
        const n = this.elCount(3);
        for (let i = 0; i < n; i++) {
          const ph = (t * 1.4 + i / n + (b.uid % 7) * 0.13) % 1;
          const ex = b.x - Math.cos(ang) * r * (0.4 + ph * 1.7) + Math.sin(t * 9 + i * 2.4 + b.uid) * r * 0.4;
          const ey = b.y - Math.sin(ang) * r * (0.4 + ph * 1.7) - ph * r * 1.6;
          g.globalAlpha = 0.75 * (1 - ph);
          g.beginPath();
          g.arc(ex, ey, r * 0.3 * (1 - ph * 0.5), 0, TAU);
          g.fill();
        }
        g.restore();
        break;
      }
      case 'ice': {
        const n = this.elCount(3);
        for (let i = 0; i < n; i++) {
          const d = r * (1.1 + i * 0.85);
          const off = Math.sin(b.uid * 2.1 + i * 1.9) * r * 0.5;
          const x = b.x - Math.cos(ang) * d - Math.sin(ang) * off;
          const y = b.y - Math.sin(ang) * d + Math.cos(ang) * off;
          this.drawCrystal(g, x, y, r * (1.15 - i * 0.18), r * 0.42, ang + Math.PI + (i - 1) * 0.35, pal, 0.8 - i * 0.18);
        }
        if (layers >= 3) {
          this.drawCrossSparkle(g, b.x + Math.cos(ang) * r * 0.8, b.y + Math.sin(ang) * r * 0.8,
            r * 0.75, pal, 0.55 + 0.3 * Math.sin(t * 7 + b.uid), t * 1.5);
        }
        break;
      }
      case 'thunder': {
        const fk = 0.6 + 0.4 * Math.sin(t * 40 + b.uid * 1.7) * this.flashK;
        this.strokeBolt(g, b.x, b.y,
          b.x - Math.cos(ang) * r * 3.6, b.y - Math.sin(ang) * r * 3.6,
          pal, 0.9 * fk, b.uid * 0.37 + Math.floor(t * 9), Math.max(1, r * 0.4));
        if (layers >= 2) {
          // 分岐する小弧。
          const bx = b.x - Math.cos(ang) * r * 1.7, by = b.y - Math.sin(ang) * r * 1.7;
          this.strokeBolt(g, bx, by,
            bx - Math.cos(ang - 0.7) * r * 1.5, by - Math.sin(ang - 0.7) * r * 1.5,
            pal, 0.55 * fk, b.uid * 0.91 + Math.floor(t * 9), Math.max(0.7, r * 0.25));
        }
        break;
      }
      case 'poison': {
        // 上昇する泡 (3 つ、位相は uid で決定的) と、下へ垂れる滴。
        g.save();
        const n = this.elCount(3);
        for (let i = 0; i < n; i++) {
          const ph = (t * 0.9 + i / n + (b.uid % 5) * 0.17) % 1;
          const x = b.x - Math.cos(ang) * r * (0.8 + ph * 1.8) + Math.sin(t * 6 + i * 2.2) * r * 0.3;
          const y = b.y - Math.sin(ang) * r * (0.8 + ph * 1.8) - ph * r * 1.1;
          g.globalAlpha = 0.65 * (1 - ph * 0.6);
          g.strokeStyle = pal.mid;
          g.lineWidth = 1;
          g.beginPath(); g.arc(x, y, r * (0.3 + ph * 0.25), 0, TAU); g.stroke();
          g.globalAlpha = 0.5 * (1 - ph * 0.6);
          g.fillStyle = pal.core;
          g.beginPath(); g.arc(x - r * 0.12, y - r * 0.12, r * 0.1, 0, TAU); g.fill();
        }
        g.restore();
        this.drawDrop(g, b.x - Math.cos(ang) * r * 0.9, b.y - Math.sin(ang) * r * 0.9 + r * 0.7,
          r * 0.95, r * 0.5, Math.PI / 2, pal, 0.7);
        break;
      }
      case 'light': {
        // 放射状の光条 + 十字のきらめき + 白金のハロー。
        g.save();
        g.strokeStyle = pal.mid;
        g.lineCap = 'round';
        const n = this.elCount(4);
        for (let i = 0; i < n; i++) {
          const a = (i / Math.max(1, n)) * TAU + t * 1.2 + b.uid;
          g.globalAlpha = 0.5;
          g.lineWidth = 1.1;
          g.beginPath();
          g.moveTo(b.x + Math.cos(a) * r * 1.5, b.y + Math.sin(a) * r * 1.5);
          g.lineTo(b.x + Math.cos(a) * r * 2.3, b.y + Math.sin(a) * r * 2.3);
          g.stroke();
        }
        g.globalAlpha = 0.4;
        g.strokeStyle = pal.outer;
        g.lineWidth = 1;
        g.beginPath(); g.arc(b.x, b.y, r * 2.35, 0, TAU); g.stroke();
        g.restore();
        this.drawCrossSparkle(g, b.x, b.y, r * 1.05, pal, 0.85, t * 2 + b.uid);
        if (pal.sub) {
          // 副属性の縁。主の形の外周に副の色の小さな象徴を 1 つ置く。
          this.drawElementAccent(g, b.x - Math.cos(ang) * r * 1.9, b.y - Math.sin(ang) * r * 1.9,
            r * 0.62, ang, this.palFor(pal.sub), t, b.uid, 0.8);
        }
        break;
      }
      case 'dark': {
        // 紫黒の煙の渦。外は濃い紫、芯は黒、縁に淡い紫の wisps。
        g.save();
        for (let i = 0; i < this.elCount(2); i++) {
          const d = r * (1.2 + i * 0.9);
          const x = b.x - Math.cos(ang) * d, y = b.y - Math.sin(ang) * d;
          g.globalAlpha = 0.4 - i * 0.12;
          g.fillStyle = pal.outer;
          g.beginPath(); g.ellipse(x, y, r * (1.25 - i * 0.25), r * 0.8, ang, 0, TAU); g.fill();
          g.globalAlpha = 0.5 - i * 0.14;
          g.strokeStyle = pal.mid;
          g.lineWidth = 1.2;
          g.beginPath(); g.arc(x, y, r * (0.95 - i * 0.2), t * 4 + i * 2 + b.uid, t * 4 + i * 2 + b.uid + 3.6); g.stroke();
        }
        g.restore();
        break;
      }
      case 'wind': {
        // 先端の渦。弾の鼻先で空気が巻き、流れの芯になる。
        // 大きさは突風でうねる。
        this.drawWindVortex(g, b.x + Math.cos(ang) * r * 0.7, b.y + Math.sin(ang) * r * 0.7,
          r * (1.05 + 0.3 * this.windGust(t, (b.uid || 0) * 0.61)), pal, t,
          (b.uid || 0) * 0.77, 0.85, Math.max(0.9, r * 0.34));
        // 副属性の象徴が尾の流れに乗って運ばれる (聖なる風の十字など)。
        if (pal.sub && layers >= 2) {
          const ph = (t * 0.45 + ((b.uid || 0) % 5) * 0.19) % 1;
          const mx = b.x - Math.cos(ang) * r * (0.8 + ph * 2.2);
          const my = b.y - Math.sin(ang) * r * (0.8 + ph * 2.2) + Math.sin(t * 6 + (b.uid || 0)) * r * 0.3;
          this.drawElementAccent(g, mx, my, r * 0.6, ang, this.palFor(pal.sub), t,
            (b.uid || 0) + 5, 0.25 + 0.75 * Math.sin(ph * Math.PI));
        }
        break;
      }
      case 'water': {
        // 雫の尾 (重力で少し垂れる) + しぶきの輪 + 波紋。
        this.drawDrop(g, b.x - Math.cos(ang) * r * 1.25, b.y - Math.sin(ang) * r * 1.25 + r * 0.3,
          r * 1.5, r * 0.8, ang + Math.PI, pal, 0.8);
        g.save();
        const ph = (t * 1.6 + (b.uid % 4) * 0.25) % 1;
        g.globalAlpha = 0.5 * (1 - ph);
        g.strokeStyle = pal.mid;
        g.lineWidth = 1;
        g.beginPath();
        g.arc(b.x - Math.cos(ang) * r * 2.1, b.y - Math.sin(ang) * r * 2.1 + r * 0.4,
          r * (0.4 + ph * 1.1), 0, TAU);
        g.stroke();
        g.fillStyle = pal.core;
        for (let i = 0; i < this.elCount(2); i++) {
          g.globalAlpha = 0.65;
          g.beginPath();
          g.arc(b.x - Math.cos(ang) * r * (1 + i * 0.8) + (i ? r * 0.5 : -r * 0.4),
            b.y - Math.sin(ang) * r * (1 + i * 0.8) + r * (0.5 + i * 0.3), r * 0.2, 0, TAU);
          g.fill();
        }
        g.restore();
        break;
      }
      case 'blood': {
        // 重力で落ちる滴と飛沫。尾の滴は時間で下へ伸びる。
        const dropK = 0.5 + 0.5 * Math.sin(t * 5 + b.uid);
        this.drawDrop(g, b.x - Math.cos(ang) * r * 1.2, b.y - Math.sin(ang) * r * 1.2 + r * dropK,
          r * 1.35, r * 0.72, Math.PI / 2, pal, 0.85);
        g.save();
        g.fillStyle = pal.mid;
        for (let i = 0; i < this.elCount(3); i++) {
          const d = r * (0.9 + i * 0.75);
          g.globalAlpha = 0.6 - i * 0.15;
          g.beginPath();
          g.arc(b.x - Math.cos(ang) * d + Math.sin(i * 2.7 + b.uid) * r * 0.4,
            b.y - Math.sin(ang) * d + r * (0.3 + i * 0.28), r * (0.3 - i * 0.06), 0, TAU);
          g.fill();
        }
        g.restore();
        break;
      }
      case 'nature': {
        // 渦巻く葉片 (2 枚が位相をずらして回る) + 蔓の弧。
        for (let i = 0; i < this.elCount(2); i++) {
          const d = r * (1.1 + i * 0.9);
          const x = b.x - Math.cos(ang) * d + Math.sin(t * 5 + i * 2.4) * r * 0.45;
          const y = b.y - Math.sin(ang) * d + Math.cos(t * 5 + i * 2.4) * r * 0.45;
          g.save();
          g.translate(x, y);
          g.rotate(ang + Math.sin(t * 7 + i * 1.8 + b.uid) * 0.6 + i * 1.2);
          g.globalAlpha = 0.75 - i * 0.2;
          g.fillStyle = i === 0 ? pal.mid : pal.outer;
          g.beginPath();
          g.ellipse(0, 0, r * 1.05, r * 0.42, 0, 0, TAU);
          g.fill();
          if (layers >= 3) {
            g.strokeStyle = pal.core;
            g.lineWidth = 0.8;
            g.beginPath(); g.moveTo(-r * 0.9, 0); g.lineTo(r * 0.9, 0); g.stroke();
          }
          g.restore();
        }
        break;
      }
      case 'earth': {
        // 岩片の多角形 (角は uid で決定的) + 土煙。
        g.save();
        for (let i = 0; i < this.elCount(2); i++) {
          const d = r * (1 + i * 0.95);
          const x = b.x - Math.cos(ang) * d, y = b.y - Math.sin(ang) * d + r * 0.3 * i;
          const rr = r * (0.85 - i * 0.2);
          g.globalAlpha = 0.85 - i * 0.25;
          g.fillStyle = i === 0 ? pal.mid : pal.outer;
          g.beginPath();
          for (let k = 0; k < 5; k++) {
            const a = (k / 5) * TAU + b.uid * 0.7 + i;
            const rad = rr * (0.75 + 0.35 * Math.abs(Math.sin(b.uid * 3.1 + k * 1.7 + i)));
            const px = x + Math.cos(a) * rad, py = y + Math.sin(a) * rad;
            if (k === 0) g.moveTo(px, py); else g.lineTo(px, py);
          }
          g.closePath();
          g.fill();
        }
        g.globalAlpha = 0.3;
        g.fillStyle = pal.core;
        g.beginPath();
        g.arc(b.x - Math.cos(ang) * r * 1.6, b.y - Math.sin(ang) * r * 1.6 + r * 0.5, r * 0.55, 0, TAU);
        g.fill();
        g.restore();
        break;
      }
      case 'steel': {
        // 銀の閃光 (まっすぐな火花線) + 小さな十字の反射。
        g.save();
        g.lineCap = 'round';
        for (let i = 0; i < this.elCount(3); i++) {
          const off = (i - 1) * r * 0.55;
          g.globalAlpha = 0.75 - Math.abs(i - 1) * 0.2;
          g.strokeStyle = i === 1 ? pal.core : pal.mid;
          g.lineWidth = i === 1 ? 1.4 : 1;
          g.beginPath();
          g.moveTo(b.x - Math.cos(ang) * r * (0.8 + i * 0.3) - Math.sin(ang) * off,
            b.y - Math.sin(ang) * r * (0.8 + i * 0.3) + Math.cos(ang) * off);
          g.lineTo(b.x - Math.cos(ang) * r * (2.4 + i * 0.5) - Math.sin(ang) * off,
            b.y - Math.sin(ang) * r * (2.4 + i * 0.5) + Math.cos(ang) * off);
          g.stroke();
        }
        g.restore();
        if (layers >= 3) {
          this.drawCrossSparkle(g, b.x + Math.cos(ang) * r * 0.7, b.y + Math.sin(ang) * r * 0.7,
            r * 0.6, pal, 0.6, ang);
        }
        break;
      }
      case 'gold': {
        // コイン状のきらめき (丸+十字) が尾で瞬く。
        for (let i = 0; i < this.elCount(3); i++) {
          const d = r * (0.9 + i * 0.95);
          const x = b.x - Math.cos(ang) * d + Math.sin(b.uid * 1.9 + i * 2.2) * r * 0.35;
          const y = b.y - Math.sin(ang) * d + Math.cos(b.uid * 1.9 + i * 2.2) * r * 0.35;
          const tw = 0.5 + 0.5 * Math.sin(t * 10 + i * 2.1 + b.uid);
          g.save();
          g.globalAlpha = 0.35 + 0.45 * tw;
          g.fillStyle = pal.mid;
          g.beginPath(); g.arc(x, y, r * 0.34, 0, TAU); g.fill();
          g.restore();
          if (layers >= 2) {
            this.drawCrossSparkle(g, x, y, r * (0.5 + 0.4 * tw), pal, 0.35 + 0.4 * tw, t * 1.4 + i);
          }
        }
        break;
      }
      default:
        break;
    }
    // 副属性の縁。主の形の尾に、副属性の小さな象徴を 1 つだけ添える。
    // (芯の色は palFor のブレンドで既に副属性に寄っている。)
    if (pal.sub && detail) {
      this.drawElementAccent(g, b.x - Math.cos(ang) * r * 2.05, b.y - Math.sin(ang) * r * 2.05,
        r * 0.55, ang, this.palFor(pal.sub), t, b.uid + 3, 0.65);
    }
  }


  /** 竜巻の弾。積み重なる回転弧が前方へ進む。 */
  drawGaleBullet(g, b, t) {
    const pal = this.palFor(b.element || 'wind', b.elSub || b.st?.elSub || null);
    const r = Math.max(4, b.r);
    const gust = this.windGust(t, (b.uid || 0) * 0.61);
    g.save();
    g.translate(b.x, b.y);
    g.lineCap = 'round';
    for (let i = 0; i < 4; i++) {
      const rr = r * (1 - i * 0.2) * (0.92 + 0.14 * gust);
      const a0 = t * 9 + i * 1.4;
      g.globalAlpha = 0.65 - i * 0.12;
      g.strokeStyle = i === 0 ? pal.core : i === 1 ? pal.mid : pal.outer;
      g.lineWidth = 2.4 - i * 0.4;
      g.beginPath();
      g.ellipse(0, -i * r * 0.35, rr, rr * 0.5, 0, a0, a0 + 4.4);
      g.stroke();
    }
    // 渦柱に巻きつく流線。らせんが柱を伝って上がり、突風で太る。
    const nS = this.elCount(3);
    for (let k = 0; k < nS; k++) {
      const pts = [];
      for (let j = 0; j <= 10; j++) {
        const f = j / 10;
        const a = t * (6 + gust * 3) + f * 5.2 + k * 2.09 + (b.uid || 0);
        pts.push([Math.cos(a) * r * (1.05 - f * 0.3), -f * r * 1.5 + Math.sin(a) * r * 0.32]);
      }
      this.strokeWindStream(g, pts, pal, 0.35 + 0.3 * gust, 1.2);
    }
    // 吸い込む埃。副属性があれば、その象徴も渦に巻き込まれる。
    g.globalAlpha = 0.4;
    g.fillStyle = pal.mid;
    for (let i = 0; i < 3; i++) {
      const a = t * 6 + i * 2.1;
      g.beginPath();
      g.arc(Math.cos(a) * r * 1.3, Math.sin(a) * r * 0.7, 1.4, 0, TAU);
      g.fill();
    }
    if (pal.sub && this.elLayers() >= 2) {
      const a2 = t * 6 + 2.4;
      this.drawElementAccent(g, Math.cos(a2) * r * 1.25, Math.sin(a2) * r * 0.65,
        r * 0.34, a2, this.palFor(pal.sub), t, (b.uid || 0) + 2, 0.8);
    }
    g.restore();
  }

  /** 暗黒球。黒い芯と紫のオーラ、 inward の粒。 */
  drawVoidBullet(g, b, t) {
    // 属性なし ('none') の暗黒球も闇の色で描く。none のままだと灰色になる。
    const pal = this.palFor(!b.element || b.element === 'none' ? 'dark' : b.element, b.elSub || b.st?.elSub || null);
    const r = Math.max(3, b.r);
    g.save();
    g.translate(b.x, b.y);
    g.globalAlpha = 0.35;
    g.fillStyle = pal.outer;
    g.beginPath(); g.arc(0, 0, r * 2.1, 0, TAU); g.fill();
    g.globalAlpha = 1;
    g.fillStyle = '#160a24';
    g.beginPath(); g.arc(0, 0, r, 0, TAU); g.fill();
    g.globalAlpha = 0.8;
    g.strokeStyle = pal.mid;
    g.lineWidth = 1.6;
    g.beginPath(); g.arc(0, 0, r * 1.3, t * 5, t * 5 + 4); g.stroke();
    // 引き込む粒。
    g.globalAlpha = 0.5;
    g.fillStyle = pal.core;
    for (let i = 0; i < 3; i++) {
      const a = t * 4 + i * 2.1;
      const d = r * (2.2 - ((t * 2 + i) % 1) * 1.4);
      g.beginPath(); g.arc(Math.cos(a) * d, Math.sin(a) * d, 1.3, 0, TAU); g.fill();
    }
    g.restore();
  }

  drawPlayer(run) {
    const g = this.ctx;
    const p = run.player;
    const speed = Math.hypot(p.vx, p.vy);
    const moveK = clamp(speed / 280, 0, 1);
    const face = p.faceVis ?? p.face;

    // 足元の影 (事前描画スプライト)。紙に落ちる影で、自機が「置かれている」ことを示す。
    // 1.79: 光の向き (左上) に合わせ、影は右下へずらす。
    this.drawSoftShadow(g, p.x + moveK * 3 + p.r * 0.22, p.y + p.r * 0.92, p.r * 1.05, p.r * 0.4, 0.55);


    // ダッシュの残像。
    for (const t of p.dashTrail || []) {
      const a = (t.life / t.maxLife) * 0.42;
      if (a <= 0.01) continue;
      g.save();
      g.globalAlpha = a;
      g.translate(t.x, t.y);
      g.rotate(t.a);
      g.fillStyle = '#dd7322';
      g.beginPath();
      g.ellipse(0, 0, p.r * 0.95, p.r * 0.8, 0, 0, TAU);
      g.fill();
      g.restore();
    }

    // ダッシュ中の風切り線。進行方向の逆へ短い線を流す。
    if (p.dashing) {
      g.save();
      g.strokeStyle = '#c9862b';
      g.lineCap = 'round';
      for (let i = 0; i < 5; i++) {
        const a = face + Math.PI + (i - 2) * 0.28;
        const d = p.r + 5 + (i % 2) * 4;
        const len = 12 + i * 5;
        g.globalAlpha = 0.3 - Math.abs(i - 2) * 0.05;
        g.lineWidth = 2 - (i % 2) * 0.5;
        g.beginPath();
        g.moveTo(p.x + Math.cos(a) * d, p.y + Math.sin(a) * d);
        g.lineTo(p.x + Math.cos(a) * (d + len), p.y + Math.sin(a) * (d + len));
        g.stroke();
      }
      g.restore();
    }

    // 吸収シールド。
    if (p.shield > 0) {
      g.save();
      g.globalAlpha = 0.28 + 0.12 * Math.sin(run.t * 4);
      g.strokeStyle = 'rgba(27, 108, 168, .8)';
      g.lineWidth = 2.5;
      g.beginPath();
      g.arc(p.x, p.y, p.r + 8, 0, TAU);
      g.stroke();
      // 回る破線で「膜」が生きていることを示す。
      g.globalAlpha = 0.24 + 0.1 * Math.sin(run.t * 3 + 1);
      g.lineWidth = 1.4;
      g.setLineDash([5, 7]);
      g.lineDashOffset = -run.t * 30;
      g.beginPath();
      g.arc(p.x, p.y, p.r + 12, 0, TAU);
      g.stroke();
      g.setLineDash([]);
      g.restore();
    }

    const blink = p.invuln > 0 && Math.floor(p.invuln * 18) % 2 === 0;
    g.save();
    g.globalAlpha = blink ? 0.4 : 1;
    const bobY = Math.sin(p.anim * 11) * 1.6 * moveK;
    const castK = clamp((p.castFlash || 0) / 0.18, 0, 1);
    if (this._heroImg) {
      // 主人公は人。止まっている間は立ち絵、走っている間は走り4コマ。
      const rep = run.weaponReport ? run.weaponReport() : [];
      const main = rep.find((r) => r.active ?? r.ok ?? r.res?.active) || rep[0];
      const glyph = main?.res?.tail || main?.wi?.def?.glyph;
      const pose = main?.wi?.motion ? motionPose(main.wi.motion) : null;
      const phaseFrame = pose ? { windup: 0, strike: 1, follow: 2, recover: 3 }[pose.phase] : null;
      const aim = main?.wi?.motion?.baseAim ?? face;
      const aimSin = Math.sin(aim), aimCos = Math.cos(aim);
      let attackImg = null, attackFrame = phaseFrame;
      if (pose && phaseFrame != null) {
        if (glyph === '斧' || glyph === '槌') {
          attackImg = this._heroSheets?.heavy;
          attackFrame = glyph === '斧' ? (phaseFrame >= 2 ? 1 : 0) : (phaseFrame >= 2 ? 3 : 2);
        } else if (['刃', '剣', '刀'].includes(glyph)) {
          // 上下左右で絵を変える。下=正面、上=背面、左右=横向き (反転)。
          attackImg = aimSin > 0.55 ? this._heroAttackImg
            : aimSin < -0.55 ? this._heroSheets?.back
            : this._heroSheets?.side;
        } else if (['槍', '矛', '針'].includes(glyph)) {
          attackImg = this._heroSheets?.thrust;
        } else if (glyph === '銃') {
          attackImg = this._heroSheets?.ranged;
          attackFrame = phaseFrame >= 2 ? 1 : 0;
        } else if (glyph === '弓') {
          attackImg = this._heroSheets?.ranged;
          attackFrame = phaseFrame >= 2 ? 3 : 2;
        } else if (glyph === '鞭' || glyph === '鎖') {
          attackImg = this._heroSheets?.whip;
          attackFrame = (glyph === '鞭' ? 0 : 2) + (phaseFrame >= 2 ? 1 : 0);
        } else if (['爪', '牙', '拳'].includes(glyph)) {
          attackImg = this._heroSheets?.claw;
          attackFrame = (glyph === '拳' ? 2 : 0) + (phaseFrame >= 2 ? 1 : 0);
        } else if (glyph === '鋏' || glyph === '鋸') {
          attackImg = this._heroSheets?.tool;
          attackFrame = (glyph === '鋏' ? 0 : 2) + (phaseFrame >= 2 ? 1 : 0);
        } else if (glyph === '杖' || glyph === '盾') {
          attackImg = this._heroSheets?.staff;
          attackFrame = (glyph === '杖' ? 0 : 2) + (phaseFrame >= 2 ? 1 : 0);
        }
      }
      const attacking = !!attackImg;
      const running = !attacking && moveK > 0.22 && this._heroRunImg;
      const frame = attacking ? attackFrame
        : running ? Math.floor(p.anim * 9) % 4 : 0;
      const srcImg = attacking ? attackImg : running ? this._heroRunImg : this._heroImg;
      const srcW = (attacking || running) ? srcImg.naturalWidth / 4 : srcImg.naturalWidth;
      const srcH = srcImg.naturalHeight;
      const hh = p.r * 4.6 * (1 + castK * 0.04);
      const hw = hh * (srcW / srcH);
      const drawHero = (dx, dy) => g.drawImage(srcImg, frame * srcW, 0, srcW, srcH, dx, dy, hw, hh);
      const flip = Math.cos(face) < -0.15 ? -1 : 1;
      const lean = attacking ? 0 : clamp(p.vx / 900, -0.14, 0.14) + castK * Math.cos(face) * 0.05;
      g.translate(p.x, p.y + p.r * 1.12 + bobY);
      g.rotate(lean);
      g.scale(flip, 1);
      if (p.flash > 0.05) g.globalAlpha *= 0.55;
      // 影だけ置いて1回描く。filter付きの多重描画はスマホで重い。
      g.save();
      g.globalAlpha *= 0.22;
      g.fillStyle = '#1c2331';
      g.beginPath(); g.ellipse(0, -2, hw * 0.34, 5, 0, 0, TAU); g.fill();
      g.restore();
      drawHero(-hw / 2, -hh);
      if (p.flash > 0.05) {
        g.globalAlpha = 0.35;
        g.fillStyle = '#b8332b';
        g.beginPath(); g.ellipse(0, -hh * 0.5, hw * 0.42, hh * 0.48, 0, 0, TAU); g.fill();
      }
    } else {
      // 画像が読めるまでの代替 (墨玉)。
      g.translate(p.x, p.y + bobY);
      g.fillStyle = p.flash > 0.05 ? '#b8332b' : '#1c2331';
      g.beginPath(); g.arc(0, 0, p.r, 0, TAU); g.fill();
      g.fillStyle = '#fdfbf4';
      g.beginPath(); g.arc(p.r * 0.3, -p.r * 0.25, p.r * 0.16, 0, TAU); g.fill();
      g.beginPath(); g.arc(p.r * 0.3, p.r * 0.25, p.r * 0.16, 0, TAU); g.fill();
    }
    g.restore();
    g.globalAlpha = 1;

    // 手に持っている武器。体の前に描く (後ろだと弓が体に隠れて見えない)。
    this.drawHeldWeapon(run, face);

    // 撃った瞬間の光。筒先ではなく、身体のまわりに短い弧を描く。
    // 属性つきは 3 層パレット: 弧は mid、放射線は outer、中心の照りは core。
    if (p.castFlash > 0) {
      const k = clamp(p.castFlash / 0.18, 0, 1);
      const dir = p.castDir ?? face;
      const castPal = this.palFor(p.castEl || 'none', p.castElSub || null);
      const castCol = castPal.el === 'none' ? (p.castColor || '#e8b425') : castPal.mid;
      g.save();
      g.globalAlpha = k * (p.castKind === 'slash' ? 0.5 : 0.36);
      g.strokeStyle = castCol;
      g.lineWidth = 2.4 * k + 0.6;
      g.lineCap = 'round';
      g.beginPath();
      g.arc(p.x, p.y, p.r + 6 + (1 - k) * 10, dir - 0.42, dir + 0.42);
      g.stroke();
      if (castPal.el !== 'none' && this.elLayers() >= 2) {
        g.globalAlpha = k * 0.3;
        g.strokeStyle = castPal.outer;
        g.lineWidth = 4.5 * k + 1;
        g.beginPath();
        g.arc(p.x, p.y, p.r + 6 + (1 - k) * 10, dir - 0.42, dir + 0.42);
        g.stroke();
      }
      // 放射線。撃った方向へ 3 本、一瞬だけ走る。
      for (let i = 0; i < 3; i++) {
        const aa = dir + (i - 1) * 0.26;
        g.globalAlpha = k * (0.34 - Math.abs(i - 1) * 0.08);
        g.lineWidth = 1.3;
        g.beginPath();
        g.moveTo(p.x + Math.cos(aa) * (p.r + 3), p.y + Math.sin(aa) * (p.r + 3));
        g.lineTo(p.x + Math.cos(aa) * (p.r + 9 + (2 - Math.abs(i - 1)) * 5 * k),
          p.y + Math.sin(aa) * (p.r + 9 + (2 - Math.abs(i - 1)) * 5 * k));
        g.stroke();
      }
      g.globalAlpha = k * 0.5;
      g.fillStyle = castPal.el === 'none' ? '#fffdf7' : castPal.core;
      g.beginPath();
      g.arc(p.x + Math.cos(dir) * (p.r + 8), p.y + Math.sin(dir) * (p.r + 8), 1.8 * k + 0.5, 0, TAU);
      g.fill();
      g.restore();
      // 属性の象徴を撃った方向へ 1 つだけ添える。
      if (castPal.el !== 'none') {
        this.drawElementAccent(g, p.x + Math.cos(dir) * (p.r + 12), p.y + Math.sin(dir) * (p.r + 12),
          3.4, dir, castPal, run.t, 2.2, k * 0.8);
      }
    }
  }

  /**
   * 武器 1 つの絵。原点が握り、+X が切っ先。
   * 画像ファイルを使わず、墨の線と紙色の面だけで描く。
   */
  drawWeaponGlyph(g, glyph, scale = 1, color = '#d4a94e', alpha = 1, inkK = 1, tier = 0) {
    const s = Math.max(0.4, scale);
    const cell = WEAPON_CELLS[glyph];
    if (this._weaponImg && cell != null) {
      const cw = this._weaponImg.naturalWidth / 6;
      const ch = this._weaponImg.naturalHeight / 3;
      g.save();
      g.scale(s, s);
      g.globalAlpha *= alpha;
      if (glyph === '弓') {
        // 弓の絵は弦が上・握りが下中央の横向き。そのまま置くと弓身が
        // 照準と平行になって剣状に見える。90度回して弓身を照準と直交させ、
        // 握りを原点に合わせる (弦は手前、弓腹は照準側)。
        g.rotate(-Math.PI / 2);
        g.drawImage(this._weaponImg, (cell % 6) * cw, Math.floor(cell / 6) * ch, cw, ch,
          -23, -15, 46, 23);
      } else {
        // 握りが原点、切っ先が +X。絵の全長を約36単位に合わせる。
        g.drawImage(this._weaponImg, (cell % 6) * cw, Math.floor(cell / 6) * ch, cw, ch,
          -5, -9, 36, 18);
      }
      if (tier > 0) {
        g.globalAlpha *= 0.35 + tier * 0.2;
        g.strokeStyle = '#d4a94e';
        g.lineWidth = 1.1;
        g.beginPath(); g.moveTo(-3, 7.5); g.lineTo(29, 7.5); g.stroke();
      }
      g.restore();
      return;
    }
    const ink = 'rgba(28, 35, 49, .92)';
    const pale = 'rgba(255, 253, 247, .96)';
    g.save();
    g.scale(s, s);
    g.globalAlpha *= alpha;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.strokeStyle = ink;
    // 紙色の刃は背景に溶ける。振っている間は墨の縁を太くして形を立てる。
    g.lineWidth = 1.2 * inkK;
    g.fillStyle = pale;

    const blade = (len, width = 2.4, curve = 0.08) => {
      g.beginPath();
      g.moveTo(2, -width);
      g.quadraticCurveTo(len * 0.72, -width + curve, len, 0);
      g.quadraticCurveTo(len * 0.72, width + curve, 2, width);
      g.closePath();
      g.fill();
      g.stroke();
      g.beginPath();
      g.moveTo(1.5, -width * 1.35);
      g.lineTo(1.5, width * 1.35);
      g.stroke();
      g.beginPath();
      g.moveTo(-7, 0);
      g.lineTo(1.5, 0);
      g.stroke();
      // 柄巻き。
      g.globalAlpha *= 0.6;
      for (let i = 0; i < 3; i++) {
        g.beginPath();
        g.moveTo(-6 + i * 2, -1.1);
        g.lineTo(-4.8 + i * 2, 1.1);
        g.stroke();
      }
    };

    switch (glyph) {
      case '刃': {
        // 幅広の片刃 (鉈寄り)。峰は真っ直ぐ、刃だけが膨らむ。柄は短い。
        // 剣 (細い諸刃 + 鍔) と 24px でも見分けられることを優先する。
        g.fillStyle = pale;
        g.beginPath();
        g.moveTo(2, -4.8);
        g.lineTo(16, -5.4);
        g.quadraticCurveTo(25, -4.2, 30, 0.4);
        g.quadraticCurveTo(22, 3.4, 15.5, 3.2);
        g.lineTo(2, 2.8);
        g.closePath();
        g.fill(); g.stroke();
        // 峰の線は 1 本だけ。刃側を濃くして片刃に見せる。
        g.beginPath(); g.moveTo(3, -4.2); g.lineTo(27.6, -0.6); g.stroke();
        g.beginPath(); g.moveTo(0.6, -5); g.lineTo(0.6, 5); g.stroke();
        // 短い柄と柄巻き。
        g.beginPath();
        g.moveTo(-6.6, -1.8); g.lineTo(0.6, -1.4); g.lineTo(0.6, 1.4); g.lineTo(-6.6, 1.8);
        g.closePath(); g.fill(); g.stroke();
        g.globalAlpha *= 0.6;
        for (let i = 0; i < 3; i++) {
          g.beginPath(); g.moveTo(-5.4 + i * 1.9, -1.5); g.lineTo(-4.4 + i * 1.9, 1.5); g.stroke();
        }
        break;
      }
      case '刀':
        // 反りの強い日本刀。剣 (諸刃) と見分けがつくよう、片刃の曲線で描く。
        g.beginPath();
        g.moveTo(2, -2.1);
        g.quadraticCurveTo(17, -5.4, 29, -0.4);
        g.quadraticCurveTo(20, 3.2, 2, 2.1);
        g.closePath();
        g.fill(); g.stroke();
        g.beginPath(); g.moveTo(1.5, -3.1); g.lineTo(1.5, 3.1); g.stroke();
        g.beginPath(); g.moveTo(-8, 0.4); g.lineTo(1.5, 0.4); g.stroke();
        g.globalAlpha *= 0.6;
        for (let i = 0; i < 3; i++) {
          g.beginPath(); g.moveTo(-7 + i * 2, -1); g.lineTo(-5.8 + i * 2, 1.6); g.stroke();
        }
        break;
      case '剣': {
        // 細い諸刃。幅広の刃 (刃) と分けるため、鍔と柄頭を必ず足す。
        g.fillStyle = pale;
        g.beginPath();
        g.moveTo(2, -1.9);
        g.quadraticCurveTo(15, -2.2, 27, 0);
        g.quadraticCurveTo(15, 2.2, 2, 1.9);
        g.closePath();
        g.fill(); g.stroke();
        // 峰の線 (両刃)。
        g.beginPath(); g.moveTo(3, 0); g.lineTo(26, 0); g.stroke();
        // 十字鍔。
        g.beginPath(); g.moveTo(1.2, -5.2); g.lineTo(1.2, 5.2); g.stroke();
        g.beginPath(); g.moveTo(-0.2, -4.2); g.lineTo(2.6, -4.2); g.stroke();
        g.beginPath(); g.moveTo(-0.2, 4.2); g.lineTo(2.6, 4.2); g.stroke();
        // 柄と柄頭。
        g.beginPath(); g.moveTo(-8, 0); g.lineTo(1.2, 0); g.stroke();
        g.fillStyle = color;
        g.beginPath(); g.arc(-8.4, 0, 1.6, 0, TAU); g.fill(); g.stroke();
        break;
      }
      case '斧': {
        // 柄の先に、背の平らな大斧。刃こぼれは墨の線で刻む。
        g.beginPath(); g.moveTo(-11, 4); g.lineTo(11, -2); g.stroke();
        g.fillStyle = pale;
        g.beginPath();
        g.moveTo(6, -6);
        g.quadraticCurveTo(17, -15, 24, -3);
        g.quadraticCurveTo(17, 4, 7, 3);
        g.closePath();
        g.fill(); g.stroke();
        g.strokeStyle = color;
        g.lineWidth = 1.4;
        g.beginPath();
        g.moveTo(14, -9);
        g.quadraticCurveTo(19, -5, 16.5, -0.5);
        g.stroke();
        break;
      }
      case '槌': {
        // 柄の先に四角い頭。柄と頭をつなげて描き、宙に浮いて見せない。
        g.save();
        g.rotate(-0.22);
        g.beginPath(); g.moveTo(-13, 3); g.lineTo(13, 0); g.stroke();
        g.fillStyle = pale;
        g.fillRect(6, -9, 11, 18);
        g.strokeRect(6, -9, 11, 18);
        g.fillStyle = color;
        g.fillRect(9, -6.5, 3.2, 13);
        g.strokeStyle = ink;
        g.lineWidth = 1;
        g.beginPath(); g.moveTo(-13, 3); g.lineTo(-16, 4); g.stroke();
        g.restore();
        break;
      }
      case '槍': {
        // 直線の穂先。柄の長い突き武器。
        g.beginPath(); g.moveTo(-12, 0); g.lineTo(21, 0); g.stroke();
        g.fillStyle = pale;
        g.beginPath();
        g.moveTo(20, -3.2); g.lineTo(31, 0); g.lineTo(20, 3.2); g.closePath();
        g.fill(); g.stroke();
        g.strokeStyle = color;
        for (let i = 0; i < 3; i++) {
          g.beginPath(); g.moveTo(12 + i * 2.5, -3); g.lineTo(12 + i * 2.5, 3); g.stroke();
        }
        break;
      }
      case '矛': {
        // 矛は穂先が葉型で、柄が短く、石突が付く。
        g.beginPath(); g.moveTo(-4, 0); g.lineTo(14, 0); g.stroke();
        g.fillStyle = pale;
        g.beginPath();
        g.moveTo(13, -4.4);
        g.quadraticCurveTo(22, -4.2, 28, 0);
        g.quadraticCurveTo(22, 4.2, 13, 4.4);
        g.quadraticCurveTo(15, 0, 13, -4.4);
        g.closePath();
        g.fill(); g.stroke();
        g.fillStyle = color;
        g.beginPath(); g.arc(15, 0, 1.5, 0, TAU); g.fill();
        g.strokeStyle = ink;
        g.beginPath(); g.moveTo(-4, 0); g.lineTo(-7, 2.6); g.stroke();
        break;
      }
      case '弓': {
        g.strokeStyle = ink;
        g.lineWidth = 1.5;
        g.beginPath(); g.arc(2, 0, 12, -1.15, 1.15); g.stroke();
        g.strokeStyle = color;
        g.lineWidth = 1;
        g.beginPath(); g.moveTo(6.5, -11); g.lineTo(-3, 0); g.lineTo(6.5, 11); g.stroke();
        g.strokeStyle = ink;
        g.beginPath(); g.moveTo(-2, -2); g.lineTo(12, 0); g.lineTo(-2, 2); g.stroke();
        break;
      }
      case '銃': {
        // 真上から見た拳銃。銃身 (スライド) が +X、握りは後ろ (-X) へ伸びる。
        // 横から見た絵にしないよう、銃身の軸を挟んで上下対称に描く。
        // 照星・照門と、スライド後部の刻みで「上から見ている」ことを示す。
        g.fillStyle = pale;
        g.beginPath();
        g.moveTo(-9.0, -3.4);
        g.lineTo(-2.4, -3.0);
        g.lineTo(15.4, -2.5);
        g.lineTo(18.0, -1.5);
        g.lineTo(18.0, 1.5);
        g.lineTo(15.4, 2.5);
        g.lineTo(-2.4, 3.0);
        g.lineTo(-9.0, 3.4);
        g.quadraticCurveTo(-11.6, 0, -9.0, -3.4);
        g.closePath();
        g.fill(); g.stroke();
        // スライド後部の刻み。
        g.lineWidth = 0.8;
        for (let i = 0; i < 3; i++) {
          const x = -4.2 + i * 1.9;
          g.beginPath(); g.moveTo(x, -2.7); g.lineTo(x, 2.7); g.stroke();
        }
        g.lineWidth = 1.2;
        // 銃身の色の帯。
        g.fillStyle = color;
        g.fillRect(2.0, -1.3, 12.0, 2.6);
        // 銃口。
        g.fillStyle = ink;
        g.beginPath(); g.ellipse(17.3, 0, 0.9, 1.2, 0, 0, TAU); g.fill();
        // 照星 (前) と照門 (後ろ、左右 2 つ)。
        g.fillStyle = color;
        g.beginPath(); g.arc(13.4, 0, 0.8, 0, TAU); g.fill();
        g.beginPath(); g.arc(-5.6, -1.7, 0.6, 0, TAU); g.fill();
        g.beginPath(); g.arc(-5.6, 1.7, 0.6, 0, TAU); g.fill();
        break;
      }
      case '鋏': {
        // 真上から見た鋏。要 (軸) を中心に、二枚の刃が前へ少し開き、
        // 握りの輪が後ろへ開く。上下 (左右) を対称に描く。
        for (const side of [-1, 1]) {
          // 刃。要から前へ、外へ開きながら細くなる楔。
          g.fillStyle = pale;
          g.beginPath();
          g.moveTo(1.0, side * 0.2);
          g.lineTo(12.0, side * 2.2);
          g.lineTo(20.6, side * 3.6);
          g.lineTo(19.6, side * 1.9);
          g.lineTo(11.4, side * 0.5);
          g.closePath();
          g.fill(); g.stroke();
          // 刃の峰 (片刃に見せる)。
          g.strokeStyle = color;
          g.lineWidth = 0.9;
          g.beginPath();
          g.moveTo(2.4, side * 1.2);
          g.lineTo(18.2, side * 2.9);
          g.stroke();
          g.strokeStyle = ink;
          g.lineWidth = 1.2;
          // 柄と握りの輪。刃とは逆向きに開く。
          g.beginPath();
          g.moveTo(-0.4, side * 0.3);
          g.lineTo(-6.4, side * 2.6);
          g.stroke();
          g.beginPath();
          g.ellipse(-9.8, side * 4.0, 3.4, 2.3, 0, 0, TAU);
          g.stroke();
        }
        // 要 (軸) の鋲。
        g.fillStyle = color;
        g.beginPath(); g.arc(0, 0, 1.9, 0, TAU); g.fill(); g.stroke();
        break;
      }
      case '鋸': {
        // 真上から見た鋸。細長い刃の片側に歯を並べ、後ろに柄が付く。
        // 歯を片側だけに出すことで、剣や鉈と見分けがつく。
        g.fillStyle = pale;
        g.beginPath();
        g.moveTo(-2.0, -3.0);
        g.lineTo(20.0, -2.2);
        g.lineTo(20.0, 0.2);
        g.lineTo(-2.0, 1.0);
        g.closePath();
        g.fill(); g.stroke();
        // 歯。
        for (let i = 0; i < 7; i++) {
          const x = 3.4 + i * 2.4;
          g.beginPath();
          g.moveTo(x, 0.9);
          g.lineTo(x + 1.1, 3.0);
          g.lineTo(x + 2.2, 0.9);
          g.closePath();
          g.fill(); g.stroke();
        }
        // 柄。
        g.beginPath();
        g.moveTo(-2.2, -3.2);
        g.lineTo(-11.4, -2.6);
        g.quadraticCurveTo(-12.6, 0, -11.4, 2.2);
        g.lineTo(-2.2, 1.2);
        g.closePath();
        g.fill(); g.stroke();
        g.fillStyle = color;
        g.beginPath(); g.arc(-3.0, -1.2, 1.1, 0, TAU); g.fill();
        break;
      }
      case '針': {
        g.fillStyle = pale;
        g.beginPath(); g.moveTo(-7, 0); g.lineTo(19, -0.8); g.lineTo(24, 0);
        g.lineTo(19, 0.8); g.closePath(); g.fill(); g.stroke();
        g.fillStyle = color;
        g.beginPath(); g.arc(-6, 0, 2, 0, TAU); g.fill();
        break;
      }
      case '爪': {
        // 3 本の鉤爪。先を尖らせ、墨で縁を締める。
        for (const [lw, col] of [[3.8, ink], [2.1, pale]]) {
          g.strokeStyle = col;
          g.lineWidth = lw;
          g.lineCap = 'round';
          for (let i = 0; i < 3; i++) {
            const y0 = -6 + i * 6;
            g.beginPath();
            g.moveTo(-1, y0);
            g.quadraticCurveTo(10, y0 - 3.5, 15 - i, y0 + 3.2 + i * 1.1);
            g.lineTo(22 - i * 2.4, y0 - 1.5 + i * 1.6);
            g.stroke();
          }
        }
        g.fillStyle = color;
        g.beginPath(); g.arc(-3, 0, 1.7, 0, TAU); g.fill();
        break;
      }
      case '牙': {
        // 上下の牙。付け根は太く、先へ細く尖らせる。
        g.fillStyle = pale;
        for (const side of [-1, 1]) {
          g.beginPath();
          g.moveTo(-6, side * 1.4);
          g.quadraticCurveTo(4, side * 6.4, 20, side * 0.6);
          g.quadraticCurveTo(5, side * 2.4, -6, side * 3.4);
          g.closePath();
          g.fill(); g.stroke();
          g.strokeStyle = color;
          g.lineWidth = 0.9;
          g.beginPath();
          g.moveTo(-4, side * 2.2);
          g.quadraticCurveTo(6, side * 4.2, 17, side * 1.1);
          g.stroke();
          g.strokeStyle = ink;
          g.lineWidth = 1.2;
        }
        g.fillStyle = color;
        g.beginPath(); g.arc(-8, 0, 1.7, 0, TAU); g.fill();
        break;
      }
      case '拳': {
        // 握った拳。こぶしの山を 3 つ並べる。
        g.fillStyle = pale;
        g.beginPath();
        g.moveTo(-2, -6.5);
        g.quadraticCurveTo(7, -8.5, 10.5, -4);
        g.quadraticCurveTo(12.5, 0, 9.5, 4.5);
        g.quadraticCurveTo(5, 8, -2, 6.5);
        g.quadraticCurveTo(-5, 0, -2, -6.5);
        g.closePath();
        g.fill(); g.stroke();
        g.strokeStyle = ink;
        g.lineWidth = 1.1;
        for (let i = 0; i < 3; i++) {
          g.beginPath();
          g.arc(4.5, -4 + i * 4, 3.4, -1.2, 1.2);
          g.stroke();
        }
        g.fillStyle = color;
        g.beginPath(); g.arc(-1, -4, 1.5, 0, TAU); g.fill();
        break;
      }
      case '杖': {
        g.beginPath(); g.moveTo(-12, 3); g.lineTo(17, -3); g.stroke();
        g.fillStyle = pale;
        g.beginPath(); g.arc(19, -4, 4.5, 0, TAU); g.fill(); g.stroke();
        g.fillStyle = color;
        g.globalAlpha *= 0.8;
        g.beginPath(); g.arc(19, -4, 2.2, 0, TAU); g.fill();
        break;
      }
      case '鎖': {
        // 鎖は墨の輪を連ねる。紙色だけでは紙に溶けるので墨で描く。
        g.strokeStyle = ink;
        g.lineWidth = 1.5;
        g.beginPath(); g.moveTo(-8, 0); g.lineTo(2, 0); g.stroke();
        for (let i = 0; i < 5; i++) {
          g.beginPath();
          g.ellipse(4 + i * 4.4, (i % 2 ? -2 : 2), 2.6, 1.5, i % 2 ? 0.5 : -0.5, 0, TAU);
          g.stroke();
        }
        g.fillStyle = color;
        g.beginPath(); g.arc(-2, 0, 1.5, 0, TAU); g.fill();
        break;
      }
      case '鞭': {
        // 鞭は皮の帯。墨の縁で紙から起こす。
        g.strokeStyle = ink;
        g.lineWidth = 3.6;
        g.beginPath(); g.moveTo(-8, 0); g.lineTo(2, 0); g.stroke();
        g.strokeStyle = pale;
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(2, 0);
        for (let i = 1; i <= 4; i++) g.lineTo(2 + i * 4, (i % 2 ? -3 : 3));
        g.stroke();
        g.strokeStyle = color;
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(2, 0);
        for (let i = 1; i <= 4; i++) g.lineTo(2 + i * 4, (i % 2 ? -3 : 3));
        g.stroke();
        break;
      }
      case '環': {
        // 環は太い輪に宝玉。
        g.strokeStyle = pale; g.lineWidth = 3.4;
        g.beginPath(); g.arc(5, 0, 8, 0, TAU); g.stroke();
        g.strokeStyle = ink; g.lineWidth = 1;
        g.beginPath(); g.arc(5, 0, 8, 0, TAU); g.stroke();
        g.fillStyle = color;
        g.beginPath(); g.arc(5, 0, 1.8, 0, TAU); g.fill();
        break;
      }
      case '輪': {
        // 輪は車輪。輻 (スポーク) を入れて環と分ける。
        g.strokeStyle = pale; g.lineWidth = 2.4;
        g.beginPath(); g.arc(5, 0, 8, 0, TAU); g.stroke();
        g.strokeStyle = ink; g.lineWidth = 1;
        g.beginPath(); g.arc(5, 0, 8, 0, TAU); g.stroke();
        for (let i = 0; i < 6; i++) {
          const aa = (i / 6) * TAU;
          g.beginPath();
          g.moveTo(5, 0);
          g.lineTo(5 + Math.cos(aa) * 8, Math.sin(aa) * 8);
          g.stroke();
        }
        break;
      }
      case '還': {
        g.fillStyle = pale;
        g.beginPath(); g.arc(7, 0, 6, 0, TAU); g.fill(); g.stroke();
        g.fillStyle = color;
        g.globalAlpha *= 0.75;
        g.beginPath(); g.arc(7, 0, 3, 0, TAU); g.fill();
        break;
      }
      case '玉': {
        // 玉 = 単体の球。核は 1 つ。
        g.fillStyle = pale;
        g.beginPath(); g.arc(7, 0, 6, 0, TAU); g.fill(); g.stroke();
        g.fillStyle = color;
        g.beginPath(); g.arc(7, 0, 2.6, 0, TAU); g.fill();
        break;
      }
      case '球': {
        // 球 = 分裂する球。核を 2 つ置き、割れる線を入れる。
        g.fillStyle = pale;
        g.beginPath(); g.arc(7, 0, 6.4, 0, TAU); g.fill(); g.stroke();
        g.fillStyle = color;
        g.beginPath(); g.arc(4.6, -1.8, 2.1, 0, TAU); g.fill();
        g.beginPath(); g.arc(9.4, 1.8, 2.1, 0, TAU); g.fill();
        g.beginPath(); g.moveTo(2.6, -5.4); g.lineTo(11.4, 5.4); g.stroke();
        break;
      }
      case '弾': {
        // 弾 = 弾丸。楕円 + 薬莢の縁。
        g.fillStyle = pale;
        g.beginPath(); g.ellipse(5, 0, 7, 4.2, 0, 0, TAU); g.fill(); g.stroke();
        g.fillStyle = color;
        g.beginPath(); g.arc(-1.4, 0, 1.9, 0, TAU); g.fill();
        g.beginPath(); g.moveTo(-5.6, -3.4); g.lineTo(-5.6, 3.4); g.stroke();
        break;
      }
      case '爆': {
        // 爆 = 破裂する弾。楕円の外へ 6 本の棘。
        g.fillStyle = pale;
        g.beginPath(); g.ellipse(4, 0, 6.4, 4.4, 0, 0, TAU); g.fill(); g.stroke();
        g.strokeStyle = color;
        g.lineWidth = 1.4;
        for (let i = 0; i < 6; i++) {
          const aa = (i / 6) * TAU;
          g.beginPath();
          g.moveTo(4 + Math.cos(aa) * 5.6, Math.sin(aa) * 4.0);
          g.lineTo(4 + Math.cos(aa) * 9.2, Math.sin(aa) * 6.8);
          g.stroke();
        }
        break;
      }
      case '光': {
        // 光は十字の光条。
        g.strokeStyle = color;
        g.lineWidth = 1.6;
        for (let i = 0; i < 4; i++) {
          const aa = (i / 4) * TAU + Math.PI / 4;
          const len = i % 2 ? 9 : 15;
          g.beginPath();
          g.moveTo(Math.cos(aa) * 3, Math.sin(aa) * 3);
          g.lineTo(Math.cos(aa) * len, Math.sin(aa) * len);
          g.stroke();
        }
        g.fillStyle = pale;
        g.beginPath(); g.arc(0, 0, 4.6, 0, TAU); g.fill(); g.stroke();
        break;
      }
      case '雷': {
        // 雷は稲妻の折れ線。
        g.fillStyle = pale;
        g.beginPath();
        g.moveTo(2, -8); g.lineTo(-5, 1); g.lineTo(-0.5, 1);
        g.lineTo(-2, 9); g.lineTo(7, -1); g.lineTo(2, -1);
        g.closePath();
        g.fill(); g.stroke();
        g.fillStyle = color;
        g.globalAlpha *= 0.7;
        g.beginPath();
        g.moveTo(1, -5); g.lineTo(-2, 0); g.lineTo(1, 0); g.lineTo(0, 5);
        g.lineTo(3.6, 0); g.lineTo(1, 0);
        g.closePath(); g.fill();
        break;
      }
      case '渦': {
        // 渦は螺旋。
        g.strokeStyle = color;
        g.lineWidth = 1.4;
        g.beginPath();
        for (let i = 0; i <= 40; i++) {
          const f = i / 40;
          const aa = f * TAU * 1.8;
          const rr = 1.5 + f * 10;
          const x = Math.cos(aa) * rr, y = Math.sin(aa) * rr;
          if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
        }
        g.stroke();
        break;
      }
      case '鉄球': {
        // 鎖の先の鉄の塊。球そのものが武器。鋳物の重さを出す。
        g.strokeStyle = ink;
        g.lineWidth = 1.4;
        for (let i = 0; i < 4; i++) {
          g.beginPath();
          g.arc(-9 - i * 3.6, Math.sin(i * 1.9) * 1.4, 1.5, 0, TAU);
          g.stroke();
        }
        // 鉄の玉。縁は厚く、照りと鋳肌を乗せる。
        g.fillStyle = pale;
        g.beginPath(); g.arc(6, 0, 8.4, 0, TAU); g.fill();
        g.save();
        g.beginPath(); g.arc(6, 0, 8.4, 0, TAU); g.clip();
        g.globalAlpha *= 0.5;
        g.fillStyle = color;
        g.beginPath(); g.arc(7.8, 2.4, 7.6, 0, TAU); g.fill();
        g.globalAlpha *= 0.8;
        g.fillStyle = pale;
        g.beginPath(); g.arc(3.6, -3, 3.4, 0, TAU); g.fill();
        g.restore();
        g.strokeStyle = 'rgba(28, 35, 49, .85)';
        g.lineWidth = 1.8;
        g.beginPath(); g.arc(6, 0, 8.4, 0, TAU); g.stroke();
        // 鋲。2 つ。
        g.fillStyle = ink;
        g.globalAlpha *= 0.7;
        g.beginPath(); g.arc(9, -2.6, 0.9, 0, TAU); g.fill();
        g.beginPath(); g.arc(3.2, 3.4, 0.9, 0, TAU); g.fill();
        break;
      }
      case '双剣': {
        // 二刀。同じ形の刃を上下に並べる。
        g.save();
        g.translate(0, -3.4);
        g.fillStyle = color;
        blade(21, 1.9, 0.03);
        g.restore();
        g.save();
        g.translate(0, 3.4);
        g.fillStyle = color;
        blade(21, 1.9, 0.03);
        g.restore();
        break;
      }
      case '分身': {
        // 式神。炎の形をした小さな霊。
        g.fillStyle = pale;
        g.beginPath();
        g.moveTo(9, 0);
        g.quadraticCurveTo(4, -9, -3, -6);
        g.quadraticCurveTo(-11, -2, -6, 0);
        g.quadraticCurveTo(-11, 2, -3, 6);
        g.quadraticCurveTo(4, 9, 9, 0);
        g.closePath();
        g.fill(); g.stroke();
        g.fillStyle = color;
        g.globalAlpha *= 0.8;
        g.beginPath();
        g.ellipse(1, 0, 3.4, 4.4, 0, 0, TAU);
        g.fill();
        break;
      }
      default:
        blade(23, 2.2, 0.06);
        break;
    }

    // 練 (Lv4–6) = 柄に沿う属性色の象嵌 1 本。極 (Lv7–8) = 金の縁と菱形 2 つ。
    if (tier >= 1) {
      g.save();
      g.globalAlpha *= 0.9;
      g.strokeStyle = color;
      g.lineWidth = 0.9;
      g.beginPath(); g.moveTo(-6.6, 0); g.lineTo(0.4, 0); g.stroke();
      g.beginPath(); g.moveTo(2.2, -3.2); g.lineTo(2.2, 3.2); g.stroke();
      g.restore();
    }
    if (tier >= 2) {
      g.save();
      g.globalAlpha *= 0.95;
      g.strokeStyle = '#8a5f00';
      g.fillStyle = '#8a5f00';
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(-7.4, -2.2); g.lineTo(-7.4, 2.2); g.stroke();
      for (const [dx, dy] of [[-5.2, 0], [4.0, 0]]) {
        g.beginPath();
        g.moveTo(dx, dy - 1.1); g.lineTo(dx + 1.1, dy); g.lineTo(dx, dy + 1.1); g.lineTo(dx - 1.1, dy);
        g.closePath(); g.fill();
      }
      g.restore();
    }
    g.restore();
  }

  /**
   * 常時表示する手元の武器。握りを手の位置に置き、刃先を向ける。
   * 近接は構え (斜め下)、振っている間は刃の角度。射撃・術は狙いへ向ける。
   */
  drawHeldWeapon(run, face) {
    const p = run.player;
    const rep = run.weaponReport ? run.weaponReport() : [];
    if (!rep.length) return;
    const isOn = (r) => r.active ?? r.ok ?? r.res?.active;
    const main = rep.find(isOn) || rep[0];
    const res = main?.res;
    if (!res) return;
    const glyph = res.tail || main.wi?.def?.glyph || '刃';
    const lv = Number(main.wi?.level) || 1;
    const tier = lv >= 7 ? 2 : lv >= 4 ? 1 : 0;
    const melee = ['刃', '剣', '刀', '斧', '槌', '槍', '矛', '牙', '爪', '拳', '鋏', '鋸', '鎖', '鞭'].includes(glyph);
    const m = main.wi?.motion;
    const pose = m ? motionPose(m) : null;
    const attacking = pose && (pose.phase === 'windup' || pose.phase === 'strike' || pose.phase === 'follow');
    // 刃・剣・刀の攻撃中は、攻撃コマの中の刃が武器。二本目を描かない。
    if (attacking && ['刃', '剣', '刀', '斧', '槌', '槍', '矛', '針', '銃', '弓', '鞭', '鎖', '爪', '牙', '拳', '鋏', '鋸', '杖', '盾'].includes(glyph)) return;
    const aim = attacking && m ? p.faceVis ?? p.face
      : (p.castDir ?? p.faceVis ?? p.face);
    let ang = aim;
    if (melee) ang = attacking && pose ? pose.angle : aim + 0.85;
    // 弓は体から離して大きく構える。小さいと剣状の棒にしか見えない。
    const hand = p.r * (glyph === '弓' ? 1.15 : 0.62);
    const hx = p.x + Math.cos(aim) * hand;
    const hy = p.y - p.r * 1.6 + Math.sin(aim) * hand * 0.5;
    const g = this.ctx;
    g.save();
    g.translate(hx, hy);
    g.rotate(ang);
    const heldScale = glyph === '弓' ? 1.45 : 1.05;
    g.scale(heldScale, heldScale);
    this.drawWeaponGlyph(g, glyph, 1, res.elementInfo?.color || '#b8381f', 0.92, 1.15, tier);
    g.restore();
  }

  /**
   * 振る武器そのもの (drawWeaponGlyph の絵を、振りの角度に置く)。
   * 弧の帯だけでは「何で斬ったか」が読めないので、手元の武器を描く。
   * 予備動作では薄く (構えが見える)、打撃ではスマッジの残像を重ねる。
   * 武器の絵は握りが原点・刃が +X (約 30 単位) なので、間合いの
   * 62% まで届く倍率に換算する。扇の外へは出ない。
   * 突きは線そのものが武器 (thrust 側で描く) なので対象外。
   */
  drawSwingWeapon(g, s, m, pose, reach, color, fade) {
    const fam = m.family || 'slash';
    const style = m.style || 'arc';
    if (fam !== 'slash' && fam !== 'smash' && fam !== 'claw' && fam !== 'bite' && fam !== 'punch') return;
    // 間合いが広い武器 (槌・大斧) でも、絵が画面を埋めるほど大きくならない
    // よう上限を置く (1.84)。間合いそのものは当たり判定側の値。
    // 自機 (半径 13) より武器が大きく見えないよう、振りでも 1.35 倍を上限にする。
    const scale = clamp((reach * 0.58) / 30, 0.45, 1.8);
    const head = pose.angle;
    const baseAlpha = pose.phase === 'windup' ? 0.5 : 0.95;
    // 斬撃の軌跡は、刃と同じ瞬間に描く。打撃の瞬間に初めて置くと、
    // 振り終わった刃の隣に棒が 1 本出ただけに見えていた (1.84)。
    if (style === 'wave' && fam === 'slash') {
      this.drawWaveSwing(g, s, m, pose, reach, color, fade);
    }
    // スマッジ: 速い振りの残像を、少し遅れた角度に引き伸ばして重ねる。
    // 12 の原則の squash & stretch。pose.smear は打撃中の速さから決まる。
    // wave は軌跡の帯が残像の役目を果たす。刃の形のゴーストを重ねると
    // 「もう 1 本の刃」に見えるので描かない (1.84)。
    if (style !== 'wave' && pose.phase === 'strike' && pose.smear > 0.05 && pose.ghosts.length) {
      const gh = pose.ghosts[0];
      g.save();
      g.translate(s.x, s.y);
      g.rotate(m.baseAim + gh.rel);
      g.scale(scale * (1 + pose.smear * 0.5), scale);
      this.drawWeaponGlyph(g, m.glyph, 1, color, 0.24 * pose.smear * fade, 1.4, m.tier || 0);
      g.restore();
    }
    // 武器そのものは手元 (drawHeldWeapon) が振りの角度で描く。
    // ここでもう1本描くと、体から離れた刃が浮いて見える。
  }

  /**
   * 打撃の軌跡。**当たり判定の扇 (m.arc) と間合い (m.reach) の内側だけ**を描く。
   * 武器種 (style) ごとに軌跡の作り方を変える。
   *   wave    … 刃を離れた三日月が、扇の外周まで飛ぶ (刃・刀・剣・汎用の刃・双剣)
   *   sweep   … 扇の端から端へ、左右に振り抜く (鋸)
   *   arc / claw / smash / punch / bite     … それぞれの弧
   *   thrust  … 突きは弧ではなく、前へ伸びる線 (槍・矛)
   * 予備動作では軌跡を出さず、打撃の瞬間から墨と色が走る。
   */
  drawMotionSlash(s, run) {
    return; // 斬撃エフェクトは廃止 (1.90)。武器そのものの動きで示す。
    const g = this.ctx;
    const m = s.motion;
    const pose = motionPose(m);
    if (!pose) return;
    const family = m.family || 'slash';
    const style = m.style || 'arc';
    // 軌跡の体色は 3 層パレットの mid。芯の照りは drawElementAccent で足す。
    const mPal = (m.el && m.el !== 'none') ? this.palFor(m.el, m.elSub || null) : null;
    const color = mPal ? mPal.mid : (s.color || m.color || '#d4a94e');
    // 描画に使う半径と扇は、当たり判定とまったく同じ値。
    const reach = Math.max(18, m.reach || s.r || 40);
    const arc = Number(m.arc) > 0.02 ? m.arc : (Number(s.arc) > 0.02 ? s.arc : Math.PI / 1.5);
    const aFrom = m.baseAim + m.from;
    const aTo = m.baseAim + m.to;
    const dir = Math.sign(aTo - aFrom) || 1;
    const head = pose.angle;
    const fade = pose.phase === 'recover' ? 1 - pose.phaseT : 1;

    g.save();
    g.globalCompositeOperation = 'source-over';
    g.lineCap = 'round';
    g.lineJoin = 'round';

    // 構え。まだ切っていないので、刃先がきらめくだけ。
    // 武器そのものも薄く見せる。構えが見えると、振りかぶりが読める。
    if (pose.phase === 'windup') {
      const a = aFrom;
      g.globalAlpha = 0.38 * pose.phaseT;
      g.fillStyle = '#fffdf7';
      g.beginPath();
      g.arc(s.x + Math.cos(a) * reach * 0.66, s.y + Math.sin(a) * reach * 0.66,
        1.2 + pose.phaseT * 1.8, 0, TAU);
      g.fill();
      g.restore();
      return;
    }
    if (fade <= 0.01) {
      g.restore();
      return;
    }

    if (family === 'thrust') {
      // 突き。角度を振らず、前へ伸びる線で見せる。
      // 槍・矛は残像の線を遅れて重ねる (速い一線ほど残像が長い)。
      for (const gh of this.ghostList(pose)) {
        const ga = m.baseAim + gh.rel;
        g.globalAlpha = gh.alpha * 0.5 * fade;
        g.strokeStyle = color;
        g.lineWidth = 1.4;
        g.beginPath();
        g.moveTo(s.x + Math.cos(ga) * reach * 0.3, s.y + Math.sin(ga) * reach * 0.3);
        g.lineTo(s.x + Math.cos(ga) * reach * 0.94, s.y + Math.sin(ga) * reach * 0.94);
        g.stroke();
      }
      const ext = clamp(pose.extension, 0.4, 1.1);
      const r0 = reach * 0.3 * ext;
      const r1 = reach * ext;
      const a = head;
      for (const [lw, col, al] of [
        [6.5, 'rgba(28, 35, 49, .38)', 0.5],
        [4.0, 'rgba(255, 253, 247, .9)', 0.8],
        [1.8, color, 0.92],
      ]) {
        g.globalAlpha = al * fade;
        g.strokeStyle = col;
        g.lineWidth = lw;
        g.beginPath();
        g.moveTo(s.x + Math.cos(a) * r0, s.y + Math.sin(a) * r0);
        g.lineTo(s.x + Math.cos(a) * r1, s.y + Math.sin(a) * r1);
        g.stroke();
      }
      g.globalAlpha = 0.8 * fade * (0.4 + pose.impact);
      g.fillStyle = '#fffdf7';
      g.beginPath();
      g.arc(s.x + Math.cos(a) * r1, s.y + Math.sin(a) * r1, 2 + pose.impact * 2, 0, TAU);
      g.fill();
      g.restore();
      return;
    }

    // 当たる範囲。扇の外周を細い一線で示す。軌跡はこの内側だけを走る。
    g.globalAlpha = (style === 'wave' ? 0.07 : 0.15) * fade * (1 + pose.flash * 0.5);
    g.strokeStyle = color;
    g.lineWidth = 1;
    g.beginPath();
    g.arc(s.x, s.y, reach, m.baseAim - arc / 2, m.baseAim + arc / 2);
    g.stroke();
    if (style !== 'wave') {
      // 扇の両端に、刃が通る目安の刻み。
      g.globalAlpha = 0.22 * fade;
      for (const sgn of [-1, 1]) {
        const a = m.baseAim + sgn * arc / 2;
        g.beginPath();
        g.moveTo(s.x + Math.cos(a) * reach * 0.88, s.y + Math.sin(a) * reach * 0.88);
        g.lineTo(s.x + Math.cos(a) * reach, s.y + Math.sin(a) * reach);
        g.stroke();
      }
    }

    // 残像 (ゴースト)。打撃の少し前の角度を薄く重ね、速さと重さを出す。
    if (style !== 'wave') {
      for (const gh of this.ghostList(pose)) {
        const ga = m.baseAim + gh.rel;
        this.bandArc(s.x, s.y, reach * 0.97, ga - 0.05 * dir, ga + 0.02 * dir, 0.8, color, gh.alpha * fade);
      }
      // 速度線。刃先の後ろに、進行と逆向きの短い白線を 3 本。
      if (this.decor !== 'off' && pose.phase === 'strike' && pose.speed > 0.6) {
        g.globalAlpha = 0.4 * fade * clamp(pose.speed / 3, 0, 1);
        g.strokeStyle = 'rgba(255, 253, 247, .9)';
        g.lineWidth = 1.1;
        for (let i = 0; i < 3; i++) {
          const rr = reach * (0.55 + i * 0.17);
          const a0 = head - dir * (0.1 + pose.speed * 0.05);
          g.beginPath();
          g.arc(s.x, s.y, rr, Math.min(a0, head), Math.max(a0, head), dir < 0);
          g.stroke();
        }
      }
    }

    if (style === 'wave') {
      this.drawWaveTrail(g, s, m, pose, reach, arc, color, fade);
    } else if (style === 'sweep') {
      this.drawSweepTrail(g, s, m, pose, reach, color, aFrom, head, dir, fade);
    } else {
      this.drawArcTrail(g, s, m, pose, reach, color, aFrom, head, dir, style, family, fade);
    }

    // 刃先の光。打撃中ほど強い。
    if (!(style === 'wave' && pose.fly < 0.9) && (pose.phase === 'strike' || pose.impact > 0.03)) {
      const tipR = reach * 0.985;
      g.globalAlpha = (0.5 + pose.impact * 0.4) * fade;
      g.fillStyle = '#fffdf7';
      g.beginPath();
      g.arc(s.x + Math.cos(head) * tipR, s.y + Math.sin(head) * tipR,
        2.2 + pose.impact * 2.6, 0, TAU);
      g.fill();
      g.globalAlpha *= 0.5;
      g.strokeStyle = color;
      g.lineWidth = 1.2;
      g.beginPath();
      g.arc(s.x, s.y, tipR, head - 0.16 * dir, head + 0.09 * dir, dir < 0);
      g.stroke();
    }

    // 槌・大剣・斧は地面を打つ。着弾の輪 + 亀裂 + 土煙 (扇の内側に置く)。
    // 亀裂の形は攻撃回数 (seq) から決定的に作る。乱数は使わない。
    if ((style === 'smash') && pose.impact > 0.02) {
      const cx = s.x + Math.cos(m.baseAim) * reach * 0.62;
      const cy = s.y + Math.sin(m.baseAim) * reach * 0.62;
      const grow = 1.5 - pose.impact;
      g.globalAlpha = pose.impact * 0.5;
      g.strokeStyle = 'rgba(120, 92, 48, .8)';
      g.lineWidth = 1.5 + pose.impact * 2;
      g.beginPath();
      g.ellipse(cx, cy, reach * 0.17 * grow, reach * 0.075 * grow, m.baseAim, 0, TAU);
      g.stroke();
      if (m.sig === 'quake-ring') {
        // 槌は二重の衝撃波。外側の輪が遅れて広がる。
        g.globalAlpha = pose.impact * 0.32;
        g.beginPath();
        g.ellipse(cx, cy, reach * 0.3 * grow, reach * 0.13 * grow, m.baseAim, 0, TAU);
        g.stroke();
      }
      // 亀裂。着弾点から 3 方向へ、節のある折れ線 (seq で形が変わる)。
      g.globalAlpha = pose.impact * 0.65;
      g.strokeStyle = 'rgba(46, 36, 22, .85)';
      g.lineWidth = 1.3;
      const seed = (m.seq || 1) * 0.6180339887;
      for (let c = 0; c < 3; c++) {
        const ca = m.baseAim + (c - 1) * 0.55 + Math.sin(seed * (c + 3)) * 0.2;
        const cl = reach * (0.16 + 0.07 * ((seed * (c + 7)) % 1)) * grow;
        g.beginPath();
        g.moveTo(cx, cy);
        for (let k = 1; k <= 3; k++) {
          const f = k / 3;
          const off = Math.sin(seed * (c * 3 + k) * 5.3) * 0.14;
          g.lineTo(cx + Math.cos(ca + off) * cl * f, cy + Math.sin(ca + off) * cl * f);
        }
        g.stroke();
      }
      // 土煙。着弾点のまわりに、重力で落ちる前の丸い粒。
      g.globalAlpha = pose.impact * 0.4;
      g.fillStyle = 'rgba(150, 122, 78, .8)';
      for (let i = 0; i < 5; i++) {
        const aa = m.baseAim + Math.sin(seed * (i + 11)) * 1.1;
        const rr = reach * 0.1 * grow + i * 2;
        g.beginPath();
        g.arc(cx + Math.cos(aa) * rr, cy + Math.sin(aa) * rr * 0.6 - (1 - pose.impact) * 4,
          1.4 + (i % 3), 0, TAU);
        g.fill();
      }
    }

    // 属性の名残。軌跡の縁に、属性固有の形 (炎の舌・結晶・稲妻・十字…) を散らす。
    // 副属性がある場合、刃先の 1 つは副属性の形になる。
    if (pose.phase === 'strike') {
      const el = m.el || 'none';
      if (el !== 'none' && mPal) {
        const n = this.elCount(4);
        for (let i = 0; i < n; i++) {
          const aa = head - dir * (i + 1) * 0.1;
          const rr = reach * (0.82 + (i % 3) * 0.06);
          const useSub = mPal.sub && i === n - 1;
          this.drawElementAccent(g, s.x + Math.cos(aa) * rr, s.y + Math.sin(aa) * rr,
            reach * 0.035, aa, useSub ? this.palFor(mPal.sub) : mPal,
            run.t, i * 1.7 + s.x * 0.01, (0.55 - i * 0.08) * fade);
        }
      } else {
        for (let i = 0; i < 2; i++) {
          const aa = head - dir * (i + 1) * 0.08;
          const rr = reach * (0.8 + (i % 3) * 0.06);
          g.globalAlpha = (0.45 - i * 0.06) * fade;
          g.fillStyle = i === 0 ? '#fffdf7' : color;
          g.beginPath();
          g.arc(s.x + Math.cos(aa) * rr, s.y + Math.sin(aa) * rr, 1.1 + (i % 2), 0, TAU);
          g.fill();
        }
      }
    }
    g.restore();
  }

  /** 弧の帯を、墨の縁・紙を抜く白・武器色の芯の 3 層で引く。 */
  bandArc(x, y, r, from, to, wK, color, alpha) {
    if (!(alpha > 0.002) || Math.abs(to - from) < 1e-4) return;
    const g = this.ctx;
    const ccw = to < from;
    const layers = [
      [12.5 * wK, 'rgba(28, 35, 49, .5)', 0.52],
      [8.8 * wK, 'rgba(255, 253, 247, .92)', 0.8],
      [4.2 * wK, color, 0.86],
    ];
    for (const [lw, col, k] of layers) {
      g.globalAlpha = alpha * k;
      g.strokeStyle = col;
      g.lineWidth = Math.max(0.5, lw);
      g.beginPath();
      g.arc(x, y, r, from, to, ccw);
      g.stroke();
    }
  }

  /**
   * 三日月の形そのもの (パスだけ作る)。外周 r の弧と、内側へ厚み w だけ
   * 入った弧で挟んだ帯で、両端は厚み 0 に尖る。真ん中より頭寄りが一番太い。
   * 中心 (cx, cy) は「振っている人」で、刃の通る円に沿わせる。
   */
  bandPath(g, cx, cy, r, span, w, aMid) {
    const N = 20;
    g.beginPath();
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      const a = aMid - span / 2 + span * t;
      const px = cx + Math.cos(a) * r, py = cy + Math.sin(a) * r;
      if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
    }
    for (let i = N; i >= 0; i--) {
      const t = i / N;
      const a = aMid - span / 2 + span * t;
      // 端は厚み 0、頭寄り (t=0.62) で最大。筆の入りと抜きに見せる。
      const prof = Math.pow(Math.sin(Math.PI * t), 0.55) * (0.66 + 0.34 * t);
      const rr = Math.max(0, r - w * prof);
      g.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
    }
    g.closePath();
  }

  /**
   * 三日月 (= 斬撃の帯)。振っている人のまわり、外周 r に沿って span だけ
   * 払い、太さ thick の筆致にする。墨の縁 → 属性色の体 → 紙の照り。
   * 中心を刃の円に合わせるので、刃から切り離された鉤に見えない。
   */
  drawCrescent(g, cx, cy, r, span, thick, aMid, pal, color, alpha) {
    const p = pal || { core: '#fffdf7', mid: color, outer: color };
    const layers = this.elLayers();
    // 墨の縁。帯の外側と内側の両方に 1 歩だけはみ出させる。
    this.bandPath(g, cx, cy, r + 0.6, span, thick + 1.2, aMid);
    g.globalAlpha = alpha * 0.28;
    g.fillStyle = 'rgba(28, 35, 49, .92)';
    g.fill();
    // 体。縁の内側を属性色 (無属性は刃の色) で埋める。
    this.bandPath(g, cx, cy, r, span, thick, aMid);
    g.globalAlpha = alpha * 0.94;
    g.fillStyle = layers >= 2 ? p.mid : p.outer;
    g.fill();
    // 照りは属性のある武器だけ。無属性で白い芯を入れると、刃の照りと
    // 見分けが付かず「もう 1 本の刃」に見えた (1.84)。
    if (pal && layers >= 3) {
      this.bandPath(g, cx, cy, r - 0.8, span, thick * 0.22, aMid);
      g.globalAlpha = alpha * 0.7;
      g.fillStyle = p.core;
      g.fill();
    }
  }

  /**
   * 振りの軌跡 (wave)。予備動作の終わりの角度から、いまの刃の角度までを
   * 細い筆致でつなぐ。刃と同時に毎フレーム描くので、振るほど帯が伸びる。
   * 刃先の半径に沿わせ、扇の外へは出さない (判定は扇のまま)。
   */
  drawWaveSwing(g, s, m, pose, reach, color, fade) {
    if (pose.phase === 'windup') return;
    let aStart = m._swingStart;
    if (aStart == null) {
      const sp = motionPose({ ...m, elapsed: m.windup });
      aStart = m._swingStart = sp ? sp.angle : m.baseAim + (m.from || 0);
    }
    const head = pose.angle;
    const swept = head - aStart;
    if (Math.abs(swept) < 0.05) return;
    const arc = Number(m.arc) > 0.02 ? m.arc : Math.PI / 1.5;
    const k = clamp(Math.abs(swept) / Math.max(0.25, arc * 0.8), 0.15, 1);
    const rec = pose.phase === 'recover' ? 1 - pose.phaseT * 0.85 : 1;
    // 帯は刃先のちょうど真上を通す。内側に置くと刃と帯が二股に分かれて
    // 別々の刃のように見えていた (1.84)。
    const rTip = reach * 0.73;
    // 振りかぶりは扇の外まで大きく引かれる。そのまま帯にすると、体の
    // まわりを一周する輪に見えたので、刃先の後ろ 60° ぶんだけ引く。
    const dir = Math.sign(swept) || 1;
    const tail = head - dir * Math.min(Math.abs(swept), 1.05);
    this.taperArc(s.x, s.y, rTip, tail, head, 0.85 + 0.55 * k, color,
      0.95 * fade * k * rec, 12, 0.5);
    // 振り切った先に、墨の飛沫。
    g.globalAlpha = 0.4 * fade * k * rec;
    g.fillStyle = 'rgba(28, 35, 49, .8)';
    for (let i = 0; i < 3; i++) {
      const aa = head + dir * (0.06 + i * 0.05);
      const rr = rTip + 4 + i * 4;
      g.beginPath();
      g.arc(s.x + Math.cos(aa) * rr, s.y + Math.sin(aa) * rr, 1.5 - i * 0.35, 0, TAU);
      g.fill();
    }
  }

  /**
   * 斬撃系 (style: wave) の三日月。刃から離れた三日月が、手元から扇の
   * 外周 = 間合いまで飛びながら広がり、わずかに回転する。幾何は
   * crescentGeom が決める (中心 + 半径 = 間合い、先端は扇の内側)。
   * 後ろには薄い残像三日月と尾を引き、数は適応品質で間引く。
   */
  drawWaveTrail(g, s, m, pose, reach, arc, color, fade) {
    const geom = crescentGeom(m, pose);
    const pal = (m.el && m.el !== 'none') ? this.palFor(m.el, m.elSub || null) : null;
    const head = pose.angle;
    // 振り始め (予備動作の終わり) の角度。刃が通った道をここから引く。
    let aStart = m._swingStart;
    if (aStart == null) {
      const sp = motionPose({ ...m, elapsed: m.windup });
      aStart = m._swingStart = sp ? sp.angle : m.baseAim + (m.from || 0);
    }
    // 三日月の位置。先端 (leading tip) が刃の角度に来るように置き、
    // 扇をはみ出さない範囲へ丸める。
    const swingSign = Math.sign(head - aStart) || Math.sign(m.to - m.from) || 1;
    const relHead = clamp(wrapAngle(head - m.baseAim), -arc / 2, arc / 2);
    const aMidMax = Math.max(0.02, arc / 2 - geom.span / 2 - 0.01);
    const aMid = m.baseAim + clamp(
      relHead - swingSign * geom.span * 0.45 + geom.rot, -aMidMax, aMidMax);
    // ここに来るのは打撃の瞬間から。刃はもう振り終わっているので、
    // 描くのは刃を離れて飛ぶ三日月だけ。刃先から間合いの内側へ、
    // 寿命のあいだに外へ滑らせる。尾は刃先に残して「離れた」と読ませる。
    const age = clamp(1 - s.life / Math.max(0.06, s.maxLife || 0.3), 0, 1);
    // 近接武器は刃を離さない (飛ぶ三日月 = 弾に見える)。刃の角度に沿わせる。
    const fly = m.melee ? 0 : clamp(age * 1.9, 0, 1);
    const rFrom = reach * 0.6;
    const rTo = reach * 0.93;
    const rOut = m.melee ? reach * 0.86 : rFrom + (rTo - rFrom) * (fly * (2 - fly) * 0.5);
    const dir = Math.sign(head - aStart) || swingSign;
    const span = Math.min(geom.span, 0.85) * (0.7 + 0.3 * fly);
    const aMidW = head - dir * (span * 0.5 + 0.02);
    const fade2 = fade * (1 - clamp((age - 0.55) / 0.45, 0, 1));
    if (fade2 > 0.01) {
      this.drawCrescent(g, s.x, s.y, rOut, span,
        geom.thick * (0.5 - 0.15 * fly), aMidW, pal, color, 0.5 * fade2);
      // 飛沫は三日月の外側へ、少し遅れて付いてくる。
      g.globalAlpha = 0.35 * fade2;
      g.fillStyle = 'rgba(28, 35, 49, .8)';
      for (let i = 0; i < 3; i++) {
        const aa = aMidW + dir * (span * 0.5 + 0.05 + i * 0.05);
        const rr = rOut + 3 + i * 3;
        g.beginPath();
        g.arc(s.x + Math.cos(aa) * rr, s.y + Math.sin(aa) * rr, 1.4 - i * 0.3, 0, TAU);
        g.fill();
      }
    }
    // 飛び出す瞬間、手元に残る残光。
    g.globalAlpha = (1 - geom.fly) * 0.5 * fade;
    g.fillStyle = '#fffdf7';
    g.beginPath();
    g.arc(s.x, s.y, 2 + (1 - geom.fly) * 5, 0, TAU);
    g.fill();
    // 風の三日月は、背後に流線を引いて「空気を切った」跡を残す。
    // 副属性の象徴 (聖なる風の十字など) はモートとして流れに乗る。
    if (m.el === 'wind' && pal && this.decor !== 'off' && geom.fly > 0.15) {
      const T = (m.seq || 1) * 1.37 + pose.t * 4;
      this.drawWindFlow(g, s.x + Math.cos(m.baseAim) * geom.d * 0.3,
        s.y + Math.sin(m.baseAim) * geom.d * 0.3, m.baseAim, geom.d * 0.75,
        pal, T, (m.seq || 1) * 0.71, fade * 0.55 * geom.fly,
        { width: 1.3, vortexR: geom.R * 0.3, motes: 1 });
    }
  }

  /**
   * 薙ぎ (style: sweep)。扇の端から端まで、左右へ振り抜く。
   * 尾は薄く、刃先ほど濃い帯で、通り過ぎた範囲をそのまま見せる。
   * (刀は 1.69 で三日月 (wave) へ移ったので、ここへ来るのは鋸が主。)
   */
  drawSweepTrail(g, s, m, pose, reach, color, aFrom, head, dir, fade) {
    if (m.key === 'saw') { this.drawSawTrail(g, s, m, pose, reach, color, aFrom, head, dir, fade); return; }
    const wK = 1.3;
    // 薙いだ面。刃が通った角度のあいだだけ、薄く色を敷く。
    if (Math.abs(head - aFrom) > 1e-4) {
      g.globalAlpha = 0.08 * fade;
      g.fillStyle = color;
      g.beginPath();
      g.moveTo(s.x, s.y);
      g.arc(s.x, s.y, reach, aFrom, head, head < aFrom);
      g.closePath();
      g.fill();
    }
    this.taperArc(s.x, s.y, reach * 0.99, aFrom, head, wK, color, 0.95 * fade, 9);
    // 振り抜けの残響。扇の内側に細い二本目。
    this.taperArc(s.x, s.y, reach * 0.62, aFrom, head, 0.32, color, 0.3 * fade, 7);
    // 刃の通り道を、扇の外周に沿って墨で締める。
    g.globalAlpha = 0.35 * fade;
    g.strokeStyle = 'rgba(28, 35, 49, .5)';
    g.lineWidth = 1.2;
    g.beginPath();
    g.arc(s.x, s.y, reach * 0.99, aFrom, head, head < aFrom);
    g.stroke();
    // 振り切った側の土煙。左右どちらへ振ったかが読める。
    if (pose.phase !== 'strike') {
      g.globalAlpha = 0.3 * fade;
      g.fillStyle = 'rgba(120, 92, 48, .7)';
      for (let i = 0; i < 3; i++) {
        const a = head + dir * (0.05 + i * 0.09);
        g.beginPath();
        g.arc(s.x + Math.cos(a) * reach * 0.94, s.y + Math.sin(a) * reach * 0.94,
          1.2 + i * 0.7, 0, TAU);
        g.fill();
      }
    }
  }

  /**
   * 鋸 (押し引き)。刃の角度が往復する (pose.sawQ) のに合わせ、
   * 歯の刻みを付けた帯と、挽くたびに出る火花を描く。
   */
  drawSawTrail(g, s, m, pose, reach, color, aFrom, head, dir, fade) {
    this.taperArc(s.x, s.y, reach * 0.99, aFrom, head, 1.15, color, 0.9 * fade, 9);
    // 歯の刻み。帯の外周に沿って短い刻みを並べる (鋸だけの意匠)。
    g.globalAlpha = 0.55 * fade;
    g.strokeStyle = 'rgba(28, 35, 49, .7)';
    g.lineWidth = 1;
    const span = head - aFrom;
    for (let i = 0; i <= 10; i++) {
      const aa = aFrom + span * (i / 10);
      g.beginPath();
      g.moveTo(s.x + Math.cos(aa) * reach * 0.93, s.y + Math.sin(aa) * reach * 0.93);
      g.lineTo(s.x + Math.cos(aa) * reach * 1.0, s.y + Math.sin(aa) * reach * 1.0);
      g.stroke();
    }
    // 往復の折り返しで火花。sawQ の山 (往復の端) でだけ散る。
    const turn = Math.abs(Math.sin((pose.sawQ || 0) * (m.strokes || 3) * Math.PI * 2));
    if ((pose.phase === 'strike' || pose.phase === 'follow') && turn > 0.92) {
      g.globalAlpha = 0.8 * fade;
      g.fillStyle = '#ffd98a';
      for (let i = 0; i < 4; i++) {
        const aa = head - dir * i * 0.05;
        g.beginPath();
        g.arc(s.x + Math.cos(aa) * reach * 0.97, s.y + Math.sin(aa) * reach * 0.97, 1.3, 0, TAU);
        g.fill();
      }
    }
  }

  /**
   * 鋏 (二段挟み)。要を中心に二枚の刃が開き、一段目で途中まで、
   * 間を置いて二段目で閉じ切る。閉じた点で火花。
   */
  drawSnipTrail(g, s, m, pose, reach, color, fade) {
    const open = pose.open || 0;
    const mid = m.baseAim;
    const spread = (m.arc / 2) * 0.55 * open + 0.03;
    for (const sgn of [-1, 1]) {
      const aa = mid + sgn * spread;
      this.bandArc(s.x, s.y, reach * 0.96, mid, aa, 0.5, color, 0.85 * fade);
      g.globalAlpha = 0.8 * fade;
      g.strokeStyle = 'rgba(255, 253, 247, .9)';
      g.lineWidth = 1.6;
      g.beginPath();
      g.moveTo(s.x + Math.cos(aa) * reach * 0.2, s.y + Math.sin(aa) * reach * 0.2);
      g.lineTo(s.x + Math.cos(aa) * reach * 0.97, s.y + Math.sin(aa) * reach * 0.97);
      g.stroke();
    }
    // 要 (軸) の丸。
    g.globalAlpha = 0.9 * fade;
    g.fillStyle = 'rgba(28, 35, 49, .9)';
    g.beginPath();
    g.arc(s.x + Math.cos(mid) * reach * 0.2, s.y + Math.sin(mid) * reach * 0.2, 2.4, 0, TAU);
    g.fill();
    // 閉じ切った瞬間の火花。二段目が閉じた直後 (impact) だけ。
    if (pose.impact > 0.25 && open < 0.12) {
      g.globalAlpha = pose.impact * fade;
      g.fillStyle = '#ffd98a';
      for (let i = 0; i < 5; i++) {
        const aa = mid + (i - 2) * 0.16;
        g.beginPath();
        g.arc(s.x + Math.cos(aa) * reach * 0.99, s.y + Math.sin(aa) * reach * 0.99, 1.5, 0, TAU);
        g.fill();
      }
    }
  }

  /**
   * 牙 (噛みつき)。上下の顎の弧が、開いてから一気に閉じる (pose.jaw)。
   * 噛みつきが本体なので斬撃波は小さめの二連だけを短く飛ばす (1.69)。
   * 幾何は crescentGeom を縮小して使い、扇と間合いの内側に収める。
   */
  drawBiteTrail(g, s, m, pose, reach, color, aFrom, head, dir, fade) {
    if (pose.phase === 'strike' || pose.phase === 'follow') {
      const pal = (m.el && m.el !== 'none') ? this.palFor(m.el, m.elSub || null) : null;
      const cg = crescentGeom(m, pose);
      for (const sgn of [-1, 1]) {
        const aOff = sgn * (m.arc || 1.9) * 0.16;
        const dMini = cg.d * 0.55, rMini = cg.R * 0.55;
        this.drawCrescent(g,
          s.x + Math.cos(m.baseAim + aOff) * dMini,
          s.y + Math.sin(m.baseAim + aOff) * dMini,
          rMini, cg.span * 0.7, cg.thick * 0.8,
          m.baseAim + aOff + cg.rot * 0.5, pal, color, 0.75 * fade);
      }
    }
    const jaw = pose.jaw || 0;
    const gap = 0.1 + jaw * (m.arc / 2) * 0.6;
    for (const sgn of [-1, 1]) {
      const mid = m.baseAim + sgn * gap * 0.4;
      this.bandArc(s.x, s.y, reach * (0.8 + 0.18 * (1 - jaw)), mid - sgn * gap, mid + sgn * gap * 0.4, 0.6, color, 0.85 * fade);
      // 牙の棘。顎の弧に沿って 3 本。
      g.globalAlpha = 0.85 * fade;
      g.fillStyle = 'rgba(255, 253, 247, .95)';
      for (let i = 0; i < 3; i++) {
        const aa = mid + (i - 1) * gap * 0.5;
        const rr = reach * (0.82 + 0.16 * (1 - jaw));
        g.beginPath();
        g.arc(s.x + Math.cos(aa) * rr, s.y + Math.sin(aa) * rr, 1.7, 0, TAU);
        g.fill();
      }
    }
    // 噛み切った瞬間、閉じた顎の先で小さく弾ける。
    if (pose.impact > 0.3 && jaw < 0.1) {
      g.globalAlpha = pose.impact * 0.7 * fade;
      g.fillStyle = color;
      g.beginPath();
      g.arc(s.x + Math.cos(m.baseAim) * reach * 0.95, s.y + Math.sin(m.baseAim) * reach * 0.95, 3, 0, TAU);
      g.fill();
    }
  }

  /**
   * 標準の弧 (style: arc / claw / smash / punch / bite)。
   * 振り始めから刃先までを削って描く。
   */
  drawArcTrail(g, s, m, pose, reach, color, aFrom, head, dir, style, family, fade) {
    if (m.key === 'shears') { this.drawSnipTrail(g, s, m, pose, reach, color, fade); return; }
    if (m.key === 'fang') { this.drawBiteTrail(g, s, m, pose, reach, color, aFrom, head, dir, fade); return; }
    const passes = family === 'claw' ? Math.max(1, m.passes) : 1;
    const wK = family === 'claw' ? 0.34
      : family === 'punch' || family === 'bite' ? 0.55
        : style === 'smash' ? 1.35 : 0.95;
    // 重い一振り (剣・槌) は、振り始めから刃先まで扇を丸ごと見せる。
    // 速い連撃 (爪・牙・拳・汎用の刃) は、短い残像の streak で速さを出す。
    const heavy = style === 'forward' || style === 'smash';
    // 槌・斧の叩きつけは墨の帯。属性色のベタ帯 (雷の黄色など) にしない。
    const band = style === 'smash' ? '#17130f' : color;
    if (heavy && Math.abs(head - aFrom) > 1e-4) {
      // 切った面を薄く敷く。扇の内側だけ。
      g.globalAlpha = 0.07 * fade;
      g.fillStyle = band;
      g.beginPath();
      g.moveTo(s.x, s.y);
      g.arc(s.x, s.y, reach, aFrom, head, head < aFrom);
      g.closePath();
      g.fill();
    }
    // 爪は 3 本。鉤爪の間隔を空け、時間差 (pose.pulses) で 1 本ずつ走らせる。
    for (let p = 0; p < passes; p++) {
      const lag = p * 0.13;
      const pulse = pose.pulses && pose.pulses[p] != null ? pose.pulses[p] : 1;
      if (family === 'claw' && pulse <= 0.02) continue;
      const h = family === 'claw'
        ? aFrom + (head - aFrom) * pulse - dir * lag * pulse
        : head - dir * lag;
      const tail = heavy
        ? Math.abs(h - aFrom)
        : Math.min(0.62 + (family === 'claw' ? 0.3 : 0.12), Math.abs(h - aFrom));
      const from = h - dir * tail;
      this.taperArc(s.x, s.y, reach * (1 - p * 0.05), from, h, wK * (1 - p * 0.1), band,
        (0.95 - p * 0.12) * fade, heavy ? 9 : 6);
    }
    // 剣は「前へ出る」動きで見せる。弧に加えて、正面へ短い一線と、
    // 刃先が前方 (照準の方向) へ走る光。刀の左右の薙ぎと動きが分かれる。
    if (style === 'forward') {
      const a = m.baseAim;
      const run0 = pose.phase === 'windup' ? 0.3 : 0.3 + 0.66 * clamp(pose.t, 0, 1);
      g.globalAlpha = 0.5 * fade;
      g.strokeStyle = 'rgba(255, 253, 247, .95)';
      g.lineWidth = 1.4;
      g.beginPath();
      g.moveTo(s.x + Math.cos(a) * reach * 0.26, s.y + Math.sin(a) * reach * 0.26);
      g.lineTo(s.x + Math.cos(a) * reach * run0, s.y + Math.sin(a) * reach * run0);
      g.stroke();
      g.globalAlpha = 0.7 * fade;
      g.strokeStyle = color;
      g.lineWidth = 0.8;
      g.beginPath();
      g.moveTo(s.x + Math.cos(a) * reach * 0.3, s.y + Math.sin(a) * reach * 0.3);
      g.lineTo(s.x + Math.cos(a) * reach * (run0 - 0.03), s.y + Math.sin(a) * reach * (run0 - 0.03));
      g.stroke();
      // 前へ走る刃先。
      const tipR = reach * run0;
      g.globalAlpha = (0.55 + pose.flash * 0.4) * fade;
      g.fillStyle = '#fffdf7';
      g.beginPath();
      g.arc(s.x + Math.cos(a) * tipR, s.y + Math.sin(a) * tipR, 1.8 + pose.flash * 2.2, 0, TAU);
      g.fill();
    }
    // 拳の連打ラッシュ。残像の拳 (丸い衝撃) が時間差で前方へ重なる。
    if (family === 'punch') {
      for (let k = 0; k < (pose.pulses || []).length; k++) {
        const pk = pose.pulses[k];
        if (pk <= 0.02) continue;
        const aa = m.baseAim + (k - 1.5) * 0.09;
        const rr = reach * (0.45 + 0.5 * pk);
        g.globalAlpha = (0.25 + 0.45 * pk) * fade;
        g.strokeStyle = k % 2 ? color : 'rgba(255, 253, 247, .9)';
        g.lineWidth = 1.6;
        g.beginPath();
        g.arc(s.x + Math.cos(aa) * rr, s.y + Math.sin(aa) * rr, 3 + pk * 3.5, 0, TAU);
        g.stroke();
      }
    }
  }

  /** 振り始めから刃先までの帯。頭ほど濃く太く、尾ほど薄く細い。
   *  1 本の連続した筆致として塗る (小区間に分けると継ぎ目が鎖状に見えた)。 */
  taperArc(x, y, r, from, head, wK, color, alpha, segs = 7, bodyA = 0.92) {
    const span = head - from;
    if (!(alpha > 0.002) || Math.abs(span) < 1e-4) return;
    const N = Math.max(8, Math.min(28, Math.round(segs * 2)));
    const g = this.ctx;
    // 層の順番は 墨 (太) → 色 (中) → 紙の照り (細)。紙を中に置くと、白い
    // 紙の上で帯が白く飛んで、軌跡がほとんど見えなかった (1.84 で入れ替え)。
    const layers = [
      [12.5 * wK, 'rgba(28, 35, 49, .94)', 0.72],
      [9.6 * wK, color, bodyA],
      [1.7 * wK, 'rgba(255, 253, 247, .96)', 0.92],
    ];
    const edge = (t) => {
      // 両端は尖らせ、頭 (t=1) を太く。筆の入りと抜きに見せる。
      const e = Math.sin(Math.PI * clamp(t, 0, 1));
      return (0.18 + 0.82 * Math.pow(e, 0.55)) * (0.55 + 0.45 * t);
    };
    for (const [w, col, a] of layers) {
      g.globalAlpha = alpha * a;
      g.fillStyle = col;
      g.beginPath();
      for (let i = 0; i <= N; i++) {
        const t = i / N;
        const aa = from + span * t;
        const rr = r + w * 0.5 * edge(t);
        const px = x + Math.cos(aa) * rr, py = y + Math.sin(aa) * rr;
        if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
      }
      for (let i = N; i >= 0; i--) {
        const t = i / N;
        const aa = from + span * t;
        const rr = Math.max(0, r - w * 0.5 * edge(t));
        g.lineTo(x + Math.cos(aa) * rr, y + Math.sin(aa) * rr);
      }
      g.closePath();
      g.fill();
    }
  }

  /**
   * 鞭の渦 (kind: whip)。手元から外へらせん状に伸びる鞭の線。
   * 当たり (spiralTick) は、この帯の先端の位置で刻まれる。
   */
  drawWhipSpiral(s, run) {
    const g = this.ctx;
    const maxLife = s.maxLife || 0.6;
    const p = clamp(1 - s.life / maxLife, 0, 1);
    const fade = p < 0.85 ? 1 : 1 - (p - 0.85) / 0.15;
    const turns = s.turns || 2.2;
    const reach = s.reach || 100;
    // 軌跡の体色も 3 層パレットの mid に統一する。属性が無い鞭は朱。
    // 以前は金色の細い芯だけで、暗いステージ (地下墓場) では灰色の
    // 円弧にしか見えなかった (プレイ確認09:50)。
    const color = (s.el && s.el !== 'none')
      ? this.palFor(s.el, s.elSub || s.st?.elSub || null).mid
      : '#b8381f';
    // 渦の先端から、少し後ろまでを描く。尻尾ほど細く薄い。
    // 見せるのは先端から 0.42 周ぶんだけ。渦の 1 周を全部描くと、
    // 細い同心円が 2 本出ただけの「輪」に見えていた (1.84)。
    const head = p;
    const tail = Math.max(0, head - 0.42);
    const pt = (f) => {
      const a = (s.baseAim || 0) + turns * TAU * f;
      const r = reach * f;
      return { x: s.x + Math.cos(a) * r, y: s.y + Math.sin(a) * r };
    };
    g.save();
    g.lineCap = 'round';
    g.lineJoin = 'round';
    // 当たりの前線。spiralTick は半径の帯で全周に当てるので、
    // 帯の内側と外側の境界線だけを引いて届く範囲を読ませる。
    // 帯そのものを太く塗ると、半透明の巨大な円が画面を支配して
    // 敵も自機も埋もれる (プレイ確認11:50)。塗りは無し。
    // 帯の幅は spiralTick の band (12 + 7*size) と揃え、境界の
    // あいだに短い刻みを疎らに入れて幅が分かるようにする。
    const band = 12 + 7 * (s.st?.size || 1);
    const frontier = reach * head;
    if (frontier > 4) {
      const rOut = frontier + band / 2;
      const rIn = Math.max(1, frontier - band / 2);
      g.globalAlpha = 0.5 * fade;
      g.strokeStyle = 'rgba(28, 35, 49, .8)';
      g.lineWidth = 1.4;
      for (let i = 0; i < 24; i++) {
        const aa = (i / 24) * TAU + (s.baseAim || 0);
        g.beginPath();
        g.moveTo(s.x + Math.cos(aa) * rIn, s.y + Math.sin(aa) * rIn);
        g.lineTo(s.x + Math.cos(aa) * rOut, s.y + Math.sin(aa) * rOut);
        g.stroke();
      }
      g.globalAlpha = 0.55 * fade;
      g.strokeStyle = '#1c2331';
      g.lineWidth = 1.6;
      g.beginPath(); g.arc(s.x, s.y, rIn, 0, TAU); g.stroke();
      g.globalAlpha = 0.9 * fade;
      g.strokeStyle = color;
      g.lineWidth = 2.6;
      g.beginPath(); g.arc(s.x, s.y, rOut, 0, TAU); g.stroke();
    }
    const N = 26;
    // 墨の縁 → 朱 (属性色) → 紙を抜く白の芯。鞭のしなりを 3 本の
    // らせんで作る。根元は細く、走る先端ほど太く描くと線が動いて見える。
    // 白地では墨、暗い地では朱と白が立つよう、どの層も太く濃くする。
    for (const [w0, w1, col, al] of [
      [4.0, 14.0, 'rgba(28, 35, 49, .92)', 0.92],
      [2.8, 10.0, color, 0.97],
      [1.2, 4.2, 'rgba(255, 253, 247, .96)', 0.96],
    ]) {
      g.globalAlpha = al * fade;
      g.strokeStyle = col;
      let prev = pt(tail);
      for (let i = 1; i <= N; i++) {
        const f = tail + (head - tail) * (i / N);
        const q = pt(f);
        g.lineWidth = w0 + (w1 - w0) * (i / N);
        g.beginPath();
        g.moveTo(prev.x, prev.y);
        g.lineTo(q.x, q.y);
        g.stroke();
        prev = q;
      }
    }
    // 鞭先。墨の縁に朱の玉、白の芯。届いた場所が一目で分かる大きさにする。
    const tip = pt(head);
    g.globalAlpha = fade;
    g.fillStyle = '#1c2331';
    g.beginPath(); g.arc(tip.x, tip.y, 8.5, 0, TAU); g.fill();
    g.fillStyle = color;
    g.beginPath(); g.arc(tip.x, tip.y, 6.2, 0, TAU); g.fill();
    g.globalAlpha = (0.8 + 0.2 * Math.sin(run.t * 30)) * fade;
    g.fillStyle = '#fffdf7';
    g.beginPath(); g.arc(tip.x, tip.y, 2.8, 0, TAU); g.fill();
    // 通った跡。渦全体を一本で締める。
    g.globalAlpha = 0.30 * fade;
    g.strokeStyle = color;
    g.lineWidth = 2.2;
    g.beginPath();
    for (let i = 0; i <= 30; i++) {
      const f = (i / 30) * Math.min(head, 0.45);
      const q = pt(f);
      if (i === 0) g.moveTo(q.x, q.y); else g.lineTo(q.x, q.y);
    }
    g.stroke();
    // 風の渦は、軌跡に粒が運ばれる (副属性があればその象徴も一緒に流れる)。
    if (s.el === 'wind') {
      const wPal = this.palFor('wind', s.elSub || s.st?.elSub || null);
      const nM = this.elCount(3);
      for (let i = 0; i < nM; i++) {
        const f = ((run.t * 0.85 + i / Math.max(1, nM) + (s.x % 7) * 0.021) % 1) * head;
        const q = pt(f);
        if (wPal.sub) {
          this.drawElementAccent(g, q.x, q.y, 2.6, (s.baseAim || 0) + turns * TAU * f,
            this.palFor(wPal.sub), run.t, i * 2.3 + s.x * 0.01, 0.75 * fade);
        } else {
          g.globalAlpha = 0.7 * fade;
          g.fillStyle = wPal.core;
          g.beginPath(); g.arc(q.x, q.y, 1.5, 0, TAU); g.fill();
        }
      }
    }
    g.restore();
  }

  /** 鞭・鎖の一振り。輪ではなく、しなる線として描く。 */
  drawWhipMotion(s, run) {
    return; // 鞭は線だけ。帯の塗りは画面を潰す
    const g = this.ctx;
    const m = s.motion;
    const pose = motionPose(m);
    if (!pose) return;
    const fade = pose.phase === 'recover' ? 1 - pose.phaseT * 0.7 : 1;
    const whipPal = (m.el && m.el !== 'none') ? this.palFor(m.el, m.elSub || null) : null;
    const color = whipPal ? whipPal.mid : (s.color || m.color || '#d4a94e');
    const dir = Math.sign(m.to - m.from) || 1;
    // 鞭は「輪」ではなく「しなり」。以前は 4.9 rad まで回していたので、
    // 体のまわりに細い円が 1 本出るだけに見えていた (1.84)。
    // 構えでは後ろに垂れ、打撃で一気に的まで走り、振り抜きで先が伸びる。
    const aimA = m.baseAim + (m.from + m.to) / 2;
    const L = pose.phase === 'windup'
      ? 0.5 + pose.phaseT * 0.5
      : (pose.phase === 'strike' ? 1.0 + pose.swing * 0.9 : 1.9 + pose.follow * 0.15);
    const tipA = aimA + dir * 0.12;
    const tailA = tipA - dir * L;
    const reach = Math.max(28, s.r * (0.78 + 0.22 * Math.min(1, L / 1.9)));
    const link = m.key === 'chain';
    // 鎖はリンクごとに波打つ位相をずらし、鞭は先端で弾ける (pose.crack)。

    const point = (f) => {
      const aa = tailA + (tipA - tailA) * f;
      const rr = reach * (0.3 + 0.7 * f);
      const wob = Math.sin(f * Math.PI * (link ? 4 : 3) + run.t * 9) * reach * 0.022 * f;
      return { x: s.x + Math.cos(aa) * (rr + wob), y: s.y + Math.sin(aa) * (rr + wob), a: aa };
    };

    if (pose.phase !== 'windup') {
      g.save();
      g.lineCap = 'round';
      g.lineJoin = 'round';
      // 墨の縁 → 紙の白 → 色の芯。根元は太く、先へ行くほど細い。鞭が
      // 1 本の糸に見えないよう、線を区間ごとに絞って描く。
      const N = 18;
      for (const [w0, w1, col, al] of [
        [8.6, 3.0, 'rgba(28, 35, 49, .42)', 0.55],
        [5.3, 1.7, 'rgba(255, 253, 247, .95)', 0.85],
        [2.5, 0.9, color, 0.9],
      ]) {
        g.globalAlpha = al * fade;
        g.strokeStyle = col;
        let prev = point(0);
        for (let i = 1; i <= N; i++) {
          const pt = point(i / N);
          g.lineWidth = w0 + (w1 - w0) * (i / N);
          g.beginPath();
          g.moveTo(prev.x, prev.y);
          g.lineTo(pt.x, pt.y);
          g.stroke();
          prev = pt;
        }
      }

      if (link) {
        // 鎖のリンク。1 つごとに位相のずれた波打ちを乗せ、金属の連なりで見せる。
        g.globalAlpha = 0.8 * fade;
        g.strokeStyle = 'rgba(28, 35, 49, .85)';
        g.lineWidth = 1;
        for (let i = 1; i <= 17; i++) {
          const f = i / 18;
          const pt = point(f);
          const wob = Math.sin(f * 12.6 - sweep * 2.2) * 2.2 * f;
          const nx = Math.cos(pt.a + Math.PI / 2), ny = Math.sin(pt.a + Math.PI / 2);
          g.beginPath();
          g.ellipse(pt.x + nx * wob, pt.y + ny * wob, 2.6, 1.3, pt.a + (i % 2 ? 0.5 : -0.5), 0, TAU);
          g.stroke();
        }
        // 先端の錘。
        const tipW = point(1);
        g.globalAlpha = 0.9 * fade;
        g.fillStyle = 'rgba(28, 35, 49, .9)';
        g.beginPath();
        g.arc(tipW.x, tipW.y, 3.2, 0, TAU);
        g.fill();
      }

      // 風の鞭・鎖は、しなりの曲線に沿って粒が運ばれる。
      if (m.el === 'wind' && whipPal) {
        const nM = this.elCount(3);
        for (let i = 0; i < nM; i++) {
          const f = (run.t * 0.9 + i / Math.max(1, nM) + (m.seq || 1) * 0.13) % 1;
          const pt2 = point(f);
          if (whipPal.sub) {
            this.drawElementAccent(g, pt2.x, pt2.y, 2.4, pt2.a,
              this.palFor(whipPal.sub), run.t, i * 2.1, 0.7 * fade);
          } else {
            g.globalAlpha = 0.65 * fade;
            g.fillStyle = whipPal.core;
            g.beginPath(); g.arc(pt2.x, pt2.y, 1.4, 0, TAU); g.fill();
          }
        }
      }

      // 鞭先。鞭は届いた瞬間に先端が弾ける (crack) — 小さな衝撃の十字。
      const tip = point(1);
      g.globalAlpha = 0.75 * fade;
      g.fillStyle = '#fffdf7';
      g.beginPath();
      g.arc(tip.x, tip.y, 2.1 + pose.flash * 1.4, 0, TAU);
      g.fill();
      if (!link && pose.crack > 0.05) {
        g.globalAlpha = pose.crack * 0.8 * fade;
        g.strokeStyle = 'rgba(255, 253, 247, .95)';
        g.lineWidth = 1.3;
        for (let i = 0; i < 4; i++) {
          const aa = (i / 4) * TAU + 0.4;
          g.beginPath();
          g.moveTo(tip.x + Math.cos(aa) * 3, tip.y + Math.sin(aa) * 3);
          g.lineTo(tip.x + Math.cos(aa) * (6 + pose.crack * 6), tip.y + Math.sin(aa) * (6 + pose.crack * 6));
          g.stroke();
        }
      }
      g.restore();
    }

    // 外周の薄い波紋。輪ではなく、届いた範囲の余韻。
    if (pose.phase === 'strike' || pose.phase === 'follow') {
      g.save();
      g.globalAlpha = 0.16 * fade;
      g.strokeStyle = color;
      g.lineWidth = 1.2;
      g.setLineDash([4, 9]);
      g.beginPath();
      g.arc(s.x, s.y, reach, a0, a0 + dir * sweep, dir < 0);
      g.stroke();
      g.setLineDash([]);
      g.restore();
    }
  }

  /**
   * 射撃・詠唱・投擲のモーション (wi.motion)。弾そのものは drawBullets が描くので、
   * ここは「撃つ側」の動きだけ: 銃のマズルフラッシュ・反動・薬莢、弓の引きと
   * 弦の震え、針の連続突き、杖の詠唱サークル、玉の集気と放出、光の集光、
   * 雷を呼ぶ掲げ手、投擲の引きと放り、槍の投げ。
   * すべてプレイヤー中心・間合い (m.reach) の内側で完結する。
   */
  drawMotionCasters(run) {
    const g = this.ctx;
    const p = run.player;
    for (const wi of run.weapons) {
      const m = wi.motion;
      if (!m) continue;
      const fam = m.family || 'slash';
      if (fam === 'slash' || fam === 'smash' || fam === 'claw' || fam === 'bite' || fam === 'punch') {
        // 手に持った武器そのもの。斬撃の軌跡 (slash) は打撃の瞬間まで
        // 存在しないので、ここで予備動作から振り抜けまで武器を動かす。
        if (!m.glyph) continue;
        const pose = motionPose(m);
        if (!pose) continue;
        const sPal = (m.el && m.el !== 'none') ? this.palFor(m.el, m.elSub || null) : null;
        // 剣の無属性軌跡は淡い金色にしない。墨ポスターの朱で引く。
        const sColor = sPal ? sPal.mid : (m.glyph === '剣' ? '#b8381f' : (m.color || '#d4a94e'));
        const sFade = pose.phase === 'recover' ? 1 - pose.phaseT * 0.7 : 1;
        this.drawSwingWeapon(g, p, m, pose, Math.max(18, m.reach || 40), sColor, sFade);
        continue;
      }
      if (fam !== 'ranged' && fam !== 'cast' && fam !== 'throw') continue;
      const pose = motionPose(m);
      if (!pose) continue;
      // 詠唱・射撃の色も 3 層パレットの mid に統一 (副属性は芯に混ざる)。
      const cPal = (m.el && m.el !== 'none') ? this.palFor(m.el, m.elSub || null) : null;
      const color = cPal ? cPal.mid : (m.color || '#d4a94e');
      const aim = m.baseAim;
      const reach = Math.max(24, m.reach || 60);
      const fade = pose.phase === 'recover' ? 1 - pose.phaseT * 0.6 : 1;
      g.save();
      g.lineCap = 'round';
      g.lineJoin = 'round';
      if (m.key === 'gun') {
        // マズルフラッシュ: 打撃の瞬間だけ、筒先に十字の閃光。
        const mx = p.x + Math.cos(aim) * (p.r + 10), my = p.y + Math.sin(aim) * (p.r + 10);
        if (pose.impact > 0.04) {
          g.globalAlpha = pose.impact * fade;
          g.strokeStyle = 'rgba(255, 240, 190, .95)';
          g.lineWidth = 2;
          for (let i = 0; i < 4; i++) {
            const aa = aim + i * (Math.PI / 2) + 0.35;
            const len = 5 + pose.impact * 9 + (pose.recoilK || 0);
            g.beginPath();
            g.moveTo(mx, my);
            g.lineTo(mx + Math.cos(aa) * len, my + Math.sin(aa) * len);
            g.stroke();
          }
          g.fillStyle = '#fffdf7';
          g.beginPath();
          g.arc(mx, my, 2.4 + pose.impact * 2, 0, TAU);
          g.fill();
        }
        // 薬莢: 横へ 1 つだけ弾け、決定的な放物線で落ちる (seq と経過で決まる)。
        if (pose.phase === 'follow' || pose.phase === 'recover') {
          const q = clamp(pose.t * 1.4 - 0.5, 0, 1);
          if (q > 0) {
            const side = aim + Math.PI / 2;
            const ex = p.x + Math.cos(side) * (6 + q * 14) + Math.cos(aim) * -pose.recoilK * 0.4;
            const ey = p.y + Math.sin(side) * (6 + q * 14) - Math.sin(q * Math.PI) * 7 + q * q * 9;
            g.save();
            g.translate(ex, ey);
            g.rotate((m.seq || 1) * 1.7 + q * 5);
            g.globalAlpha = 0.85 * (1 - q * 0.5) * fade;
            g.fillStyle = '#c9971f';
            g.fillRect(-2.2, -1, 4.4, 2);
            g.restore();
          }
        }
        // 反動: 照準と逆向きの短い残像線。
        if (pose.recoilK > 0.5) {
          g.globalAlpha = 0.4 * fade;
          g.strokeStyle = color;
          g.lineWidth = 1.4;
          g.beginPath();
          g.moveTo(p.x - Math.cos(aim) * (p.r + 2), p.y - Math.sin(aim) * (p.r + 2));
          g.lineTo(p.x - Math.cos(aim) * (p.r + 2 + pose.recoilK), p.y - Math.sin(aim) * (p.r + 2 + pose.recoilK));
          g.stroke();
        }
      } else if (m.key === 'bow') {
        // 弓: 引くほど弦がたわみ、放った直後は弦が震える。
        const bx = p.x + Math.cos(aim) * reach * 0.3, by = p.y + Math.sin(aim) * reach * 0.3;
        const perp = aim + Math.PI / 2;
        const halfLen = Math.min(20, reach * 0.22);
        const drawK = pose.phase === 'windup' ? pose.phaseT : 1;
        const vib = pose.phase === 'follow' || pose.phase === 'recover'
          ? Math.sin(pose.t * 46) * 3.2 * pose.impact : 0;
        const pull = pose.phase === 'windup' ? drawK * 7 : vib;
        g.globalAlpha = 0.9 * fade;
        g.strokeStyle = 'rgba(90, 62, 32, .95)';
        g.lineWidth = 2.4;
        g.beginPath();
        g.arc(bx, by, halfLen, aim - 1.25, aim + 1.25);
        g.stroke();
        // 弦: 両端から引き点 (または震え点) へ。
        const px2 = bx - Math.cos(aim) * pull, py2 = by - Math.sin(aim) * pull;
        g.globalAlpha = 0.85 * fade;
        g.strokeStyle = 'rgba(255, 253, 247, .9)';
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(bx + Math.cos(perp) * halfLen, by + Math.sin(perp) * halfLen);
        g.lineTo(px2, py2);
        g.lineTo(bx - Math.cos(perp) * halfLen, by - Math.sin(perp) * halfLen);
        g.stroke();
        // 放たれた矢の残光: 照準へ細い一線と、遅れた薄い一線。
        if (pose.phase !== 'windup') {
          for (const [off, al, lw] of [[0, 0.75, 1.8], [0.05, 0.3, 1.1]]) {
            const aa = aim + off;
            g.globalAlpha = al * fade * (0.4 + pose.impact);
            g.strokeStyle = off ? color : 'rgba(255, 253, 247, .95)';
            g.lineWidth = lw;
            g.beginPath();
            g.moveTo(p.x + Math.cos(aa) * reach * 0.3, p.y + Math.sin(aa) * reach * 0.3);
            g.lineTo(p.x + Math.cos(aa) * reach * 0.98, p.y + Math.sin(aa) * reach * 0.98);
            g.stroke();
          }
        }
      } else if (m.key === 'needle') {
        // 針: 高速の連続突き。pose.pulses の発ごとに短い一線が伸びる。
        for (let k = 0; k < (pose.pulses || []).length; k++) {
          const pk = pose.pulses[k];
          if (pk <= 0.02) continue;
          const aa = aim + (k - 1) * 0.055;
          const r1 = reach * (0.35 + 0.6 * pk);
          g.globalAlpha = (0.35 + 0.55 * pk) * fade;
          g.strokeStyle = k === (pose.pulses.length - 1) ? 'rgba(255, 253, 247, .95)' : color;
          g.lineWidth = 1.5;
          g.beginPath();
          g.moveTo(p.x + Math.cos(aa) * reach * 0.3, p.y + Math.sin(aa) * reach * 0.3);
          g.lineTo(p.x + Math.cos(aa) * r1, p.y + Math.sin(aa) * r1);
          g.stroke();
          g.globalAlpha = 0.8 * pk * fade;
          g.fillStyle = '#fffdf7';
          g.beginPath();
          g.arc(p.x + Math.cos(aa) * r1, p.y + Math.sin(aa) * r1, 1.5, 0, TAU);
          g.fill();
        }
      } else if (m.key === 'beam') {
        // 光: 詠唱ではなく、手元へ光を集めて一点から放つ。光線本体は drawBeams。
        const hx = p.x + Math.cos(aim) * (p.r + 9), hy = p.y + Math.sin(aim) * (p.r + 9);
        const charge = pose.phase === 'windup' ? pose.phaseT : 1;
        const bPal = cPal || { core: '#fffdf7', mid: color, outer: color };
        // 集まる光の粒。周りから手元へ寄る (seq で決定的)。
        if (this.decor !== 'off') {
          for (let i = 0; i < 3; i++) {
            const aa = aim + (i - 1) * 0.8 + (m.seq || 1) * 0.9;
            const rr = (1 - charge) * 17 + 4;
            g.globalAlpha = 0.5 * fade * charge;
            g.fillStyle = bPal.core;
            g.beginPath();
            g.arc(hx + Math.cos(aa) * rr, hy + Math.sin(aa) * rr, 1.4, 0, TAU);
            g.fill();
          }
        }
        // 芯。集光するほど明るい。
        g.globalAlpha = (0.45 + 0.55 * charge) * fade;
        g.fillStyle = bPal.core;
        g.beginPath();
        g.arc(hx, hy, 1.6 + charge * 2.4, 0, TAU);
        g.fill();
        if (this.elLayers() >= 2) {
          this.drawCrossSparkle(g, hx, hy, 3 + charge * 4.5, bPal, 0.65 * fade, (m.seq || 1) * 1.3);
        }
        // 放出: 打撃の瞬間、手元から前方へ短い閃光 (光線本体は別描画)。
        if (pose.impact > 0.08) {
          g.globalAlpha = pose.impact * 0.85 * fade;
          g.strokeStyle = 'rgba(255, 253, 247, .95)';
          g.lineWidth = 2;
          const len = 24 + pose.impact * Math.min(reach * 0.35, 70);
          g.beginPath();
          g.moveTo(hx, hy);
          g.lineTo(hx + Math.cos(aim) * len, hy + Math.sin(aim) * len);
          g.stroke();
        }
      } else if (m.key === 'bolt') {
        // 雷: 掲げた手の上に小さな稲妻が走る。連鎖・落雷そのものは別描画。
        // 点滅の振れ幅は flashK (reduceFlash) で抑える。
        const bx = p.x + Math.cos(aim) * 5, by = p.y - p.r - 4;
        const amp = (pose.phase === 'windup' ? 0.45 + pose.phaseT * 0.55 : 1)
          * (0.55 + 0.45 * this.flashK);
        const seed = (m.seq || 1) * 7.31;
        const boltPts = [];
        for (let i = 0; i <= 4; i++) {
          const f = i / 4;
          boltPts.push([bx + Math.sin(seed + i * 2.13) * 2.6 * (i === 0 || i === 4 ? 0 : 1),
            by - 14 * (1 - f)]);
        }
        for (const [lw, col, al] of [
          [3.2, cPal ? cPal.mid : color, 0.4],
          [1.4, 'rgba(255, 253, 247, .95)', 0.9],
        ]) {
          g.globalAlpha = al * amp * fade;
          g.strokeStyle = col;
          g.lineWidth = lw;
          g.beginPath();
          boltPts.forEach(([x, y], i) => { if (i === 0) g.moveTo(x, y); else g.lineTo(x, y); });
          g.stroke();
        }
        // 手元の火花。打撃で弾ける。
        if (pose.impact > 0.1) {
          g.globalAlpha = pose.impact * 0.8 * fade;
          g.fillStyle = '#fffdf7';
          g.beginPath();
          g.arc(bx, by, 1.8 + pose.impact * 2, 0, TAU);
          g.fill();
        }
      } else if (m.key === 'throw') {
        // 投擲 (弾・爆・還): 予備動作で後ろへ引き、打撃で回転しながら短く飛ぶ。
        // 飛翔体の本体 (爆弾・還り刃) は drawBullets が描くので、ここは手元の所作だけ。
        const pull = pose.phase === 'windup' ? -7 * pose.phaseT : 0;
        const flyD = pose.phase === 'windup' ? 0 : pose.fly * Math.min(reach * 0.25, 36);
        const gx = p.x + Math.cos(aim) * (p.r + 8 + pull + flyD);
        const gy = p.y + Math.sin(aim) * (p.r + 8 + pull + flyD);
        const tAlpha = (pose.phase === 'follow' || pose.phase === 'recover')
          ? 1 - pose.phaseT * 0.55 : 1;
        g.save();
        g.translate(gx, gy);
        g.rotate(aim + (pose.spin || 0));
        this.drawWeaponGlyph(g, m.glyph, 1.1, color, 0.9 * fade * tAlpha, 1, m.tier || 0);
        g.restore();
      } else if (m.key === 'spear') {
        // 槍 (穂先を扇状に投げる shard のとき): 引き絞って放つ所作。
        // 穂先そのものは弾 (drawBullets) が描く。突き (thrust) の槍は斬撃側で描く。
        const pull = pose.phase === 'windup' ? -8 * pose.phaseT
          : pose.fly * Math.min(reach * 0.2, 26);
        const gx = p.x + Math.cos(aim) * (p.r + 10 + pull);
        const gy = p.y + Math.sin(aim) * (p.r + 10 + pull);
        g.save();
        g.translate(gx, gy);
        g.rotate(aim);
        this.drawWeaponGlyph(g, m.glyph, 1.2, color, 0.9 * fade, 1, m.tier || 0);
        g.restore();
      } else if (m.key === 'staff' || m.key === 'orb') {
        // 詠唱: 足元 (玉は手元) にサークルが広がり、打撃で放出の輪になる。
        const cx = m.key === 'orb' ? p.x + Math.cos(aim) * reach * 0.3 : p.x;
        const cy = m.key === 'orb' ? p.y + Math.sin(aim) * reach * 0.3 : p.y;
        const baseR = m.key === 'orb' ? 6 + pose.circleK * 10 : (p.r + 5) + pose.circleK * Math.min(26, reach * 0.3);
        const rot = (m.seq || 1) * 0.7 + pose.t * 2.4;
        // 外周の滲み (outer)。
        if (cPal && this.elLayers() >= 2) {
          g.globalAlpha = (0.14 + 0.3 * pose.circleK) * fade;
          g.strokeStyle = cPal.outer;
          g.lineWidth = 4.2;
          g.beginPath();
          g.arc(cx, cy, Math.max(3, baseR), 0, TAU);
          g.stroke();
        }
        g.globalAlpha = (0.25 + 0.55 * pose.circleK) * fade;
        g.strokeStyle = color;
        g.lineWidth = 1.6;
        for (const [rr, a0, a1] of [[baseR, rot, rot + 2.2], [baseR, rot + Math.PI, rot + Math.PI + 2.2], [baseR * 0.66, -rot, -rot + 1.6]]) {
          g.beginPath();
          g.arc(cx, cy, Math.max(3, rr), a0, a1);
          g.stroke();
        }
        // サークルの刻み。属性つきは丸ではなく属性の象徴が周回する。
        for (let i = 0; i < 4; i++) {
          const aa = rot + i * (TAU / 4);
          if (cPal) {
            this.drawElementAccent(g, cx + Math.cos(aa) * baseR, cy + Math.sin(aa) * baseR,
              2.6, aa, cPal, run.t, i * 1.3 + (m.seq || 1), (0.3 + 0.5 * pose.circleK) * fade);
          } else {
            g.globalAlpha = (0.3 + 0.5 * pose.circleK) * fade;
            g.fillStyle = color;
            g.beginPath();
            g.arc(cx + Math.cos(aa) * baseR, cy + Math.sin(aa) * baseR, 1.6, 0, TAU);
            g.fill();
          }
        }
        if (m.key === 'orb' && pose.phase === 'windup') {
          // 集気: 玉が吸い込むように膨らむ芯 (色はパレットの芯)。
          g.globalAlpha = 0.8 * fade;
          g.fillStyle = cPal ? cPal.core : 'rgba(255, 253, 247, .95)';
          g.beginPath();
          g.arc(cx, cy, 1.5 + pose.circleK * 3, 0, TAU);
          g.fill();
        }
        // 放出: 打撃の瞬間、サークルから外へ細い放射。
        if (pose.impact > 0.1) {
          g.globalAlpha = pose.impact * 0.6 * fade;
          g.strokeStyle = 'rgba(255, 253, 247, .9)';
          g.lineWidth = 1.2;
          for (let i = 0; i < 6; i++) {
            const aa = rot + i * (TAU / 6);
            g.beginPath();
            g.moveTo(cx + Math.cos(aa) * baseR, cy + Math.sin(aa) * baseR);
            g.lineTo(cx + Math.cos(aa) * (baseR + 5 + pose.impact * 8), cy + Math.sin(aa) * (baseR + 5 + pose.impact * 8));
            g.stroke();
          }
        }
      }
      g.restore();
    }
  }

  // 武器の攻撃の実体。プレイヤーは武器を持たない — 手元に絵はなく、
  // 軌道刃 (orbit)・鉄球 (flail)・城壁 (aura) のように、それ自体が攻撃の
  // ものだけを描く。それ以外の攻撃は、斬撃・弾・光線・渦の演出が担う。
  drawWeaponSpirits(run) {
    const g = this.ctx, p = run.player;
    for (let i = 0; i < run.weapons.length; i++) {
      const wi = run.weapons[i];
      const report = run.weaponReport?.()[i];
      const res = wi._res || report?.res;
      if (!res || !res.active) continue;

      const glyph = KIND_GLYPH[res.kind] || res.tail || wi.def.glyph || wi.def.name || '刃';
      const color = res.elementInfo?.color || '#d4a94e';
      // 精霊のグローは outer、グリフは mid (3 層パレット)。
      const wPal = this.palFor(res.element || 'none', res.subElement || null);
      const glyphColor = (res.element && res.element !== 'none') ? wPal.mid : color;

      // ── 鉄球。鎖についた鉄の塊が、体のまわりを旋回する。 ──
      if (res.kind === 'flail') {
        const balls = wi.flailBalls || [];
        for (const ball of balls) {
          const dx = ball.x - p.x, dy = ball.y - p.y;
          const dl = Math.hypot(dx, dy) || 1;
          // 鎖。手元から球まで、小さな輪を並べる。遠心力で少し外に膨らむ。
          g.save();
          g.globalAlpha = 0.55;
          g.strokeStyle = 'rgba(28, 35, 49, .58)';
          g.lineWidth = 1.3;
          const nx = -dy / dl, ny = dx / dl;
          const seg = 6;
          for (let k = 1; k <= seg; k++) {
            const f = k / seg;
            const wob = Math.sin(f * Math.PI) * dl * 0.035;
            g.beginPath();
            g.arc(p.x + dx * f + nx * wob, p.y + dy * f + ny * wob, 1.5, 0, TAU);
            g.stroke();
          }
          g.restore();
          // 球。回転に合わせてくるりと向きが変わる。
          g.save();
          g.translate(ball.x, ball.y);
          const gs1 = this.glowSprite(wPal.outer);
          if (gs1) { g.globalAlpha = 0.55; g.drawImage(gs1, -17, -17, 34, 34); g.globalAlpha = 1; }
          g.rotate((ball.a || 0) + run.t * 4);
          this.drawWeaponGlyph(g, glyph, 1.2, glyphColor, 0.95, 1, (Number(wi.level) || 1) >= 7 ? 2 : (Number(wi.level) || 1) >= 4 ? 1 : 0);
          g.restore();
        }
        continue;
      }

      // ── 軌道刃。回り続ける刃そのものが攻撃の動き。 ──
      if (res.kind === 'orbit') {
        const reachK = clamp((res.stats.range || 90) / 92, 0.8, 1.9);
        const n = Math.max(1, Math.round((res.stats.orbit || 1) + 1));
        const radius = (44 + (res.stats.area || 0)) * (p.stats.size || 1)
          * (0.7 + (res.stats.size || 1) * 0.4);
        for (let k = 0; k < n; k++) {
          const a = wi.orbitAngle + (k / n) * TAU;
          const orbitScale = Math.sin(run.t * 7 + k) * 0.08;
          g.save();
          g.translate(p.x + Math.cos(a) * radius, p.y + Math.sin(a) * radius);
          const gs2 = this.glowSprite(wPal.outer);
          if (gs2) { g.globalAlpha = 0.5; g.drawImage(gs2, -15, -15, 30, 30); g.globalAlpha = 1; }
          g.rotate(a + run.t * 5.5);
          g.scale(0.95 + orbitScale, 0.95 + orbitScale);
          this.drawWeaponGlyph(g, glyph, 0.9 + reachK * 0.5, glyphColor, 0.9, 1, (Number(wi.level) || 1) >= 7 ? 2 : (Number(wi.level) || 1) >= 4 ? 1 : 0);
          g.restore();
        }
        continue;
      }

      // ── 常時展開する城壁。武器は体のまわりに浮かぶ護符。 ──
      if (res.kind === 'aura') {
        const reachK = clamp((res.stats.range || 90) / 92, 0.8, 1.9);
        const aim = wi.aim ?? p.faceVis ?? p.face;
        const radius = (p.stats.size || 1) * (p.r + 15);
        g.save();
        g.globalAlpha = 0.3 + 0.1 * Math.sin(run.t * 2.8 + i);
        g.strokeStyle = glyphColor;
        g.lineWidth = 1.2;
        g.setLineDash([2, 7]);
        g.lineDashOffset = -run.t * 18;
        g.beginPath();
        g.arc(p.x, p.y, radius, 0, TAU);
        g.stroke();
        g.setLineDash([]);
        g.globalAlpha = 0.58 + 0.12 * Math.sin(run.t * 3 + i);
        const a = aim + Math.PI * 0.5 + Math.sin(run.t * 1.3 + i) * 0.3;
        g.translate(p.x + Math.cos(a) * radius, p.y + Math.sin(a) * radius);
        g.rotate(a + Math.sin(run.t * 2) * 0.25);
        this.drawWeaponGlyph(g, glyph, 0.72 + reachK * 0.3, glyphColor, 0.9, 1, (Number(wi.level) || 1) >= 7 ? 2 : (Number(wi.level) || 1) >= 4 ? 1 : 0);
        g.restore();
        continue;
      }
    }
  }

  /**
   * 庭の仕掛け。岩・湧き泉・墨の沼。地面の上、生き物の下に置く。
   * 岩は角のない不整形の巨石。湧き泉はさざ波の立つ緑の池。
   */
  drawField(run) {
    const g = this.ctx;
    // 墨の沼。入ると足を取られる暗い溜まり。
    for (const gm of run.gimmicks) {
      if (gm.kind !== 'ink') continue;
      g.save();
      g.translate(gm.x, gm.y);
      // 濃い墨。紙に落ちた溜まり。
      g.globalAlpha = 0.52;
      g.fillStyle = '#1c2331';
      this.inkPuddle(g, gm.r);
      g.globalAlpha = 0.34;
      g.fillStyle = '#000000';
      this.inkPuddle(g, gm.r * 0.62, 1.7);
      // 澱んだ表面の照り。うっすら漂う弧。
      g.globalAlpha = 0.16;
      g.fillStyle = '#fdfbf4';
      g.beginPath();
      g.ellipse(-gm.r * 0.22, -gm.r * 0.26, gm.r * 0.4, gm.r * 0.2, -0.4, 0, TAU);
      g.fill();
      // 縁のはみ出し。墨が紙に染みた足跡。
      g.globalAlpha = 0.14;
      g.fillStyle = '#1c2331';
      for (let i = 0; i < 3; i++) {
        const a = i * 2.4 + gm.r;
        g.beginPath();
        g.ellipse(Math.cos(a) * gm.r * 1.04, Math.sin(a) * gm.r * 0.86,
          gm.r * 0.13, gm.r * 0.08, a, 0, TAU);
        g.fill();
      }
      g.restore();
    }
    // 湧き泉。緑の水が湧き、さざ波が立つ。
    for (const gm of run.gimmicks) {
      if (gm.kind !== 'spring') continue;
      g.save();
      g.translate(gm.x, gm.y);
      // 石の縁。線で引く (inkPuddle は塗りなので、パスだけ作って stroke)。
      g.globalAlpha = 0.5;
      g.strokeStyle = 'rgba(28, 35, 49, .55)';
      g.lineWidth = 2.2;
      this.inkPuddlePath(g, gm.r * 1.06);
      g.stroke();
      // 水。
      g.globalAlpha = 0.3;
      g.fillStyle = '#37b24d';
      this.inkPuddle(g, gm.r * 0.9);
      g.globalAlpha = 0.24;
      g.fillStyle = '#fdfbf4';
      g.beginPath();
      g.ellipse(-gm.r * 0.2, -gm.r * 0.24, gm.r * 0.42, gm.r * 0.26, -0.4, 0, TAU);
      g.fill();
      // 広がるさざ波。生きている水。
      for (let i = 0; i < 3; i++) {
        const f = ((run.t * 0.5 + i / 3) % 1);
        g.globalAlpha = (1 - f) * 0.34;
        g.strokeStyle = '#eaf5df';
        g.lineWidth = 1.2;
        g.beginPath();
        this.inkPuddlePath(g, gm.r * (0.2 + f * 0.62));
        g.stroke();
      }
      // 縁の草。
      g.globalAlpha = 0.55;
      g.strokeStyle = '#4f7d2f';
      g.lineWidth = 1.3;
      for (let i = 0; i < 7; i++) {
        const a = i * 2.39 + 0.6;
        const bx = Math.cos(a) * gm.r * 1.02, by = Math.sin(a) * gm.r * 1.02;
        g.beginPath();
        g.moveTo(bx, by);
        g.quadraticCurveTo(bx + Math.cos(a) * 3, by + Math.sin(a) * 3 - 4, bx + Math.cos(a) * 5, by + Math.sin(a) * 5 - 7);
        g.stroke();
      }
      g.restore();
    }
    // 岩。庭に置かれた巨石。体も弾も通さない。
    for (const o of run.obstacles) {
      g.save();
      g.translate(o.x, o.y);
      const blob = (k) => {
        g.beginPath();
        for (let i = 0; i <= 10; i++) {
          const a = (i / 10) * TAU;
          const rr = o.r * (0.86 + 0.13 * Math.sin(o.seed + a * 3.7) + 0.05 * Math.sin(o.seed * 2 + a * 8.1));
          const x = Math.cos(a) * rr, y = Math.sin(a) * rr * 0.92;
          if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
        }
        g.closePath();
      };
      // 足元の影。
      g.globalAlpha = 0.15;
      g.fillStyle = '#1c2331';
      g.beginPath();
      g.ellipse(o.r * 0.08, o.r * 0.24, o.r * 1.04, o.r * 0.8, 0, 0, TAU);
      g.fill();
      // 石の体。紙の上の灰色に、ほのかな色気。
      g.globalAlpha = 1;
      blob(0);
      g.fillStyle = '#a9a798';
      g.fill();
      // 下側の陰。
      g.save();
      blob(0);
      g.clip();
      g.globalAlpha = 0.28;
      g.fillStyle = '#3c3a32';
      g.beginPath();
      g.ellipse(o.r * 0.14, o.r * 0.4, o.r * 1.0, o.r * 0.82, 0, 0, TAU);
      g.fill();
      // 上側の照り。
      g.globalAlpha = 0.34;
      g.fillStyle = '#fdfbf4';
      g.beginPath();
      g.ellipse(-o.r * 0.26, -o.r * 0.38, o.r * 0.56, o.r * 0.3, -0.5, 0, TAU);
      g.fill();
      // 筆の毛。石の肌の割れ。
      g.globalAlpha = 0.3;
      g.strokeStyle = 'rgba(28, 35, 49, .6)';
      g.lineWidth = 1;
      for (let i = 0; i < 3; i++) {
        const a = o.seed + i * 2.1;
        g.beginPath();
        g.moveTo(Math.cos(a) * o.r * 0.7, Math.sin(a) * o.r * 0.6);
        g.quadraticCurveTo(
          Math.cos(a + 0.5) * o.r * 0.45, Math.sin(a + 0.5) * o.r * 0.4,
          Math.cos(a + 0.9) * o.r * 0.2, Math.sin(a + 0.9) * o.r * 0.15);
        g.stroke();
      }
      g.restore();
      // 墨の縁。
      g.globalAlpha = 0.8;
      g.strokeStyle = 'rgba(28, 35, 49, .75)';
      g.lineWidth = 1.8;
      blob(0);
      g.stroke();
      // 苔。アクセント色の点。
      g.globalAlpha = 0.5;
      g.fillStyle = run.stage.accent || '#4f7d2f';
      for (let i = 0; i < 4; i++) {
        const a = o.seed * 1.7 + i * 1.9;
        g.beginPath();
        g.arc(Math.cos(a) * o.r * 0.62, Math.sin(a) * o.r * 0.58, 1.6 + (i % 2), 0, TAU);
        g.fill();
      }
      g.restore();
    }
  }

  /** ぐにゃりとした池の形。中心原点で r が半径の目安。 */
  inkPuddle(g, r, wob = 1) {
    this.inkPuddlePath(g, r, wob);
    g.fill();
  }

  inkPuddlePath(g, r, wob = 1) {
    // 必ず新しいパスから始める。beginPath せずに moveTo すると、前に
    // 描いたもののパスが残っていて、inkPuddle の fill がそれごと
    // 塗ってしまう (1.80 で修正。泉・墨沼のあるステージで画面全体が
    // 緑や暗色に染まって見えた不具合の原因)。
    g.beginPath();
    const pts = [];
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * TAU;
      const rr = r * (1 + 0.09 * wob * Math.sin(a * 3 + r) + 0.05 * wob * Math.sin(a * 5 - r));
      pts.push([Math.cos(a) * rr, Math.sin(a) * rr * 0.8]);
    }
    // 中点どうしを曲線でつないで、なめらかな池の形にする。
    const n = pts.length;
    g.moveTo((pts[0][0] + pts[n - 1][0]) / 2, (pts[0][1] + pts[n - 1][1]) / 2);
    for (let i = 0; i < n; i++) {
      const p0 = pts[i], p1 = pts[(i + 1) % n];
      g.quadraticCurveTo(p0[0], p0[1], (p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2);
    }
    g.closePath();
  }

  /**
   * 突風。吹いているあいだ、視界を風の筋が流れる。
   * 描画だけ。押す力は run.gimmickTick が与える。
   */
  drawWind(run) {
    const g = this.ctx;
    for (const gm of run.gimmicks) {
      if (gm.kind !== 'wind' || !(gm.gustT > 0)) continue;
      const k = Math.min(1, gm.gustT / 0.4);
      const a = gm.a;
      const ca = Math.cos(a), sa = Math.sin(a);
      g.save();
      g.lineCap = 'round';
      // 視界の範囲に、風下へ走る筋を敷き詰める。
      const vw = this.w || 960;
      const vh = this.h || 720;
      for (let i = 0; i < 26; i++) {
        // 筋の位置は種で固定し、時刻で流す。乱数を使わない。
        const h1 = Math.sin(i * 127.1) * 0.5 + 0.5;
        const h2 = Math.sin(i * 311.7) * 0.5 + 0.5;
        const speed = 340 + h1 * 260;
        const span = vw + vh;
        const f = ((h2 * span + run.t * speed) % span) - span / 2;
        // カメラ中心から風向きに沿った直線上に置く。
        const cx = this.camX + (h1 - 0.5) * vw * 1.2 - ca * (h2 - 0.5) * 60 + ca * f * 0.9;
        const cy = this.camY + (h2 - 0.5) * vh * 1.2 - sa * (h1 - 0.5) * 60 + sa * f * 0.9;
        // まっすぐな線ではなく、弓なりにしなって流れる筋にする。
        // 長さと濃さは突風でうねる。
        const len = (22 + h1 * 44) * (0.75 + 0.5 * this.windGust(run.t, i * 0.71));
        const bow = (h2 - 0.5) * len * 0.36;
        g.globalAlpha = (0.14 + h2 * 0.2) * k;
        g.strokeStyle = '#fdfbf4';
        g.lineWidth = 1 + h1 * 1.2;
        g.beginPath();
        g.moveTo(cx - ca * len * 0.4, cy - sa * len * 0.4);
        g.quadraticCurveTo(cx + ca * len * 0.1 - sa * bow, cy + sa * len * 0.1 + ca * bow,
          cx + ca * len * 0.6, cy + sa * len * 0.6);
        g.stroke();
        // ときどき小さな渦巻きを混ぜる (風が巻いている場所)。
        if (i % 6 === 3) {
          g.globalAlpha = 0.16 * k;
          g.lineWidth = 1;
          g.beginPath();
          g.arc(cx, cy, 4 + h1 * 3, run.t * 2 + i, run.t * 2 + i + 4.2);
          g.stroke();
        }
      }
      g.restore();
    }
  }

  /**
   * 自律する分身 (式神)。敵を追いかけて自分で斬る。プレイヤーのそばに
   * いるときは漂い、敵へ向かうときは体を伸ばして走る。
   */
  drawHelpers(run) {
    const g = this.ctx;
    for (const h of run.helpers) {
      const born = clamp((h.born || 0) * 3, 0, 1);
      const speed = Math.hypot(h.vx, h.vy);
      // 墨の玉。自機と同じ質感で、小さく。
      this.inkBlob(g, h.x, h.y, h.r * born, '#1c2331', {
        seed: (h.wi?.uid || 1) * 0.53 + (h.face || 0),
        halo: 2.2,
        shade: 0.24,
      });
      // 攻撃の瞬間は色の芯が光る。
      if (h.atkT > 0) {
        const k = clamp(h.atkT / 0.18, 0, 1);
        g.save();
        g.globalAlpha = k * 0.75 * born;
        g.fillStyle = h.color || '#d4a94e';
        g.beginPath();
        g.arc(h.x, h.y, h.r * 0.66, 0, TAU);
        g.fill();
        g.restore();
      }
      // 目。進行方向を見る。
      this.inkEye(g,
        h.x + Math.cos(h.face || 0) * h.r * 0.4 * born,
        h.y + Math.sin(h.face || 0) * h.r * 0.4 * born,
        h.r * 0.26 * born, h.face || 0);
      // 残像の尾。速く走っているときだけ伸びる。
      if (speed > 130) {
        g.save();
        g.globalAlpha = clamp(speed / 700, 0, 0.4) * born;
        g.strokeStyle = h.color || '#d4a94e';
        g.lineWidth = 1.6;
        g.lineCap = 'round';
        g.beginPath();
        g.moveTo(h.x - Math.cos(h.face || 0) * h.r, h.y - Math.sin(h.face || 0) * h.r);
        g.lineTo(h.x - Math.cos(h.face || 0) * (h.r + speed * 0.05),
          h.y - Math.sin(h.face || 0) * (h.r + speed * 0.05));
        g.stroke();
        g.restore();
      }
    }
  }

  drawLightnings(run) {
    const g = this.ctx;
    g.save();
    g.globalCompositeOperation = 'source-over';
    g.lineCap = 'round';
    for (const l of run.lightnings) {
      const t = l.life / l.maxLife;
      const c = l.color || '#1b6ca8';
      // 3 層パレット (外=outer / 体=mid / 芯=core)。点滅は flashK で抑制。
      const pal = this.palFor(l.el || 'thunder', l.elSub || null);
      const fk = 0.75 + 0.25 * Math.sin(l.life * 55) * this.flashK;
      const seg = 6;
      const dx = (l.x2 - l.x1) / seg, dy = (l.y2 - l.y1) / seg;
      const nx = -dy, ny = dx;
      const seed = l.x1 * 0.017 + l.y1 * 0.013;
      const jig = (n) => Math.sin(seed + n * 7.31 + l.life * 55) * 0.5;
      const trace = () => {
        g.beginPath();
        g.moveTo(l.x1, l.y1);
        for (let i = 1; i < seg; i++) {
          const j = jig(i) * 15;
          g.lineTo(l.x1 + dx * i + (nx / seg) * j, l.y1 + dy * i + (ny / seg) * j);
        }
        g.lineTo(l.x2, l.y2);
      };

      // 雷は太い黄色の折れ線にしない。墨の縁→朱の体→白い芯で、
      // 両端へ細る筆致として引く。他属性の落雷は従来パレット。
      const thunder = !l.el || l.el === 'thunder';
      const pts = [[l.x1, l.y1]];
      for (let i = 1; i < seg; i++) {
        const j = jig(i) * 15;
        pts.push([l.x1 + dx * i + (nx / seg) * j, l.y1 + dy * i + (ny / seg) * j]);
      }
      pts.push([l.x2, l.y2]);
      const traceTaper = (baseW) => {
        for (let i = 0; i < pts.length - 1; i++) {
          const f = (i + 0.5) / (pts.length - 1);
          g.lineWidth = Math.max(0.8, baseW * (0.45 + 0.55 * Math.sin(Math.PI * f)));
          g.beginPath(); g.moveTo(pts[i][0], pts[i][1]); g.lineTo(pts[i + 1][0], pts[i + 1][1]); g.stroke();
        }
      };
      g.globalAlpha = t * (thunder ? 0.78 : 0.42) * fk;
      g.strokeStyle = thunder ? 'rgba(28,35,49,.94)' : pal.outer;
      traceTaper(13 * t + 4);
      g.globalAlpha = t * fk;
      g.strokeStyle = thunder ? '#b8381f' : pal.mid;
      g.shadowColor = thunder ? 'rgba(184,56,31,.55)' : pal.mid;
      g.shadowBlur = thunder ? 5 : 14;
      traceTaper(7 * t + 2.6);
      g.shadowBlur = 0;
      g.globalAlpha = Math.min(1, t * 1.1) * fk;
      g.strokeStyle = '#fffdf7';
      traceTaper(2.2 * t + 0.9);

      // 途中から分かれる枝。毎フレーム同じ形になるよう乱数は使わない。
      if (t > 0.3 && hash01(seed + 2.3) > 0.42) {
        const at = 0.42 + hash01(seed + 4.1) * 0.2;
        const bx = l.x1 + (l.x2 - l.x1) * at;
        const by = l.y1 + (l.y2 - l.y1) * at;
        const side = hash01(seed + 8.7) > 0.5 ? 1 : -1;
        const len = 34 + hash01(seed + 1.9) * 46;
        g.globalAlpha = t * 0.85 * fk;
        g.strokeStyle = thunder ? '#b8381f' : pal.mid;
        g.lineWidth = 3;
        g.beginPath();
        g.moveTo(bx, by);
        g.lineTo(bx + nx / seg * side * len * 0.55 + dx * 0.25, by + ny / seg * side * len * 0.55 + dy * 0.25);
        g.lineTo(bx + nx / seg * side * len + dx * 0.45, by + ny / seg * side * len + dy * 0.45);
        g.stroke();
      }
    }
    g.restore();
  }

  /** 光線。敵より後ろに描きたいので個別に呼ぶ。 */
  drawBeams(run) {
    const g = this.ctx;
    g.save();
    g.globalCompositeOperation = 'source-over';
    g.lineCap = 'round';
    for (const b of run.beams) {
      const t = b.life / b.maxLife;
      const ex = b.x + Math.cos(b.a) * b.len;
      const ey = b.y + Math.sin(b.a) * b.len;
      const c = b.color || '#e8a30a';
      // 3 層パレット: 外の滲み (outer) → 体 (mid) → 芯 (core)。
      const bPal = this.palFor(b.el || 'none', b.elSub || null);
      const bLayers = this.elLayers();
      g.globalAlpha = t * 0.4;
      g.strokeStyle = bPal.outer;
      g.lineWidth = b.w * t * 2.1;
      g.beginPath();
      g.moveTo(b.x, b.y);
      g.lineTo(ex, ey);
      g.stroke();

      if (bLayers >= 2) {
        g.globalAlpha = t * 0.9;
        g.strokeStyle = bPal.mid;
        g.lineWidth = b.w * t * 0.9;
        g.beginPath();
        g.moveTo(b.x, b.y);
        g.lineTo(ex, ey);
        g.stroke();
      }

      if (bLayers >= 3) {
        g.globalAlpha = t * 0.8;
        g.strokeStyle = bPal.core;
        g.lineWidth = Math.max(1, b.w * t * 0.3);
        g.beginPath();
        g.moveTo(b.x, b.y);
        g.lineTo(ex, ey);
        g.stroke();
      }

      // 発射口の輪。撃った位置が分かる。
      g.globalAlpha = t * t * 0.65;
      g.strokeStyle = bPal.mid;
      g.lineWidth = 1.8;
      g.beginPath();
      g.arc(b.x, b.y, 5 + (1 - t) * 10, 0, TAU);
      g.stroke();
      // 先端に属性の象徴。
      this.drawElementAccent(g, ex, ey, Math.max(3, b.w * 0.7), b.a, bPal, run.t, b.x * 0.01, t * 0.9);

      // 属性の細部。風は線がしなり、光は光条が走る。
      const el = b.el || 'none';
      if (el === 'wind') {
        g.globalAlpha = t * 0.4;
        g.strokeStyle = 'rgba(255, 253, 247, .9)';
        g.lineWidth = 1;
        for (let i = 0; i < 2; i++) {
          const off = (i ? 1 : -1) * (b.w * 0.7 + 3);
          g.beginPath();
          for (let k = 0; k <= 8; k++) {
            const f = k / 8;
            const wob = Math.sin(f * 9 + run.t * 11 + i) * b.w * 0.22;
            const px = b.x + Math.cos(b.a) * b.len * f - Math.sin(b.a) * (off + wob);
            const py = b.y + Math.sin(b.a) * b.len * f + Math.cos(b.a) * (off + wob);
            if (k === 0) g.moveTo(px, py); else g.lineTo(px, py);
          }
          g.stroke();
        }
      } else if (el === 'fire') {
        // ビームに沿って層状の炎の舌が立つ。
        for (let i = 0; i < this.elCount(5); i++) {
          const f = (i + 0.5) / 5;
          const bx = b.x + Math.cos(b.a) * b.len * f;
          const by = b.y + Math.sin(b.a) * b.len * f;
          this.drawFlame(g, bx, by, b.w * 1.5, b.w * 0.55, b.a - Math.PI / 2, bPal, t * 0.55,
            Math.sin(run.t * 15 + i * 2.3) * b.w * 0.3);
        }
        g.fillStyle = bPal.core;
        for (let i = 0; i < 5; i++) {
          const f = (i + 0.5) / 5;
          const wob = Math.sin(run.t * 14 + i * 2.7) * b.w * 0.45;
          g.globalAlpha = t * 0.4;
          g.beginPath();
          g.arc(
            b.x + Math.cos(b.a) * b.len * f - Math.sin(b.a) * wob,
            b.y + Math.sin(b.a) * b.len * f + Math.cos(b.a) * wob,
            1.4 + (i % 2), 0, TAU,
          );
          g.fill();
        }
      } else if (el === 'light') {
        g.strokeStyle = bPal.core;
        g.lineWidth = 1;
        for (let i = 0; i < 4; i++) {
          const f = (i + 0.5) / 4;
          const x = b.x + Math.cos(b.a) * b.len * f;
          const y = b.y + Math.sin(b.a) * b.len * f;
          g.globalAlpha = t * 0.3;
          g.beginPath();
          g.moveTo(x - Math.sin(b.a) * b.w, y + Math.cos(b.a) * b.w);
          g.lineTo(x + Math.sin(b.a) * b.w, y - Math.cos(b.a) * b.w);
          g.stroke();
          if (i % 2 === 0) {
            this.drawCrossSparkle(g, x, y, b.w * 0.85, bPal, t * 0.75, run.t + i);
          }
        }
      } else if (el === 'ice') {
        for (let i = 0; i < this.elCount(4); i++) {
          const f = (i + 0.5) / 4;
          const x = b.x + Math.cos(b.a) * b.len * f;
          const y = b.y + Math.sin(b.a) * b.len * f;
          this.drawCrystal(g, x, y, b.w * 0.9, b.w * 0.34, b.a, bPal, t * 0.7);
        }
      } else if (el === 'thunder') {
        const fk = 0.65 + 0.35 * Math.sin(run.t * 34 + b.x) * this.flashK;
        this.strokeBolt(g, b.x, b.y, ex, ey, bPal, t * 0.5 * fk, b.x * 0.017 + Math.floor(run.t * 8), 1.2);
      }
    }
    g.restore();
  }

  drawDamageTexts(run) {
    const g = this.ctx;
    g.save();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const t of run.dmgTexts) {
      const a = clamp(t.life / t.maxLife, 0, 1);
      const label = t.text != null ? String(t.text) : String(Math.max(1, Math.round(t.v))); // 2.84: 小数ダメージが 4.8999… とそのまま出ていた
      const size = t.crit ? 20 : 13;
      // 出た瞬間は少し大きく、消えるにつれて元の大きさへ戻る。
      const grow = 1 + (1 - a) * (t.crit ? 0.24 : 0.08);
      g.save();
      g.translate(t.x, t.y);
      g.scale(grow, grow);
      g.globalAlpha = Math.min(1, a * 1.8);
      g.font = `800 ${size}px "Hiragino Sans", "Noto Sans JP", system-ui, sans-serif`;
      g.lineJoin = 'round';
      g.lineWidth = 4.2;
      g.strokeStyle = 'rgba(255, 253, 247, .96)';
      g.strokeText(label, 0, 0);
      g.fillStyle = t.color || (t.crit ? '#b8332b' : '#1c2331');
      g.fillText(label, 0, 0);
      if (t.crit) {
        // 会心は下線と小さな菱形で強さを示す。
        const w = g.measureText(label).width;
        g.globalAlpha = Math.min(1, a) * 0.55;
        g.fillRect(-w / 2, size * 0.55, w, 1.6);
        for (const side of [-1, 1]) {
          g.beginPath();
          g.moveTo(side * (w / 2 + 5), 0);
          g.lineTo(side * (w / 2 + 9), -3.5);
          g.lineTo(side * (w / 2 + 13), 0);
          g.lineTo(side * (w / 2 + 9), 3.5);
          g.closePath();
          g.fill();
        }
      }
      g.restore();
    }
    g.restore();
  }

  // ───────────────────────────────────────────────────────────────────────────
  // タッチスティック
  // ───────────────────────────────────────────────────────────────────────────
  drawStickUI(stick) {
    if (!stick || !stick.active) return;
    const g = this.ctx;
    g.save();
    g.globalAlpha = 0.42;
    g.strokeStyle = '#1c2331';
    g.lineWidth = 2.5;
    g.beginPath();
    g.arc(stick.ox, stick.oy, 56, 0, TAU);
    g.stroke();

    g.globalAlpha = 0.5;
    g.fillStyle = '#1c2331';
    g.beginPath();
    g.arc(stick.ox + stick.dx * 56, stick.oy + stick.dy * 56, 20, 0, TAU);
    g.fill();
    g.restore();
  }
}

/** 0..1 の決定的な擬似乱数。同じ入力からは毎回同じ絵柄になる。 */
function hash01(n) {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

/** 箱庭の壁の厚み (境界から外へ)。床の帯はこれの半分だけ内側に伸びる。 */
const WALL = 26;

/** 描画側が見る庭の大きさ。中心が原点で、x = ±w/2 が壁。 */
function stageArena(run) {
  const a = run && run.stage && run.stage.arena;
  if (a && a.w > 0 && a.h > 0) return { w: a.w, h: a.h };
  return { w: 4800, h: 3600 };
}

/** 画面の広さから、世界を何倍に拡大して見せるかを決める。 */
function zoomFor(w, h) {
  if (!(w > 0 && h > 0)) return 1;
  // 1000×640 を基準に、面積の平方根でなめらかに拡大する。
  // スマホ (狭い) では 1 倍、フル HD では 1.5 倍で頭打ち。
  const base = clamp(Math.sqrt((w * h) / (1000 * 640)), 1, 1.5);
  // 縦長の画面は、そのまま見せると上下が空いて戦場が遠い。
  // 少しだけ寄せて、個体と言葉を大きく見せる。
  const portrait = h > w * 1.25 ? 0.85 : 1;
  return clamp(base * portrait, 0.7, 1.55);
}

/** カメラを庭の内側に留める。庭が画面より小さければ庭を中央に見せる。 */
function clampCam(v, span, view, topPad = 0, endPad = 0) {
  if (span <= view) return (span - view) / 2 - topPad;
  // 右・下の壁際でも自機の立ち絵が画面端で切れないよう、終端側にも余白を許す。
  return clamp(v, -span / 2 - topPad, span / 2 - view + endPad);
}

/** 2 色を混ぜる (#rrggbb)。庭の外の闇も壁の色も、その場でここからつくる。 */
function mixHex(a, b, t) {
  const px = (h) => {
    const s = h.replace('#', '');
    const n = parseInt(s.length === 3 ? s.split('').map((c) => c + c).join('') : s, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const A = px(a), B = px(b);
  const c = A.map((v, i) => Math.round(v + (B[i] - v) * clamp(t, 0, 1)));
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

/** 意匠 1 種あたりの基本個数。庭の面積に比例して増える。 */
const GARDEN_COUNT = {
  rows: 9, flower: 14, grove: 11, bamboo: 10, rock: 13,
  hedge: 9, gravel: 11, pond: 5, tiles: 10, bones: 11, lantern: 9,
};

function polyPath(g, n, r, ri) {
  g.beginPath();
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU;
    const a2 = ((i + 0.5) / n) * TAU;
    g.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    g.lineTo(Math.cos(a2) * ri, Math.sin(a2) * ri);
  }
  g.closePath();
}

export { polyPath, ELEMENTS, lerp };
