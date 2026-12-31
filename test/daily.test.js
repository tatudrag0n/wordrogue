// デイリーチャレンジ (日付シード) と結果シェアカードのテスト。
//   node test/daily.test.js
//
// デイリー … JST の日付から決まる固定シードで、その日は全員が
//            同じステージ・同じ単語出現になること。
// カード   … buildShareCardData が文面と実績を正しく組み立てること。
//
// 乱数は最初に固定する。必ず先頭に置くこと。
import './seed.mjs';
import {
  jstDateString, todayJST, dailySeed, dailyStageId, dailyRng, dailyLabel,
} from '../js/core/daily.js';
import { makeRng } from '../js/core/util.js';
import { STAGES } from '../js/data/stages.js';
import { Run } from '../js/game/run.js';
import { Save } from '../js/core/save.js';
import {
  buildShareCardData, buildShareText, CARD_W, CARD_H, GAME_URL,
} from '../js/ui/sharecard.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL:', m); } };
const sec = (t) => console.log(`\n== ${t} ==`);

const audio = new Proxy({}, { get: () => () => {} });
function freshSave() {
  const s = new Save();
  s.d.unlockedWeapons = ['longsword', 'gun'];
  return s;
}

// ── JST 日付 ────────────────────────────────────────────────────────────────
sec('JST の日付変換');
{
  // UTC 2026-12-02 14:59:59 = JST 23:59:59 (同日)
  ok(jstDateString(Date.UTC(2026, 11, 2, 14, 59, 59)) === '2026-12-02',
    `JST 境界 (前) がずれた: ${jstDateString(Date.UTC(2026, 11, 2, 14, 59, 59))}`);
  // UTC 2026-12-02 15:00:00 = JST 2026-12-03 00:00:00 (翌日)
  ok(jstDateString(Date.UTC(2026, 11, 2, 15, 0, 0)) === '2026-12-03',
    `JST 境界 (後) がずれた: ${jstDateString(Date.UTC(2026, 11, 2, 15, 0, 0))}`);
  ok(jstDateString(new Date(Date.UTC(2026, 0, 1, 0, 0, 0))) === '2026-01-01',
    'Date オブジェクトでも変換できる');
  ok(/^\d{4}-\d{2}-\d{2}$/.test(todayJST()), `todayJST の形式が壊れている: ${todayJST()}`);
}

// ── シードの決定性 ──────────────────────────────────────────────────────────
sec('デイリーシードの決定性');
{
  ok(dailySeed('2026-12-02') === dailySeed('2026-12-02'), '同じ日付でシードが変わった');
  const dates = [];
  for (let d = 1; d <= 28; d++) dates.push(`2026-12-${String(d).padStart(2, '0')}`);
  const seeds = new Set(dates.map(dailySeed));
  ok(seeds.size === dates.length, `違う日付でシードが衝突した: ${seeds.size}/${dates.length}`);
  // 乱数列も同じになる (同じ単語出現の土台)。
  const a = dailyRng('2026-12-02');
  const b = dailyRng('2026-12-02');
  const seqA = Array.from({ length: 16 }, () => a());
  const seqB = Array.from({ length: 16 }, () => b());
  ok(seqA.every((v, i) => v === seqB[i]), '同じ日付で乱数列が変わった');
  const c = dailyRng('2026-12-03');
  const seqC = Array.from({ length: 16 }, () => c());
  ok(seqA.some((v, i) => v !== seqC[i]), '違う日付で乱数列が同じになった');
}

// ── ステージ決定 ────────────────────────────────────────────────────────────
sec('デイリーのステージ決定');
{
  const n = STAGES.length;
  ok(n >= 2, `ステージ数が想定外: ${n}`);
  for (let d = 1; d <= 28; d++) {
    const date = `2026-12-${String(d).padStart(2, '0')}`;
    const id = dailyStageId(date, n);
    ok(Number.isInteger(id) && id >= 1 && id <= n, `ステージ範囲外: ${date} -> ${id}`);
    ok(dailyStageId(date, n) === id, `同じ日付でステージが変わった: ${date}`);
  }
  const ids = new Set();
  for (let d = 1; d <= 28; d++) ids.add(dailyStageId(`2026-12-${String(d).padStart(2, '0')}`, n));
  ok(ids.size >= 5, `ステージが偏りすぎている: ${ids.size} 種類`);
  console.log(`  2026-12 のステージ分布: ${ids.size} 種類 / 全 ${n} ステージ`);
}

