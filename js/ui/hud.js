// ============================================================================
// ワードローグ — HUD
// ============================================================================

import { $, el, clear, clamp, fmtNum, fmtTime } from '../core/util.js';
import { KIND_LABEL, canCraftFrom } from '../data/weapons.js?v=3.10';
import { WORDS, CATEGORIES } from '../data/words.js?v=3.10';
import { statRows } from '../game/stats.js';
import { FX_LABEL, fxLine as makeFxLine, weaponTags } from './labels.js';
import { hudAlert, hudNext, choicePreview } from './ux.js?v=3.10';

export class Hud {
  constructor() {
    this.root = $('#hud');
    this.hpFill = $('#hpFill');
    this.shieldFill = $('#shieldFill');
    this.hpText = $('#hpText');
    this.xpFill = $('#xpFill');
    this.xpText = $('#xpText');
    this.hudStats = $('#hudStats');
    this.hudStage = $('#hudStage');
    this.hudTimer = $('#hudTimer');
    this.hudScore = $('#hudScore');
    this.hudKills = $('#hudKills');
    this.hudCombo = $('#hudCombo');
    this.comboValue = $('#comboValue');
    this.hudHint = $('#hudHint');
    this.hudWeapons = $('#hudWeapons');
    this.hudBoss = $('#hudBoss');
    this.bossName = $('#bossName');
    this.bossFill = $('#bossFill');
    this.hudPaused = $('#hudPaused');
    this.gradeFlash = $('#gradeFlash');
    this.gradeFlashKanji = $('#gradeFlashKanji');
    this.gradeFlashSen = $('#gradeFlashSen');
    this._gradeSeen = new Map();
    this._roll = Object.create(null);
    this.pauseMeta = $('#pauseMeta');
    this.btnResume = $('#btnResume');

    // 3 択
    this.choiceVeil = $('#hudChoiceVeil');
    this.choiceBox = $('#hudChoice');
    this.choiceTitle = $('#choiceTitle');
    this.choiceTimer = $('#choiceTimer');
    this.choiceList = $('#choiceList');
    this.choiceForget = $('#choiceForget');
    this.choiceForgetList = $('#choiceForgetList');
    /** 捨てる語を選んだ位置。null は未選択。 */
    this.forgetIndex = null;
    /** いま表示している 3 択。 */
    this._choice = null;
    this._choiceSig = '';

    this._chipNodes = [];
    this._statNodes = null;
    this._lastHint = '';
    this._dangerShown = '';
    // 3 択をキーボードでも選べる（1 / 2 / 3）。
    window.addEventListener('keydown', (e) => {
      if (!this.choiceBox || this.choiceBox.hidden) return;
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      const t = e.target;
      if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
      const n = Number(e.key);
      if (!(n >= 1 && n <= 3)) return;
      const card = this.choiceList?.querySelectorAll('.choice-card')[n - 1];
      if (!card) return;
      e.preventDefault();
      card.click();
    });
  }

  show(on) {
    this.root.hidden = !on;
    if (!on) { hudAlert('', 'warn', 0); hudNext(''); this._dangerShown = ''; }
  }

  /**
   * ポーズ画面の表示。run を渡すと、止めた場所と戦況を出す。
   * 出すときは「再開」にフォーカスして、キーボードだけでも戻れるようにする。
   */
  setPaused(on, run) {
    this.hudPaused.hidden = !on;
    if (!on) return;
    if (run?.stage) {
      this.pauseMeta.textContent = '第 ' + run.stage.id + ' 戦・' + run.stage.name
        + ' ／ ' + run.kills + ' 討伐 ／ 経過 ' + fmtTime(run.time);
    } else if (this.pauseMeta) {
      this.pauseMeta.textContent = '';
    }
    globalThis.requestAnimationFrame?.(() => {
      try { this.btnResume?.focus({ preventScroll: true }); } catch {}
    });
  }

