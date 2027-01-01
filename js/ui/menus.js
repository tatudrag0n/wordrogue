// ============================================================================
// ワードローグ — タイトル / ステージ選択 / 武器選択 / 結算 / 設定
// ============================================================================

import { $, el, clear, fmtNum } from '../core/util.js';
import { STAGES } from '../data/stages.js';
import { storyFor, chapterFor, EPILOGUE } from '../data/story.js';
import { ENEMIES } from '../data/enemies.js';
import { WEAPONS, BASIC_WEAPONS, startingWeaponsFor, KIND_LABEL, WEAPON_MAX } from '../data/weapons.js?v=3.43';
import { WORDS, CATEGORIES, CONNECTOR_SET, PHRASE_BONUS } from '../data/words.js?v=3.43';
import { evaluatePart, partConnChoices } from '../game/parts.js';
import { partEffectRows, partTotalRows } from '../game/stats.js';
import { GrowPad } from './growpad.js';
import { Tips } from './tips.js?v=3.43';
import { fetchLeaderboard } from '../core/net.js';
import { FX_LABEL, PS_LABEL } from './labels.js';
import { todayJST, dailyStageId, dailyLabel } from '../core/daily.js?v=3.43';
import { buildShareCardData, buildShareText, drawShareCard } from './sharecard.js?v=3.43';
import {
  PARTS, DECK_MIN, DECK_MAX, GACHA_COST, GACHA_REFUND,
} from '../core/save.js';

/** 語の効果を 1 行にまとめる (ツールチップ用)。 */
function fxText(src, label) {
  const parts = [];
  for (const [k, v] of Object.entries(src || {})) {
    if (typeof v !== 'number' || Math.abs(v) < 0.01) continue;
    parts.push(`${label[k] || k}${v > 0 ? '+' : ''}${Math.round(v * 100) / 100}`);
  }
  return parts.length ? parts.join(' ') : '効果なし';
}

export class Menus {
  /** @param {{save:object, audio:object}} opt */
  constructor(opt) {
    this.opt = opt;
    this.save = opt.save;
    this.audio = opt.audio;

    this.title = $('#title');
    this.stages = $('#stages');
    this.stageList = $('#stageList');
    this.loadout = $('#loadout');
    this.loadoutList = $('#loadoutList');
    this.loadoutCount = $('#loadoutCount');
    this.loadoutGo = $('#loadoutGo');
    this.loadoutTitle = $('#loadoutTitle');
    this.loadoutSub = $('#loadoutSub');
    this.result = $('#result');
    this.resultStats = $('#resultStats');
    this.resultTitle = $('#resultTitle');
    this.resultSub = $('#resultSub');
    this.resultNext = $('#resultNext');
    this.resultWeapons = $('#resultWeapons');
    this.resultRank = $('#resultRank');
    this.rank = $('#rank');
    this.rankTabs = $('#rankTabs');
    this.rankStage = $('#rankStage');
    this.rankName = $('#rankName');
    this.rankList = $('#rankList');
    this.rankNote = $('#rankNote');
    this.howto = $('#howto');
    this.settings = $('#settings');
    this.dict = $('#dict');
    this.grow = $('#grow');
    this.growInk = $('#growInk');
    this.words = $('#words');
    this.wordsInk = $('#wordsInk');
    this.gachaBtn = $('#gachaBtn');
    this.gachaTenBtn = $('#gachaTenBtn');
    this.gachaResult = $('#gachaResult');
    // くじの幕。テストの最小 DOM には無いので、すべて null 安全に扱う。
    this.gachaVeil = $('#gachaVeil');
    this.gachaReels = $('#gachaReels');
    this.gachaReelSpans = this.gachaReels ? [...this.gachaReels.querySelectorAll('span')] : [];
    this.gachaCard = $('#gachaCard');
    this.gachaWord = $('#gachaWord');
    this.gachaCat = $('#gachaCat');
    this.gachaEff = $('#gachaEff');
    this.gachaLotList = $('#gachaLotList');
    this.gachaNote = $('#gachaNote');
    this.gachaKicker = $('#gachaKicker');
    this.gachaSeal = $('#gachaSeal');
    this.gachaNew = $('#gachaNew');
    this.gachaAgain = $('#gachaAgain');
    this.gachaClose = $('#gachaClose');
    this.gachaX = $('#gachaX');
    /** くじの演出中か。連打で二重に引かないための錠。 */
    this._gachaSpinning = false;
    /** リールに流す語のプール。 */
    this._gachaPool = null;
    /** リールの定期更新と、停止・開示のタイマー。 */
    this._gachaTimer = null;
    this._gachaTimers = [];
    /** 直近に引いた結果。幕を閉じたあとの一行に使う。 */
    this._lastGacha = null;
    this.growParts = $('#growParts');
    this.growTotal = $('#growTotal');
    this.growSelNote = $('#growSelNote');
    this.growWords = $('#growWords');
    this.growWordsNote = $('#growWordsNote');
    this.deckWords = $('#deckWords');
    this.deckCount = $('#deckCount');
    this.deckSelectAll = $('#deckSelectAll');
    this.deckDeselectAll = $('#deckDeselectAll');
    this.deckBack = $('#deckBack');
    /** 部位を組む土台。言葉鍛冶と同じ操作 (senpad.js) を使う。 */
    this.growUndo = $('#btnGrowUndo');
    this.growPad = new GrowPad(this);
    /**
     * タブを初めて開いたときの短い説明。
     * 長い説明はチュートリアルと遊び方に置き、タブには要点だけを残す。
     */
    this.tips = new Tips({ save: this.save, audio: this.audio });
    // チュートリアル。初回の 1 回だけ自動で出す (save.d.seenIntro)。
    // #tutorial が無い環境 (テストの最小 DOM) でも死なないように取っておく。
    this.story = $('#story');
    this.storyTitle = $('#storyTitle');
    this.storyChapter = $('#storyChapter');
    this.storyBody = $('#storyBody');
    this.storyGo = $('#storyGo');
    this.storySkip = $('#storySkip');
    this.resultStory = $('#resultStory');
    this._storyDone = null;
    this._storyStage = 1;
    this._storyReadonly = false;
    this.tutorial = $('#tutorial');
    this.tutStepEl = this.tutorial ? $('#tutStep') : null;
    this.tutSteps = this.tutorial ? [...this.tutorial.querySelectorAll('.tut-step')] : [];
    this.tutIdx = 0;


    /** 辞書。検索語と絞り込みカテゴリ。 */
    this.dictQuery = '';
    this.dictCat = 'all';
    /** タブを開く前に見えていた画面。バツで戻る先。 */
    this._tabFrom = null;

    /** @type {number[]} 選択中のステージ */
    this.picked = [];
    /** @type {number} いま選んでいるステージ */
    this.stageId = 1;
    /** デイリーチャレンジの日付 ('YYYY-MM-DD')。通常フローでは null。 */
    this.dailyDate = null;
    this.cb = {};

    this.bind();
  }