// ── Run レベル: 同じ日付 → 同じ単語出現 ────────────────────────────────────
sec('Run の単語出現が日付シードで再現する');
{
  const mk = (date) => new Run({
    stageId: dailyStageId(date, STAGES.length),
    save: freshSave(), audio, weaponIds: ['longsword'], lexiconSize: 12,
    rng: dailyRng(date), daily: date,
  });
  const choicesOf = (run, rounds) => {
    const out = [];
    for (let i = 0; i < rounds; i++) {
      run.pendingChoices = [];
      run.offerWordChoices();
      const c = run.pendingChoices[0];
      out.push(c ? c.words.map((w) => w.text).join('・') : '');
    }
    return out.join(' / ');
  };
  const a = mk('2026-12-02');
  const b = mk('2026-12-02');
  ok(a.daily === '2026-12-02' && b.daily === '2026-12-02', 'Run に日付が保持されていない');
  ok(a.stage.id === b.stage.id, '同じ日付でステージが違う');
  const ca = choicesOf(a, 6);
  const cb = choicesOf(b, 6);
  ok(ca.length > 0, '候補が生成されなかった');
  ok(ca === cb, `同じ日付で単語出現が変わった:\n    A ${ca}\n    B ${cb}`);
  const cc = choicesOf(mk('2026-12-03'), 6);
  ok(ca !== cc, '違う日付で単語出現が同じになった');
  console.log(`  2026-12-02 の候補列: ${ca}`);
  // 通常ラン (シードなし) は daily が null のまま。
  const normal = new Run({
    stageId: 1, save: freshSave(), audio, weaponIds: ['longsword'], lexiconSize: 12,
    rng: makeRng(42),
  });
  ok(normal.daily === null, '通常ランに日付が付いた');
}

// ── シェアカードのデータ組み立て ────────────────────────────────────────────
sec('シェアカードのデータ組み立て');
{
  const d = buildShareCardData({
    cleared: true, stageId: 3, stageName: '霧の回廊',
    sentences: ['聖なる炎の剣', '疾風の槍', '鉄壁の盾', '余分な四つ目'],
    score: 12345, kills: 234, dmg: 98765, level: 9, timeSec: 754,
    daily: '2026-12-02',
  });
  ok(d.cleared === true && d.headline.includes('クリア'), `見出しが壊れている: ${d.headline}`);
  ok(d.stageLine === '第 3 戦・霧の回廊', `ステージ行が壊れている: ${d.stageLine}`);
  ok(d.sentences.length === 3, `文は 3 つまでに絞る: ${d.sentences.length}`);
  ok(d.sentences[0] === '聖なる炎の剣', '主力の文が先頭でない');
  ok(d.dailyText === dailyLabel('2026-12-02'), `デイリー表記が壊れている: ${d.dailyText}`);
  ok(d.fileName === 'wordrogue-daily-2026-12-02.png', `ファイル名が壊れている: ${d.fileName}`);
  ok(d.url === GAME_URL && d.url.startsWith('https://'), 'URL が壊れている');
  const statMap = Object.fromEntries(d.stats);
  ok(statMap['スコア'] === '12,345' || statMap['スコア'] === '1.2万', `スコア整形が壊れている: ${statMap['スコア']}`);
  ok(statMap['タイム'] === '12:34', `タイム整形が壊れている: ${statMap['タイム']}`);
  ok(CARD_W === 1200 && CARD_H === 630, 'カードサイズは 1200x630');

  const text = buildShareText(d);
  ok(text.includes('聖なる炎の剣'), '共有文面に文が入っていない');
  ok(text.includes('デイリー 2026-12-02'), '共有文面にデイリー表記が入っていない');
  ok(text.includes(GAME_URL), '共有文面に URL が入っていない');

  // 通常ラン (デイリーなし・文なし) でも組み立てられる。
  const plain = buildShareCardData({
    cleared: false, stageId: 1, stageName: '始まりの野',
    sentences: [], score: 0, kills: 0, dmg: 0, level: 1, timeSec: 0,
  });
  ok(plain.daily === null && plain.dailyText === '', '通常ランにデイリー表記が付いた');
  ok(plain.sentences.length === 0, '文なしで文が捏造された');
  ok(plain.fileName === 'wordrogue-stage1.png', `通常のファイル名が壊れている: ${plain.fileName}`);
  ok(buildShareText(plain).includes('力尽きた') === false, '共有文面の見出しが想定外');
}

console.log(`\n---- 合格 ${pass} / 不合格 ${fail} ----`);
process.exit(fail ? 1 : 0);