  /** タッチ端末なら body に目印を付け、タッチ向けCSSを効かせる。 */
  markTouch() {
    const show = () => document.body.classList.add('touch');
    // ホバーできない = タッチ (スマホ / タブレット) とみなす。
    if (window.matchMedia?.('(hover: none) and (pointer: coarse)')?.matches) {
      show();
      return;
    }
    // タッチ機能のついた PC は、初めて指で触ったときに出す。
    // 実タップまで出さない。待つのは 1 回だけ。
    if ((navigator.maxTouchPoints || 0) > 0) {
      window.addEventListener('touchstart', show, { once: true, passive: true });
    }
  }


  /**
   * @param {object} run
   * @param {(wi:object)=>void} onChipClick 武器チップを押した時
   */
  update(run, onChipClick) {
    const p = run.player;
    const s = p.stats;

    // HP / シールド
    const hpPct = clamp(p.hp / p.maxHp, 0, 1) * 100;
    this.hpFill.style.width = `${hpPct}%`;
    this.hpFill.classList.toggle('low', hpPct <= 32);
    this.hpFill.classList.toggle('critical', hpPct <= 15);
    const shPct = clamp(p.shield / Math.max(1, p.maxHp), 0, 1) * 100;
    this.shieldFill.style.width = `${shPct}%`;
    this.hpText.textContent = p.shield > 0.5
      ? `${Math.ceil(p.hp)} / ${p.maxHp}  (+${Math.ceil(p.shield)})`
      : `${Math.ceil(p.hp)} / ${p.maxHp}`;

    // 危険と「次の一手」。3 秒見れば「まずい」と「次にすること」が分かる形で。
    this._danger(run, hpPct);
    this._nextAction(run, p);

    // 経験値
    this.xpFill.style.width = `${clamp(p.xp / p.xpNext, 0, 1) * 100}%`;
    this.xpText.textContent = `Lv ${p.level}`;

    // 能力。ラベルと数値を別の要素にして、桁がずれても読み分けられるようにする。
    this.renderStats(s);

    // 3 択。
    this.renderChoices(run);

    // ステージ / 制限時間
    this.hudStage.textContent = `第 ${run.stage.id} 戦・${run.stage.name}`;
    const left = run.stage.boss ? null : run.stage.time - run.time;
    if (left !== null) {
      this.hudTimer.textContent = fmtTime(left);
      this.hudTimer.classList.toggle('urgent', left < 10);
    } else {
      this.hudTimer.textContent = fmtTime(run.time);
      this.hudTimer.classList.remove('urgent');
    }

    // 数字はパッと出さずロールアップする。増えた分が回って追いつく。
    this.hudScore.textContent = fmtNum(this._rollTo('score', run.score));
    this.hudKills.textContent = fmtNum(this._rollTo('kills', run.kills));
    this._bumpIfChanged('score', this.hudScore, fmtNum(run.score));
    this._bumpIfChanged('kills', this.hudKills, fmtNum(run.kills));

    // 連斬。2 体から出し、倒した瞬間だけ少し膨らむ。
    const combo = run.combo || 0;
    if (this.hudCombo) {
      this.hudCombo.hidden = combo < 2;
      if (combo >= 2) {
        this.comboValue.textContent = String(combo);
        const scale = 1 + Math.min(0.4, (run.comboPulse || 0) * 0.9);
        this.hudCombo.style.setProperty('--combo-scale', scale.toFixed(3));
        this.hudCombo.classList.toggle('hot', combo >= 8);
        // 位置は固定値にしない。武器カードは文の長さで高さが変わるので、
        // カード下端 (と警告帯が出ていればその下) を実測して置く。
        let top = (this.hudWeapons?.getBoundingClientRect().bottom || 0) + 10;
        const alert = document.querySelector('.ux-alert.is-on');
        if (alert) top = Math.max(top, alert.getBoundingClientRect().bottom + 8);
        // ヒント帯も武器カード直下に出る。連斬がその左端を隠さないよう下へ逃がす。
        if (this.hudHint && !this.hudHint.hidden) {
          top = Math.max(top, this.hudHint.getBoundingClientRect().bottom + 8);
        }
        if (Math.abs(top - (this._comboTop || 0)) > 1) {
          this._comboTop = top;
          this.hudCombo.style.top = `${Math.round(top)}px`;
        }
      }
    }

    // ボス / 中ボス
    const b = run.boss || run.midBoss;
    const isMid = !!b && !run.boss;
    this.hudBoss.classList.toggle('mid', isMid);
    if (b && !b.dead) {
      this.hudBoss.hidden = false;
      this.bossName.textContent = (isMid ? '中ボス ' : '') + b.def.name;
      this.bossFill.style.width = `${clamp(b.hp / b.maxHp, 0, 1) * 100}%`;
    } else {
      this.hudBoss.hidden = true;
    }

    // ヒント
    if (run.hintT > 0) {
      this.hudHint.hidden = false;
      if (run.hint !== this._lastHint) {
        this._lastHint = run.hint;
        this.hudHint.textContent = run.hint;
        // 出すたびに、下から滑り込む。
        this.hudHint.classList.remove('pop');
        void this.hudHint.offsetWidth;
        this.hudHint.classList.add('pop');
      }
    } else {
      this.hudHint.hidden = true;
      this._lastHint = '';
    }

    this._chips(run, onChipClick);
  }