  bind() {
    const tap = () => this.audio?.resume?.();

    // 「はじめる」は、次に進むステージの武器選択へ直接入る。
    // ステージを選び直したいときは、すぐ下の「ステージ」から。
    $('#btnStart').addEventListener('click', () => { tap(); this.showLoadout(this.nextStageId()); });
    $('#btnDaily')?.addEventListener('click', () => { tap(); this.startDaily(); });
    $('#btnStages').addEventListener('click', () => { tap(); this.showStages(); });
    $('#btnHowto').addEventListener('click', () => { tap(); this.show('howto'); });
    $('#btnGrow').addEventListener('click', () => { tap(); this.show('grow'); });
    $('#btnWords').addEventListener('click', () => { tap(); this.show('words'); });
    // 言葉デッキの一括操作。
    this.deckSelectAll?.addEventListener('click', () => { tap(); this.selectAllDeck(); });
    this.deckDeselectAll?.addEventListener('click', () => { tap(); this.deselectAllDeck(); });
    this.deckBack?.addEventListener('click', () => { tap(); this.hideDeckBack(); this.closeTab('words'); });
    this.growUndo?.addEventListener('click', () => { tap(); this.growPad.undo(); });
    // 所持語の一覧は右の列の中でスクロールする。語はドラッグの起点なので
    // 指ではなぞれない。上下ボタンでも送れるようにしておく。
    $('#growWordsUp')?.addEventListener('click', () => { tap(); this.scrollWords(-1); });
    $('#growWordsDown')?.addEventListener('click', () => { tap(); this.scrollWords(1); });
    this.gachaBtn?.addEventListener('click', () => { tap(); this.startGacha(1); });
    this.gachaTenBtn?.addEventListener('click', () => { tap(); this.startGacha(10); });
    // 幕の中の操作。幕が無い最小 DOM ではすべて素通りする。
    this.gachaAgain?.addEventListener('click', () => { tap(); this.startGacha(this._gachaCount || 1); });
    this.gachaClose?.addEventListener('click', () => { tap(); this.closeGacha(); });
    this.gachaX?.addEventListener('click', () => { tap(); this.closeGacha(); });
    this.gachaVeil?.addEventListener('click', (e) => {
      // 幕の外 (背景) を押したときだけ閉じる。
      if (e.target === this.gachaVeil) this.closeGacha();
    });
    $('#btnDict').addEventListener('click', () => { tap(); this.show('dict'); });
    $('#btnSettings').addEventListener('click', () => { tap(); this.show('settings'); });

    // 各タブ右上の「?」。初回の説明をいつでも開き直せる。
    for (const b of document.querySelectorAll('[data-help]')) {
      b.addEventListener('click', () => { tap(); this.tips.open(b.dataset.help); });
    }

    this.dictSearch = $('#dictSearch');
    this.dictTabs = $('#dictTabs');
    this.dictList = $('#dictList');
    this.dictCount = $('#dictCount');
    this.dictSearch.addEventListener('input', () => {
      this.dictQuery = this.dictSearch.value.trim();
      this.renderDict();
    });
    this.dictSort = 'effect';
    // 語の一覧 (部位・デッキ・辞書) の並び替えボタン。3 か所で同じ形。
    this.growSort = 'effect';
    this.deckSort = 'effect';
    this.buildSortButtons('dictSort', 'dictSort', () => this.renderDictList());
    this.buildSortButtons('deckSort', 'deckSort', () => this.renderWords());
    this.buildSortButtons('growSort', 'growSort', () => this.growPad?.render());
    // 検索欄。部位の所持語と言葉デッキ (辞書はすでに上でつないでいる)。
    for (const [inputId, key, rerender] of [
      ['growSearch', 'growQuery', () => this.growPad?.render()],
      ['deckSearch', 'deckQuery', () => this.renderWords()],
    ]) {
      const input = $(`#${inputId}`);
      if (!input) continue;
      input.addEventListener('input', () => {
        this[key] = input.value.trim();
        rerender();
      });
    }

    for (const b of document.querySelectorAll('[data-close]')) {
      b.addEventListener('click', () => {
        tap();
        // チュートリアルは初回だけ。閉じたら以後は自動で出さない。
        if (b.dataset.close === 'tutorial' && this.save?.d) {
          this.save.d.seenIntro = true;
          this.save.save();
        }
        // ゲーム中の辞書は main.js が時間を戻すので、そちらに任せる。
        // 閉じたあと main.toggleDict が hide() を呼ぶので、
        // タイトル系の戻し先は hide('dict') 側で復元する。
        if (b.dataset.close === 'dict' && this.cb.onCloseDict) {
          this.cb.onCloseDict();
          return;
        }
        if (b.dataset.close === 'tutorial') {
          this.closeTutorial();
          return;
        }
        this.closeTab(b.dataset.close);
      });
    }

    $('#resultRetry').addEventListener('click', () => { tap(); this.cb.onRetry?.(); });
    $('#resultStages').addEventListener('click', () => { tap(); this.cb.onStages?.(); });
    this.resultNext.addEventListener('click', () => {
      tap();
      (this._resultHasNext ? this.cb.onNextStage : this.cb.onNext)?.();
    });

    // ── 共有 / ランキング ──
    $('#btnShareX')?.addEventListener('click', () => { tap(); this.shareResult('x'); });
    $('#btnShareCopy')?.addEventListener('click', () => { tap(); this.shareResult('copy'); });
    $('#btnShareNative')?.addEventListener('click', () => { tap(); this.shareResult('native'); });
    $('#btnShareCard')?.addEventListener('click', () => { tap(); this.downloadShareCard(); });
    $('#btnRank')?.addEventListener('click', () => { tap(); this.show('rank'); });
    this.rankName?.addEventListener('change', () => {
      this.save.data.playerName = this.rankName.value.trim().slice(0, 20);
      this.save.save();
    });
    this.rankStage?.addEventListener('change', () => this.renderRank());

    this.loadoutGo.addEventListener('click', () => { tap(); this.showStory(this.stageId, () => this.cb.onStart?.(this.picked.slice())); });
    $('#storyGo')?.addEventListener('click', () => { tap(); this.advanceStory(); });
    $('#storyBody')?.addEventListener('click', () => { tap(); this.advanceStory(); });
    $('#storySkip')?.addEventListener('click', () => { tap(); this.closeStory(true); });
    $('#storyClose')?.addEventListener('click', () => { tap(); this.closeStory(false); });

    // ── チュートリアル ──
    $('#btnTutorial')?.addEventListener('click', () => { tap(); this.show('tutorial'); });
    $('#tutNext')?.addEventListener('click', () => {
      tap();
      if (this.tutIdx >= this.tutSteps.length - 1) this.closeTutorial();
      else { this.tutIdx++; this.renderTutorialSteps(); }
    });
    $('#tutBack')?.addEventListener('click', () => {
      tap();
      if (this.tutIdx > 0) { this.tutIdx--; this.renderTutorialSteps(); }
    });

    // ボタン全体の小さな木の音。専用音がある操作でも、その下に薄く重なる。
    document.addEventListener('click', (e) => {
      if (!this.audio?.on || !this.audio?.uiSelect) return;
      if (e.target?.closest?.('.btn')) this.audio.uiSelect();
    }, { passive: true });
  }

  hideAll() {
    this.closeGacha();
    this.tips?.close();
    for (const k of ['title', 'stages', 'loadout', 'result', 'howto', 'settings', 'dict', 'grow', 'words', 'rank']) {
      if (this[k]) this[k].hidden = true;
    }
    // #tutorial は DOM ごと無い環境があるので、存在するときだけ伏せる。
    if (this.tutorial) this.tutorial.hidden = true;
    if (this.story) this.story.hidden = true;
  }

  /** 辞書を閉じる。ゲーム中は main.js 側で時間を戻す。 */
  hide(name) {
    if (name === 'grow') this.closeGacha();
    // そのタブの説明を重ねているなら、タブを閉じるときに一緒に閉じる。
    if (this.tips?.isOpen() && this.tips.key === name) this.tips.close();
    const wasOpen = this[name] && !this[name].hidden;
    this[name].hidden = true;
    if (wasOpen) this.audio?.uiClose?.();
    if (name === 'dict') {
      this.dictSearch.value = '';
      this.dictQuery = '';
      const back = this._tabFrom;
      this._tabFrom = null;
      if (back === 'pause') this.cb.onCloseTabFromPause?.();
      else if (back && back !== name && this[back]) this[back].hidden = false;
    }
  }

  show(name) {
    // タブ系 (遊び方/書庫/辞書/設定) を開くときは、下に見えている画面を覚える。
    if (['howto', 'dict', 'settings', 'grow', 'words', 'tutorial'].includes(name)) {
      const base = ['title', 'stages', 'loadout', 'result']
        .find((k) => !this[k].hidden)
        || (this.tutorial && !this.tutorial.hidden ? 'tutorial' : null);
      this._tabFrom = base || null;
    } else {
      this._tabFrom = null;
    }
    this.hideAll();
    this[name].hidden = false;
    this.audio?.uiOpen?.();
    if (name === 'title') this.renderTitle();
    if (name === 'settings') this.renderSettings();
    if (name === 'dict') this.renderDict();
    if (name === 'grow') { this.growPad.reset(); this.renderGrow(); }
    if (name === 'words') this.renderWords();
    if (name === 'tutorial') this.renderTutorial();
    if (name === 'rank') this.renderRank();
    // 初めて開いたタブだけ、短い説明を重ねる。
    this.tips.maybe(name);
  }

  /** Menus の外 (言葉鍛冶) から、初回の説明を出す。 */
  showTip(key) { return this.tips.maybe(key); }

  isVisible(name) {
    return !!this[name] && !this[name].hidden;
  }

  back() {
    if (this.story && !this.story.hidden) { this.closeStory(this._storyReadonly); return true; }
    if (this.tips?.isOpen()) { this.tips.close(); return true; }
    if (this.gachaVeil && !this.gachaVeil.hidden) { this.closeGacha(); return true; }
    if (this.tutorial && !this.tutorial.hidden) { this.closeTutorial(); return true; }
    for (const name of ['howto', 'settings', 'grow', 'words', 'rank']) {
      if (!this[name].hidden) { this.closeTab(name); return true; }
    }
    if (!this.dict.hidden) { this.cb.onCloseDict?.(); return true; }
    if (!this.loadout.hidden) { this.showStages(); return true; }
    if (!this.stages.hidden) { this.show('title'); return true; }
    return false;
  }

  closeTab(name) {
    const back = this._tabFrom;
    this._tabFrom = null;
    this.hide(name);
    if (back === 'pause') { this.cb.onCloseTabFromPause?.(); return; }
    if (back && this[back]) this[back].hidden = false;
    else this.show('title');
  }

  showFromPause(name) {
    if (!this[name]) return;
    this._tabFrom = 'pause';
    this.hideAll();
    this[name].hidden = false;
    this.audio?.uiOpen?.();
    if (name === 'settings') this.renderSettings();
    this.tips.maybe(name);
  }

  // ── チュートリアル ─────────────────────────────────────────────────────────

  /** 開くときは最初の 1 枚目から。 */
  renderTutorial() {
    this.tutIdx = 0;
    this.renderTutorialSteps();
  }

  /** いまの歩みに合わせて枚とボタンを整える。 */
  renderTutorialSteps() {
    if (!this.tutorial) return;
    const last = this.tutSteps.length - 1;
    this.tutSteps.forEach((s, i) => s.classList.toggle('is-on', i === this.tutIdx));
    if (this.tutStepEl) this.tutStepEl.textContent = String(this.tutIdx + 1) + ' / ' + String(this.tutSteps.length);
    const back = $('#tutBack');
    const next = $('#tutNext');
    if (back) back.disabled = this.tutIdx <= 0;
    if (next) next.textContent = this.tutIdx >= last ? 'とじる' : 'つぎへ';
  }

  /** 最後まで進んだ (または途中で閉じた)。以後は自動で出さない。 */
  closeTutorial() {
    if (!this.tutorial) return;
    if (this.save?.d) { this.save.d.seenIntro = true; this.save.save(); }
    const back = this._tabFrom;
    this._tabFrom = null;
    this.hide('tutorial');
    if (back && back !== 'tutorial') this[back].hidden = false;
    else this.show('title');
  }


  // ── 部位強化 (言葉くじ・部位・言葉デッキ) ──────────────────────────────
  //
  // 部位は 1 文として数える (武器と同じ仕組み)。**10 文字まで**、語の数は自由。
  // 語の直後に **接続詞** が選べる。接続詞はその語のプール (送り仮名) だけ。
  // 組む操作は GrowPad (senpad.js) — 戦闘中の言葉鍛冶と同じ実装。


  /** 能力の差分を 1 行のチップにする (「体力 +25」など)。 */
  effectChips(rows, cls = 'eff') {
    return rows.map((r) => el('span', { class: `${cls} up`, title: r.label + ' ' + r.text },
      el('i', {}, r.label), r.text));
  }

  // ── 語の一覧の検索と並び替え (部位・デッキ・辞書で共通) ─────────────────

