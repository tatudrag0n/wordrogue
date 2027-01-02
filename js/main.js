// ============================================================================
// ワードローグ — 起動とメインループ
// ============================================================================

import { $, clamp } from './core/util.js?v=3.68';
import { Input } from './core/input.js?v=3.68';
import { Audio } from './core/audio.js?v=3.68';
import { Save } from './core/save.js?v=3.68';
import { submitScore } from './core/net.js?v=3.68';
import { Run } from './game/run.js?v=3.68';
import { Renderer } from './ui/render.js?v=3.68';
import { GLPresenter } from './ui/glpresenter.js?v=3.68';
import { normalizeRenderMode, decideRenderMode } from './core/rendermode.js?v=3.68';
import { Hud } from './ui/hud.js?v=3.68';
import { Forge } from './ui/forge.js?v=3.68';
import { Menus } from './ui/menus.js?v=3.68';
import { installUx, applyDisplaySettings, hudAlert, hudNext, announce } from './ui/ux.js?v=3.68';

import { STAGES } from './data/stages.js?v=3.68';
import { dailyRng } from './core/daily.js?v=3.68';
import { WORDS, makeWord, CONNECTOR_SET, segment } from './data/words.js?v=3.68';
import { startingWeaponsFor } from './data/weapons.js?v=3.68';

// ─────────────────────────────────────────────────────────────────────────────
// 状態
// ─────────────────────────────────────────────────────────────────────────────
const app = {
  save: new Save(),
  audio: new Audio(),
  input: null,
  renderer: null,
  presenter: null,     // WebGL 提示 (1.81)。null なら Canvas 2D 提示
  renderMode: '2d',    // 実際に使っている方式 ('gl' | '2d')
  hud: null,
  forge: null,
  menus: null,
  run: null,
  mode: 'title',       // title | play | pause | forge | dict | settings | howto | result | error
  last: 0,
  acc: 0,
  crashed: false,
};

const canvas = $('#game');
const KONAMI_CODE = ['arrowup', 'arrowup', 'arrowdown', 'arrowdown', 'arrowleft', 'arrowright', 'arrowleft', 'arrowright', 'b', 'a'];
let konamiProgress = 0;
let devReturnMode = 'title';

// ─────────────────────────────────────────────────────────────────────────────
// 初期化
// ─────────────────────────────────────────────────────────────────────────────
// WebGL 提示が続かないときの受け皿。土台の Canvas 2D (#game) は常に
// 生きているので、GL オーバーレイ (#glview) を消すだけで 2D 提示に戻る。
// (GL コンテキストを取ったキャンバスでは 2D コンテキストを取り直せない
// ため、レンダラーの作り直しはしない。それがこの分離の理由。)
function fallbackTo2d() {
  if (app.presenter) {
    try { app.presenter.dispose(); } catch { /* noop */ }
    app.presenter = null;
  }
  app.renderMode = '2d';
  const gv = $('#glview');
  if (gv) gv.style.display = 'none';
}

// 1 フレーム分を WebGL で提示する。失敗したら 2D に落とす。
let glSlowAcc = 0;
let glSlowTime = 0;
function presentFrame(dt) {
  const p = app.presenter;
  if (!p) return;
  const r = app.renderer;
  const run = app.run;
  const ok = p.present(r.cv, {
    lights: r.frameLights,
    camX: r.camX, camY: r.camY,
    cssW: r.w, cssH: r.h,
    zoom: r.zoom || 1,
    time: run ? run.t : 0,
    quality: r.qualityLevel,
    reduceFlash: run ? !!run.reduceFlash : true,
  });
  if (!ok) { fallbackTo2d(); return; }
  // 低速ウォッチドッグ: 起動 6 秒を過ぎてから、4 秒窓の平均が 18 FPS を
  // 下回る状態が続いたら、このセッションは 2D 提示に切り替える
  // (ソフトウェア GL など、シェーダ提示が実質的に重い環境の安全弁)。
  glSlowTime += dt;
  if (glSlowTime > 6) {
    glSlowAcc += dt;
    if (glSlowAcc >= 4) {
      // この 4 秒で描いたフレーム数は数えていないので、判定は
      // noteFrame 側の品質段階が最軽量 (3) に張り付いているかで行う。
      if (r.qualityLevel >= 3) { fallbackTo2d(); return; }
      glSlowAcc = 0;
    }
  }
}