  /** 表示値を目標へ寄せる。大きい跳ねほど速く回る。 */
  _rollTo(key, target) {
    const cur = this._roll[key];
    if (cur == null || target < cur) { this._roll[key] = target; return target; }
    if (cur === target) return target;
    const next = cur + Math.max(1, Math.ceil((target - cur) * 0.22));
    this._roll[key] = Math.min(target, next);
    return this._roll[key];
  }

  /** 文の格が上がった瞬間、画面いっぱいの漢字で知らせる。 */
  _gradeFlash(wi, res) {
    const rank = !res.active ? 0 : res.grade === 'great' ? 3 : res.grade === 'idiom' ? 2 : 1;
    const prev = this._gradeSeen.get(wi.uid);
    this._gradeSeen.set(wi.uid, rank);
    if (prev == null || rank <= prev || rank < 2 || !this.gradeFlash) return;
    this.gradeFlashKanji.textContent = rank === 3 ? '名文' : '熟語';
    this.gradeFlashSen.textContent = wi.title || '';
    this.gradeFlash.hidden = false;
    this.gradeFlash.classList.remove('show', 'great');
    void this.gradeFlash.offsetWidth;
    this.gradeFlash.classList.add('show');
    if (rank === 3) this.gradeFlash.classList.add('great');
    clearTimeout(this._gradeFlashT);
    this._gradeFlashT = setTimeout(() => { this.gradeFlash.hidden = true; }, rank === 3 ? 1400 : 1000);
  }

  /** スコア・討伐数の数字が変わったときだけ、小さく跳ねさせる。 */
  _bumpIfChanged(key, node, value) {
    if (!node) return;
    if (!this._numCache) this._numCache = Object.create(null);
    if (this._numCache[key] === value) return;
    const had = this._numCache[key] != null;
    this._numCache[key] = value;
    if (!had) return;
    node.classList.remove('bump');
    void node.offsetWidth;
    node.classList.add('bump');
  }