  /** 語の効果を文字にしたもの (検索用)。語そのものの名前も含む。 */
  wordEffectText(text) {
    const info = WORDS[text];
    if (!info) return '';
    const lines = Menus.fxLine(info);
    const cat = CATEGORIES[info.cat];
    return [text, cat?.name || '', ...lines].join(' ');
  }

  /** 語の効果の合計 (並び替え用のざっくりした強さ)。 */
  wordEffectTotal(text) {
    const info = WORDS[text];
    if (!info) return 0;
    let sum = 0;
    for (const v of Object.values(info.fx || {})) {
      if (typeof v === 'number') sum += Math.abs(v);
    }
    for (const v of Object.values(info.player || {})) {
      if (typeof v === 'number') sum += Math.abs(v);
    }
    return sum;
  }

  /**
   * 語の一覧を 3 種の並びで整える。
   *   effect … 効果の合計が大きい順 (同じなら名前順)
   *   name   … 五十音順
   *   rank   … レアリティ (ランク) の高い順
   * @param {string[]} list
   * @param {string} key effect | name | rank
   * @param {(text:string)=>number} rankFn 語のランク段階 (0..4)
   */
  sortWords(list, key, rankFn) {
    const rows = [...list];
    if (key === 'name') {
      rows.sort((a, b) => a.localeCompare(b, 'ja'));
    } else if (key === 'rank') {
      rows.sort((a, b) => (rankFn(b) - rankFn(a))
        || this.wordEffectTotal(b) - this.wordEffectTotal(a)
        || a.localeCompare(b, 'ja'));
    } else {
      // 効果順 (既定)。語そのものが体に効く語 (p.) も先に来る。
      rows.sort((a, b) => this.wordEffectTotal(b) - this.wordEffectTotal(a)
        || a.localeCompare(b, 'ja'));
    }
    return rows;
  }

  /** 並び替えの 3 択 (効果 / 名前 / レア度) を小さなボタンで作る。 */
  buildSortButtons(containerId, stateKey, rerender) {
    const box = document.getElementById(containerId);
    if (!box) return;
    clear(box);
    const opts = [
      ['effect', '効果'],
      ['name', '名前'],
      ['rank', 'レア度'],
    ];
    for (const [key, label] of opts) {
      const b = el('button', {
        class: 'btn word-sort' + (this[stateKey] === key ? ' on' : ''),
        type: 'button',
        title: `${label}順で並べる`,
      }, label);
      b.addEventListener('click', () => {
        this.audio?.tap?.();
        this[stateKey] = key;
        // 押した瞬間にだけ class を付け替える (全体を描き直さない)。
        for (const sib of box.querySelectorAll('.word-sort')) sib.classList.remove('on');
        b.classList.add('on');
        rerender();
      });
      box.append(b);
    }
  }

  /**
   * 語のランクは **色だけ** で示す (札の文字は出さない)。
   * 色は語のボタン自身に付く (.grow-word.rk0〜.rk4)。
   * ランク名と段階はツールチップで補う。
   */
  rankTip(text) {
    const r = this.save.rankOf(text);
    const i = this.save.rankIndex(text);
    return `ランク: ${r.name} (効果 ×${r.mul.toFixed(2)})`
      + (i < 4 ? '\n同じ語をもう一度くじで引くと上がる' : '\n最上位');
  }



  /**
   * 部位の評価。**何がどれだけ変わるか** を必ず数字で出す。
   * 語そのものが武器用で効かない場合は、そう言い切る。
   */
  renderGrowPartNote(part, words) {
    if (!words.length) {
      return el('div', { class: 'grow-part-note empty' });
    }
    const p = evaluatePart(words);
    const effects = partEffectRows(this.save.partEntries(), part.id);
    const box = el('div', { class: 'grow-part-note ' + (p.valid ? p.ev.grade : 'bad') });

    if (!p.valid) {
      box.append(el('b', {}, '不成文 — 効果なし'));
      box.append(el('span', {}, p.reasonText || '文になっていない'));
      const fix = partConnChoices(words, words.length - 1).filter((c) => c.valid);
      box.append(el('span', { class: 'grow-part-fix' },
        fix.length
          ? `直すなら「${words[words.length - 1].text}」に ${fix.slice(0, 4).map((c) => c.text).join(' / ')} を付ける`
          : 'この並びでは文にならない — 語を入れ替える (送り仮名はその語のものしか付かない)'));
      return box;
    }

    // 文面は行のチップがそのまま見せるので、ここでは grade と数字だけ。
    const head = el('div', { class: 'grow-part-head' },
      el('span', { class: `grow-part-grade grade-${p.ev.grade}` }, p.gradeInfo?.name || ''),
      el('span', {}, `文の力 ${p.power.toFixed(2)}`),
      el('span', {}, `効き ×${p.gain.toFixed(2)}`),
      p.idiom ? el('span', { class: 'grow-part-idiom' }, `熟語「${p.idiom.name}」`) : null,
    );
    box.append(head);

    if (effects.length) {
      box.append(el('div', { class: 'grow-part-eff' }, ...this.effectChips(effects)));
    } else if (words.length < 2) {
      // 1 語だけの部位。文の力は 1.00 なので、語そのものが体に効かないと何も起きない。
      box.append(el('div', { class: 'grow-part-eff none' },
        `この語は${part.name}では働かない — 意味の合う部位に入れるか、もう 1 語足して文にする`));
    } else {
      box.append(el('div', { class: 'grow-part-eff none' },
        `文は成っているが、この語は${part.name}では働かない — 意味の合う部位か、別の語に入れ替える`));
    }
    return box;
  }

  /** 所持語の一覧を 1 画面ぶん送る (指でも下の語まで届くように)。 */
  scrollWords(dir) {
    const box = this.growWords;
    if (!box) return;
    const step = Math.max(72, Math.round((box.clientHeight || 0) * 0.8));
    box.scrollTop = Math.max(0, (box.scrollTop || 0) + dir * step);
  }

  renderGrow() {
    const save = this.save;
    if (this.growInk) this.growInk.textContent = String(save.ink);

    // 全部位の合計。ここだけ見れば「今どう強くなっているか」が分かる。
    if (this.growTotal) {
      const rows = partTotalRows(save.partEntries());
      clear(this.growTotal);
      this.growTotal.append(el('span', { class: 'grow-total-label' }, '部位の合計'));
      if (!rows.length) {
        this.growTotal.append(el('span', { class: 'grow-total-none' },
          'まだ効いていない — 語を入れて文を成らせると体が強くなる'));
      } else {
        this.growTotal.append(el('span', { class: 'grow-total-eff' }, ...this.effectChips(rows, 'eff big')));
      }
      const broken = save.partEntries().filter((x) => {
        const w = x.words.filter(Boolean);
        return w.length && !evaluatePart(w).valid;
      }).length;
      if (broken) {
        this.growTotal.append(el('span', { class: 'grow-total-warn' }, `不成文の部位 ${broken} つ (効果なし)`));
      }
    }

    // 部位 7 行と所持語は GrowPad が描く。組む操作は言葉鍛冶と同じ土台
    // (senpad.js) なので、タップ・ドラッグ・接続詞・戻すがすべて同じ。
    this.growPad.render();
  }

  // ── 言葉 (くじ・デッキ) ──────────────────────────────────────────────────
  // 言葉くじと言葉デッキは部位強化から分けて、独立したタブにした。
  // 部位に入れる語を選ぶ一覧 (所持語) は強化タブに残している。
  renderWords() {
    const save = this.save;
    this.hideDeckBack();
    if (this.wordsInk) this.wordsInk.textContent = String(save.ink);
    if (this.gachaBtn) {
      this.gachaBtn.textContent = `引く (${GACHA_COST} 言玉)`;
      this.gachaBtn.classList.toggle('off', save.ink < GACHA_COST);
    }
    if (this.gachaTenBtn) {
      this.gachaTenBtn.textContent = `十連くじ (${GACHA_COST * 10} 言玉)`;
      this.gachaTenBtn.disabled = false;
      this.gachaTenBtn.classList.toggle('off', save.ink < GACHA_COST * 10);
    }

    // 言葉デッキ。押すと出し入れ。戦闘開始時の語彙になる。
    // 検索と並び替え (効果 / 名前 / レア度) に従う。
    const maxLabel = Number.isFinite(DECK_MAX) ? `${DECK_MAX}` : '∞';
    if (this.deckCount) this.deckCount.textContent = `${save.deck.length} / ${maxLabel} 語 (最低 ${DECK_MIN})`;
    if (!this.deckWords) return;
    const dq = (this.deckQuery || '').trim();
    const pool = save.collection.filter((t) => !dq || t.includes(dq)
      || (this.wordEffectText(t) || '').includes(dq));
    const rows = this.sortWords(pool, this.deckSort || 'effect', (t) => save.rankIndex(t));
    clear(this.deckWords);
    if (!rows.length) {
      this.deckWords.append(el('div', { class: 'grow-words-empty' }, '見つからなかった。'));
    }
    for (const t of rows) {
      const inDeck = save.inDeck(t);
      const info = WORDS[t];
      const cat = CATEGORIES[info?.cat] || CATEGORIES.modifier;
      const b = el('button', {
        class: 'pword deck-pword' + (inDeck ? ' in' : ''),
        style: { borderColor: cat.color },
        type: 'button',
        disabled: inDeck && save.deck.length <= DECK_MIN,
        title: (inDeck ? (save.deck.length <= DECK_MIN ? `最低 ${DECK_MIN} 語を保つため外せない` : 'デッキに入っている — 押すと外れる') : '押すとデッキに入る')
          + `\n${this.rankTip(t)}\n${this.wordEffectText(t)}`,
      }, el('span', {}, (inDeck ? '✓ ' : '') + t));
      const rk = save.rankOf(t);
      if (save.rankIndex(t) > 0 && rk) {
        b.append(el('span', {
          class: 'pword-rank', style: { backgroundColor: rk.color },
          title: `ランク ${rk.name}`,
        }, ''));
      }
      b.addEventListener('click', () => {
        save.toggleDeck(t);
        this.audio?.tap?.();
        this.renderWords();
      });
      this.deckWords.append(b);
    }
  }

