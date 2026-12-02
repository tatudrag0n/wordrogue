// ============================================================================
// Wordrogue — WebGL 実証プロトタイプ (フェーズ1)
//
// 現行 Canvas 2D 描画 (Ver.1.80) と同じ戦闘シーンを、素の WebGL (外部
// ライブラリなし) のシェーダ描画で再現できるかを検証する使い捨てコード。
// ゲーム本体には組み込まない。?mode=gl (既定) / ?mode=2d で切替。
// ?rf=1 で光過敏配慮 (ブルーム抑制) の効き方も見る。
//
// シーン構成は両モードで同一シミュレーションを使い、描画だけが違う。
//   地面マテリアル (materials.js の生成タイル) / 墨の敵・自機 (実物の
//   Renderer.inkBlob で焼いたスプライト) / デカール / 属性の場 / 動的な光 /
//   粒子 / 三日月斬撃 / 投射物。
// GL 側の上乗せ: FBO ポスト (弱いブルーム + 墨の陰影 + 紙目 + ビネット)、
// 場の輪郭をノイズで崩すフラグメントシェーダ、光の揺らめき。
// ============================================================================

import { generateGroundTexture, groundMaterialFor, materialSeedFor } from '../js/ui/materials.js';
import { Renderer } from '../js/ui/render.js';

const Q = new URLSearchParams(location.search);
const MODE = Q.get('mode') === '2d' ? '2d' : 'gl';
const REDUCE_FLASH = Q.get('rf') === '1';
const W = 1280, H = 800;
const ARENA = { w: 1600, h: 1100 };
const STAGE = { id: 1, ground: '#dfe7cb', accent: '#3f6b3a' };

const hud = document.getElementById('hud');
const mkCanvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };

// ─────────────────────────────────────────────────────────────────────────────
// スプライト焼き込み (実物の描画コードを使う)
// ─────────────────────────────────────────────────────────────────────────────
function bakeSprites() {
  const baker = new Renderer(mkCanvas(64, 64)); // inkBlob 等の描画ヘルパーを借りる
  const bake = (size, draw) => {
    const c = mkCanvas(size, size);
    draw(c.getContext('2d'), size / 2, size / 2, size);
    return c;
  };
  const ENEMY_DEFS = [
    { col: '#3a4a3f', glyph: '蝙' }, { col: '#5b4a68', glyph: '粘' },
    { col: '#6e3b2e', glyph: '猪' }, { col: '#2e4a5e', glyph: '霊' },
    { col: '#54443a', glyph: '骸' }, { col: '#71563a', glyph: '獣' },
  ];
  const enemies = ENEMY_DEFS.map((d, i) => bake(160, (g, cx, cy) => {
    baker.inkBlob(g, cx, cy, 52, d.col, { seed: 3 + i * 7 });
    baker.inkEye(g, cx - 16, cy - 8, 7, 0.6, {});
    baker.inkEye(g, cx + 16, cy - 8, 7, 0.6, {});
    g.fillStyle = 'rgba(255,253,247,.92)';
    g.font = 'bold 44px serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(d.glyph, cx, cy + 26);
  }));
  const player = bake(160, (g, cx, cy) => {
    baker.inkBlob(g, cx, cy, 46, '#31435f', { seed: 11 });
    baker.inkEye(g, cx - 13, cy - 7, 6, 0.2, {});
    baker.inkEye(g, cx + 13, cy - 7, 6, 0.2, {});
    g.fillStyle = 'rgba(255,253,247,.95)';
    g.font = 'bold 38px serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('剣', cx, cy + 24);
  });
  const radial = (stops, size = 128) => bake(size, (g, cx, cy) => {
    const rg = g.createRadialGradient(cx, cy, 1, cx, cy, size / 2);
    for (const [o, col] of stops) rg.addColorStop(o, col);
    g.fillStyle = rg; g.fillRect(0, 0, size, size);
  });
  const glow = radial([[0, 'rgba(255,253,247,0.9)'], [0.35, 'rgba(255,255,255,0.55)'], [1, 'rgba(255,255,255,0)']]);
  const shadow = radial([[0, 'rgba(18,22,30,0.55)'], [0.55, 'rgba(18,22,30,0.26)'], [1, 'rgba(18,22,30,0)']], 96);
  const decalInk = bake(160, (g, cx, cy) => {
    g.fillStyle = 'rgba(24,26,34,0.5)';
    for (let i = 0; i < 7; i++) {
      const a = i * 2.4, d = 12 + (i % 3) * 14;
      g.beginPath(); g.arc(cx + Math.cos(a) * d, cy + Math.sin(a) * d * 0.6, 16 - (i % 3) * 4, 0, 7); g.fill();
    }
  });
  const decalScorch = bake(160, (g, cx, cy) => {
    const rg = g.createRadialGradient(cx, cy, 2, cx, cy, 74);
    rg.addColorStop(0, 'rgba(16,12,10,0.85)'); rg.addColorStop(0.7, 'rgba(30,18,12,0.55)');
    rg.addColorStop(0.92, 'rgba(232,118,42,0.35)'); rg.addColorStop(1, 'rgba(232,118,42,0)');
    g.fillStyle = rg; g.beginPath(); g.arc(cx, cy, 76, 0, 7); g.fill();
  });
  const ground = generateGroundTexture({
    kind: groundMaterialFor(STAGE), base: STAGE.ground, accent: STAGE.accent,
    seed: materialSeedFor(STAGE.id, 'earth'), size: 512, density: 1, makeCanvas: mkCanvas,
  });
  return { enemies, player, glow, shadow, decalInk, decalScorch, ground };
}

