// ============================================================================
// ワードローグ — WebGL プレゼンター (Ver.1.81)
//
// ゲーム画面の「提示」を素の WebGL (外部ライブラリなし) で行う。
// 役割分担:
//   ・シーンの rasterize は従来の Canvas 2D レンダラーが土台の #game に
//     描く (マテリアル生成・墨の描画など 1.78〜1.80 の資産をそのまま使う)。
//     土台は常に生きているので、GL が落ちてもオーバーレイを消すだけで
//     そのまま 2D 提示に戻れる。
//   ・このプレゼンターが毎フレームそれを受け取り、シェーダで仕上げる:
//       - 属性の光を加算レイヤーとして重ねる (揺らめき付き)
//       - 弱いブルーム (閾値つきブラー。reduceFlash では強さを抑える)
//       - 墨の陰影 (輝度エッジを墨で締め、暗部を少し沈める)
//       - 紙目 (薄い粒ノイズ)
//   ・WebGL が使えない環境では生成自体が失敗し、呼び出し側が従来の
//     Canvas 2D 提示に自動で落ちる。コンテキストロスト時も同様。
//
// シェーダと座標系はフェーズ1プロトタイプ (proto/webgl.js) で検証した
// 方式をそのまま使う (Canvas テクスチャは FLIP_Y で上げ、FBO 経由の
// ポストで正立させる)。
// ============================================================================

import { postProfileFor } from '../core/rendermode.js?v=1.83';

export const GL_SHADERS = {
  quadVs: `
attribute vec2 aPos; attribute vec2 aUv; attribute vec4 aCol;
varying vec2 vUv; varying vec4 vCol;
void main(){ vUv=aUv; vCol=aCol; gl_Position=vec4(aPos,0.,1.); }`,
  texFs: `
precision mediump float; varying vec2 vUv; varying vec4 vCol;
uniform sampler2D uTex;
void main(){ gl_FragColor = texture2D(uTex, vUv) * vCol; }`,
  fullVs: `
attribute vec2 aPos; varying vec2 vUv;
void main(){ vUv = aPos * .5 + .5; gl_Position = vec4(aPos, 0., 1.); }`,
  brightFs: `
precision mediump float; varying vec2 vUv; uniform sampler2D uTex;
void main(){ vec4 c = texture2D(uTex, vUv);
  float l = dot(c.rgb, vec3(.299,.587,.114));
  gl_FragColor = vec4(c.rgb * smoothstep(.62, 1., l), 1.); }`,
  blurFs: `
precision mediump float; varying vec2 vUv; uniform sampler2D uTex;
uniform vec2 uDir;
void main(){ vec4 s = texture2D(uTex, vUv) * .227;
  s += texture2D(uTex, vUv + uDir * 1.38) * .316; s += texture2D(uTex, vUv - uDir * 1.38) * .316;
  s += texture2D(uTex, vUv + uDir * 3.23) * .070; s += texture2D(uTex, vUv - uDir * 3.23) * .070;
  gl_FragColor = s; }`,
  postFs: `
precision mediump float; varying vec2 vUv;
uniform sampler2D uTex; uniform sampler2D uBloom;
uniform float uTime; uniform float uBloomK; uniform float uGrain; uniform float uInkEdge;
uniform vec2 uPx;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
float lum(vec3 c){ return dot(c, vec3(.299,.587,.114)); }
void main(){
  vec3 c = texture2D(uTex, vUv).rgb;
  // 墨の陰影: 輝度のエッジを墨で締め、暗部を少し沈める。
  float l0 = lum(c);
  float lx = lum(texture2D(uTex, vUv + vec2(uPx.x, 0.)).rgb);
  float ly = lum(texture2D(uTex, vUv + vec2(0., uPx.y)).rgb);
  float edge = clamp(abs(l0 - lx) + abs(l0 - ly), 0., 1.);
  c *= 1. - edge * .28 * uInkEdge;
  c = mix(c, c * c * 1.12, .18 * uInkEdge);
  // 発光 (ブルーム)。強さはプロファイル側で配慮連動済み。
  c += texture2D(uBloom, vUv).rgb * uBloomK;
  // 紙目: ごく薄い粒ノイズ。
  float g = hash(floor(vUv / uPx) + floor(uTime * 6.) * .37);
  c += (g - .5) * .028 * uGrain;
  gl_FragColor = vec4(c, 1.);
}`,
};