  // 言葉デッキの一括選択 / 解除。
  selectAllDeck() {
    const save = this.save;
    for (const t of save.collection) {
      if (!save.inDeck(t) && save.deck.length < DECK_MAX) save.toggleDeck(t);
    }
    this.showDeckBack();
    this.renderWords();
  }
  deselectAllDeck() {
    const save = this.save;
    // 最低 DECK_MIN 語は残す。
    while (save.deck.length > DECK_MIN) {
      const t = save.deck[save.deck.length - 1];
      save.toggleDeck(t);
      if (save.deck.length >= DECK_MIN && save.inDeck(t)) break;
    }
    this.showDeckBack();
    this.renderWords();
  }
  showDeckBack() {
    if (this.deckBack) this.deckBack.hidden = false;
  }
  hideDeckBack() {
    if (this.deckBack) this.deckBack.hidden = true;
  }

  // ── 言葉くじの演出 ──────────────────────────────────────────────────────
  //
  // 抽選そのものは save.drawGacha() が一瞬で終わる。ここで遅らせるのは
  // 「見せ方」だけ。途中で幕を閉じても、引いた語と払った言玉は残る。

  /** リールに流す短い語。1 回だけ作って使い回す。 */
  _reelPoolWords() {
    if (this._gachaPool) return this._gachaPool;
    const pool = [];
    for (const t of Object.keys(WORDS)) {
      if (CONNECTOR_SET.has(t)) continue;
      if ([...t].length <= 2) pool.push(t);
    }
    this._gachaPool = pool;
    return pool;
  }

  /** 幕が用意されているか。無ければ従来の一行表示だけで動く。 */
  _hasGachaStage() {
    return !!(this.gachaVeil && this.gachaWord);
  }

  /** くじを引く。言玉はここで払い、演出だけを遅らせる。 */
  startGacha(count = 1) {
    if (this._gachaSpinning) return;
    count = count === 10 ? 10 : 1;
    const r = count === 10 ? this.save.drawGachaTen() : this.save.drawGacha();
    if (!r.ok) {
      const msg = r.reason === 'ink'
        ? `言玉が足りない — ${GACHA_COST * count} 言玉必要`
        : '引けなかった — 語の抽選に失敗した';
      if (this.gachaResult) this.gachaResult.textContent = msg;
      if (this._hasGachaStage() && !this.gachaVeil.hidden) {
        if (this.gachaNote) this.gachaNote.textContent = msg;
        this._denyGacha(this.gachaAgain);
      } else {
        if (this.gachaResult) {
          this.gachaResult.textContent = msg;
          this._pulseResult();
        }
        this._denyGacha(this.gachaBtn);
      }
      this.audio?.broken?.();
      return;
    }

    // 先に結果を確定し、言玉と所持語の表示を更新してから幕を開く。
    if (count === 10 && (!Array.isArray(r.results) || r.results.length !== 10)) {
      throw new Error('十連くじの結果が10件ではありません');
    }
    this._lastGacha = r;
    this._gachaCount = count;
    this.renderGrow();
    if (!this._hasGachaStage()) {
      this._showGachaSummary(r);
      this.audio?.gachaReveal?.(!!r.dup);
      return;
    }
    this._openGacha(r);
  }

  _openGacha(r) {
    this._clearGachaTimers();
    this._gachaSpinning = true;
    const v = this.gachaVeil;
    v.hidden = false;
    v.classList.remove('is-revealed', 'gacha-deny');
    v.classList.add('is-spinning');
    this.gachaReels?.classList.add('spinning');
    if (this.gachaAgain) this.gachaAgain.disabled = true;
    if (this.gachaNote) this.gachaNote.textContent = '言玉が舞う — どの語が出るか';
    // 開くまではカードの中身を読み上げない。
    this.gachaCard?.setAttribute?.('aria-hidden', 'true');
    this.gachaClose?.focus?.({ preventScroll: true });

    // リールの目を 55ms ごとに差し替える。
    this._gachaTicks = 0;
    this._reelTick();
    this._gachaTimer = setInterval(() => this._reelTick(), 55);

    if (this._prefersReduced()) {
      // 動きを抑える設定なら、回さずにすぐ開示する。
      this._gachaDelay(() => this._finishGacha(r, true), 60);
      return;
    }

    this.audio?.gachaSpin?.();
    // 3 列が少しずつ止まる。音だけ先に鳴らして「止まる予感」を作る。
    this._gachaDelay(() => this.audio?.gachaLock?.(0), 720);
    this._gachaDelay(() => this.audio?.gachaLock?.(1), 880);
    this._gachaDelay(() => this._finishGacha(r), 1080);
  }

  /** リールの目を差し替える。 */
  _reelTick() {
    const pool = this._reelPoolWords();
    if (!pool.length) return;
    for (const s of this.gachaReelSpans) {
      s.textContent = pool[(Math.random() * pool.length) | 0];
    }
    // 流れる音は控えめに。4 目ごとに 1 回。
    if ((this._gachaTicks++ % 4) === 0) this.audio?.gachaTick?.(this._gachaTicks >> 2);
  }

  /** リールを止め、少し溜めてからカードを開く。 */
  _finishGacha(r, instant = false) {
    if (this._gachaTimer != null) {
      clearInterval(this._gachaTimer);
      this._gachaTimer = null;
    }
    this.gachaReels?.classList.remove('spinning');
    // 止まった瞬間、真ん中の列に結果の語を残す。
    if (this.gachaReelSpans[1]) this.gachaReelSpans[1].textContent = r.results?.length > 1 ? '十' : (r.word || r.results?.[0]?.word || '籤');
    if (!instant) this.audio?.gachaLock?.(2);
    this._setGachaCard(r);
    this._gachaDelay(() => this._revealGacha(r), instant ? 40 : 260);
  }

  /** カードの中身を結果で埋める。 */
  _setGachaCard(r) {
    const batch = r.results?.length > 1 ? r.results : null;
    if (this.gachaLotList) {
      this.gachaLotList.hidden = !batch;
      while (this.gachaLotList.firstChild) this.gachaLotList.removeChild(this.gachaLotList.firstChild);
      if (batch) {
        for (const [i, result] of batch.entries()) {
          const item = document.createElement('div');
          item.className = `gacha-lot-item${result.dup ? ' duplicate' : ''}`;
          const number = document.createElement('span');
          number.className = 'gacha-lot-number';
          number.textContent = String(i + 1).padStart(2, '0');
          const word = document.createElement('b');
          word.textContent = result.word;
          const kind = document.createElement('i');
          kind.textContent = result.dup ? '重複' : '新規';
          item.appendChild(number);
          item.appendChild(word);
          item.appendChild(kind);
          this.gachaLotList.appendChild(item);
        }
      }
    }
    this.gachaCard?.classList.toggle('gacha-card-ten', !!batch);
    const singleFields = [this.gachaWord, this.gachaCat, this.gachaEff, this.gachaSeal, this.gachaNew];
    for (const field of singleFields) if (field) field.hidden = !!batch;
    const shownResult = batch ? r.results[0] : r;
    const info = WORDS[shownResult.word] || {};
    const cat = CATEGORIES[info.cat] || null;
    if (this.gachaWord) this.gachaWord.textContent = shownResult.word;
    if (this.gachaCat) {
      this.gachaCat.textContent = cat ? cat.name : '';
      this.gachaCat.hidden = !!batch || !cat;
    }
    if (this.gachaCard?.style?.setProperty) {
      this.gachaCard.style.setProperty('--cat', cat?.color || '#e0482d');
    }
    if (this.gachaEff) {
      const fx = fxText(info.fx, FX_LABEL);
      const body = info.player ? `体 ${fxText(info.player, PS_LABEL)}` : '';
      const eff = [fx, body].filter((x) => x && x !== '効果なし').join(' / ');
      this.gachaEff.textContent = eff || '効果なし — 文にすると力になる';
      this.gachaEff.hidden = !!batch;
    }
    if (this.gachaSeal) this.gachaSeal.textContent = shownResult.dup ? '重' : '新';
    if (this.gachaSeal) this.gachaSeal.hidden = !!batch;
    if (this.gachaNew) this.gachaNew.hidden = !!batch || !!shownResult.dup;
  }

  /** カードを開く。ここで初めて結果を音と文字で知らせる。 */
  _revealGacha(r) {
    this._gachaSpinning = false;
    const v = this.gachaVeil;
    if (!v) return;
    v.classList.remove('is-spinning');
    v.classList.add('is-revealed');
    this.gachaCard?.removeAttribute?.('aria-hidden');
    if (this.gachaAgain) this.gachaAgain.disabled = false;
    const batch = r.results?.length > 1 ? r.results : null;
    const result = batch ? null : (r.results?.[0] || r);
    if (this.gachaNote) {
      if (batch) {
        const duplicates = batch.filter((item) => item.dup).length;
        this.gachaNote.textContent = `十連くじ完了 — 新規 ${batch.length - duplicates} 語、重複 ${duplicates} 語。言玉は残り ${r.ink}。`;
      } else {
        this.gachaNote.textContent = result.dup
          ? (result.rankUp
            ? `すでに持っている語だった — ランクが「${result.rankName}」に上がった。言玉は残り ${r.ink}。`
            : `すでに最上位 (${result.rankName}) だった。言玉が ${GACHA_REFUND} 戻り、残り ${r.ink}。`)
          : `新しい語を引いた (コモン)。部位に入れるか、デッキに加えよう。言玉は残り ${r.ink}。`;
      }
    }
    this.audio?.gachaReveal?.(batch ? batch.every((item) => item.dup) : !!result.dup);
    // 新しい語のときだけ、開いたあとにきらめきを重ねる。
    if (batch ? batch.some((item) => !item.dup) : !result.dup) this.audio?.gachaShine?.();
    this.gachaAgain?.focus?.({ preventScroll: true });
  }