  /** 武器チップ。不成文の武器は赤くして取り消し線を付ける。 */
  _chips(run, onChipClick) {
    const report = run.weaponReport();
    // 数だけでなく「どの武器か」でも作り直す。同じ数でも武器が入れ替われば
    // (新しい戦闘、文の外し直し) 前回の武器名が残ってしまうため。
    const sig = report.map(({ wi }) => wi.uid).join(',');
    if (this._chipNodes.length !== report.length || this._chipSig !== sig) {
      this._chipSig = sig;
      this.hudWeapons.textContent = '';
      this._chipNodes = report.map(({ wi }) => {
        // Lvバッジを横に置くと文の幅が潰れて縦に巨大化する (実機指摘)。
        // Lvは威力の行へ移し、文はカード全幅で最大2行に収める。
        const node = el('button', { class: 'wchip', type: 'button' },
          el('span', { class: 'wchip-body' },
            el('span', { class: 'wchip-txt' },
              el('span', { class: 'wchip-name' }, ''),
              el('span', { class: 'wchip-reason' }, ''),
            ),
            el('span', { class: 'wchip-meta' }, ''),
            el('span', { class: 'wchip-pow' },
              el('span', { class: 'wchip-lv' }, `Lv${wi.level}`),
              el('span', { class: 'wchip-pow-txt' }, ''),
            ),
          ),
        );
        node.addEventListener('click', () => onChipClick?.(wi));
        this.hudWeapons.append(node);
        return { node };
      });
    }
    for (let i = 0; i < report.length; i++) {
      // 表示は必ず現状の武器。キャッシュ側の古い武器を見ない。
      const { wi, res } = report[i];
      const node = this._chipNodes[i].node;
      node.className = 'wchip'
        + (res.active ? '' : ' broken')
        + (res.active && res.grade === 'great' ? ' great' : '')
        + (res.active && res.grade === 'idiom' ? ' idiom' : '');
      node.style.setProperty('--cd', wi.cd > 0 ? String(Math.min(1, wi.cd / (wi.cdMax || (1 / Math.max(0.05, res.stats?.rate || 1))))) : '0');
      // クールダウン完了で跳ねて朱く光り、発動で反動する。
      const prevCd = this._chipNodes[i].cd;
      if (res.active && prevCd != null && prevCd > 0 && wi.cd <= 0) {
        node.classList.remove('ready-pop'); void node.offsetWidth; node.classList.add('ready-pop');
      }
      if (res.active && prevCd != null && prevCd <= 0 && wi.cd > 0) {
        node.classList.remove('fired'); void node.offsetWidth; node.classList.add('fired');
      }
      this._chipNodes[i].cd = wi.cd;
      node.classList.toggle('ready', res.active && wi.cd <= 0);
      this._gradeFlash(wi, res);
      node.querySelector('.wchip-lv').textContent = `Lv${wi.level}`;
      // 取り消し線は武器名だけ。理由文まで線が貫通すると読めなくなる。
      node.querySelector('.wchip-name').textContent = wi.title || '';
      // 文が長いほど字を縮める。3本並ぶと1枚約120pxしかないので、
      // 長い文を大きい字のまま折り返すと画面上半分を占有してしまう。
      const nameLen = (wi.title || '').length;
      const nameFs = report.length >= 3
        ? (nameLen <= 3 ? '1.3rem' : nameLen <= 5 ? '1.12rem' : nameLen <= 7 ? '1rem' : nameLen <= 9 ? '.92rem' : '.85rem')
        : report.length === 2
          ? (nameLen <= 5 ? '1.35rem' : nameLen <= 8 ? '1.15rem' : '1rem')
          : (nameLen <= 6 ? '1.45rem' : '1.2rem');
      node.style.setProperty('--name-fs', nameFs);
      const empty = !wi.sentence?.words?.some(Boolean);
      // カード内は短い理由だけ。全文は鍛冶と title に出す (長いとカードが巨大化して自機を隠す)。
      const shortReason = { noweapon: '武器語なし', nov: '動詞待ち' }[res.reason]
        || (res.reasonText || '').split('。')[0];
      node.querySelector('.wchip-reason').textContent = res.active
        ? ''
        : (empty ? ' — 語なし' : ` — ${shortReason}`);
      // 鍛冶と同じ性質タグを出す (凍結・炎上等)。ただし全部並べると
      // カードが縦に伸びて戦場を隠すので、2行ぶんだけ出して残りは「他N」。
      // 全タグは鍛冶と title で見られる。
      const kindLabel = KIND_LABEL[res.kind] || res.kind;
      const tags = res.active ? weaponTags(res, wi, KIND_LABEL)
        .filter((t) => t !== wi.def.trait && t !== kindLabel) : [];
      const allTags = res.active
        ? [kindLabel, ...(wi.def.trait && wi.def.trait !== kindLabel ? [wi.def.trait] : []), ...tags]
        : [];
      // 予算は「・他N」の分も含める。含めないと2行目から溢れて…になる。
      const tagBudget = report.length >= 3 ? 15 : report.length === 2 ? 26 : 34;
      const shownTags = [];
      let tagChars = 0;
      for (let ti = 0; ti < allTags.length; ti++) {
        const t = allTags[ti];
        const add = t.length + (shownTags.length ? 1 : 0);
        const restAfter = allTags.length - ti - 1;
        if (shownTags.length && tagChars + add + (restAfter > 0 ? 4 : 0) > tagBudget) break;
        shownTags.push(t);
        tagChars += add;
      }
      const restTags = allTags.length - shownTags.length;
      node.querySelector('.wchip-meta').textContent = res.active
        ? shownTags.join('・') + (restTags > 0 ? `・他${restTags}` : '')
        // 語が無い武器に「並べ替えて」はできない。案内を分ける。
        : (empty ? '語を置く' : '不成文');
      node.querySelector('.wchip-pow-txt').textContent = res.active
        ? `威力 ${Math.round(res.stats.dmg)}${wi.cd <= 0 ? ' READY' : ''}`
        : '';
      node.title = res.active
        ? `${res.fullText} — ${res.gradeInfo.name} / `
          + `${allTags.join('・')} / 威力 ${res.stats.dmg.toFixed(0)}`
          + (res.fusion ? ` / 融合 ${res.fusion.name}` : '')
          + (res.compose ? ` / 合成 →${KIND_LABEL[res.compose.sub] || res.compose.sub}` : '')
        : `不成文: ${res.reasonText}`;
    }
  }