function boot() {
  // 描画方式 (1.81): 設定と WebGL 可用性から決める。土台の Canvas 2D
  // レンダラーは常に #game に描き、GL が使えるときだけ、その上に
  // オーバーレイ (#glview) のシェーダ提示を重ねる。
  app.renderer = new Renderer(canvas);
  const modeSetting = normalizeRenderMode(app.save.setting('renderMode'));
  const glCanvas = $('#glview');
  let presenter = null;
  if (glCanvas) {
    try {
      const cand = new GLPresenter(glCanvas);
      if (cand.ok) presenter = cand;
    } catch { presenter = null; }
  }
  if (presenter && decideRenderMode(modeSetting, true) === 'gl') {
    app.presenter = presenter;
    app.renderMode = 'gl';
    presenter.onLost = () => fallbackTo2d();
    glCanvas.style.display = 'block';
  }
  app.input = new Input(canvas);
  app.input.attachTouch();
  app.hud = new Hud();
  app.hud.markTouch();
  app.menus = new Menus({ save: app.save, audio: app.audio });
  installUx();
  // クリア報酬は言玉の直接払い。三択の報酬画面は廃止した。

  // 音は最初のユーザ操作で鳴らす。
  const kick = () => {
    app.audio.resume();
    app.audio.setVolume(app.save.setting('volume') ?? 0.5);
  };
  for (const ev of ['pointerdown', 'keydown', 'touchstart']) {
    window.addEventListener(ev, kick, { once: false, passive: true });
  }

  // 入力
  // ドラッグ移動を離した直後のクリックで一時停止等が開かないようにする。
  // 3択が出た瞬間に指を離すと、ポーズメニューが3択の上に重なって選べなくなっていた。
  const afterDrag = () => performance.now() - (app.input?.lastDragEndAt || 0) < 450;
  // ドラッグの開始がキャンバス外 (HUD上部など) でも、離した直後の
  // クリックで一時停止が開かないよう、画面全体でドラッグ終了を記録する。
  // スティック側の記録だけでは、HUD上で始めたドラッグを拾えなかった。
  let dragStart = null;
  window.addEventListener('pointerdown', (e) => {
    dragStart = { x: e.clientX, y: e.clientY, id: e.pointerId };
  }, { passive: true });
  const noteDragEnd = (e) => {
    if (!dragStart || e.pointerId !== dragStart.id) return;
    if (Math.hypot(e.clientX - dragStart.x, e.clientY - dragStart.y) > 12) {
      app.input.lastDragEndAt = performance.now();
    }
    dragStart = null;
  };
  window.addEventListener('pointerup', noteDragEnd, { passive: true });
  window.addEventListener('pointercancel', noteDragEnd, { passive: true });
  $('#btnForge').addEventListener('click', () => { if (!afterDrag()) toggleForge(); });
  $('#btnForgeDict').addEventListener('click', () => { if (!afterDrag()) toggleDict(); });
  $('#btnDictInGame').addEventListener('click', () => { if (!afterDrag()) toggleDict(); });
  $('#btnPause').addEventListener('click', () => { if (!afterDrag()) togglePause(); });
  $('#btnResume').addEventListener('click', () => resumeRun());
  $('#btnPauseForge').addEventListener('click', () => openForge());
  $('#btnPauseDict').addEventListener('click', () => openDictFromPause());
  $('#btnPauseSettings').addEventListener('click', () => openTabFromPause('settings'));
  $('#btnPauseHowto').addEventListener('click', () => openTabFromPause('howto'));
  $('#btnPauseTitle').addEventListener('click', onPauseTitleClick);
  window.addEventListener('keydown', onKey);
  window.addEventListener('keydown', onKonamiKey, true);

  const leave = (hidden = false) => {
    // ドラッグ移動の最中・離した直後の blur で一時停止を開かない。
    // 画面が隠れたとき (hidden) は安全のため必ず止める。
    if (!hidden && (app.input?.stick?.active || afterDrag())) return;
    app.input?.clear?.();
    if (app.mode === 'play') pauseRun();
  };
  window.addEventListener('blur', () => leave(false));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) leave(true);
  });

  $('#devClose')?.addEventListener('click', closeDevMode);
  // 全語彙解除 + ゲーム中指定語入手 (開発者モード)。
  const unlockAllWords = () => {
    const r = app.save.unlockAllWords?.() || app.save.unlockAllVocabulary?.();
    app.save.save();
    const status = `全語彙を解除しました (所持 ${app.save.collection.length} 語)。`;
    $('#devStatus').textContent = status;
    if (app.menus?.grow && !app.menus.grow.hidden) app.menus.renderGrow();
    if (app.menus?.words && !app.menus.words.hidden) app.menus.renderWords();
    return r;
  };
  const giveSpecifiedWord = () => {
    const inputs = [
      $('#devWordInput'), $('#devWord'), $('#devWordText'), $('#devGiveWordInput'), $('#devTargetWord'),
    ].filter(Boolean);
    const text = (inputs.map((n) => (n.value || '').trim()).find((v) => v) || '').trim();
    if (!text) {
      $('#devStatus').textContent = '入手する語を入力してください。';
      return;
    }
    // 入手する語を決める。
    // 1 語そのものが辞書にあれば (接続詞以外) それを 1 語入手し、
    // 無い場合は「残火太刀」のように連結して書かれた語として分割し、
    // 構成される各語 (残・火・太・刀) をそれぞれ入手する。
    let targets = null;
    if (WORDS[text] && !CONNECTOR_SET.has(text)) {
      targets = [text];
    } else {
      const segs = segment(text);
      if (segs && segs.length && segs.every((s) => WORDS[s] && !CONNECTOR_SET.has(s))) {
        targets = segs;
      }
    }
    if (!targets) {
      $('#devStatus').textContent = `「${text}」は入手できない語です。`;
      return;
    }
    // 開発者モードは文の鍛冶中でも開けるが、入手先は実際に動いているランに限る。
    if (!app.run) {
      $('#devStatus').textContent = '指定語の入手はラン中のみ使用できます (先にステージを開始してください)。';
      return;
    }
    const got = [];
    for (const t of targets) {
      const ok = app.run.giveWord(makeWord(t), true);
      if (!ok) break;
      got.push(t);
      // 入手した語を所持語にも加えておくと、デッキや部位で使い回せる。
      if (!app.save.ownsWord(t)) {
        app.save.data.collection.push(t);
        if (!app.save.data.ranks || typeof app.save.data.ranks !== 'object') app.save.data.ranks = {};
        if (!Number.isInteger(app.save.data.ranks[t])) app.save.data.ranks[t] = 0;
      }
    }
    app.save.save();
    // 入力欄はすべて空に戻す。
    for (const n of inputs) n.value = '';
    if (targets.length === 1) {
      $('#devStatus').textContent = `「${text}」を手に入れました。`;
    } else {
      $('#devStatus').textContent = `「${text}」を「${got.join('」「')}」に分けて手に入れました。`;
    }
  };

  const unlockIds = ['devUnlockAllWords', 'devUnlockWords', 'devUnlockVocabulary', 'devAllWords', 'devUnlockAll'];
  const giveIds = ['devGiveWord', 'devAddWord', 'devGrantWord', 'devObtainWord', 'devGetWord', 'devGiveSpecifiedWord'];
  // エイリアス (別の id で呼ばれても動くように、存在しなければ隠し要素を作る)。
  const ensureButton = (id, srcId) => {
    if (document.getElementById(id)) return;
    const src = document.getElementById(srcId);
    if (!src) return;
    const el = src.cloneNode(true);
    el.id = id;
    el.hidden = true;
    src.parentElement?.appendChild(el);
  };
  const ensureInput = (id, srcId) => {
    if (document.getElementById(id)) return;
    const src = document.getElementById(srcId);
    if (!src) return;
    const el = src.cloneNode(true);
    el.id = id;
    el.hidden = true;
    src.parentElement?.appendChild(el);
  };
  for (const id of unlockIds) ensureButton(id, 'devUnlockAllWords');
  for (const id of giveIds) ensureButton(id, 'devGiveWord');
  for (const id of ['devWord', 'devWordText', 'devGiveWordInput', 'devTargetWord']) ensureInput(id, 'devWordInput');

  for (const id of unlockIds) document.getElementById(id)?.addEventListener('click', unlockAllWords);
  for (const id of giveIds) document.getElementById(id)?.addEventListener('click', giveSpecifiedWord);
  const inputIds = ['devWordInput', 'devWord', 'devWordText', 'devGiveWordInput', 'devTargetWord'];
  for (const id of inputIds) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); giveSpecifiedWord(); }
    });
  }

  $('#devAddInk')?.addEventListener('click', () => {
    app.save.addInk(1000);
    app.save.save();
    $('#devStatus').textContent = `言玉を追加しました（所持 ${app.save.ink}）。`;
    if (app.menus.grow && !app.menus.grow.hidden) app.menus.renderGrow();
    if (app.menus.words && !app.menus.words.hidden) app.menus.renderWords();
  });
  $('#devHeal')?.addEventListener('click', () => {
    if (!app.run) {
      $('#devStatus').textContent = '体力全回復はラン中のみ使用できます。';
      return;
    }
    app.run.healPlayer(app.run.player.maxHp);
    $('#devStatus').textContent = '体力を全回復しました。';
  });

  window.addEventListener('resize', () => app.renderer.resize());
  window.addEventListener('orientationchange', () => setTimeout(() => app.renderer.resize(), 120));

  // セーブの初期化
  // 削除した武器 (旧・短剣) が旧セーブに残っていても外す。空なら銃へ戻す。
  app.save.d.unlockedWeapons = app.save.d.unlockedWeapons.filter((id) => id !== 'sword');
  // 鋏・鋸は初期武器に入れない (本人指示 2027-01-01)。進行度によらず、
  // 旧セーブに残っていても初期武器の解放・既定選択から外す。
  // 鍛冶で語として文に入れる形は武器語のまま残る。
  app.save.d.unlockedWeapons = app.save.d.unlockedWeapons.filter(
    (id) => id !== 'scissors' && id !== 'saw');
  if (app.save.d.lastWeapon === 'scissors' || app.save.d.lastWeapon === 'saw') {
    app.save.d.lastWeapon = 'gun';
  }
  if (!app.save.d.unlockedWeapons.length) app.save.d.unlockedWeapons = ['gun'];
  app.save.save();

  app.menus.show('title');
  app.menus.cb = {
    onStart: (weaponIds) => startRun(weaponIds),
    onRetry: () => startRun(app.lastLoadout),
    onStages: () => {
      app.mode = 'title';
      app.hud.show(false);
      app.hud.setPaused(false);
      app.forge?.close();
      app.run = null;
      app.menus.showStages();
    },
    onCloseDict: () => {
      if (app.mode === 'dict') toggleDict();   // 戦闘/鍛冶から開いた辞書を閉じる
      else app.menus.hide('dict');             // タイトル系から開いたタブを閉じる
    },
    onNext: () => {
      app.mode = 'title';
      app.hud.show(false);
      app.hud.setPaused(false);
      app.forge?.close();
      app.run = null;
      app.menus.show('title');
    },
    onNextStage: () => {
      app.menus.dailyDate = null;   // 次のステージは通常ラン
      const nextId = Math.min((app.run?.stage.id || 1) + 1, STAGES.length);
      app.mode = 'title';
      app.hud.show(false);
      app.hud.setPaused(false);
      app.forge?.close();
      app.run = null;
      app.menus.stageId = nextId;
      app.menus.showStory(nextId, () => startRun(app.lastLoadout));
    },
    onCloseTabFromPause: () => {
      if (!app.run) return;
      app.mode = 'pause';
      app.run.paused = true;
      app.hud.setPaused(true, app.run);
    },
  };

  app.last = performance.now();
  requestAnimationFrame(loop);
}