  /** 幕を閉じ、直近の結果を一行で残す。 */
  closeGacha() {
    if (!this.gachaVeil) return;
    const wasOpen = !this.gachaVeil.hidden;
    this._clearGachaTimers();
    this._gachaSpinning = false;
    this.gachaVeil.hidden = true;
    this.gachaVeil.classList.remove('is-spinning', 'is-revealed', 'gacha-deny');
    this.gachaReels?.classList.remove('spinning');
    this.gachaCard?.classList.remove('gacha-card-ten');
    if (this.gachaLotList) {
      this.gachaLotList.hidden = true;
      while (this.gachaLotList.firstChild) this.gachaLotList.removeChild(this.gachaLotList.firstChild);
    }
    for (const field of [this.gachaWord, this.gachaCat, this.gachaEff, this.gachaSeal, this.gachaNew]) if (field) field.hidden = false;
    if (this.gachaAgain) this.gachaAgain.disabled = false;
    if (!wasOpen) return;
    if (this._lastGacha) this._showGachaSummary(this._lastGacha);
    // 閉じたあとは元の「引く」へ戻す。画面ごと閉じた場合は触らない。
    if (this.grow && !this.grow.hidden) this.gachaBtn?.focus?.({ preventScroll: true });
  }

  /** 幕の外に残す一行。幕が無い環境の結果表示も兼ねる。 */
  _showGachaSummary(r) {
    if (!this.gachaResult || !r) return;
    if (r.results?.length > 1) {
      const duplicates = r.results.filter((result) => result.dup).length;
      this.gachaResult.textContent = `十連くじ: 新規 ${r.results.length - duplicates} 語 / 重複 ${duplicates} 語`;
    } else {
      const result = r.results?.[0] || r;
      this.gachaResult.textContent = result.dup
        ? (result.rankUp
          ? `「${result.word}」— ランク「${result.rankName}」に上がった！`
          : `「${result.word}」— 最上位 (${GACHA_REFUND} 言玉戻った)`)
        : `「${result.word}」を手に入れた (コモン)！`;
    }
    this._pulseResult();
  }

  _pulseResult() {
    const n = this.gachaResult;
    if (!n) return;
    n.classList.remove('gacha-reveal');
    void n.offsetWidth;
    n.classList.add('gacha-reveal');
  }

  /** 言玉不足のとき、押したボタンを短く震わせる。 */
  _denyGacha(node) {
    if (!node) return;
    node.classList.remove('gacha-deny');
    void node.offsetWidth;
    node.classList.add('gacha-deny');
    setTimeout(() => node.classList.remove('gacha-deny'), 420);
  }

  _gachaDelay(fn, ms) {
    const id = setTimeout(() => {
      const i = this._gachaTimers.indexOf(id);
      if (i >= 0) this._gachaTimers.splice(i, 1);
      fn();
    }, ms);
    this._gachaTimers.push(id);
    return id;
  }

  _clearGachaTimers() {
    if (this._gachaTimer != null) {
      clearInterval(this._gachaTimer);
      this._gachaTimer = null;
    }
    for (const id of this._gachaTimers) clearTimeout(id);
    this._gachaTimers.length = 0;
  }