  /**
   * レベルアップの 3 択。
   * 語彙が満杯のときは、先に「何を捨てるか」を選ばせる。
   * 選択中はゲームが止まる。時間切れなら run 側で自動で決まる。
   * @param {object} run
   * @param {(id:number, index:number, discardIndex:number|null)=>void} onPick
   */
  renderChoices(run, onPick) {
    this._onPick = onPick || this._onPick;
    const c = run.pendingChoices && run.pendingChoices[0];
    // 3択中は上部ボタン (ポーズ・鍛冶・辞書) が押せないことを見た目でも示す。
    this.root?.classList.toggle('choosing', !!c);
    if (!c) {
      this.choiceBox.hidden = true;
      if (this.choiceVeil) this.choiceVeil.hidden = true;
      this._choice = null;
      this._choiceSig = '';
      return;
    }
    if (this.choiceVeil) this.choiceVeil.hidden = false;

    const full = run.lexiconFull;
    const sig = `${c.id}|${run.pendingChoices.length}|${c.words.map((w) => w.text).join(',')}|${full}|${this.forgetIndex}|`
      + run.lexicon.map((w) => (w ? w.text : '-')).join(',');
    const left = Math.max(0, Math.ceil(c.life));
    this.choiceTimer.textContent = String(left);
    this.choiceTimer.classList.toggle('urgent', left <= 2);

    if (this._choiceSig === sig) return;
    this._choiceSig = sig;
    this.choiceBox.hidden = false;

    // 捨てる語の選択。満杯のときだけ出す。
    this.choiceForget.hidden = !full;
    if (full) {
      this.choiceTitle.textContent = this.forgetIndex === null
        ? '語彙が満杯 — 捨てることばを選んで'
        : '捨てることばを選んだ — 新しいことばを選んで';
      clear(this.choiceForgetList);
      // 候補と同じ語は選べない。捨てたのに同じ語进来是两来访者取胜事になる。
      const cand = new Set(c.words.map((w) => w.text));
      let shown = 0;
      run.lexicon.forEach((w, i) => {
        if (!w || cand.has(w.text)) return;
        shown++;
        const node = el('button', {
          class: 'choice-card forget' + (this.forgetIndex === i ? ' gone' : ''),
          type: 'button',
          title: `「${w.text}」を忘れる`,
        }, el('span', {}, w.text));
        node.addEventListener('click', () => {
          run.audio?.uiSelect?.();
          this.forgetIndex = this.forgetIndex === i ? null : i;
          this._choiceSig = '';
          this.renderChoices(run);
        });
        this.choiceForgetList.append(node);
      });
      if (!shown) {
        this.choiceForgetList.append(el('span', { class: 'choice-note' },
          '捨てる語がない (全部候補と同じ)'));
      }
    } else {
      // 5 の倍数レベルは 2 回連続。残り回数を出さないと、2 回目が
      // 「選んだのに同じ3択が戻った」ように見える。
      const rest = run.pendingChoices.length;
      this.choiceTitle.textContent = rest > 1
        ? `ことばを 1 つ選んで（あと ${rest} 回）`
        : 'ことばを 1 つ選んで';
    }

    // 候補。
    clear(this.choiceList);
    c.words.forEach((w, i) => {
      const info = WORDS[w.text];
      const cat = CATEGORIES[w.cat] || CATEGORIES.modifier;
      const node = el('button', {
        class: 'choice-card',
        type: 'button',
        style: { borderColor: cat.color, animationDelay: `${i * 55}ms` },
        title: this.fxLine(w),
        'aria-label': `${i + 1} 番。${w.text}（${cat.name}）${this.fxLine(w)}`,
      },
        el('span', {}, w.text),
        el('span', { class: 'choice-card-cat' }, cat.name),
        el('span', { class: 'choice-card-fx' },
          this.fxLine(w).split(' ').filter(Boolean).map((t) => el('span', { class: 'fx-tok' }, t))),
      );
      const preview = choicePreview(run, w, (x) => this.fxLine(x));
      if (preview) node.append(el('span', { class: 'ux-choice-preview' },
        preview.split('\n').map((line) => el('span', { class: 'pv-line' },
          line.split(' ').filter(Boolean).map((t) => el('span', { class: 'fx-tok' }, t))))));
      node.append(el('span', { class: 'ux-key', 'aria-hidden': 'true' }, String(i + 1)));
      if (w.cat === 'connect') node.append(el('span', { class: 'conn-mark' }, '結'));
      node.addEventListener('click', () => {
        if (full && this.forgetIndex === null) {
          run.audio?.uiDeny?.();
          this._choiceSig = '';
          this.renderChoices(run);
          return;
        }
        if (node.dataset.picked) return;
        node.dataset.picked = '1';
        node.classList.add('picked');
        run.audio?.uiSelect?.();
        const forgetIndex = this.forgetIndex;
        // 選んだ瞬間を見せてから確定する。連打は dataset で止める。
        setTimeout(() => {
          this._onPick?.(c.id, i, full ? forgetIndex : null);
          this.forgetIndex = null;
          this._choiceSig = '';
        }, 150);
      });
      this.choiceList.append(node);
    });
  }