// ─────────────────────────────────────────────────────────────────────────────
// 画面遷移
// ─────────────────────────────────────────────────────────────────────────────
// 共有リンク ?w=文 の語を所持語に加える
try {
  const w = new URLSearchParams(location.search).get('w');
  if (w) for (const ch of w) if (!app.save.data.collection.includes(ch)) app.save.data.collection.push(ch);
  if (w) app.save.save();
} catch {}
function startRun(weaponIds) {
  app.audio.resume();
  const stageId = app.menus.stageId || 1;
  // 初期武器として選べないもの (鋏・鋸など) が渡ってきても銃へ戻す。
  // もう一戦・次のステージ・今日の文など、開始経路は全部ここを通る。
  const want = (weaponIds && weaponIds.length ? weaponIds : ['gun']).slice(0, 1);
  app.lastLoadout = startingWeaponsFor(stageId).includes(want[0]) ? want : ['gun'];

  // デイリーチャレンジ: 日付シードの乱数を渡し、その日は全員同じ展開になる。
  // 通常ランは dailyDate が null なので、従来どおりの乱数になる。
  const daily = app.menus.dailyDate || null;

  const run = new Run({
    stageId,
    save: app.save,
    audio: app.audio,
    weaponIds: app.lastLoadout,
    lexiconSize: 16,
    deckWords: app.save.deck,
    partEntries: app.save.partEntries(),
    ...(daily ? { rng: dailyRng(daily), daily } : {}),
  });
  applyAccessibility(run);
  // 前戦の「力尽きた」「体力5%」等の警告・通知を開始直後に残さない。
  app.hud.resetNotices();
  app.menus.hideToast?.();
  run.viewR = app.renderer.viewR;

  run.onDeath = () => onRunEnd(false);
  run.onClear = () => onRunEnd(true);
  run.onLevelUp = (lv) => {
    app.audio.levelup();
    run.levelBurst?.(lv);
    run.pushHint(`レベル ${lv} — 体力を少し回復`);
    // 全回復から 3 割回復へ。レベルアップが死亡の免除にならないように。
    run.healPlayer(run.player.maxHp * 0.3);
  };
  // 3 択を選んだとき。語彙が満杯なら run 側で「捨てる」を決めてから入る。
  run.onWordChoice = (list) => {
    app.hud.forgetIndex = null;
    app.hud._choiceSig = '';
    // 3 択が出たら初回説明を閉じる（二重モーダル禁止）。
    if (list && list.length) app.menus?.tips?.close?.();
    if (!list.length) app.audio.tap?.();
  };
  run.onWordChoiceExpired = () => {
    // 時間切れの 1 番目は run 側で採用済み。UI の更新だけする。
    app.hud.forgetIndex = null;
    app.hud._choiceSig = '';
  };

  app.run = run;
  app.mode = 'play';
  app.acc = 0;
  app.last = performance.now();
  app.menus.hideAll();
  app.hud.show(true);
  app.hud.setPaused(false);
  app.forge?.close();
  app.forge = new Forge(run, {
    audio: app.audio,
    // 初めて開いたときの短い説明 (js/ui/tips.js)。実行中は Menus が持つ。
    tip: (key) => app.menus.showTip(key),
    onClose: () => {
      if (app.mode !== 'forge') return;
      app.mode = 'play';
      app.run.paused = false;
      // 復帰直後は短い無敵。囲まれた状態で戻っても見えないうちに削られない
      app.run.player.invuln = Math.max(app.run.player.invuln || 0, 1.8);
      app.acc = 0;
      app.last = performance.now();
      app.hud.setPaused(false);
    },
    onChange: () => { /* 武器は毎フレーム解決し直すので何もしない */ },
  });
  // Forge のタップ音を足す。
  app.audio.tap = () => app.audio.tone({ freq: 700, type: 'sine', dur: 0.04, vol: 0.05 });
  app.audio.worn = (res) => {
    if (res && !res.active) app.audio.broken();
    else app.audio.phrase();
  };
}