// ─────────────────────────────────────────────────────────────────────────────
// シーンのシミュレーション (両モード共通)
// ─────────────────────────────────────────────────────────────────────────────
function makeScene() {
  const enemies = [];
  for (let i = 0; i < 16; i++) {
    enemies.push({
      bx: 200 + (i % 4) * 380 + (i * 53) % 120, by: 180 + Math.floor(i / 4) * 240 + (i * 29) % 80,
      r: 20 + (i % 4) * 5, spr: i % 6, ph: i * 1.37, burn: i % 5 === 0,
    });
  }
  const particles = [];
  for (let i = 0; i < 420; i++) particles.push({ life: -Math.random() * 2, x: 0, y: 0, vx: 0, vy: 0, max: 1, size: 3, col: [1, 0.6, 0.2] });
  return {
    t: 0, enemies, particles,
    player: { x: ARENA.w / 2, y: ARENA.h / 2 },
    fireField: { x: ARENA.w / 2 + 260, y: ARENA.h / 2 - 140, r: 95 },
    steamField: { x: ARENA.w / 2 - 330, y: ARENA.h / 2 + 170, r: 80 },
    slashT: -1,
    decals: [
      { x: 620, y: 620, r: 60, kind: 0 }, { x: 980, y: 430, r: 74, kind: 1 },
      { x: 760, y: 300, r: 46, kind: 0 }, { x: 1080, y: 700, r: 52, kind: 1 },
      { x: 480, y: 480, r: 40, kind: 0 },
    ],
  };
}

function stepScene(s, dt) {
  s.t += dt;
  s.player.x = ARENA.w / 2 + Math.cos(s.t * 0.45) * 130;
  s.player.y = ARENA.h / 2 + Math.sin(s.t * 0.62) * 90;
  for (const e of s.enemies) {
    e.x = e.bx + Math.sin(s.t * 0.5 + e.ph) * 46;
    e.y = e.by + Math.cos(s.t * 0.37 + e.ph * 1.3) * 34;
    e.sq = 1 + Math.sin(s.t * 3 + e.ph) * 0.05;
  }
  // 粒子: 炎の場から上る火の粉 + 斬撃点の飛沫。
  for (const p of s.particles) {
    p.life -= dt;
    if (p.life <= 0) {
      const fromFire = Math.random() < 0.62;
      p.x = fromFire ? s.fireField.x + (Math.random() - 0.5) * 130 : s.player.x + 60 + (Math.random() - 0.5) * 30;
      p.y = fromFire ? s.fireField.y + (Math.random() - 0.5) * 60 : s.player.y - 10 + (Math.random() - 0.5) * 30;
      p.vx = (Math.random() - 0.5) * 24;
      p.vy = fromFire ? -(34 + Math.random() * 60) : -(20 + Math.random() * 90);
      p.max = 0.9 + Math.random() * 1.3;
      p.life = p.max;
      p.size = 2 + Math.random() * 4.5;
      p.col = fromFire
        ? [1.0, 0.45 + Math.random() * 0.3, 0.12]
        : [0.75, 0.85, 1.0];
    }
    p.x += p.vx * dt; p.y += p.vy * dt;
  }
  if (s.slashT < 0 && (s.t % 1.7) < dt) s.slashT = 0;
  if (s.slashT >= 0) { s.slashT += dt; if (s.slashT > 0.3) s.slashT = -1; }
}