  /** 危険の帯。色だけでなく「!」と文字で伝える。 */
  _danger(run, hpPct) {
    if (run.paused) { // 鍛冶中は通知を出さない (「戦場へ戻る」に重なる)
      if (this._dangerShown) { hudAlert('', 'warn', 0); this._dangerShown = ''; }
      return;
    }
    let text = '';
    if (hpPct <= 0) text = ''; // 死亡後に「体力 0%」の警告を残さない
    else if (hpPct <= 15) text = `体力 ${Math.ceil(hpPct)}% — 距離を取る`;
    else if (hpPct <= 30) text = `体力 ${Math.ceil(hpPct)}% — 無理をしない`;
    else if (run.boss && (run.boss.windup || 0) > 0.25) text = 'ボス予備動作 — 外へ走る';
    else if (run.midBoss && (run.midBoss.windup || 0) > 0.25) text = '中ボスの予備動作 — 離れる';
    if (!text) {
      if (this._dangerShown) { hudAlert('', 'warn', 0); this._dangerShown = ''; }
      return;
    }
    // 外部で消された場合でも食い違わないよう、毎回DOMへ同期する。
    // 回復して条件を外れたら、そのフレームで必ず消える。
    this._dangerShown = text;
    hudAlert(text, 'warn', 0);
  }