  _prefersReduced() {
    try {
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch {
      return false;
    }
  }

  // ── 物語 ──────────────────────────────────────────────────────────────
  showStory(stageId, onDone = null, opts = {}) {
    const data = storyFor(stageId);
    this._storyDone = onDone;
    this._storyStage = stageId;
    this._storyReadonly = !!opts.readonly;
    if (!this.story || !data) {
      const f = this._storyDone; this._storyDone = null; f?.();
      return false;
    }
    this.hideAll();
    this.story.hidden = false;
    const st = STAGES.find((s) => s.id === stageId);
    if (this.storyTitle) this.storyTitle.textContent = data.title;
    if (this.storyChapter) {
      this.storyChapter.textContent = `${data.chapter ? data.chapter.name + ' ・ ' : ''}第 ${stageId} 戦${st ? ' ・ ' + st.name : ''}`;
    }
    this._storyLines = data.lines;
    this._storyPage = 0;
    const scene = $('#storyScene');
    if (scene) scene.dataset.chapter = data.chapter ? data.chapter.id : '';
    this.renderStoryPage();
    if (this.storySkip) this.storySkip.hidden = this._storyReadonly;
    this.audio?.uiOpen?.();
    return true;
  }

  renderStoryPage() {
    const lines = this._storyLines || [];
    const page = Math.min(this._storyPage || 0, Math.max(0, lines.length - 1));
    this._storyPage = page;
    if (this.storyBody) {
      clear(this.storyBody);
      const line = lines[page] || '';
      const quoted = line.includes('「');
      this.storyBody.append(el('p', { class: 'story-line' + (quoted ? ' story-dialogue' : '') }, line));
    }
    const dots = $('#storyDots');
    if (dots) {
      clear(dots);
      lines.forEach((_, i) => dots.append(el('span', { class: 'story-dot' + (i === page ? ' on' : '') })));
    }
    const last = page >= lines.length - 1;
    if (this.storyGo) {
      this.storyGo.textContent = last ? (this._storyReadonly ? 'とじる' : '出発する') : 'つぎへ';
    }
  }

  advanceStory() {
    const lines = this._storyLines || [];
    if ((this._storyPage || 0) < lines.length - 1) {
      this._storyPage++;
      this.renderStoryPage();
      return;
    }
    this.closeStory(true);
  }

  closeStory(proceed) {
    if (!this.story) return;
    this.story.hidden = true;
    const done = this._storyDone;
    const readonly = this._storyReadonly;
    const stageId = this._storyStage;
    this._storyDone = null;
    this._storyReadonly = false;
    if (readonly) { this.showStages(); return; }
    if (proceed) { done?.(); return; }
    this.showLoadout(stageId);
  }

  // ── デイリーチャレンジ ────────────────────────────────────────────────
  /** 今日の挑戦を開始する。日付シードで全員同じステージ・同じ展開。 */
  startDaily() {
    const date = todayJST();
    this.dailyDate = date;
    this.showLoadout(dailyStageId(date, STAGES.length), { daily: true });
  }

  // ── タイトル ────────────────────────────────────────────────────────────
  /** 次に挑むステージ。まだクリアしていない、いちばん小さい番号。 */
  nextStageId() {
    const max = this.save.maxStage;
    for (const st of STAGES) {
      if (st.id <= max && !this.save.isCleared(st.id)) return st.id;
    }
    return Math.max(1, Math.min(max, STAGES.length));
  }

  renderTitle() {
    this.dailyDate = null;
    const d = this.save.d;
    // 主ボタンは「つづきから」。どこへ続くかを、ボタンのすぐ下に書く。
    const nextId = this.nextStageId();
    const nextSt = STAGES.find((s) => s.id === nextId);
    const progressed = d.clearedStages.length > 0 || this.save.maxStage > 1;
    const startBtn = $('#btnStart');
    if (startBtn) startBtn.textContent = '出発';
    const startNote = $('#startNote');
    if (startNote) {
      startNote.textContent = nextSt ? `第 ${nextId} 戦・${nextSt.name}` : '';
    }
    // 今日の挑戦ボタンに、その日の日付とステージを見せておく。
    const dailyBtn = $('#btnDaily');
    if (dailyBtn) {
      const date = todayJST();
      const st = STAGES.find((s) => s.id === dailyStageId(date, STAGES.length));
      dailyBtn.textContent = `今日の文　${date.slice(5).replace('-', '/')}・第 ${st ? st.id : 1} 戦`;
    }
    const dailyNote = $('#dailyNote');
    if (dailyNote) dailyNote.textContent = '毎日0時 (JST) に更新。全員が同じステージ・同じ単語で挑む。';
    const unlock = $('#titleUnlock');
    if (unlock) {
      const words = this.save.collection?.length || 0;
      unlock.textContent = `解放　語彙 ${words} 語 ／ 第 ${this.save.maxStage} 戦まで ／ クリア ${d.clearedStages.length} 戦`;
    }
    const rec = document.querySelector('.title-record');
    if (rec) rec.hidden = !(d.totalRuns > 0);
    $('#recBest').textContent = fmtNum(d.bestScore);
    $('#recClear').textContent = String(d.clearedStages.length);
    $('#recKills').textContent = fmtNum(d.totalKills);
    $('#recRuns').textContent = String(d.totalRuns);
    const broken = $('#recBroken');
    if (broken) broken.textContent = fmtNum(d.totalBroken || 0);
    // タイトルの 1 回目でチュートリアルを出す。閉じた瞬間に seenIntro が立つ。
    if (this.tutorial && this.save?.d && !this.save.d.seenIntro) this.show('tutorial');
  }

  // ── ステージ選択 ────────────────────────────────────────────────────────
  showStages() {
    this.dailyDate = null;
    this._tabFrom = null;
    this.renderStages();
    this.hideAll();
    this.stages.hidden = false;
    // 前回のスクロール位置を持ち越さない。次に進む 1 枚が見える位置へ送るが、
    // 一覧の先頭に張り付けると第 1 戦が画面外へ消えて現在地が分からなくなる。
    // 前の戦も見えるよう、次カードを画面の少し下寄りに置く。
    this.stageList.scrollTop = 0;
    const card = this._nextCard;
    if (card && this.stageList.scrollHeight > this.stageList.clientHeight + 4) {
      const go = () => {
        const list = this.stageList;
        const lr = list.getBoundingClientRect();
        const cr = card.getBoundingClientRect();
        // 先頭から全部見えているなら動かさない。
        if (cr.top >= lr.top && cr.bottom <= lr.bottom) return;
        // 次カード全体が見える最小限だけ送る。前の戦が最大限残る。
        list.scrollTop = Math.max(0,
          list.scrollTop + (cr.bottom - lr.bottom) + 8);
        // 送った先で上端のカードが半分だけ切れて見える状態にしない。
        // 上端に跨る要素があれば、その下端まで送って次の要素の頭を
        // 一覧の上端に合わせる (次カードは上に寄るだけで見えたまま)。
        const lr2 = list.getBoundingClientRect();
        for (const child of list.children) {
          const r = child.getBoundingClientRect();
          if (r.top < lr2.top - 1 && r.bottom > lr2.top + 1) {
            list.scrollTop += (r.bottom - lr2.top) + 10;
            break;
          }
        }
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(go);
      else go();
    }
  }

  renderStages() {
    const list = this.stageList;
    clear(list);
    const maxStage = this.save.maxStage;
    const nextId = this.nextStageId();
    this._nextCard = null;

    for (const st of STAGES) {
      const locked = st.id > maxStage;
      const cleared = this.save.isCleared(st.id);
      const boss = st.boss ? ENEMIES[st.boss] : null;
      const ch = chapterFor(st.id);
      if (ch && st.id === ch.from) {
        list.append(el('div', { class: 'stage-chapter' }, `${ch.name}（${ch.from}〜${ch.to}戦）`));
      }
      const story = storyFor(st.id);
      const isNext = !locked && !cleared && st.id === nextId;
      const m = Math.floor(st.time / 60);
      const s = String(st.time % 60).padStart(2, '0');

      const tags = el('div', { class: 'stage-tags' },
        el('span', { class: 'tag' }, `${m}分${s}秒`),
        boss ? el('span', { class: 'tag boss' }, boss.name) : null,
      );
      const card = el('div', {
        class: 'stage-card'
          + (locked ? ' locked' : '')
          + (cleared ? ' cleared' : '')
          + (isNext ? ' next' : ''),
      },
        locked ? null : el('button', {
          class: 'stage-hit', type: 'button',
          'aria-label': `第 ${st.id} 戦・${st.name} を選ぶ`,
        }),
        el('span', { class: 'stage-badge' }, String(st.id)),
        el('span', { class: 'stage-meta' },
          el('span', { class: 'stage-name-row' },
            el('span', { class: 'stage-name' }, st.name),
            isNext ? el('span', { class: 'stage-flag' }, '次はここ') : null,
            cleared ? el('span', { class: 'stage-flag done' }, 'クリア') : null,
          ),
          (!locked && story) ? el('div', { class: 'stage-story-title' }, story.title) : null,
          el('div', { class: 'stage-intro' },
            locked ? `第 ${st.id - 1} 戦をクリアで解放` : st.intro),
          tags,
        ),
        el('span', { class: 'stage-go', 'aria-hidden': 'true' }, locked ? '🔒' : '›'),
      );

      if (!locked && story) {
        const read = el('button', { class: 'stage-read', type: 'button', title: '物語を読む' }, '物語');
        read.addEventListener('click', (e) => {
          e.stopPropagation?.();
          this.audio?.tap?.();
          this.showStory(st.id, null, { readonly: true });
        });
        tags.append(read);
      }
      if (!locked) {
        // カード全体を押せるようにする透明なボタン (最初の子)。「物語」はその上。
        card.addEventListener('click', () => { this.audio?.tap?.(); this.showLoadout(st.id); });
        if (isNext) this._nextCard = card;
      }
      list.append(card);
    }
  }

  // ── 武器選択 ────────────────────────────────────────────────────────────
  showLoadout(stageId, opt = {}) {
    this._tabFrom = null;
    this.stageId = stageId;
    // デイリー経由のときだけ日付を保持する。通常のステージ選択では解除。
    if (!opt.daily) this.dailyDate = null;
    const avail = startingWeaponsFor(stageId);
    const unlocked = this.save.d.unlockedWeapons.filter((id) => WEAPONS[id] && avail.includes(id));
    // 既定は最後に選んだ武器。ステージ選択へ戻るたび銃に戻らない。
    const last = this.save.d.lastWeapon;
    this.picked = [avail.includes(last) ? last : (unlocked[0] || avail[0] || 'gun')];

    const st = STAGES.find((s) => s.id === stageId);
    this.loadoutTitle.textContent = opt.daily
      ? `${dailyLabel(this.dailyDate)}・第 ${stageId} 戦・${st.name}`
      : `第 ${stageId} 戦・${st.name}`;
    const dailyLocked = opt.daily && stageId > this.save.maxStage;
    this.loadoutSub.textContent = (dailyLocked
      ? `警告：未解放の高難度です（通常は第 ${this.save.maxStage} 戦まで解放）。敵が強く、数秒で倒れることがあります。`
      : opt.daily ? '今日は全員が同じステージ・同じ単語で挑む。' : '')
      + '開始時の文は武器名だけ（10 文字まで）。戦闘中に語を足して、文を伸ばす。';
    this.loadoutSub.classList.toggle('loadout-warn', !!dailyLocked);

    this.renderLoadout();
    this.hideAll();
    this.loadout.hidden = false;
    // 選択中の武器カードが一覧の下に隠れていると、フッターの文字だけが頼りになる。
    // 前回のスクロール位置を持ち越さず、選択中カード全体が見える最小限だけ送る。
    const list = this.loadoutList;
    list.scrollTop = 0;
    const card = list.querySelector('.lo-card.on');
    if (card) {
      const lr = list.getBoundingClientRect();
      const cr = card.getBoundingClientRect();
      if (cr.bottom > lr.bottom) list.scrollTop += cr.bottom - lr.bottom + 8;
      else if (cr.top < lr.top) list.scrollTop -= lr.top - cr.top + 8;
      // 送った先で上端のカードが半分だけ切れて見える状態にしない
      // (ステージ選択と同じ合わせ方。選択中カードが見えたままのときだけ)。
      const lr2 = list.getBoundingClientRect();
      for (const child of list.children) {
        const r = child.getBoundingClientRect();
        if (r.top < lr2.top - 1 && r.bottom > lr2.top + 1) {
          const delta = (r.bottom - lr2.top) + 10;
          const cr2 = card.getBoundingClientRect();
          if (cr2.top - delta >= lr2.top && cr2.bottom - delta <= lr2.bottom) {
            list.scrollTop += delta;
          }
          break;
        }
      }
    }
  }

  renderLoadout() {
    const list = this.loadoutList;
    clear(list);
    const avail = startingWeaponsFor(this.stageId);
    // noStart (鋏・鋸) は初期武器選択に出さない。ロック行としても出さない。
    const ids = Object.keys(WEAPONS).filter((id) => BASIC_WEAPONS.has(WEAPONS[id].tail) && !WEAPONS[id].noStart);
    // 選べる武器を先に、未解放は後ろへ。選ぶまでにスクロールさせない。
    ids.sort((a, b) => {
      const ua = avail.includes(a) ? 0 : 1;
      const ub = avail.includes(b) ? 0 : 1;
      return ua - ub;
    });

    for (const id of ids) {
      const d = WEAPONS[id];
      const usable = avail.includes(id);
      const on = this.picked.includes(id);
      const unlockAt = d.unlock?.stage;

      if (!usable) {
        // 未解放は 1 行に畳む。説明を並べると、選べる武器が下へ落ちる。
        const card = el('button', {
          class: 'lo-card locked', type: 'button', disabled: true,
          title: unlockAt ? `第 ${unlockAt} 戦から選択可` : d.desc,
        },
          el('span', { class: 'lo-name' },
            el('span', {}, d.name),
            el('span', { class: 'lo-kind' }, (KIND_LABEL[d.kind] || d.kind) + (d.trait && d.trait !== (KIND_LABEL[d.kind] || d.kind) ? `・${d.trait}` : ''))),
          el('span', { class: 'lo-lock' }, unlockAt ? `第 ${unlockAt} 戦から選択可` : '使用不可'),
        );
        list.append(card);
        continue;
      }

      const card = el('button', {
        class: `lo-card${on ? ' on' : ''}`, type: 'button', title: d.desc,
      },
        el('div', { class: 'lo-name' },
          el('span', {}, d.name),
          el('span', { class: 'lo-kind' }, (KIND_LABEL[d.kind] || d.kind) + (d.trait && d.trait !== (KIND_LABEL[d.kind] || d.kind) ? `・${d.trait}` : ''))),
        el('div', { class: 'lo-desc' }, d.desc),
      );
      if (on) card.append(el('span', { class: 'lo-check' }, '✓'));

      card.addEventListener('click', () => { this.audio?.tap?.(); this.togglePick(id); });
      list.append(card);
    }

    // フッターには「何を選んだか」を出す。1 / 1 では分からない。
    const picked = this.picked[0] ? WEAPONS[this.picked[0]] : null;
    this.loadoutCount.textContent = picked
      ? `選択：${picked.name}（${KIND_LABEL[picked.kind] || picked.kind}${picked.trait && picked.trait !== (KIND_LABEL[picked.kind] || picked.kind) ? `・${picked.trait}` : ''}）`
      : '武器を 1 つ選べ';
    this.loadoutGo.disabled = !picked;
  }

  /** 武器は必ず 1 つ。押した武器に置き換える (選択中のものは外さない)。
   *  以前は「選択中なら外す / 空なら入れる」だったため、最初から 1 つ
   *  選ばれている今は、別の武器を押しても何も起きなかった。 */
  togglePick(id) {
    if (!WEAPONS[id] || WEAPONS[id].noStart) return;
    if (this.picked[0] === id) return;
    this.picked = [id];
    this.save.d.lastWeapon = id;
    this.save.save();
    this.renderLoadout();
  }

  // ── 結算 ────────────────────────────────────────────────────────────────
  showResult({ cleared, run, save, isLast, ink = 0, rec = null, localRank = 0, verdict = null }) {
    const st = run.stage;
    this._lastRec = rec;
    this._lastCleared = cleared;
    this._lastDaily = run.daily || null;
    this.resultTitle.textContent = cleared ? 'ステージクリア' : '力尽きた';
    this.resultTitle.style.color = cleared ? 'var(--accent)' : 'var(--ng)';
    this.resultSub.textContent = cleared
      ? `第 ${st.id} 戦・${st.name} を制した。`
      : `第 ${st.id} 戦・${st.name} で倒れた。`;
    // 負けた理由を 1 つだけ。次の一手もここに置く。
    const vbox = $('#resultVerdict');
    if (vbox) {
      clear(vbox);
      if (verdict) {
        vbox.hidden = false;
        vbox.className = 'ux-verdict' + (verdict.kind === 'clear' ? ' is-clear' : '');
        vbox.append(
          el('span', { class: 'ux-verdict-kicker' }, verdict.kicker || ''),
          el('h3', {}, verdict.title || ''),
          el('p', {}, verdict.body || ''),
        );
        if (verdict.next && verdict.next.length) {
          const row = el('div', { class: 'result-next' });
          for (const [i, n] of verdict.next.entries()) {
            const b = el('button', { class: 'btn' + (i === 0 ? ' btn-primary' : ''), type: 'button' }, n.label);
            b.addEventListener('click', () => {
              this.audio?.tap?.();
              if (n.id === 'retry') this.cb.onRetry?.();
              else if (n.id === 'howto') this.show('howto');
              else if (n.id === 'stages') this.showStages();
            });
            row.append(b);
          }
          vbox.append(row);
        }
      } else {
        vbox.hidden = true;
      }
    }

    const dailyBadge = $('#resultDaily');
    if (dailyBadge) {
      dailyBadge.hidden = !this._lastDaily;
      dailyBadge.textContent = this._lastDaily ? dailyLabel(this._lastDaily) : '';
    }

    const d = save.d;
    const rows = [
      ['スコア', fmtNum(run.score), true],
      ['言玉', `+${fmtNum(ink)}（所持 ${fmtNum(d.ink)}）`, ink > 0],
      ['討伐数', fmtNum(run.kills)],
      ['到達レベル', `Lv ${run.player.level}`],
      // 合計は内訳 (武器別) の表示値の和にする。全体を別に丸めると内訳と数だけ食い違う。
      ['与ダメージ', fmtNum([...(run.weaponDmg?.values() || [])].reduce((a, w) => a + Math.floor(w.dmg), 0) || Math.floor(run.dmgDealt || 0))],
      ['被ダメージ', fmtNum(run.dmgTaken)],
      // HUD のタイマーと同じ切り捨て。丸め方が違うと 1 秒食い違う。
      ['生存時間', `${Math.floor(Math.floor(run.time) / 60)}分${Math.floor(run.time) % 60}秒`],
      ['最高スコア', fmtNum(d.bestScore)],
    ];
    clear(this.resultStats);
    for (const [k, v, big] of rows) {
      this.resultStats.append(el('div', { class: `rs-row${big ? ' big' : ''}` },
        el('span', {}, k), el('b', {}, v)));
    }

    if (this.resultStory) {
      clear(this.resultStory);
      const isFinal = st.id >= STAGES.length;
      if (cleared && isFinal && EPILOGUE) {
        this.resultStory.hidden = false;
        this.resultStory.append(el('div', { class: 'result-story-title' }, EPILOGUE.title));
        for (const line of EPILOGUE.lines) this.resultStory.append(el('p', { class: 'result-story-line' }, line));
      } else {
        this.resultStory.hidden = true;
      }
    }
    this.renderResultWeapons(run);
    this.renderShareCard(run, rec, cleared);
    this.setResultRank(null, localRank);
    // 共有ボタン。Web Share が使える端末だけ「共有」も出す。
    const native = $('#btnShareNative');
    if (native) native.hidden = !(navigator.share && navigator.canShare);

    // 敗北時は下部の「もう一度」が主ボタン。クリア時は「次のステージへ」が主。
    const retryBtn = $('#resultRetry');
    if (!cleared) {
      this.resultNext.classList.remove('btn-primary');
      retryBtn?.classList.add('btn-primary');
    } else {
      this.resultNext.classList.add('btn-primary');
      retryBtn?.classList.remove('btn-primary');
    }
    const hasNext = cleared && !isLast && st.id < STAGES.length;
    this._resultHasNext = hasNext;
    this.resultNext.hidden = false;
    this.resultNext.textContent = hasNext ? '次のステージへ' : 'ホームへ';
    this.hideAll();
    this.result.hidden = false;
  }

  /** 武器別与ダメージをバー付きで強調表示。 */
  renderResultWeapons(run) {
    if (!this.resultWeapons) return;
    clear(this.resultWeapons);
    const list = [...(run.weaponDmg?.values() || [])].sort((a, b) => b.dmg - a.dmg).slice(0, 6);
    if (!list.length) { this.resultWeapons.hidden = true; return; }
    this.resultWeapons.hidden = false;
    this.resultWeapons.append(el('div', { class: 'rw-title' }, '武器別与ダメージ'));
    const max = Math.max(1, list[0].dmg);
    for (const rec of list) {
      const pct = Math.max(2, Math.round((rec.dmg / max) * 100));
      this.resultWeapons.append(el('div', { class: 'rw-row' },
        el('span', { class: 'rw-name', title: rec.name }, rec.name),
        el('span', { class: 'rw-line' },
          el('span', { class: 'rw-bar' }, el('i', { style: { width: pct + '%' } })),
          el('b', { class: 'rw-dmg' }, fmtNum(rec.dmg)))));
    }
  }

  /** ローカル/グローバル順位を表示。global は非同期で届いたら差し替え。 */
  setResultRank(global, local) {
    if (!this.resultRank) return;
    this._localRank = local || this._localRank || 0;
    clear(this.resultRank);
    const parts = [];
    if (this._localRank) parts.push(`ローカル ${this._localRank} 位`);
    if (global) parts.push(`世界 ${global} 位`);
    this.resultRank.textContent = parts.length ? `ランキング: ${parts.join(' / ')}` : '';
  }

  /** 共有文面を作って X / コピー / Web Share へ。 */
  shareText() {
    if (this._cardData) return buildShareText(this._cardData);
    const r = this._lastRec;
    if (!r) return '';
    const top = r.weapons && r.weapons[0] ? r.weapons[0].name : '';
    const head = this._lastCleared ? `第${r.stage}戦クリア` : `第${r.stage}戦挑戦`;
    return [
      `ワードローグ ${head}！`,
      `スコア ${fmtNum(r.score)} / 与ダメ ${fmtNum(r.dmg)} / 討伐 ${fmtNum(r.kills)} / Lv${r.level}`,
      top ? `主力「${top}」` : '',
      '#Wordrogue',
      top ? `https://wordrogue.mct-official.com/?w=${encodeURIComponent(top)}` : 'https://wordrogue.mct-official.com/',
    ].filter(Boolean).join('\n');
  }

  /**
   * シェアカード (画像) を作って結果画面にプレビューする。
   * 文面は与ダメージ順の武器名 (= 作った文) を使う。
   */
  renderShareCard(run, rec, cleared) {
    this._cardData = null;
    this._cardBlob = null;
    const box = $('#shareCardBox');
    const img = $('#shareCardImg');
    if (!box || !img) return;
    // 前戦のカードを残さない。生成は非同期に任せると、1戦目では出ず
    // 2戦目の結果に前戦のカードが表示されることがあった。
    const gen = (this._cardGen = (this._cardGen || 0) + 1);
    box.hidden = true;
    img.removeAttribute('src');
    try {
      const sentences = [...(run.weaponDmg?.entries() || [])]
        .filter(([wid]) => typeof wid === 'number').map(([, w]) => w)
        .sort((a, b) => b.dmg - a.dmg).map((w) => w.name).filter(Boolean);
      const data = buildShareCardData({
        cleared,
        stageId: run.stage.id,
        stageName: run.stage.name,
        sentences: sentences.length ? sentences
          : (run.weapons || []).map((wi) => wi.fullText).filter(Boolean),
        score: run.score, kills: run.kills,
        dmg: [...(run.weaponDmg?.values() || [])].reduce((a, w) => a + Math.floor(w.dmg), 0) || Math.floor(run.dmgDealt || 0),
        level: run.player.level, timeSec: run.time,
        daily: run.daily || null,
      });
      this._cardData = data;
      const canvas = document.createElement('canvas');
      drawShareCard(canvas, data);
      // プレビューは同期で出す。toBlob の完了待ちにすると結果画面の
      // 表示タイミング次第で出なかったり前戦の画像が残ったりする。
      img.src = canvas.toDataURL('image/png');
      box.hidden = false;
      canvas.toBlob((blob) => {
        if (gen !== this._cardGen || !blob) return;
        this._cardBlob = blob;
      }, 'image/png');
    } catch {
      box.hidden = true;   // カードが作れなくても結果画面は出す
    }
  }

  /** シェアカード画像 (PNG) をダウンロードさせる。 */
  downloadShareCard() {
    if (!this._cardData) return;
    const save = (blob) => {
      if (!blob) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = this._cardData.fileName;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      this.toast('カード画像を保存した');
    };
    if (this._cardBlob) { save(this._cardBlob); return; }
    // プレビュー生成前にもう一度作り直す。
    try {
      const canvas = document.createElement('canvas');
      drawShareCard(canvas, this._cardData);
      canvas.toBlob(save, 'image/png');
    } catch { /* 保存できない環境では何もしない */ }
  }

  async shareResult(mode) {
    const text = this.shareText();
    if (!text) return;
    if (mode === 'native' && navigator.share) {
      try { await navigator.share({ text }); } catch {}
      return;
    }
    if (mode === 'x') {
      const url = 'https://twitter.com/intent/tweet?text=' + encodeURIComponent(text);
      window.open(url, '_blank', 'noopener');
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      this.toast('共有文面をコピーした');
    } catch {
      window.prompt('コピーして共有してください', text);
    }
  }

  /** 短い通知を画面下に一時表示。 */
  toast(msg) {
    let t = this._toastEl;
    if (!t) {
      t = this._toastEl = el('div', { class: 'menu-toast' });
      document.body.append(t);
    }
    t.textContent = msg;
    t.classList.add('on');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => t.classList.remove('on'), 1800);
  }

  /** ラン開始時に前戦の通知を消す。 */
  hideToast() {
    clearTimeout(this._toastTimer);
    if (this._toastEl) {
      this._toastEl.classList.remove('on');
      this._toastEl.textContent = '';
    }
  }

  // ── ランキング ──────────────────────────────────────────────────────────
  async renderRank() {
    if (!this.rankList) return;
    this.rankTab = this.rankTab || 'global';
    this.rankStageSel = this.rankStageSel || 0;
    // タブ (世界 / ローカル)。
    clear(this.rankTabs);
    for (const [key, label] of [['global', '世界'], ['local', 'ローカル']]) {
      const b = el('button', { class: 'rank-tab' + (this.rankTab === key ? ' on' : ''), type: 'button' }, label);
      b.addEventListener('click', () => { this.rankTab = key; this.renderRank(); });
      this.rankTabs.append(b);
    }
    // ステージ選択 (0 = 全部)。
    if (this.rankStage && !this.rankStage.options.length) {
      this.rankStage.append(el('option', { value: '0' }, '全ステージ'));
      for (const s of STAGES) this.rankStage.append(el('option', { value: String(s.id) }, `第${s.id}戦`));
      this.rankStage.value = String(this.rankStageSel);
    }
    this.rankStageSel = Number(this.rankStage?.value || 0);
    if (this.rankName) this.rankName.value = this.save.data.playerName || '';

    clear(this.rankList);
    this.rankNote.textContent = '';
    if (this.rankTab === 'local') {
      let rows = this.save.getRecords();
      if (this.rankStageSel) rows = rows.filter((r) => r.stage === this.rankStageSel);
      this.fillRankRows(rows);
      this.rankNote.textContent = 'この端末の記録 (上位 10 件)。';
      return;
    }
    this.rankList.append(el('div', { class: 'rank-loading' }, '読み込み中…'));
    const rows = await fetchLeaderboard({ stage: this.rankStageSel, limit: 30 });
    clear(this.rankList);
    if (!rows.length) {
      this.rankList.append(el('div', { class: 'rank-loading' }, 'まだ記録がない。最初の一人になろう。'));
      return;
    }
    this.fillRankRows(rows);
    this.rankNote.textContent = '世界の記録 (スコア順)。クリア時に自動で送信される。';
  }

  fillRankRows(rows) {
    if (!rows.length) {
      this.rankList.append(el('div', { class: 'rank-loading' }, '記録がない。'));
      return;
    }
    rows.forEach((r, i) => {
      this.rankList.append(el('div', { class: 'rank-row' + (i < 3 ? ' top' : '') },
        el('span', { class: 'rank-pos' }, String(i + 1)),
        el('span', { class: 'rank-name' }, r.name || '名無し'),
        el('span', { class: 'rank-stage' }, `第${r.stage}戦`),
        el('b', { class: 'rank-score' }, fmtNum(r.score)),
        el('span', { class: 'rank-dmg' }, `与${fmtNum(r.dmg)}`)));
    });
  }

  // ── 辞書 ────────────────────────────────────────────────────────────────
  renderDict() {
    if (!this.dictTabs.childElementCount) this.buildDictTabs();
    this.renderDictList();
  }

  buildDictTabs() {
    // 武器語 (刃・剣・銃・鋏・鋸…) は辞書に載せないので「武器」タブも出さない。
    // 辞書の分類に「形態」は無い。
    const cats = [
      ['all', `すべて`, '#2b5cb8'],
      ...Object.entries(CATEGORIES)
        .filter(([k]) => k !== 'weapon')
        .map(([k, v]) => [k, v.name, v.color]),
    ];
    clear(this.dictTabs);
    for (const [key, label, color] of cats) {
      const b = el('button', {
        class: 'dict-tab' + (this.dictCat === key ? ' on' : ''),
        style: { borderColor: color, color: this.dictCat === key ? color : '' },
      }, label);
      b.addEventListener('click', () => {
        this.audio?.tap?.();
        this.dictCat = key;
        this.buildDictTabs();
        this.renderDictList();
      });
      this.dictTabs.append(b);
    }
  }

  /** 語的效果を短い文にまとめる。ラベルの表は labels.js を共有する。 */
  static fxLine(w) {
    const out = [];
    if (w.fx) {
      for (const [k, v] of Object.entries(w.fx)) {
        if (!v) continue;
        out.push(`${FX_LABEL[k] || k} ${v}`);
      }
    }
    // `p.` で置いた体側の効果。部位強化でだけ効く。
    if (w.player) {
      for (const [k, v] of Object.entries(w.player)) {
        if (!v) continue;
        out.push(`体 ${PS_LABEL[k] || k} ${v}`);
      }
    }
    return out;
  }

  renderDictList() {
    // 武器語 (刃・剣・銃・鋏・鋸…) は語彙から引けない。辞書にも載せない。
    // 弾・環・玉 のような物の語はただの語 (効果) なので載せる。
    const all = Object.values(WORDS).filter((w) => w.cat !== 'weapon' || (w.cats || []).length > 1);
    const q = this.dictQuery;
    const rows = all.filter((w) => {
      if (this.dictCat !== 'all' && !(w.cats || [w.cat]).includes(this.dictCat)) return false;
      if (!q) return true;
      if (w.text.includes(q)) return true;
      if (CONNECTOR_SET.has(w.text) && '接続'.includes(q)) return true;
      const c = CATEGORIES[w.cat];
      return !!c && c.name.includes(q);
    });

    this.dictCount.textContent = `${rows.length} / ${all.length} 語`;
    clear(this.dictList);
    if (!rows.length) {
      this.dictList.append(el('div', { class: 'dict-empty' }, '見つからなかった。'));
      return;
    }
    // 並び替え。効果 / 名前 / レア度 (既定は分類順 → 効果の強い順)。
    if (this.dictSort && this.dictSort !== 'category') {
      const sorted = this.sortWords(rows.map((w) => w.text), this.dictSort,
        (t) => this.save.rankIndex(t));
      const byText = new Map(rows.map((w) => [w.text, w]));
      rows.length = 0;
      for (const t of sorted) {
        const w = byText.get(t);
        if (w) rows.push(w);
      }
    } else {
      // 属性 → 効果 → 動詞 → 接続 の順に見せたいのでカテゴリ順に並べる。
      const order = Object.keys(CATEGORIES);
      rows.sort((a, b) => {
        const d = order.indexOf(a.cat) - order.indexOf(b.cat);
        return d !== 0 ? d : a.text.localeCompare(b.text, 'ja');
      });
    }

    for (const w of rows) {
      const cat = CATEGORIES[w.cat] || { name: w.cat, color: '#2b5cb8' };
      const isConn = CONNECTOR_SET.has(w.text);
      const lines = Menus.fxLine(w);
      const phrases = PHRASE_BONUS[w.text];
      const tags = [];
      if (isConn) tags.push('接続詞 — 直前の語に結合');
      if (w.el) tags.push(`属性 ${w.el}`);
      if (w.text.length === 1) tags.push('1 文字');
      if (phrases) tags.push(`熟語 ${Object.keys(phrases).length} 種`);

      this.dictList.append(el('div', { class: 'dict-row' },
        el('span', { class: 'dict-w', style: { borderColor: cat.color, color: cat.color } }, w.text),
        el('span', { class: 'dict-cat', style: { color: cat.color } }, cat.name),
        el('span', { class: 'dict-fx' }, lines.length ? lines.join(' / ') : '—'),
        el('span', { class: 'dict-tags' }, tags.join('・')),
      ));
    }
  }

  // ── 設定 ────────────────────────────────────────────────────────────────
  renderSettings() {
    const s = this.save.d.settings;
    const vol = $('#setVolume');
    const volVal = $('#setVolumeVal');
    const shake = $('#setShake');
    const rf = $('#setReduceFlash');
    const dmg = $('#setDamage');
    const rm = $('#setRenderMode');

    vol.value = String(Math.round(s.volume * 100));
    volVal.textContent = String(Math.round(s.volume * 100));
    shake.checked = s.screenShake !== false; // 揺れは出来事の大きさの表示。既定ON、切れる
    if (rf) rf.checked = s.reduceFlash !== false;
    dmg.checked = s.showDamage !== false;
    if (rm) rm.value = ['auto', 'gl', '2d'].includes(s.renderMode) ? s.renderMode : 'auto';

    vol.oninput = () => {
      const v = Number(vol.value);
      volVal.textContent = String(v);
      this.audio?.setVolume(v / 100);
      this.save.setSetting('volume', v / 100);
    };
    shake.onchange = () => this.save.setSetting('screenShake', shake.checked);
    if (rf) rf.onchange = () => this.save.setSetting('reduceFlash', rf.checked);
    dmg.onchange = () => this.save.setSetting('showDamage', dmg.checked);
    if (rm) rm.onchange = () => this.save.setSetting('renderMode', rm.value);

    // 表示設定（1.85）。変えた瞬間に全画面へ効かせる。
    const uiText = $('#setUiText');
    const contrast = $('#setContrast');
    const reduceMotion = $('#setReduceMotion');
    if (uiText) {
      uiText.value = ['sm', 'md', 'lg', 'xl'].includes(s.uiText) ? s.uiText : 'md';
      uiText.onchange = () => {
        this.save.setSetting('uiText', uiText.value);
        window.__wrUx?.applyDisplaySettings?.();
      };
    }
    if (contrast) {
      contrast.checked = s.highContrast === true;
      contrast.onchange = () => {
        this.save.setSetting('highContrast', contrast.checked);
        window.__wrUx?.applyDisplaySettings?.();
      };
    }
    if (reduceMotion) {
      reduceMotion.checked = s.reduceMotion === true;
      reduceMotion.onchange = () => {
        this.save.setSetting('reduceMotion', reduceMotion.checked);
        window.__wrUx?.applyDisplaySettings?.();
      };
    }

    // 破壊的操作は 2 段。1 回目で「もう一度押すと消える」、3.5 秒で戻る。
    const wipe = $('#btnWipe');
    let wipeArmed = 0;
    const disarm = () => {
      clearTimeout(wipeArmed);
      wipeArmed = 0;
      wipe.classList.remove('armed');
      wipe.textContent = '消去する';
    };
    wipe.onclick = () => {
      if (!wipeArmed) {
        wipe.classList.add('armed');
        wipe.textContent = 'もう一度押すと消える';
        wipeArmed = setTimeout(disarm, 3500);
        return;
      }
      clearTimeout(wipeArmed);
      wipeArmed = 0;
      wipe.classList.remove('armed');
      wipe.textContent = '消去する';
      this.save.reset();
      this.audio?.setVolume(0.5);
      this.renderSettings();
      this.renderTitle();
      window.__wrUx?.announce?.('記録を消去しました');
    };
  }
}