// 光過敏 (てんかん) / 視差効果への配慮。OS の「視差効果を減らす」を尊重し、
// 画面振動は既定 ON (比例・小)・点滅抑制は既定 ON。設定で個別に上書きできる。
const REDUCED_MQ = (typeof window !== 'undefined' && window.matchMedia)
  ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
function applyAccessibility(run) {
  const reduced = !!(REDUCED_MQ && REDUCED_MQ.matches) || app.save.setting('reduceMotion') === true;
  applyDisplaySettings();
  run.reducedMotion = reduced;
  run.shakeOn = !reduced && app.save.setting('screenShake') !== false; // 既定ON。大きさに比例、設定で切れる
  run.reduceFlash = reduced || app.save.setting('reduceFlash') !== false;
  run.fxScale = reduced ? 0.5 : 1;
  run.showDamage = app.save.setting('showDamage') !== false;
}

/**
 * 負けた理由を 1 つだけ決める。実測（成立・時間・被弾・討伐）から選ぶ。
 */
function runVerdict(run, cleared) {
  if (!run) return null;
  // 空の武器 (語なし) は数えない。語を置いた文が崩れたときだけ数える。
  // 成立した文があるとき、1語だけの作りかけ (「貫」単独など) は
  // 負けた主因にしない。主武器が成立していたのに敗因が作りかけになるため。
  const resolved = (run.weapons || []).map((wi) => {
    let active = false, reasonText = '';
    try {
      const res = wi.resolve(run.player.stats);
      active = !!res.active;
      reasonText = res.reasonText || '';
    } catch { active = false; }
    return { active, reasonText, words: (wi.sentence?.words || []).filter(Boolean).length };
  });
  const anyActive = resolved.some((r) => r.active);
  const brokenCount = resolved.filter((r) => !r.active && r.words > (anyActive ? 1 : 0)).length;
  if (cleared) {
    // 勝因は実態どおりに言う。1語の作りかけ (「風」単独の動詞待ち等) も
    // 成立していない武器なので数える。敗因側の除外とは分ける。
    const unformed = resolved.filter((r) => !r.active && r.words > 0).length;
    return unformed > 0 ? {
      kind: 'clear', kicker: '勝因',
      title: '成立した文で押し切った',
      body: `武器 ${unformed} 本は不成文のままだった。成立していた文だけで制した。`,
      next: [],
    } : {
      kind: 'clear', kicker: '勝因',
      title: '文が最後まで成立していた',
      body: '武器の文が崩れないまま押し切れた。次の深度でも同じ組み方から始められる。',
      next: [],
    };
  }
  const t = Math.floor(run.time || 0); // HUD・結果画面と同じ切り捨て
  const kills = run.kills || 0;
  const dmgTaken = Math.floor(run.dmgTaken || 0); // 結果画面の被ダメージ (fmtNum=切り捨て) と揃える
  const maxHp = Math.round(run.player?.maxHp || 1);
  // 成立した武器で戦えていたなら、作りかけの不成文を負けた主因にしない
  // (硬刀で4887ダメージ出して倒れたのに敗因が「文が崩れたまま」になっていた)。
  const broken = anyActive ? 0 : brokenCount;
  const seconds = t >= 60 ? `${Math.floor(t / 60)} 分 ${t % 60} 秒` : `${t} 秒`;
  // 再戦・ステージ選択は結果画面下部のボタンと重複するので敗因欄には出さない
  if (broken > 0) {
    // 語順が原因の不成文は語を足しても直らないので、実際の理由をそのまま出す。
    // 一番長い不成文の理由を代表にする (1語の作りかけの理由で主武器を覆わない)。
    const reason = resolved
      .filter((r) => !r.active && r.words > 0 && r.reasonText)
      .sort((a, b) => b.words - a.words)[0]?.reasonText;
    return {
      kind: 'dead', kicker: '負けた理由',
      title: '文が崩れたまま戦っていた',
      body: `武器 ${broken} 本が不成文。${seconds}・討伐 ${kills}。${reason || '鍛冶で文を組み直すこと。'}`,
      next: [{ id: 'howto', label: '組み方を見る' }],
    };
  }
  if (run.boss) {
    return {
      kind: 'dead', kicker: '負けた理由',
      title: 'ボスの攻撃を避けきれなかった',
      body: `${seconds}・討伐 ${kills}。ボスの予備動作が見えたら、走って外へ。`,
      next: [{ id: 'howto', label: '避け方を読む' }],
    };
  }
  if (t < 35 && kills < 30) {
    return {
      kind: 'dead', kicker: '負けた理由',
      title: '立ち上がる前に囲まれた',
      body: `${seconds}・討伐 ${kills}。序盤は広い方へ回り、敵の列を 1 本にする。`,
      next: [],
    };
  }
  if (dmgTaken > maxHp * 2) {
    return {
      kind: 'dead', kicker: '負けた理由',
      title: '被弾が多かった',
      body: `${seconds}・被弾 ${dmgTaken}。体力が 3 割を切ったら、回復か距離を選ぶ。`,
      next: [{ id: 'howto', label: '立ち回りを読む' }],
    };
  }
  if (t < 90) {
    return {
      kind: 'dead', kicker: '負けた理由',
      title: '囲まれて押し切られた',
      body: `${seconds}・討伐 ${kills}。敵の列を 1 本にして、背後を空けておく。`,
      next: [],
    };
  }
  return {
    kind: 'dead', kicker: '負けた理由',
    title: '火力が足りず長引いた',
    body: `${seconds}・討伐 ${kills}。語を 1 つ足すか、武器をもう 1 本作ると速い。`,
    next: [{ id: 'howto', label: '組み方を見る' }],
  };
}