// ─────────────────────────────────────────────────────────────────────────────
// WebGL 描画
// ─────────────────────────────────────────────────────────────────────────────
const VS_QUAD = `
attribute vec2 aPos; attribute vec2 aUv; attribute vec4 aCol;
varying vec2 vUv; varying vec4 vCol;
void main(){ vUv=aUv; vCol=aCol; gl_Position=vec4(aPos,0.,1.); }`;
const FS_TEX = `
precision mediump float; varying vec2 vUv; varying vec4 vCol;
uniform sampler2D uTex;
void main(){ gl_FragColor = texture2D(uTex, vUv) * vCol; }`;
const FS_FIELD = `
precision mediump float; varying vec2 vUv; varying vec4 vCol;
uniform float uTime; uniform float uSeed;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
float noise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x), mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x), f.y); }
void main(){
  vec2 c = vUv - .5; float d = length(c) * 2.;
  float n = noise(vUv*7. + uSeed) * .55 + noise(vUv*16. - uTime*.7 + uSeed) * .45;
  float edge = smoothstep(1., .25, d + (n - .5) * .55);
  float core = smoothstep(.75, .0, d);
  vec4 col = vCol;
  col.a *= edge * .5 + core * .35;
  gl_FragColor = col;
}`;
const VS_PT = `
attribute vec2 aPos; attribute vec3 aCol; attribute vec2 aSL; // size, life01
varying vec3 vCol; varying float vLife;
uniform vec2 uScale;
void main(){ vCol=aCol; vLife=aSL.y;
  gl_Position = vec4(aPos * uScale, 0., 1.);
  gl_PointSize = aSL.x * (0.5 + aSL.y * 0.7); }`;
const FS_PT = `
precision mediump float; varying vec3 vCol; varying float vLife;
void main(){
  float d = length(gl_PointCoord - .5) * 2.;
  float a = smoothstep(1., .15, d) * vLife * .9;
  gl_FragColor = vec4(vCol, a); }`;
const VS_FULL = `
attribute vec2 aPos; varying vec2 vUv;
void main(){ vUv = aPos * .5 + .5; gl_Position = vec4(aPos, 0., 1.); }`;
const FS_BRIGHT = `
precision mediump float; varying vec2 vUv; uniform sampler2D uTex;
void main(){ vec4 c = texture2D(uTex, vUv);
  float l = dot(c.rgb, vec3(.299,.587,.114));
  gl_FragColor = vec4(c.rgb * smoothstep(.62, 1., l), 1.); }`;
const FS_BLUR = `
precision mediump float; varying vec2 vUv; uniform sampler2D uTex;
uniform vec2 uDir;
void main(){ vec4 s = texture2D(uTex, vUv) * .227;
  s += texture2D(uTex, vUv + uDir * 1.38) * .316; s += texture2D(uTex, vUv - uDir * 1.38) * .316;
  s += texture2D(uTex, vUv + uDir * 3.23) * .070; s += texture2D(uTex, vUv - uDir * 3.23) * .070;
  gl_FragColor = s; }`;
