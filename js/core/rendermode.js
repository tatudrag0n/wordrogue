// ============================================================================
// ワードローグ — 描画方式の決定 (純粋関数群)
//
// Ver.1.81 でゲーム画面の提示を WebGL シェーダに移した。方式の選択と、
// 品質段階ごとにポストプロセスをどれだけ掛けるかは、状態を持たない
// 純粋関数で決める (単体テストで仕様を固定する)。
//
//   設定 renderMode: 'auto' (既定) | 'gl' | '2d'
//     auto … WebGL が使えれば GL、使えなければ従来の Canvas 2D。
//     gl   … WebGL を指定。ただし使えない環境では 2D に落ちる。
//     2d   … 従来の Canvas 2D 固定。
//
// ポストプロファイルは品質段階 (quality.js の 0..3) と光過敏配慮
// (reduceFlash) で決まる。段階が下がるほど、ブルーム → 紙目 → 光の
// 順に落とし、最軽量では「色調の整え」だけを残す。
// ============================================================================

import { clampQuality } from './quality.js?v=1.83';

export const RENDER_MODES = ['auto', 'gl', '2d'];

/** 設定値を正規化する。不正な値は 'auto'。 */
export function normalizeRenderMode(v) {
  return RENDER_MODES.includes(v) ? v : 'auto';
}

/**
 * 実際に使う方式を決める。
 * @param {string} setting normalizeRenderMode 済みの設定値
 * @param {boolean} glAvailable WebGL コンテキストが作れたか
 * @returns {'gl'|'2d'}
 */
export function decideRenderMode(setting, glAvailable) {
  if (setting === '2d') return '2d';
  return glAvailable ? 'gl' : '2d';
}

/**
 * ポストプロセスのプロファイル。
 * @param {number} level 品質段階 0 (最高) .. 3 (最軽量)
 * @param {boolean} reduceFlash 光過敏配慮 (既定 ON)
 * @returns {{bloom:boolean, bloomK:number, grain:number, inkEdge:number,
 *            lights:boolean}}
 *   bloomK … ブルームの強さ。reduceFlash では常に弱く抑える。
 *   grain  … 紙目の強さ (0 でなし)。
 *   inkEdge… 輝度エッジを墨で締める強さ。
 *   lights … 属性の光を GL 側で加算するかどうか。
 */
export function postProfileFor(level, reduceFlash) {
  const q = clampQuality(level);
  const flashCap = reduceFlash ? 0.4 : 1; // 配慮時はブルームを 4 割に抑える
  switch (q) {
    case 0: return { bloom: true, bloomK: 0.30 * flashCap, grain: 1, inkEdge: 1, lights: true };
    case 1: return { bloom: true, bloomK: 0.21 * flashCap, grain: 0.8, inkEdge: 0.8, lights: true };
    case 2: return { bloom: false, bloomK: 0, grain: 0.55, inkEdge: 0.6, lights: true };
    default: return { bloom: false, bloomK: 0, grain: 0, inkEdge: 0.35, lights: false };
  }
}