function onRunEnd(cleared) {
  app.input?.clear?.();
  app.hud.setPaused(false);
  app.acc = 0;
  // 書庫の通貨「言玉」。文を崩した敵の数で入り、クリアするとまとまって入る。
  const broken = app.run.brokenCount || 0;
  // プレイヤーの強さ (部位強化) で報酬が上乗せされる。
  const buff = 1 + (app.run.player.stats.atkMul - 1) * 0.5;
  const ink = cleared
    ? Math.round((100 + app.run.stage.id * 100) * buff)
    : Math.round((100 + broken * 15) * buff);
  app.save.recordRun({
    score: app.run.score,
    kills: app.run.kills,
    stageId: app.run.stage.id,
    cleared,
    broken,
    ink,
  });
  app.lastInk = ink;

  // ランキング用の記録。武器別ダメージも一緒に残す。
  // 体当たり (dash)・反射 (reflect) は武器ではないので、シェアカードと
  // ランキングの武器一覧には入れない (結果画面の内訳には合計合わせで残る)。
  // 本物の武器の wid は数値 uid、武器でないダメージ源は文字列。
  const weapons = [...(app.run.weaponDmg?.entries() || [])]
    .filter(([wid]) => typeof wid === 'number').map(([, w]) => w)
    .sort((a, b) => b.dmg - a.dmg).slice(0, 6)
    .map((w) => ({ name: w.name, dmg: Math.floor(w.dmg) }));
  const rec = {
    name: app.save.data.playerName || '名無し',
    stage: app.run.stage.id, score: Math.round(app.run.score),
    dmg: [...(app.run.weaponDmg?.values() || [])].reduce((a, w) => a + Math.floor(w.dmg), 0) || Math.floor(app.run.dmgDealt || 0), kills: app.run.kills,
    level: app.run.player.level, cleared, weapons,
  };
  const localRank = app.save.addRecord(rec);
  // グローバルランキングへは非同期・失敗しても気にしない。
  submitScore(rec).then((r) => {
    if (r && r.ok) app.menus.setResultRank?.(r.rank, localRank);
  });

  app.mode = 'result';
  hudAlert('', 'warn', 0); // 結果画面の裏に体力警告を残さない
  hudNext('');
  if (app.hud) app.hud._dangerShown = '';
  announce(cleared ? 'ステージクリア' : '力尽きた');
  // 戦闘を離れるので BGM も止める。結果画面は静かに読ませる。
  app.audio.bgmStop?.();
  app.menus.showResult({
    cleared,
    run: app.run,
    save: app.save,
    ink,
    isLast: app.run.stage.id >= STAGES.length,
    rec, localRank,
    verdict: runVerdict(app.run, cleared),
  });
}