const FS_POST = `
precision mediump float; varying vec2 vUv;
uniform sampler2D uTex; uniform sampler2D uBloom;
uniform float uTime; uniform float uBloomK; uniform vec2 uPx;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
float lum(vec3 c){ return dot(c, vec3(.299,.587,.114)); }
void main(){
  vec3 c = texture2D(uTex, vUv).rgb;
  // 墨の陰影: 輝度のエッジを墨で締め、暗部を少し沈める。
  float l0 = lum(c);
  float lx = lum(texture2D(uTex, vUv + vec2(uPx.x, 0.)).rgb);
  float ly = lum(texture2D(uTex, vUv + vec2(0., uPx.y)).rgb);
  float edge = clamp(abs(l0 - lx) + abs(l0 - ly), 0., 1.);
  c *= 1. - edge * .28;
  c = mix(c, c * c * 1.12, .18);
  // 発光 (ブルーム)。reduceFlash では強さを落とす。
  c += texture2D(uBloom, vUv).rgb * uBloomK;
  // 紙目: ごく薄い粒ノイズ。
  float g = hash(floor(vUv * vec2(1280., 800.)) + floor(uTime * 6.) * .37);
  c += (g - .5) * .028;
  // ビネット。
  float d = distance(vUv, vec2(.5, .46));
  c *= 1. - .20 * smoothstep(.52, 1.05, d);
  gl_FragColor = vec4(c, 1.);
}`;

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src); gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
  return sh;
}
function program(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  return p;
}
function texFrom(gl, canvas) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  return t;
}
function makeFbo(gl, w, h) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { fbo, tex, w, h };
}