/** '#rrggbb' → [r,g,b] (0..1)。不正な値は白。 */
export function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return [1, 1, 1];
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error('shader: ' + gl.getShaderInfoLog(sh));
  }
  return sh;
}
function program(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('link: ' + gl.getProgramInfoLog(p));
  return p;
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

export class GLPresenter {
  /** @param {HTMLCanvasElement} canvas 表示先 (オーバーレイ #glview) */
  constructor(canvas) {
    this.cv = canvas;
    this.ok = false;
    this.onLost = null;
    let gl = null;
    try {
      gl = canvas.getContext('webgl', { alpha: false, antialias: false })
        || canvas.getContext('experimental-webgl', { alpha: false, antialias: false });
    } catch { gl = null; }
    if (!gl) return;
    this.gl = gl;
    try {
      this.pTex = program(gl, GL_SHADERS.quadVs, GL_SHADERS.texFs);
      this.pBright = program(gl, GL_SHADERS.fullVs, GL_SHADERS.brightFs);
      this.pBlur = program(gl, GL_SHADERS.fullVs, GL_SHADERS.blurFs);
      this.pPost = program(gl, GL_SHADERS.fullVs, GL_SHADERS.postFs);
    } catch { return; }
    // 光スプライト (放射グラデーションを 1 度だけ焼く)。
    try {
      const c = document.createElement('canvas');
      c.width = c.height = 128;
      const x = c.getContext('2d');
      const rg = x.createRadialGradient(64, 64, 1, 64, 64, 62);
      rg.addColorStop(0, 'rgba(255,253,247,0.9)');
      rg.addColorStop(0.35, 'rgba(255,255,255,0.55)');
      rg.addColorStop(1, 'rgba(255,255,255,0)');
      x.fillStyle = rg;
      x.fillRect(0, 0, 128, 128);
      this.tGlow = this._texFromCanvas(c);
    } catch { return; }
    this.tScene = gl.createTexture();
    this._sceneW = 0;
    this._sceneH = 0;
    this.sceneFbo = null;
    this.bloomA = null;
    this.bloomB = null;
    this.quadBuf = gl.createBuffer();
    this.fullBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.fullBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    this.verts = new Float32Array(48 * 300);
    canvas.addEventListener('webglcontextlost', (ev) => {
      ev.preventDefault();
      this.ok = false;
      if (typeof this.onLost === 'function') this.onLost();
    });
    this.ok = true;
  }

  _texFromCanvas(canvas) {
    const gl = this.gl;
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

  _ensureTargets(w, h) {
    const gl = this.gl;
    if (this.sceneFbo && this.sceneFbo.w === w && this.sceneFbo.h === h) return;
    this.sceneFbo = makeFbo(gl, w, h);
    this.bloomA = makeFbo(gl, Math.max(2, w >> 2), Math.max(2, h >> 2));
    this.bloomB = makeFbo(gl, Math.max(2, w >> 2), Math.max(2, h >> 2));
  }

  // 画面座標 (CSS px, 左上原点) → クリップ座標のクワッドを積む。
  _pushQuad(n, x, y, w, h, W, H, r, g, b, a) {
    const x0 = (x / W) * 2 - 1, x1 = ((x + w) / W) * 2 - 1;
    const y0 = 1 - (y / H) * 2, y1 = 1 - ((y + h) / H) * 2;
    this.verts.set([
      x0, y0, 0, 1, r, g, b, a, x1, y0, 1, 1, r, g, b, a, x0, y1, 0, 0, r, g, b, a,
      x1, y0, 1, 1, r, g, b, a, x1, y1, 1, 0, r, g, b, a, x0, y1, 0, 0, r, g, b, a,
    ], n * 48);
    return n + 1;
  }

  _drawQuads(tex, count) {
    const gl = this.gl;
    const prog = this.pTex;
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.verts.subarray(0, count * 48), gl.DYNAMIC_DRAW);
    const aPos = gl.getAttribLocation(prog, 'aPos');
    const aUv = gl.getAttribLocation(prog, 'aUv');
    const aCol = gl.getAttribLocation(prog, 'aCol');
    gl.enableVertexAttribArray(aPos);
    gl.enableVertexAttribArray(aUv);
    gl.enableVertexAttribArray(aCol);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 32, 0);
    gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 32, 8);
    gl.vertexAttribPointer(aCol, 4, gl.FLOAT, false, 32, 16);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(gl.getUniformLocation(prog, 'uTex'), 0);
    gl.drawArrays(gl.TRIANGLES, 0, count * 6);
  }

  _fullPass(prog, tex, target, tw, th, extra) {
    const gl = this.gl;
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
  }

  /**
   * 1 フレーム分を提示する。
   * @param {HTMLCanvasElement} src 2D レンダラーが描いた土台キャンバス
   * @param {object} opts { lights, camX, camY, cssW, cssH, time, quality, reduceFlash }
   * @returns {boolean} 提示できたら true (false なら呼び出し側が 2D に落とす)
   */
  present(src, opts) {
    if (!this.ok) return false;
    const gl = this.gl;
    const w = src.width, h = src.height;
    if (!(w > 0 && h > 0)) return false;
    try {
      if (this.cv.width !== w) this.cv.width = w;
      if (this.cv.height !== h) this.cv.height = h;
      this._ensureTargets(w, h);
      const profile = postProfileFor(opts.quality, opts.reduceFlash);

      // シーンのアップロード。
      gl.bindTexture(gl.TEXTURE_2D, this.tScene);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      if (this._sceneW !== w || this._sceneH !== h) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
        this._sceneW = w; this._sceneH = h;
      } else {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, src);
      }
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

      // FBO へ: シーン本体 + 属性の光 (加算)。
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFbo.fbo);
      gl.viewport(0, 0, w, h);
      gl.disable(gl.BLEND);
      let n = 0;
      n = this._pushQuad(n, 0, 0, opts.cssW, opts.cssH, opts.cssW, opts.cssH, 1, 1, 1, 1);
      this._drawQuads(this.tScene, n);
      if (profile.lights && opts.lights && opts.lights.length) {
        let m = 0;
        for (const L of opts.lights) {
          if (m >= 290) break;
          const [r, g, b] = hexToRgb(L.color);
          const z = opts.zoom || 1;
          const sx = (L.x - opts.camX) * z, sy = (L.y - opts.camY) * z;
          m = this._pushQuad(m, sx - L.r * z, sy - L.r * z, L.r * 2 * z, L.r * 2 * z, opts.cssW, opts.cssH, r, g, b, L.alpha);
        }
        if (m) {
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
          this._drawQuads(this.tGlow, m);
          gl.disable(gl.BLEND);
        }
      }

      // ブルーム (品質が許すときだけ)。
      if (profile.bloom) {
        const bw = this.bloomA.w, bh = this.bloomA.h;
        this._fullPass(this.pBright, this.sceneFbo.tex, this.bloomA.fbo, bw, bh);
        this._fullPass(this.pBlur, this.bloomA.tex, this.bloomB.fbo, bw, bh,
          (g2, p) => g2.uniform2f(g2.getUniformLocation(p, 'uDir'), 1 / bw, 0));
        this._fullPass(this.pBlur, this.bloomB.tex, this.bloomA.fbo, bw, bh,
          (g2, p) => g2.uniform2f(g2.getUniformLocation(p, 'uDir'), 0, 1 / bh));
      }

      // 合成 → 画面。
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, w, h);
      gl.useProgram(this.pPost);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.fullBuf);
      const aPos = gl.getAttribLocation(this.pPost, 'aPos');
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 8, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.sceneFbo.tex);
      gl.uniform1i(gl.getUniformLocation(this.pPost, 'uTex'), 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.bloomA.tex);
      gl.uniform1i(gl.getUniformLocation(this.pPost, 'uBloom'), 1);
      gl.uniform1f(gl.getUniformLocation(this.pPost, 'uTime'), opts.time || 0);
      gl.uniform1f(gl.getUniformLocation(this.pPost, 'uBloomK'), profile.bloom ? profile.bloomK : 0);
      gl.uniform1f(gl.getUniformLocation(this.pPost, 'uGrain'), profile.grain);
      gl.uniform1f(gl.getUniformLocation(this.pPost, 'uInkEdge'), profile.inkEdge);
      gl.uniform2f(gl.getUniformLocation(this.pPost, 'uPx'), 1 / w, 1 / h);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.activeTexture(gl.TEXTURE0);
      return true;
    } catch {
      this.ok = false;
      return false;
    }
  }

  dispose() {
    try {
      const ext = this.gl && this.gl.getExtension('WEBGL_lose_context');
      if (ext) ext.loseContext();
    } catch { /* noop */ }
    this.ok = false;
  }
}