function openForge() {
  if (!app.run || (app.mode !== 'play' && app.mode !== 'pause')) return;
  // 3択表示中に鍛冶を開くと3択が裏に残って選べなくなる。選んでから開く。
  if (app.run.pendingChoices?.length) return;
  app.input?.clear?.();
  hudNext('');
  hudAlert('', 'warn', 0);
  app.mode = 'forge';
  app.run.paused = true; // 鍛冶中は世界を完全停止。開いている間に削られない
  app.acc = 0;
  resetQuitButton();
  app.hud.setPaused(false);
  app.forge.setRun(app.run);
  app.forge.open();
}
function toggleForge() {
  if (app.mode === 'forge') { app.forge.close(); return; }
  openForge();
}
function pauseRun() {
  if (app.mode !== 'play' || !app.run) return false;
  // 3択表示中はポーズを開けない。ドラッグを離した勢いのクリックや
  // Esc でポーズが3択の上に重なると、語が選べなくなる (3.03の450ms
  // ガードをすり抜ける経路があった)。選んでから止める。
  if (app.run.pendingChoices?.length) return false;
  hudAlert('', 'warn', 0);
  if (app.hud) app.hud._dangerShown = '';
  app.input?.clear?.();
  app.run.paused = true;
  app.mode = 'pause';
  app.acc = 0;
  resetQuitButton();
  app.hud.setPaused(true, app.run);
  return true;
}
function resumeRun() {
  if (app.mode !== 'pause' || !app.run) return false;
  app.run.paused = false;
  app.mode = 'play';
  app.acc = 0;
  app.last = performance.now();
  resetQuitButton();
  app.hud.setPaused(false);
  return true;
}
function togglePause() {
  if (app.mode === 'pause') resumeRun();
  else if (app.mode === 'forge') app.forge.close();
  else if (app.mode === 'play') pauseRun();
}
function openDictFromPause() {
  if (app.mode !== 'pause' || !app.run) return;
  app.hud.setPaused(false);
  app.mode = 'dict';
  app.dictFrom = 'pause';
  app.run.paused = true;
  app.menus.show('dict');
}
function openTabFromPause(name) {
  if (app.mode !== 'pause' || !app.run) return;
  app.hud.setPaused(false);
  app.mode = name;
  app.menus.showFromPause(name);
}
let quitTimer = 0;
const QUIT_ARM_MS = 3500;
function resetQuitButton() {
  if (quitTimer) clearTimeout(quitTimer);
  quitTimer = 0;
  const b = $('#btnPauseTitle');
  b.classList.remove('armed');
  b.textContent = 'タイトルへ戻る';
}
function onPauseTitleClick() {
  const b = $('#btnPauseTitle');
  if (b.classList.contains('armed')) { returnToTitle(); return; }
  b.classList.add('armed');
  b.textContent = 'もう一度押すと放棄';
  if (quitTimer) clearTimeout(quitTimer);
  quitTimer = setTimeout(resetQuitButton, QUIT_ARM_MS);
}
function returnToTitle() {
  resetQuitButton();
  app.mode = 'title';
  app.audio.bgmStop?.();
  app.hud.show(false);
  app.hud.setPaused(false);
  app.forge?.close();
  app.run = null;
  app.menus.show('title');
}