class GlScene {
  constructor(canvas, spr) {
    const gl = canvas.getContext('webgl', { alpha: false, antialias: false });
    if (!gl) throw new Error('WebGL unavailable');
    this.gl = gl;
    canvas.width = W; canvas.height = H;
    this.pTex = program(gl, VS_QUAD, FS_TEX);
    this.pField = program(gl, VS_QUAD, FS_FIELD);
    this.pPt = program(gl, VS_PT, FS_PT);
    this.pBright = program(gl, VS_FULL, FS_BRIGHT);
    this.pBlur = program(gl, VS_FULL, FS_BLUR);
    this.pPost = program(gl, VS_FULL, FS_POST);
    this.tGround = texFrom(gl, spr.ground);
    gl.bindTexture(gl.TEXTURE_2D, this.tGround);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    this.tEnemies = spr.enemies.map((c) => texFrom(gl, c));
    this.tPlayer = texFrom(gl, spr.player);
    this.tGlow = texFrom(gl, spr.glow);
    this.tShadow = texFrom(gl, spr.shadow);
    this.tDecals = [texFrom(gl, spr.decalInk), texFrom(gl, spr.decalScorch)];
    this.tWhite = texFrom(gl, (() => { const c = mkCanvas(4, 4); const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 4, 4); return c; })());
    this.scene = makeFbo(gl, W, H);
    this.bloomA = makeFbo(gl, W >> 2, H >> 2);
    this.bloomB = makeFbo(gl, W >> 2, H >> 2);
    this.quadBuf = gl.createBuffer();
    this.ptBuf = gl.createBuffer();
    this.fullBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.fullBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    this.verts = new Float32Array(48 * 512);
  }

  // 画面座標 (CSS px, 左上原点) → クリップ座標のクワッド列を作る。
  pushQuad(arr, n, x, y, w, h, u0, v0, u1, v1, r, g, b, a) {
    const x0 = (x / W) * 2 - 1, x1 = ((x + w) / W) * 2 - 1;
    const y0 = 1 - (y / H) * 2, y1 = 1 - ((y + h) / H) * 2;
    const q = [x0, y0, u0, v1, r, g, b, a, x1, y0, u1, v1, r, g, b, a, x0, y1, u0, v0, r, g, b, a,
               x1, y0, u1, v1, r, g, b, a, x1, y1, u1, v0, r, g, b, a, x0, y1, u0, v0, r, g, b, a];
    arr.set(q, n * 48);
    return n + 1;
  }

  drawBatch(tex, count, prog, extra) {
    const gl = this.gl;
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.verts.subarray(0, count * 48), gl.DYNAMIC_DRAW);
    const aPos = gl.getAttribLocation(prog, 'aPos');
    const aUv = gl.getAttribLocation(prog, 'aUv');
    const aCol = gl.getAttribLocation(prog, 'aCol');
    gl.enableVertexAttribArray(aPos); gl.enableVertexAttribArray(aUv); gl.enableVertexAttribArray(aCol);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 32, 0);
    gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 32, 8);
    gl.vertexAttribPointer(aCol, 4, gl.FLOAT, false, 32, 16);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(gl.getUniformLocation(prog, 'uTex'), 0);
    if (extra) extra(gl, prog);
    gl.drawArrays(gl.TRIANGLES, 0, count * 6);
  }

  render(s, camX, camY) {
    const gl = this.gl;
    const V = this.verts;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.scene.fbo);
    gl.viewport(0, 0, W, H);
    gl.clearColor(0.87, 0.90, 0.79, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    // 地面 (タイル繰り返し + カメラオフセット)。
    {
      const repX = W / 512, repY = H / 512;
      const ou = (camX % 512) / 512, ov = (camY % 512) / 512;
      let n = 0;
      n = this.pushQuad(V, n, 0, 0, W, H, ou, ov + repY, ou + repX, ov, 1, 1, 1, 1);
      this.drawBatch(this.tGround, n, this.pTex);
    }
    const SX = (wx) => wx - camX, SY = (wy) => wy - camY;
    // デカール (種類ごとにバッチ)。
    for (const kind of [0, 1]) {
      let n = 0;
      for (const d of s.decals) {
        if (d.kind !== kind) continue;
        n = this.pushQuad(V, n, SX(d.x - d.r), SY(d.y - d.r * 0.7), d.r * 2, d.r * 1.4, 0, 0, 1, 1, 1, 1, 1, 0.92);
      }
      if (n) this.drawBatch(this.tDecals[kind], n, this.pTex);
    }
    // 属性の場 (シェーダで輪郭を崩す)。
    {
      let n = 0;
      n = this.pushQuad(V, n, SX(s.fireField.x - s.fireField.r), SY(s.fireField.y - s.fireField.r), s.fireField.r * 2, s.fireField.r * 2, 0, 0, 1, 1, 0.95, 0.42, 0.10, 0.85);
      this.drawBatch(this.tWhite, n, this.pField, (g2, p) => {
        g2.uniform1f(g2.getUniformLocation(p, 'uTime'), s.t);
        g2.uniform1f(g2.getUniformLocation(p, 'uSeed'), 3.1);
      });
      let m = 0;
      m = this.pushQuad(V, m, SX(s.steamField.x - s.steamField.r), SY(s.steamField.y - s.steamField.r), s.steamField.r * 2, s.steamField.r * 2, 0, 0, 1, 1, 0.75, 0.85, 0.9, 0.7);
      this.drawBatch(this.tWhite, m, this.pField, (g2, p) => {
        g2.uniform1f(g2.getUniformLocation(p, 'uTime'), s.t * 0.7);
        g2.uniform1f(g2.getUniformLocation(p, 'uSeed'), 9.4);
      });
    }
    // 影 → 敵 → 自機。
    {
      let n = 0;
      for (const e of s.enemies) n = this.pushQuad(V, n, SX(e.x - e.r * 1.15), SY(e.y + e.r * 0.55), e.r * 2.3, e.r * 0.9, 0, 0, 1, 1, 1, 1, 1, 0.8);
      n = this.pushQuad(V, n, SX(s.player.x - 26), SY(s.player.y + 14), 52, 20, 0, 0, 1, 1, 1, 1, 1, 0.8);
      this.drawBatch(this.tShadow, n, this.pTex);
    }
    for (let k = 0; k < 6; k++) {
      let n = 0;
      for (const e of s.enemies) {
        if (e.spr !== k) continue;
        const sz = e.r * 2 * (160 / 104); // スプライト内の玉の直径 104/160
        n = this.pushQuad(V, n, SX(e.x - sz / 2), SY(e.y - sz / 2 / (e.sq || 1)), sz, sz / (e.sq || 1), 0, 0, 1, 1, 1, 1, 1, 1);
      }
      if (n) this.drawBatch(this.tEnemies[k], n, this.pTex);
    }
    {
      let n = 0;
      const sz = 46 * 2 * (160 / 92);
      n = this.pushQuad(V, n, SX(s.player.x - sz / 2), SY(s.player.y - sz / 2), sz, sz, 0, 0, 1, 1, 1, 1, 1, 1);
      this.drawBatch(this.tPlayer, n, this.pTex);
    }
    // 三日月斬撃 (頂点カラーの扇形)。
    if (s.slashT >= 0) {
      const gl2 = gl;
      const cx = SX(s.player.x + 66), cy = SY(s.player.y - 6);
      const R = 92, sweep = (s.slashT / 0.3) * 2.4 - 0.6;
      const pos = [];
      const SEG = 14;
      for (let i = 0; i < SEG; i++) {
        const a0 = sweep + (i / SEG) * 1.5, a1 = sweep + ((i + 1) / SEG) * 1.5;
        const fade = 1 - i / SEG;
        const c = [0.85, 0.92, 1.0, 0.55 * fade * (1 - s.slashT / 0.3)];
        const pt = (a, rr) => [((cx + Math.cos(a) * rr) / W) * 2 - 1, 1 - ((cy + Math.sin(a) * rr) / H) * 2, 0, 0, ...c];
        pos.push(...pt(a0, R * 0.45), ...pt(a0, R), ...pt(a1, R * 0.45), ...pt(a1, R * 0.45), ...pt(a0, R), ...pt(a1, R));
      }
      gl2.useProgram(this.pTex);
      gl2.bindBuffer(gl2.ARRAY_BUFFER, this.quadBuf);
      gl2.bufferData(gl2.ARRAY_BUFFER, new Float32Array(pos), gl2.DYNAMIC_DRAW);
      const aPos = gl2.getAttribLocation(this.pTex, 'aPos');
      const aUv = gl2.getAttribLocation(this.pTex, 'aUv');
      const aCol = gl2.getAttribLocation(this.pTex, 'aCol');
      gl2.enableVertexAttribArray(aPos); gl2.enableVertexAttribArray(aUv); gl2.enableVertexAttribArray(aCol);
      gl2.vertexAttribPointer(aPos, 2, gl2.FLOAT, false, 32, 0);
      gl2.vertexAttribPointer(aUv, 2, gl2.FLOAT, false, 32, 8);
      gl2.vertexAttribPointer(aCol, 4, gl2.FLOAT, false, 32, 16);
      gl2.bindTexture(gl2.TEXTURE_2D, this.tWhite);
      gl2.drawArrays(gl2.TRIANGLES, 0, SEG * 6);
    }
    // 粒子 (加算ポイント)。
    {
      const n = s.particles.length;
      const arr = new Float32Array(n * 7);
      s.particles.forEach((p, i) => {
        arr.set([p.x - camX, p.y - camY, p.col[0], p.col[1], p.col[2], p.size, Math.max(0, p.life / p.max)], i * 7);
      });
      gl.useProgram(this.pPt);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.ptBuf);
      gl.bufferData(gl.ARRAY_BUFFER, arr, gl.DYNAMIC_DRAW);
      const aPos = gl.getAttribLocation(this.pPt, 'aPos');
      const aCol = gl.getAttribLocation(this.pPt, 'aCol');
      const aSL = gl.getAttribLocation(this.pPt, 'aSL');
      gl.enableVertexAttribArray(aPos); gl.enableVertexAttribArray(aCol); gl.enableVertexAttribArray(aSL);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 28, 0);
      gl.vertexAttribPointer(aCol, 3, gl.FLOAT, false, 28, 8);
      gl.vertexAttribPointer(aSL, 2, gl.FLOAT, false, 28, 20);
      gl.uniform2f(gl.getUniformLocation(this.pPt, 'uScale'), 2 / W, -2 / H);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      gl.drawArrays(gl.POINTS, 0, n);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    }
    // 動的な光 (加算、揺らめきは頂点カラー側で近似)。
    {
      let n = 0;
      const flick = 0.85 + 0.15 * Math.sin(s.t * 11);
      n = this.pushQuad(V, n, SX(s.fireField.x - 170), SY(s.fireField.y - 170), 340, 340, 0, 0, 1, 1, 1.0, 0.5, 0.16, 0.30 * flick);
      const be = s.enemies.find((e) => e.burn);
      if (be) n = this.pushQuad(V, n, SX(be.x - be.r * 2.3), SY(be.y - be.r * 2.3), be.r * 4.6, be.r * 4.6, 0, 0, 1, 1, 1.0, 0.46, 0.16, 0.22 * flick);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      this.drawBatch(this.tGlow, n, this.pTex);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    }

    // ── ポスト: ブルーム → 合成 ──
    const full = (prog, tex, target, tw, th, extra) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target);
      gl.viewport(0, 0, tw, th);
      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.fullBuf);
      const aPos = gl.getAttribLocation(prog, 'aPos');
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 8, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(gl.getUniformLocation(prog, 'uTex'), 0);
      if (extra) extra(gl, prog);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    gl.disable(gl.BLEND);
    full(this.pBright, this.scene.tex, this.bloomA.fbo, W >> 2, H >> 2);
    full(this.pBlur, this.bloomA.tex, this.bloomB.fbo, W >> 2, H >> 2, (g2, p) => g2.uniform2f(g2.getUniformLocation(p, 'uDir'), 1 / (W >> 2), 0));
    full(this.pBlur, this.bloomB.tex, this.bloomA.fbo, W >> 2, H >> 2, (g2, p) => g2.uniform2f(g2.getUniformLocation(p, 'uDir'), 0, 1 / (H >> 2)));
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.useProgram(this.pPost);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.fullBuf);
    const aPos = gl.getAttribLocation(this.pPost, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 8, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.scene.tex);
    gl.uniform1i(gl.getUniformLocation(this.pPost, 'uTex'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.bloomA.tex);
    gl.uniform1i(gl.getUniformLocation(this.pPost, 'uBloom'), 1);
    gl.uniform1f(gl.getUniformLocation(this.pPost, 'uTime'), s.t);
    gl.uniform1f(gl.getUniformLocation(this.pPost, 'uBloomK'), REDUCE_FLASH ? 0.10 : 0.30);
    gl.uniform2f(gl.getUniformLocation(this.pPost, 'uPx'), 1 / W, 1 / H);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.activeTexture(gl.TEXTURE0);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Canvas 2D 描画 (比較用: 現行方式の近似)
// ─────────────────────────────────────────────────────────────────────────────
function render2d(ctx, spr, s, camX, camY) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#dfe7cb';
  ctx.fillRect(0, 0, W, H);
  ctx.save();
  ctx.translate(-camX, -camY);
  const pat = ctx.createPattern(spr.ground, 'repeat');
  ctx.fillStyle = pat;
  ctx.fillRect(camX, camY, W, H);
  for (const d of s.decals) ctx.drawImage(d.kind ? spr.decalScorch : spr.decalInk, d.x - d.r, d.y - d.r * 0.7, d.r * 2, d.r * 1.4);
  // 場 (グラデーション円)。
  for (const [f, col] of [[s.fireField, '232,110,40'], [s.steamField, '190,210,220']]) {
    const rg = ctx.createRadialGradient(f.x, f.y, 4, f.x, f.y, f.r);
    rg.addColorStop(0, `rgba(${col},0.5)`); rg.addColorStop(1, `rgba(${col},0)`);
    ctx.fillStyle = rg;
    ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, 7); ctx.fill();
  }
  for (const e of s.enemies) ctx.drawImage(spr.shadow, e.x - e.r * 1.15, e.y + e.r * 0.55, e.r * 2.3, e.r * 0.9);
  ctx.drawImage(spr.shadow, s.player.x - 26, s.player.y + 14, 52, 20);
  for (const e of s.enemies) {
    const sz = e.r * 2 * (160 / 104);
    ctx.drawImage(spr.enemies[e.spr], e.x - sz / 2, e.y - sz / 2, sz, sz);
  }
  {
    const sz = 46 * 2 * (160 / 92);
    ctx.drawImage(spr.player, s.player.x - sz / 2, s.player.y - sz / 2, sz, sz);
  }
  if (s.slashT >= 0) {
    ctx.save();
    ctx.strokeStyle = `rgba(210,230,255,${0.7 * (1 - s.slashT / 0.3)})`;
    ctx.lineWidth = 16; ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(s.player.x + 66, s.player.y - 6, 70, (s.slashT / 0.3) * 2.4 - 0.6, (s.slashT / 0.3) * 2.4 + 0.9);
    ctx.stroke();
    ctx.restore();
  }
  // 光 (加算スプライト)。
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const flick = 0.85 + 0.15 * Math.sin(s.t * 11);
  ctx.globalAlpha = 0.30 * flick;
  ctx.drawImage(spr.glow, s.fireField.x - 170, s.fireField.y - 170, 340, 340);
  ctx.restore();
  // 粒子。
  for (const p of s.particles) {
    const a = Math.max(0, p.life / p.max) * 0.9;
    ctx.fillStyle = `rgba(${Math.round(p.col[0] * 255)},${Math.round(p.col[1] * 255)},${Math.round(p.col[2] * 255)},${a})`;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.size * 0.6, 0, 7); ctx.fill();
  }
  ctx.restore();
  // ビネット (現行にもある)。
  const vg = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.36, W / 2, H / 2, Math.hypot(W, H) / 2);
  vg.addColorStop(0, 'rgba(24,18,10,0)'); vg.addColorStop(0.78, 'rgba(24,18,10,0.05)'); vg.addColorStop(1, 'rgba(24,18,10,0.26)');
  ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H);
}