  /** 「次にすること」を 1 つだけ。用が済んだら消える。 */
  _nextAction(run, p) {
    if (run.paused) { hudNext(''); return; } // 鍛冶中は通知を出さない
    const touch = typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)').matches || (navigator.maxTouchPoints > 0 && window.innerWidth <= 720));
    const report = run.weaponReport();
    const isOn = (r) => r.active ?? r.ok ?? r.res?.active;
    // 語が 1 つも置かれていない空の武器は「崩れた文」ではない。
    // 作った直後から戦闘中ずっと警告が出続け、本当に崩れた文と区別できなくなる。
    if (run.pendingChoices?.length) { hudNext(''); return; }
    const broken = report.filter((r) => !isOn(r)
      && (r.wi?.sentence?.words || []).filter(Boolean).length > 0).length;
    if (broken) { hudNext(touch ? '<b>文が崩れている</b> — 右上の「語」で語を足す' : `<b>文が崩れている</b> — <kbd>Q</kbd> で語を足す`); return; }
    // 文の頭になれる語を語彙に持っているか。canCraftFromWord は武器数の上限も見るため、
    // 空の武器が既にある場合 (3 本目が空でも) はこちらで判定する。
    const headWord = run.lexiconFreeCount > 0
      && run.lexicon.some((w) => w && canCraftFrom(w.text).ok);
    const emptyWeapon = report.some((r) => (r.wi?.sentence?.words || []).filter(Boolean).length === 0);
    if (headWord && emptyWeapon) {
      // 空の武器があるのに「新しい武器を作れる」と言うと、作るべきは 3 本目だと誤解する。
      hudNext(touch ? '<b>空の武器に文を組める</b> — 右上の「語」で語を置く' : '<b>空の武器に文を組める</b> — <kbd>Q</kbd> で語を置く');
      return;
    }
    if (headWord && run.weapons.length < 3) {
      hudNext(touch ? '<b>新しい武器を作れる</b> — 右上の「語」で文を組む' : '<b>新しい武器を作れる</b> — <kbd>Q</kbd> で文を組む');
      return;
    }
    if (p.stamina < 12) { hudNext('スタミナ切れ — 少し待つと回復'); return; }
    if (!run.stage.boss && !run.endless) {
      const left = run.stage.time - run.time;
      if (left > 0 && left <= 10) { hudNext(`あと <b>${Math.ceil(left)} 秒</b> — 生き残る`); return; }
    }
    hudNext('');
  }

  /** 語の効果を 1 行にまとめる (3 択のカードと詳細)。 */
  fxLine(w) {
    const info = WORDS[w.text];
    if (!info) return '';
    return makeFxLine(info.fx, FX_LABEL, 3);
  }

  /**
   * 能力表示。ラベルと数値を別の要素にして、桁がずれても読み分けられるようにする。
   * 並びが変わらないので、更新は中身のテキストだけ差し替える。
   */
  renderStats(s) {
    const rows = statRows(s);
    if (!this._statNodes || this._statNodes.length !== rows.length) {
      clear(this.hudStats);
      this._statNodes = rows.map((r) => {
        const node = el('div', { class: 'statbox' },
          el('span', { class: 'statbox-k' }, r.label),
          el('b', { class: 'statbox-v' }, r.value),
        );
        this.hudStats.append(node);
        return { node, k: node.querySelector('.statbox-k'), v: node.querySelector('.statbox-v') };
      });
    }
    for (let i = 0; i < rows.length; i++) {
      const { node, k, v } = this._statNodes[i];
      const r = rows[i];
      k.textContent = r.label;
      v.textContent = r.value;
      node.className = 'statbox' + (r.kind ? ` ${r.kind}` : '');
      node.title = `${r.label} ${r.value}`;
    }
  }
}

