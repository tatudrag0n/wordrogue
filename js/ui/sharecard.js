// ============================================================================
// ワードローグ — 結果シェアカード
//
// クリア / ゲームオーバー時に、作った文 (武器の文面) と実績を
// 1 枚の画像 (1200x630 PNG) にして自慢できるようにする。
// データ組み立て (buildShareCardData) は DOM を使わない純関数で、
// 描画 (drawShareCard) だけが Canvas を使う。
// ============================================================================

import { fmtNum } from '../core/util.js';
import { dailyLabel } from '../core/daily.js?v=3.17';

export const CARD_W = 1200;
export const CARD_H = 630;
export const GAME_URL = 'https://wordrogue.mct-official.com/';

/** カードに載せる文の最大数。 */
export const CARD_MAX_SENTENCES = 3;

/**
 * 結果からシェアカードの表示データを組み立てる。
 * @param {object} o
 * @param {boolean} o.cleared
 * @param {number}  o.stageId
 * @param {string}  o.stageName
 * @param {string[]} o.sentences  武器の文面 (主力順)。空なら見出しだけになる。
 * @param {number}  o.score
 * @param {number}  o.kills
 * @param {number}  o.dmg
 * @param {number}  o.level
 * @param {number}  o.timeSec
 * @param {string|null} [o.daily] デイリーの日付 'YYYY-MM-DD'。通常ランは null。
 */
export function buildShareCardData(o) {
  const sentences = (o.sentences || [])
    .map((s) => String(s || '').trim())
    .filter(Boolean)
    .slice(0, CARD_MAX_SENTENCES);
  const daily = o.daily || null;
  const time = Math.max(0, Math.floor(o.timeSec || 0)); // HUD・結果画面と同じ切り捨て
  return {
    cleared: !!o.cleared,
    headline: o.cleared ? 'ステージクリア！' : '力尽きた…',
    stageLine: `第 ${o.stageId} 戦・${o.stageName}`,
    sentences,
    daily,
    dailyText: daily ? dailyLabel(daily) : '',
    stats: [
      ['スコア', fmtNum(o.score || 0)],
      ['討伐', fmtNum(o.kills || 0)],
      ['与ダメージ', fmtNum(o.dmg || 0)],
      ['レベル', `Lv ${o.level || 1}`],
      ['タイム', `${Math.floor(time / 60)}:${String(time % 60).padStart(2, '0')}`],
    ],
    title: 'ワードローグ',
    tagline: '言葉を組んで、武器にする。',
    url: GAME_URL,
    hashtag: '#Wordrogue',
    fileName: daily
      ? `wordrogue-daily-${daily}.png`
      : `wordrogue-stage${o.stageId}.png`,
  };
}

/** X 共有用の文面。画像と一緒に投稿してもらう前提の短い文章。 */
export function buildShareText(d) {
  const lines = [
    `ワードローグ ${d.stageLine} ${d.cleared ? 'クリア！' : '挑戦'}`,
  ];
  if (d.dailyText) lines.push(d.dailyText);
  if (d.sentences.length) lines.push(`作った文「${d.sentences[0]}」`);
  lines.push(d.stats.map(([k, v]) => `${k} ${v}`).join(' / '));
  lines.push(d.hashtag, d.url);
  return lines.join('\n');
}

// ─────────────────────────────────────────────────────────────────────────────
// 描画 (ブラウザ専用)
// ─────────────────────────────────────────────────────────────────────────────

const FONT = '"Hiragino Kaku Gothic ProN", "Noto Sans JP", "Yu Gothic", Meiryo, sans-serif';

/** ctx のフォントを指定 px で組み立てる。 */
function font(px, weight = 700) {
  return `${weight} ${px}px ${FONT}`;
}

/** テキストが maxWidth に収まるまでフォントを縮める。下限で切れたら省略記号。 */
function fitText(ctx, text, maxWidth, px, weight = 700, minPx = 28) {
  let size = px;
  ctx.font = font(size, weight);
  while (size > minPx && ctx.measureText(text).width > maxWidth) {
    size -= 2;
    ctx.font = font(size, weight);
  }
  if (ctx.measureText(text).width > maxWidth) {
    let t = text;
    while (t.length && ctx.measureText(t + '…').width > maxWidth) t = t.slice(0, -1);
    return { text: t + '…', size };
  }
  return { text, size };
}