// ─────────────────────────────────────────────────────────────────────────────
// メインループ + FPS 計測
// ─────────────────────────────────────────────────────────────────────────────
function main() {
  const spr = bakeSprites();
  const scene = makeScene();
  const glCanvas = document.getElementById('gl');
  const c2d = document.getElementById('c2d');
  let glScene = null;
  let ctx2d = null;
  if (MODE === 'gl') {
    glScene = new GlScene(glCanvas, spr);
  } else {
    glCanvas.style.display = 'none';
    c2d.style.display = 'block';
    c2d.width = W; c2d.height = H;
    ctx2d = c2d.getContext('2d');
  }
  window.__protoReady = true;
  window.__scene = scene;
  let last = performance.now();
  let frames = 0, measureStart = null, accMs = 0;
  const t0 = performance.now();
  function frame(now) {
    const dtms = now - last; last = now;
    const dt = Math.max(0, Math.min(0.05, dtms / 1000));
    stepScene(scene, dt);
    const camX = Math.max(0, Math.min(ARENA.w - W, scene.player.x - W / 2 + Math.cos(scene.t * 0.3) * 60));
    const camY = Math.max(0, Math.min(ARENA.h - H, scene.player.y - H / 2));
    const drawStart = performance.now();
    if (glScene) glScene.render(scene, camX, camY);
    else render2d(ctx2d, spr, scene, camX, camY);
    accMs += performance.now() - drawStart;
    const elapsed = (now - t0) / 1000;
    if (elapsed >= 3 && measureStart === null) { measureStart = elapsed; frames = 0; accMs = 0; }
    if (measureStart !== null) frames++;
    if (elapsed >= 13 && !window.__protoResult) {
      const span = elapsed - measureStart;
      window.__protoResult = {
        mode: MODE, reduceFlash: REDUCE_FLASH,
        fps: +(frames / span).toFixed(1), frames,
        avgDrawMs: +(accMs / Math.max(1, frames)).toFixed(2),
      };
      hud.textContent = `${MODE.toUpperCase()}  fps=${window.__protoResult.fps}  draw=${window.__protoResult.avgDrawMs}ms  rf=${REDUCE_FLASH ? 1 : 0}`;
    } else if (!window.__protoResult) {
      hud.textContent = `${MODE.toUpperCase()}  measuring… ${elapsed.toFixed(1)}s`;
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

try {
  main();
} catch (err) {
  window.__protoError = String(err && err.stack || err);
  hud.textContent = 'ERROR: ' + window.__protoError;
}