/**
 * 辞書を開閉する。戦闘中でも、言葉鍛冶の上からでも開ける。
 *
 * 言葉鍛冶を開いているときは「閉じずに上に重ねる」。
 * 語を組み立てている最中に語を引きたくなる。鍛冶を閉じてから開き直すと
 * 選び直すことになる。閉じるときは元の画面 (鍛冶) に戻る。
 */
function toggleDict() {
  if (app.mode === 'dict') {
    // どこから開いたかを覚えているので、元の画面へ戻す。
    const from = app.dictFrom || 'play';
    app.menus.hide('dict');
    app.dictFrom = null;
    if (from === 'forge') {
      app.mode = 'forge';
      app.run.paused = true;
      app.hud.setPaused(false);
    } else if (from === 'pause') {
      app.mode = 'pause';
      app.run.paused = true;
      app.hud.setPaused(true, app.run);
    } else {
      app.mode = 'play';
      app.run.paused = false;
      app.acc = 0;
      app.last = performance.now();
      app.hud.setPaused(false);
    }
    return;
  }
  // 3択表示中は辞書も開けない (ポーズ・鍛冶と同じ。3択を裏に残さない)。
  if (app.mode === 'play' && app.run?.pendingChoices?.length) return;
  app.menus.show('dict');
  if (app.mode === 'play' || app.mode === 'forge' || app.mode === 'pause') {
    app.dictFrom = app.mode;
    app.run.paused = true;
    app.hud.setPaused(false);
    app.mode = 'dict';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// キー操作
// ─────────────────────────────────────────────────────────────────────────────
function onKonamiKey(e) {
  if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
  // Capture phase lets the sequence work even when a menu handler stops bubbling.
  // Buttons and game canvases should not prevent the code; only text-entry fields do.
  const target = e.target;
  if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
  const key = String(e.key || '').toLowerCase();
  if (key === KONAMI_CODE[konamiProgress]) {
    konamiProgress++;
  } else {
    konamiProgress = key === KONAMI_CODE[0] ? 1 : 0;
  }
  if (konamiProgress !== KONAMI_CODE.length) return;
  konamiProgress = 0;
  e.preventDefault();
  toggleDevMode();
}

function toggleDevMode() {
  const panel = $('#devMode');
  if (!panel) return;
  if (!panel.hidden) {
    closeDevMode();
    return;
  }
  devReturnMode = app.mode;
  app.input?.clear?.();
  if (app.run) {
    app.run.paused = true;
    app.hud?.show?.(true);
    if (devReturnMode === 'play' || devReturnMode === 'pause') {
      $('#hudPaused').hidden = true;
      app.hud?.setPaused?.(false);
    }
  } else {
    app.menus.hideAll();
  }
  app.mode = 'dev';
  panel.hidden = false;
  $('#devStatus').textContent = '';
}

function closeDevMode() {
  const panel = $('#devMode');
  if (!panel || panel.hidden) return;
  panel.hidden = true;
  app.mode = devReturnMode;
  if (app.run) {
    if (devReturnMode === 'forge') app.forge?.open?.();
    else if (devReturnMode === 'play' || devReturnMode === 'pause') app.hud?.show?.(true);
    app.run.paused = devReturnMode !== 'play';
    if (devReturnMode === 'play') {
      app.acc = 0;
      app.last = performance.now();
    }
    if (devReturnMode !== 'forge') app.hud?.setPaused?.(devReturnMode === 'pause', app.run);
  }
  if (!app.run) {
    if (devReturnMode === 'title') app.menus.show('title');
    else if (devReturnMode === 'stages') app.menus.showStages();
    else if (devReturnMode === 'loadout') app.menus.show('loadout');
    else if (devReturnMode === 'result') app.menus.show('result');
    else if (devReturnMode === 'howto' || devReturnMode === 'words' || devReturnMode === 'settings' || devReturnMode === 'grow' || devReturnMode === 'dict') {
      app.menus.show(devReturnMode);
    }
  }
}

function onKey(e) {
  if (e.repeat) return;
  const k = e.key.toLowerCase();
  // 初回の説明はどの画面の上にも出る。まずこれを閉じる。
  if (app.menus?.tips?.isOpen?.()) {
    if (k === 'escape' || k === 'enter' || k === ' ') { e.preventDefault(); app.menus.tips.close(); }
    return;
  }
  if (app.mode === 'dev') {
    if (k === 'escape') { e.preventDefault(); closeDevMode(); }
    return;
  }
  if (app.mode === 'play') {
    if (k === 'q' || k === 'tab') { e.preventDefault(); openForge(); return; }
    if (k === 'escape' || k === 'p') { e.preventDefault(); pauseRun(); return; }
    return;
  }
  if (app.mode === 'pause') {
    if (k === 'escape' || k === 'p') { e.preventDefault(); resumeRun(); return; }
    if (k === 'q' || k === 'tab') { e.preventDefault(); openForge(); return; }
    return;
  }
  if (app.mode === 'forge') {
    if (k === 'q' || k === 'escape') { e.preventDefault(); app.forge.close(); return; }
    return;
  }
  if (app.mode === 'dict') {
    if (k === 'escape') { e.preventDefault(); toggleDict(); return; }
    return;
  }
  if (app.mode === 'settings' || app.mode === 'howto') {
    if (k === 'escape') { e.preventDefault(); app.menus.back(); return; }
    return;
  }
  if (app.mode === 'result') {
    if (k === 'escape') { e.preventDefault(); returnToTitle(); }
    return;
  }
  if (app.mode === 'title') {
    if (k === 'escape') {
      if (app.menus.back()) e.preventDefault();
      return;
    }
    if ((k === 'enter' || k === ' ') && app.menus.isVisible('title')) {
      e.preventDefault();
      app.menus.showStages();
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// メインループ
// ─────────────────────────────────────────────────────────────────────────────
const STEP = 1 / 60;

/** 例外を画面に知らせる。INDEX の #fatal が受け取る。 */
function fatal(what, err) {
  const detail = err instanceof Error ? (err.stack || err.message) : (err ? String(err) : '');
  if (typeof window.__wordrogueFatal === 'function') window.__wordrogueFatal(what, detail);
  else console.error(what, err);   // 案内を出せない環境 (テスト) ではログだけ。
}

function loop(now) {
  requestAnimationFrame(loop);
  // 一度壊れたら毎フレーム同じ例外を投げ続けない。
  if (app.crashed) return;
  try {
    step(now);
  } catch (err) {
    app.crashed = true;
    if (app.run) app.run.paused = true;
    fatal('実行中にエラーが起きました', err);
  }
}

function step(now) {
  // フレーム時間を上限 0.1 秒に丸める (タブ復帰時の飛びを防ぐ)。
  let dt = (now - app.last) / 1000;
  app.last = now;
  if (!(dt > 0)) dt = STEP;
  dt = Math.min(dt, 0.1);

  app.input.update(dt);

  const run = app.run;

  if (run && (app.mode === 'play' || app.mode === 'forge')) {
    // 鍛冶を開いている間は、どの経路で開いても世界を止める。
    // 開く側でも paused を立てるが、辞書や開発者モードを経由して
    // 戻る経路で解除されても、ここで必ず止め直す (プレイ確認11:50)。
    if (app.mode === 'forge') run.paused = true;
    // レベルアップ3択の表示中も、鍛冶と同じくここで世界を止める。
    // 選択画面のまま敵に削られて死ぬことが無いようにする
    // (プレイ確認22:50)。止めるのは世界だけで、3択の制限時間は
    // Run.update 側で進み、時間切れの自動選択は残る。
    // 自分で止めた分だけ、選択が終わったら戻す。
    if (app.mode === 'play' && run.pendingChoices?.length) {
      run.paused = true;
      run._choiceHeld = true;
    } else if (app.mode === 'play' && run._choiceHeld) {
      run._choiceHeld = false;
      run.paused = false;
    }
    // 固定の刻みで進める。60fps 基準。
    app.acc += dt;
    let guard = 0;
    while (app.acc >= STEP && guard++ < 5) {
      app.acc -= STEP;
      run.viewW = app.renderer.viewW;
      run.viewH = app.renderer.viewH;
      run.viewR = app.renderer.viewR;
      run.update(STEP, app.input);
    }
    if (guard >= 5) app.acc = 0;

    applyAccessibility(run);
    app.renderer.noteFrame(dt);
    app.renderer.draw(run, app.input.stickState());
    presentFrame(dt);
    for (let i = 0; i < run.weapons.length; i++) {
      if (app.input.pressed?.has(String(i + 1))) run.weapons[i].wantFire = true;
    }
    app.hud.update(run, (wi) => { wi.wantFire = true; });
    // 3 択。選択中はゲームが止まり、中央の大きな札で選ぶ。
    app.hud.renderChoices(run, (id, index, discardIndex) => {
      if (run.chooseWord(id, index, discardIndex)) app.audio.phrase();
    });

    // 音楽。激昂度は経過時間から求める。
    if (app.mode === 'play' && !run.paused) {
      const t = clamp(run.time / run.stage.time, 0, 1);
      const near = run.boss ? 1 : t;
      const track = run.boss ? 'boss' : 'stage' + run.stage.id;
      app.audio.musicTick(dt, near, track);
    }

    // 死亡/クリアは Run が通知するので、ここでは何もしない。
  } else if (run && app.mode === 'pause') {
    app.renderer.noteFrame(dt);
    app.renderer.draw(run, app.input.stickState());
    presentFrame(dt);
  } else if (app.input.stickState().active) {
    // メニュー中は操作しない。
  }

  app.input.flush();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => { try { boot(); } catch (err) { fatal('起動に失敗しました', err); } });
} else {
  try { boot(); } catch (err) { fatal('起動に失敗しました', err); }
}

// デバッグ用。
window.__wordrogue = app;