/** 角丸矩形のパス。 */
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * カードを canvas に描く。canvas は 1200x630 にリサイズされる。
 * @param {HTMLCanvasElement} canvas
 * @param {ReturnType<typeof buildShareCardData>} d
 */
export function drawShareCard(canvas, d) {
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  const ctx = canvas.getContext('2d');

  // 地: 白 + 二重の罫 (墨ポスター: 白地・墨・朱・直角)。
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  ctx.strokeStyle = '#1b2333';
  ctx.lineWidth = 6;
  ctx.strokeRect(18, 18, CARD_W - 36, CARD_H - 36);
  ctx.strokeStyle = '#b9c0cc';
  ctx.lineWidth = 2;
  ctx.strokeRect(34, 34, CARD_W - 68, CARD_H - 68);

  const ink = '#1b2333';
  const dim = '#5a6577';
  const accent = d.cleared ? '#e0482d' : ink;

  // 左上: タイトル / 右上: デイリー or 結果バッジ。
  ctx.fillStyle = ink;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.font = font(54, 900);
  ctx.fillText(d.title, 64, 108);
  ctx.font = font(26, 500);
  ctx.fillStyle = dim;
  ctx.fillText(d.tagline, 66, 148);

  const badge = d.dailyText || (d.cleared ? 'CLEAR' : 'RESULT');
  ctx.font = font(30, 800);
  const bw = ctx.measureText(badge).width + 44;
  roundRect(ctx, CARD_W - 64 - bw, 62, bw, 56, 0);
  ctx.fillStyle = d.dailyText ? '#c08a10' : accent;
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.fillText(badge, CARD_W - 64 - bw / 2, 100);
  ctx.textAlign = 'left';

  // 見出し。
  ctx.fillStyle = accent;
  const head = fitText(ctx, `${d.headline} ${d.stageLine}`, CARD_W - 128, 64, 900, 40);
  ctx.font = font(head.size, 900);
  ctx.fillText(head.text, 64, 226);

  // 文面チップ (墨の帯に白文字)。帯の置き場は見出しの下から統計の罫までで固定し、
  // 本数が多いときは帯と文字を縮める。統計行にかぶらせない。
  const chipsTop = 250;
  const chipsBottom = 440;
  if (d.sentences.length) {
    const n = d.sentences.length;
    const gap = 12;
    // 帯は置き場いっぱいに広げる。1本でも下に大きな空白を残さない。
    const chipH = Math.floor((chipsBottom - chipsTop - gap * (n - 1)) / n);
    const basePx = Math.min(84, chipH - 28);
    let y = chipsTop;
    for (const s of d.sentences) {
      const fit = fitText(ctx, s, CARD_W - 128 - 48, basePx, 800, 28);
      ctx.font = font(fit.size, 800);
      const w = Math.min(CARD_W - 128, ctx.measureText(fit.text).width + 48);
      roundRect(ctx, 64, y, w, chipH, 0);
      ctx.fillStyle = ink;
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'middle';
      ctx.fillText(fit.text, 88, y + chipH / 2 + 2);
      ctx.textBaseline = 'alphabetic';
      y += chipH + gap;
    }
  } else {
    ctx.font = font(34, 700);
    ctx.fillStyle = dim;
    ctx.fillText('文はまだ無い', 64, chipsTop + 48);
  }

  // 実績の行。5 列の等幅グリッドで、値が長いときは列の中で縮める。
  const dividerY = 456;
  ctx.strokeStyle = '#b9c0cc';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(64, dividerY);
  ctx.lineTo(CARD_W - 64, dividerY);
  ctx.stroke();
  const colW = (CARD_W - 128) / d.stats.length;
  d.stats.forEach(([k, v], i) => {
    const x = 64 + i * colW;
    ctx.font = font(24, 500);
    ctx.fillStyle = dim;
    ctx.fillText(k, x, dividerY + 36);
    const fit = fitText(ctx, v, colW - 16, 40, 800, 26);
    ctx.font = font(fit.size, 800);
    ctx.fillStyle = ink;
    ctx.fillText(fit.text, x, dividerY + 82);
  });

  // 右下: URL。統計と別行にして、右端の余白の内側に収める。
  ctx.font = font(24, 700);
  ctx.fillStyle = '#e0482d';
  ctx.textAlign = 'right';
  ctx.fillText(d.url.replace('https://', ''), CARD_W - 64, CARD_H - 58);
  ctx.textAlign = 'left';

  return canvas;
}
