// ============================================================================
// ワードローグ — デイリーチャレンジ (今日の挑戦)
//
// 日付 (JST) から決まる固定シードで、その日は全員が同じステージ・
// 同じ単語出現になるモード。通常モードの乱数には一切触らない。
// このファイルは DOM を使わない (テストから直接読める)。
// ============================================================================

import { makeRng } from './util.js';

/** JST は UTC+9 (夏時間なし)。 */
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/**
 * 時刻を JST の日付文字列 'YYYY-MM-DD' にする。
 * 実行環境のタイムゾーンに依存しないよう、UTC 換算で求める。
 * @param {Date|number} [when] 省略時は現在時刻。
 */
export function jstDateString(when = new Date()) {
  const t = when instanceof Date ? when.getTime() : Number(when);
  const d = new Date(t + JST_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 今日 (JST) の日付文字列。 */
export function todayJST() {
  return jstDateString(new Date());
}

/**
 * 日付文字列から 32bit シードを作る (FNV-1a)。
 * 同じ日付なら必ず同じ値、違う日付なら (実用上) 違う値になる。
 */
export function dailySeed(dateStr) {
  const s = `wordrogue-daily:${dateStr}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * その日のデイリーのステージ番号 (1..stageCount)。
 * シードそのものとは別の系列から引く (乱数の頭の偏りを避ける)。
 */
export function dailyStageId(dateStr, stageCount) {
  const n = Math.max(1, Math.floor(stageCount) || 1);
  const r = makeRng(dailySeed(dateStr) ^ 0x5bd1e995);
  return 1 + Math.floor(r() * n);
}

/** デイリー用のシード付き乱数を作る。Run の rng にそのまま渡せる。 */
export function dailyRng(dateStr) {
  return makeRng(dailySeed(dateStr));
}

/** 表示用のラベル。例: 'デイリー 2026-12-02' */
export function dailyLabel(dateStr) {
  return `デイリー ${dateStr}`;
}
