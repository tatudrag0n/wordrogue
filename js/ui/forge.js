// ============================================================================
// ワードローグ — 言葉鍛冶 (文の組み立て画面)
//
// 枠に語を嵌めるのではない。語を自由に並べて文にする。
//   語彙の語を文の行へドラッグすると、落とした x 座標に近い境目へ差し込む。
//   語の置き換えはしない。文の中の語はドラッグで並べ替えられる。
//   文の語を語彙の箱へドラッグすると語彙へ戻る。
//   文は語と語のあいだに空間を置かず、そのまま連結して見せる。
//
// 接続詞は語の直後に付く。語の横にあるだけなので、
// 文の並びを動かしても骨組みはそのまま残る。
//   語をタップするたびに、その語に付く接続詞が切り替わる。
//   候補はその語のプール (words.pool.js) だけ。一周すると「接続詞なし」になる。
//   例 「斬」→ る → られた → り → 無し
// 文は 10 文字まで。
// ============================================================================

import { $, el, clear } from '../core/util.js';
import {
  WORDS, CATEGORIES, CONNECTOR_LIST, possibleCompounds, evaluate, makeWord, BASIC_WEAPONS,
} from '../data/words.js?v=3.42';
import { rankIndex } from '../data/ranks.js';
import { CONNECTORS, CONNECT_ORDER } from '../data/words.connect.js';
import { KIND_LABEL, WEAPON_MAX } from '../data/weapons.js?v=3.42';
import { FX_LABEL, PS_LABEL, weaponTags } from './labels.js';
import { SenPad } from './senpad.js?v=3.42';

const round = (v) => (Number.isInteger(v) ? v : Math.round(v * 100) / 100);

/** 語の体側の効果 (p.) を一行に。部位強化でだけ効く分。 */
function selfLine(player) {
  const out = [];
  for (const [k, v] of Object.entries(player || {})) {
    if (!v) continue;
    out.push(`${PS_LABEL[k] || k} ${v > 0 ? '+' : ''}${round(v)}`);
  }
  return out.join(' ');
}

/**
 * 語に付く接続詞のチップ。語チップのすぐ右に並べて「語の直後」を表す。
 * ここをタップしても、その語が持つ接続詞が切り替わる (語と同じ操作)。
 */
function renderConnector(forge, place, conn) {
  const title = conn
    ? `接続詞「${conn.text}」 — ${CONNECTORS[conn.text]?.desc || ''}`
      + '\nタップ: 接続詞をメニューから選ぶ'
    : '接続詞なし。タップすると接続詞を選べる。'
      + '\n(語本体のタップで順に切り替えることもできる)';  
  const node = el('div', {
    class: conn ? 'sen-conn filled' : 'sen-conn empty',
    title,
  }, el('span', {}, conn ? conn.text : ''));
  // 接続詞のチップは一発で選べるメニューを開く。語本体は今まで通り順に回る。
  forge.makeTappable(node, () => forge.openConnPicker(place, node));
  return node;
}

export class Forge extends SenPad {
  /** @param {object} run */
  constructor(run, opt) {
    super(opt);
    this.run = run;
    this.opt = opt;
    this.root = $('#forge');
    this.listEl = $('#forgeWeapons');
    this.lexiconEl = $('#forgeLexicon');
    // conn-pool は削除し、接続詞は語チップの直後に表示する。
    this.lexiconCount = $('#lexiconCount');
    this.detailEl = $('#forgeDetail');
    this.statusEl = $('#forgeStatus');
    this.hintEl = $('#forgeHint');
    this.hintBtn = $('#btnForgeHint');
    this.forgetBtn = $('#btnForgeForget');

    /** @type {object|null} 語彙からタップで選んだ語。次に文をタップで置ける。 */
    this.armed = null;
    /** 文の中から長押しで持ち上げた語。 */
    this.held = null;
    /** 「忘れる」モード。語彙の語をタップすると捨てる。 */
    this.forgetMode = false;
    /** 直前の操作の結果 (空にした / 語を置いたときの delta)。詳細欄に出す。 */
    this.msg = null;
    /** 直前に接続詞を切り替えた語。使える接続詞を詳細欄に出すために持つ。 */
    this.focusPlace = null;
    this.hintOn = false;
    /** 直前の操作を戻すための控え (語・接続詞の並び)。 */
    this.undoStack = [];
    /** 武器ごとの熟語 (成立の瞬間に光らせるため、前回の状態を覚える)。 */
    this._idiomSeen = new Map();
    /** 開いた直後の初回描画では光らせない。 */
    this._idiomPrimed = false;
    /** 「戻す」ボタン。無い環境 (最小 DOM) では null。 */
    this.undoBtn = $('#btnForgeUndo');
    /** 接続詞を選ぶメニュー。開いている間だけ document.body に居る。 */
    this.pickerEl = null;

    /** ドラッグ中の置き場。 */
    this.dragFrom = null;
    /** data-place のキー -> 置き場。描き直すごとに作り直す。 */
    this.placeById = new Map();
    /** 文の行 -> その文の置き場。ドロップは行のどこでも受ける。 */
    this.senDropRows = this.rows;
    this._hotId = '';
    /** ドラッグした直後。タップの誤発火を防ぐ。 */
    this.suppressClick = false;
    /** ドラッグ中の語の影。document.body に置いて描画の作り直しを越える。 */
    this.ghost = null;
    /** 影と指の位置の差。掴んだ位置が抜けないようにする。 */
    this.ghostOff = null;
    /** 影の元になった要素 (薄く表示する)。 */
    this.dragSrc = null;
    /** ノード -> pointerdown を開始した位置。タップ判定の基点。 */
    this.downAt = new WeakMap();

    $('#forgeClose').addEventListener('click', () => this.close());
    $('#forgeBack').addEventListener('click', () => this.close());
    // タブ右上の「?」。初回の説明を開き直せる。
    this.helpBtn = $('#btnForgeHelp');
    this.helpBtn?.addEventListener('click', () => this.opt.tip?.('forge'));
    this.hintBtn.addEventListener('click', () => {
      this.hintOn = !this.hintOn;
      this.hintEl.hidden = !this.hintOn;
      this.render();
    });
    this.forgetBtn.addEventListener('click', () => {
      this.opt.audio?.tap?.();
      this.toggleForget();
    });
    this.undoBtn?.addEventListener('click', () => this.undo());

    // 語彙の検索と並び替え。部位・デッキ・辞書と同じ 3 種 (+ 元どおり)。
    this.lexQuery = '';
    this.lexSort = 'slot';
    const lexInput = $('#lexSearch');
    if (lexInput && !lexInput.dataset.wired) { lexInput.dataset.wired = '1';
    lexInput.addEventListener('input', () => {
      this.lexQuery = lexInput.value.trim();
      this.renderLexicon();
    }); }
    const sortBox = $('#lexSort');
    if (sortBox) {
      sortBox.replaceChildren(); // Forge はランごとに作り直される。列を積み増さない
      const opts = [
        ['slot', '元どおり'],
        ['effect', '効果'],
        ['name', '名前'],
        ['rank', 'レア度'],
      ];
      for (const [key, label] of opts) {
        const b = el('button', {
          class: 'btn word-sort' + (key === 'slot' ? ' on' : ''),
          type: 'button',
          title: `${label}の順で並べる`,
        }, label);
        b.addEventListener('click', () => {
          this.opt.audio?.tap?.();
          this.lexSort = key;
          for (const sib of sortBox.querySelectorAll('.word-sort')) sib.classList.remove('on');
          b.classList.add('on');
          this.renderLexicon();
        });
        sortBox.append(b);
      }
    }
  }

  setRun(run) {
    this.run = run;
    this.armed = null;
    this.held = null;
    this.forgetMode = false;
    this.undoStack = [];
    this.closeConnPicker();
  }

  open() {
    this.armed = null;
    this.held = null;
    this._idiomSeen = new Map();
    this._idiomPrimed = false;
    this.forgetMode = false;
    this.undoStack = [];
    this.closeConnPicker();
    this.forgetBtn.classList.remove('on');
    this.root.hidden = false;
    this.run.paused = true;
    this.render();
    // 初めて開いたときだけ、短い説明を重ねる (以後は「?」から)。
    this.opt.tip?.('forge');
  }

  close() {
    const wasOpen = this.isOpen;
    this.root.hidden = true;
    this.run.paused = false;
    this.closeConnPicker();
    this.undoStack = [];
    this.armed = null;
    this.held = null;
    this.forgetMode = false;
    this.forgetBtn.classList.remove('on');
    this.dragFrom = null;
    this.root.classList.remove('placing');
    this.endGhost();
    this.clearDropMarks();
    if (wasOpen) this.opt.onClose?.();
  }

  get isOpen() { return !this.root.hidden; }

  toggle() { this.isOpen ? this.close() : this.open(); }

  /** 画面を再描画する。 */
  render() {
    this.closeConnPicker();
    this.placeById.clear();
    this.senDropRows.clear();
    this._hotId = '';
    if (this.undoBtn) this.undoBtn.disabled = this.undoStack.length === 0;
    // 語を選んだ状態。置き場が分かるよう、文の行をやや目立たせる。
    this.root.classList.toggle('placing', !!this.armed || !!this.held);
    // 武器3本では行と語彙を詰めないと3本目と語彙2段目が切れる (uiux.css)。
    this.root.classList.toggle('forge-many', (this.run.weapons || []).length >= 3);
    // 再描画で中身を作り直すとスクロール位置が先頭へ戻る。
    // 3本目の行を見ながら語を選ぶと見失うので、位置を保つ。
    const scrolls = [this.listEl, this.lexiconEl, this.detailEl]
      .map((box) => (box ? box.scrollTop : 0));
    this.renderWeapons();
    this.renderLexicon();
    this.renderDetail();
    this.renderStatus();
    if (this.hintOn) this.renderHint();
    [this.listEl, this.lexiconEl, this.detailEl].forEach((box, i) => {
      if (box && scrolls[i]) box.scrollTop = scrolls[i];
    });
  }

  /**
   * 文の状態を 1 行で。成立 / 不成文・攻撃型・届く距離・扇・理由。
   * 語を置いた瞬間に変わる。1 本でも不成文なら「不成文」を主にする。
   */
  renderStatus() {
    const box = this.statusEl;
    if (!box || !this.run) return;
    const report = this.run.weaponReport();
    const isOn = (r) => r.active ?? r.ok ?? r.res?.active;
    // 語が 1 つも置かれていない空の武器は「崩れた文」ではない (HUD の警告と同じ扱い)。
    // 作った直後に、成立している主武器まで不成文に見せない。
    const wordCount = (r) => (r.wi?.sentence?.words || []).filter(Boolean).length;
    const active = report.filter((r) => isOn(r));
    // 成立した文があるとき、1語だけの作りかけ (「貫」単独など) は
    // 崩れた文ではない。空の武器・動詞待ちと同じく、見出しを占有しない。
    const broken = report.filter((r) => !isOn(r) && wordCount(r) > 0
      && !(active.length && wordCount(r) === 1));
    const res = broken.length ? broken[0].res : (active[0]?.res || report[0]?.res);
    if (!res) {
      box.dataset.state = 'ng';
      box.textContent = '武器が無い。語を並べて文を作る。';
      return;
    }
    const ok = broken.length === 0 && !!res.active;
    // 成立した武器があるのに作りかけの2本目が崩れているとき、見出しを
    // 「不成文」で占有すると主武器まで崩れて見え、理由文も1行で切れる。
    // 主武器を主にして、不成文は本数だけ添える (理由は武器行に出る)。
    const mixed = !ok && active.length > 0 && broken.length > 0;
    const pendingOnly = !ok && broken.length > 0 && broken.every((r) => r.res?.pending);
    box.textContent = '';
    box.append(el('b', {}, ok || mixed ? '成立' : pendingOnly ? '動詞待ち' : '不成文'));
    // 見出しは判定の対象だけ。成立時は成立した武器、不成文時は崩れた武器のみを並べる。
    const shown = ok || mixed ? active : (broken.length ? broken : report);
    const title = shown.map((r) => (r.res?.title || (r.res?.text || '').trim() || '（空の文）')).join(' ／ ');
    box.append(el('span', {}, title));
    if (mixed) {
      box.append(el('span', {}, `（不成文 ${broken.length} 本）`));
    } else if (ok) {
      // 上部ステータスは全武器分を出す。1本目だけ出すと、2本目の
      // 貫通などの性質がここに反映されていないように見える。
      const seen = new Set();
      for (const r of active) {
        const kind = KIND_LABEL[r.res.kind] || r.res.kind;
        if (!seen.has(kind)) {
          seen.add(kind);
          box.append(el('span', { class: 'ux-fs-tag is-shu' }, kind));
        }
        for (const t of weaponTags(r.res, r.wi, KIND_LABEL)) {
          if (seen.has(t)) continue;
          seen.add(t);
          box.append(el('span', { class: 'ux-fs-tag' }, t));
        }
      }
      // 文格「成立」(plain) は先頭の成立表示と重なるので出さない。
      if (res.gradeInfo?.name && res.gradeInfo.key !== 'plain') box.append(el('span', { class: 'ux-fs-tag' }, res.gradeInfo.name));
    } else {
      // 状態行は要点だけ。全文は武器行の理由に出す (同じ文を2度並べると
      // 鍛冶の高さを食って語彙と詳細が押し出される)。
      const why = (res.reasonText || '日本語として通らない。').split('。')[0] + '。';
      box.append(el('span', { class: 'ux-fs-reason' },
        why + (broken.length > 1 ? `（不成文の武器が ${broken.length} 本）` : '')));
    }
    box.dataset.state = ok || mixed ? 'ok' : 'ng';
    box.setAttribute('aria-label', `${ok || mixed ? '成立' : pendingOnly ? '動詞待ち' : '不成文'}: ${title}${mixed ? `（不成文 ${broken.length} 本）` : ''}`);
  }

  /** 置き場が属する文 (武器の文)。 */
  senOf(place) {
    if (!place || place.kind === 'lexicon') return null;
    return place.wi ? place.wi.sentence : null;
  }

  /** 置き場に置かれている語。 */
  wordAt(place) {
    if (!place) return null;
    if (place.kind === 'lexicon') return this.run.lexicon[place.index] || null;
    const sen = this.senOf(place);
    const e = sen && sen.at(place.index);
    return e ? e.word : null;
  }

  /**
   * 熟語を構成している語の位置 (文中の index の集合)。
   * 評価結果の文面から熟語の文字範囲を割り出し、語ごとに重なるかで決める。
   * 接続詞 (発電「する」など) は直前の語の一部として扱う。
   */
  idiomWordIndices(sen, ev) {
    const out = new Set();
    const phrase = ev?.idiom?.phrase;
    if (!phrase || !ev?.text) return out;
    const at = ev.text.indexOf(phrase);
    if (at < 0) return out;
    const end = at + phrase.length;
    let pos = 0;
    sen.entries.forEach((e, i) => {
      const wLen = e.word.text.length;
      if (pos < end && pos + wLen > at) out.add(i);
      pos += wLen + (e.conn ? e.conn.text.length : 0);
    });
    return out;
  }

  /** 武器語から作った文を 1 本外す。固定の武器 (刃・銃…) は外せない。 */
  dropWeaponRow(wi) {
    if (this.suppressClick) return { ok: false, reason: 'ignore' };
    this.beginEdit();
    const r = this.run.dropWeapon(wi);
    if (r.ok) {
      this.msg = `文「${wi.sentence.text || '空の文'}」を外した — ${r.returned} 語を語彙へ戻す。`;
      this.armed = null;
      this.held = null;
      this.opt.audio?.uns?.();
    } else {
      this.popEdit();
      this.msg = r.reason === 'fixed'
        ? 'はじめから持っている武器の文は外せない。語を入れ替えて使ってください。'
        : 'もう 1 本足りない — 文を外すと攻撃しなくなる。';
      this.opt.audio?.broken?.();
    }
    this.opt.onChange?.();
    this.render();
    return r;
  }

  /**
   * 文を 1 行に並べる。語と、その直後の接続詞。
   * 語と語のあいだには何も置かない (隙間も「＋」も出さない)。
   * ドロップは行のどこでも受ける。落とした x 座標に近い語の境目へ入る。
   */
  renderSentenceRow(sen, opt = {}) {
    const row = el('div', { class: 'sen-row' });
    const wordKind = 'slot';
    const wIdx = opt.wIdx;
    const wi = opt.wi || null;

    // 文の行そのものがドロップ先。語の間の空白を狙わせない。
    if (wi) {
      row.dataset.sen = String(wIdx ?? '');
      this.senDropRows.set(row, { wi, wIdx });
      // 語を持ち上げている / 選んでいるときに、行の余白を押すと置く。
      // 末尾追加だと「氷の鋏」のつもりが「鋏氷」になるので、武器語の前へ入れる。
      // 位置を選びたいときは語チップ自体をタップする (その語の前に入る)。
      // スクロールの指を拾わないよう、動いた量はタップと同じ 7px まで。
      let rowDown = null;
      row.addEventListener('pointerdown', (ev) => {
        if (ev.target === row) rowDown = { x: ev.clientX, y: ev.clientY };
      });
      row.addEventListener('pointerup', (ev) => {
        const down = rowDown;
        rowDown = null;
        if (ev.target !== row || !down || this.suppressClick || this.dragFrom) return;
        if (Math.hypot(ev.clientX - down.x, ev.clientY - down.y) > Forge.DRAG_SLOP) return;
        if (!this.armed && !this.held) return;
        const placing = this.armed || this.held?.word;
        let index = sen.count;
        if (placing && !BASIC_WEAPONS.has(placing.text)) {
          for (let i = sen.words.length - 1; i >= 0; i--) {
            if (BASIC_WEAPONS.has(sen.words[i].text)) { index = i; break; }
          }
        }
        this.onGapTap({ kind: 'gap', wi, wIdx, index });
      });
      row.addEventListener('pointercancel', () => { rowDown = null; });
    }

    if (!sen.count && !sen.tailText) {
      row.append(el('div', { class: 'sen-empty' }, 'ここに語を置く（タップ／ドラッグ）'));
    }

    sen.entries.forEach((e, i) => {
      const place = { kind: wordKind, index: i, wi, wIdx };
      row.append(this.renderWordChip(e, place, opt.idiomIdx?.has(i), opt.idiomName));
    });
    // 末尾語 (「人」) は枠の外に固定で付く。
    if (sen.tailText) {
      row.append(el('div', {
        class: 'sen-word sen-tail',
        title: `「${sen.tailText}」— 固定で付きます。外せません。`,
      }, el('span', {}, sen.tailText)));
    }
    return row;
  }

  /** 文の中の 1 語。右に、その語の直後の接続詞が付く。 */
  renderWordChip(entry, place, inIdiom = false, idiomName = '') {
    const w = entry.word;
    const conn = entry.conn;
    const cat = CATEGORIES[w.cat] || CATEGORIES.modifier;
    const isArmed = (this.armed && this.armed === w) || (this.held && this.held.word === w);
    const isHeld = !!(this.held && this.held.word === w);
    const chip = el('div', {
      class: 'sen-word' + (isArmed ? ' armed' : '') + (isHeld ? ' held' : '')
        + (inIdiom ? ' idiom-word' : ''),
      style: inIdiom ? {} : { borderColor: cat.color },
      title: `${w.text} [${cat.name}]`
        + (inIdiom ? `\n熟語「${idiomName}」を構成する語` : '')
        + `\nタップ: 後ろの接続詞を切り替える`
        + `\n長押し: 接続詞の一覧 (スクロールで選ぶ)`
        + `\nドラッグ: 並べ替える / 語彙へ戻す (語の置き換えはしない)`
        + `\n使える接続詞: ${this.connListText(entry, place)}`,
    }, el('span', {}, w.text));
    // 長押しは「持ち上げ」から接続詞の一覧へ (要求)。並べ替えはドラッグで行う。
    this.makeDraggable(chip, place, () => this.onWordTap(place), () => this.openConnPicker(place, chip));

    // 接続詞は語の直後に置く。語と同じタップで切り替わる。
    const connChip = renderConnector(this, place, conn);

    // 語を語彙へ戻すのは、語を語彙へドラッグする操作に一本化した。

    // 「語 + 接続詞」をひとまとまりの語として扱う。
    const item = el('div', { class: 'sen-item' }, chip, connChip);
    return item;
  }

  /** 文の中の語を語彙へ戻す。語彙が満杯なら語彙の最古の 1 語を捨てる。 */
  returnWord(place) {
    if (this.suppressClick) return { ok: false, reason: 'ignore' };
    const word = this.run.wordAtPlace(place);
    if (!word) return { ok: false, reason: 'empty' };
    this.held = null;
    this.armed = null;
    this.beginEdit();
    const r = this.run.toLexicon(word);
    if (r.ok) {
      this.msg = `「${word.text}」を語彙へ戻した。`;
      this.opt.audio?.uns?.();
    } else {
      this.popEdit();
      this.msg = r.reason === 'full'
        ? '語彙が満杯。文から語を外せない。'
        : `「${word.text}」は戻せなかった (${r.reason})。`;
      this.opt.audio?.broken?.();
    }
    this.opt.onChange?.();
    this.render();
    return r;
  }

  /** その語に使える接続詞の並び (ヒント用)。 */
  connListText(entry, place) {
    const sen = this.senOf(place);
    if (!sen) return '—';
    const opts = sen.connOptions(place.index);
    if (!opts.length) return 'なし';
    const cur = entry.conn ? entry.conn.text : 'なし';
    return `${opts.join(' → ')} → なし (今: ${cur})`;
  }

  /** 使える接続詞をタップできるチップ列で出す。全文が折り返して読める形。 */
  connChips(entry, place) {
    const sen = this.senOf(place);
    const wrap = el('span', { class: 'dl conn-list' });
    wrap.append(el('span', { class: 'conn-list-label' }, 'この語に使える接続詞'));
    if (!sen) { wrap.append(el('span', {}, '—')); return wrap; }
    const opts = sen.connOptions(place.index);
    const cur = entry.conn ? entry.conn.text : null;
    const row = el('span', { class: 'conn-chips' });
    const add = (text, label) => {
      const b = el('button', {
        class: 'conn-chip' + (text === cur ? ' cur' : ''), type: 'button',
      }, label);
      this.makeTappable(b, () => this.pickConnector(place, text));
      row.append(b);
    };
    for (const c of opts) add(c, c);
    add(null, 'なし');
    wrap.append(row);
    return wrap;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 戻す (取り消し) と接続詞のメニュー
  //
  // 語を 1 つ置くにも、接続詞を狙った形にするにも、以前は何度も叩く必要が
  // あった。ここでは (1) 直前の操作を 1 タップで戻せるようにし、
  // (2) 接続詞はメニューから一発で選べるようにする。
  // ───────────────────────────────────────────────────────────────────────────

  /** いまの文の状態を控える。語と接続詞を文字列で持つ。 */
  snapshot() {
    const dump = (sen) => sen.entries.map((e) => [e.word.text, e.conn ? e.conn.text : null]);
    return {
      lexicon: this.run.lexicon.map((w) => (w ? w.text : null)),
      weapons: this.run.weapons.map((wi) => dump(wi.sentence)),
    };
  }

  /** 控えた状態に戻す。 */
  restore(s) {
    const load = (sen, ents) => {
      sen.entries = ents.map(([w, c]) => ({ word: makeWord(w), conn: c ? makeWord(c) : null }));
    };
    this.run.lexicon = s.lexicon.map((t) => (t ? makeWord(t) : null));
    s.weapons.forEach((ents, i) => {
      const wi = this.run.weapons[i];
      if (!wi) return;
      load(wi.sentence, ents);
      wi._sig = null;
    });
    this.run.refreshStats();
  }








  // ───────────────────────────────────────────────────────────────────────────
  // 武器の文
  // ───────────────────────────────────────────────────────────────────────────
  renderWeapons() {
    const list = this.listEl;
    clear(list);

    if (this.run.weapons.length < WEAPON_MAX) {
      const row = el('div', { class: 'wrow wrow-empty' });
      const btn = el('button', { class: 'btn', type: 'button' },
        `＋ 新しい武器を作る（あと ${WEAPON_MAX - this.run.weapons.length} つ）`);
      this.makeTappable(btn, () => {
        const r = this.run.createBlankWeapon();
        if (r.ok) { this.opt.audio?.tap?.(); this.render(); }
      });
      row.append(btn);
      // 語彙が空でも作れる (文の語を移して分ける使い方がある) が、
      // 空のままでは撃てないことをその場で伝える。
      const lexEmpty = !this.run.lexicon.some(Boolean);
      row.append(el('span', { class: 'muted' },
        lexEmpty
          ? '語彙は空。レベルアップで語を得るか、文の語を移して組む。空のままでは撃てない。'
          : '作った文は空。語彙の語を並べて文を組み立てると攻撃できる。'));
      list.append(row);
    }

    let anyBorn = false;
    for (const [n, wi] of this.run.weapons.entries()) {
      const res = wi.resolve(this.run.player.stats);
      // 熟語が新しく成立した瞬間だけ、行ごと光らせる。
      const phrase = res.evalResult.idiom?.phrase || null;
      const born = this._idiomPrimed && !!phrase && this._idiomSeen.get(n) !== phrase;
      this._idiomSeen.set(n, phrase);
      if (born) anyBorn = true;
      // 格が上がった瞬間だけスタンプを押す。開いた直後は静かに置く。
      const gradeRank = !res.active ? 0 : res.grade === 'great' ? 3 : res.grade === 'idiom' ? 2 : 1;
      if (!this._gradeSeen) this._gradeSeen = new Map();
      const prevGrade = this._gradeSeen.get(wi.uid);
      this._gradeSeen.set(wi.uid, gradeRank);
      const stampIn = prevGrade != null && gradeRank > prevGrade;
      const row = el('div', {
        class: 'wrow' + (res.active ? ` ${res.grade} has-stamp` : res.pending ? ' pending' : ' broken')
          + (born ? ' idiom-born' : ''),
      });
      // 行の余白 (見出し・効果表示) へ落としても文に入れられる。
      row.dataset.padRow = '1';

      const head = el('div', { class: 'wrow-head' },
        // 武器名 (文面) は語の並びそのものなので、ここでは表示しない (要求)。
        // 不成文の文に攻撃形式のタグは付けない (氷単独に斬撃が出ていた)。
        res.active ? el('span', { class: 'wrow-kind' }, KIND_LABEL[res.kind] || res.kind) : null,
        (res.active && wi.def.trait && wi.def.trait !== (KIND_LABEL[res.kind] || res.kind)) ? el('span', { class: 'wrow-kind', title: wi.def.traitDesc || '' }, wi.def.trait) : null,
        el('span', { class: 'wrow-lv' }, `${wi.sentence.len} / ${wi.sentence.maxLen} 文字`),
        res.tail
          ? el('span', { class: 'wrow-kind wrow-tail' }, res.special ? `特殊武器 ${res.tail}` : `武器語 ${res.tail}`)
          : (res.pending || wi.def.special)
            ? el('span', { class: 'wrow-kind dim wrow-tail' }, '特殊武器 動詞待ち')
            : el('span', { class: 'wrow-kind dim wrow-tail' }, '武器語なし'),
        el('span', { class: `wrow-grade grade-${res.grade}` },
          res.active ? res.gradeInfo.name : res.pending ? '動詞待ち' : '不成文'),
      );
      // 武器語から作った文は、ここで行ごと外せる。外すと語は語彙へ戻る。
      // (3 本が埋まったまま空いた文だけ残して新しい武器語が取れない、を防ぐ)
      if (wi.def.isForm) {
        // 表示は現在の文に追随させる。作ったときの頭の語 (def.name) を
        // 残すと、語を移した後も「雷 の文を外す」のまま中身と食い違う。
        const curName = wi.sentence.text || '空の文';
        const dropBtn = el('button', {
          class: 'wrow-drop', type: 'button',
          title: `「${curName}」を外す。入っている語は語彙へ戻る`,
          'aria-label': `${curName} の文を外す`,
        }, el('span', {}, '文を外す'));
        this.makeTappable(dropBtn, () => this.dropWeaponRow(wi));
        head.append(dropBtn);
      }
      // 並び直すときに全部戻すのはタップ 1 回で済むようにする。
      if (wi.sentence.count) {
        const clearBtn = el('button', {
          class: 'wrow-clear', type: 'button',
          title: 'この文の語をすべて語彙へ戻す',
          'aria-label': `${wi.sentence.text || '空の文'} の文を空にする`,
        }, el('span', {}, '空にする'));
        this.makeTappable(clearBtn, () => this.clearSentence(wi.sentence));
        head.append(clearBtn);
      }
      row.append(head);

      if (!res.active) {
        row.append(el('div', { class: 'wrow-why' }, res.reasonText));
      } else {
        // 文の力を出す。漢字を積んだだけの文も成立するが、送り仮名・助詞で
        // 文らしく組むと文の力が上がって明確に強くなることをここで示す。
        const power = res.evalResult.fx?.power || 1;
        const powerMul = res.stats?.powerMul || (0.8 + 0.2 * power);
        const natural = res.evalResult.natural || 0;
        // この行はスマホ幅で1行省略表示になる。熟語の前置きが付くと
        // 末尾の案内が右端で切れる (聖槍で再現) ので、熟語のときは
        // 案内を落として数値まで全部見える形にする。
        const base = `文の力 ×${power.toFixed(2)}（補正 ×${powerMul.toFixed(2)}）`;
        const hint = res.evalResult.idiom
          ? base
          : base + (natural >= 1.5 ? '文らしく組めている' : '送り仮名・助詞で強くなる');
        row.append(el('div', { class: 'wrow-why wrow-power' },
          (res.evalResult.idiom
            ? `熟語「${res.evalResult.idiom.name}」成立。${hint}`
            : hint)));
      }

      let stampEl = null;
      if (res.active) {
        stampEl = el('span', {
          class: 'wrow-stamp' + (stampIn ? ' stamp-in' : '') + (gradeRank >= 3 ? ' great' : ''),
          'aria-hidden': 'true',
        }, res.gradeInfo?.name || '成立');
        row.append(stampEl);
      }
      row.append(this.renderSentenceRow(wi.sentence, {
        wi, wIdx: n,
        idiomIdx: this.idiomWordIndices(wi.sentence, res.evalResult),
        idiomName: res.evalResult.idiom?.name || '',
      }));
      const statsEl = this.renderStats(res, wi);
      row.append(statsEl);
      list.append(row);
      // 統計行が折り返すと固定の bottom ではスタンプがチップに重なる。
      // 実測した統計行の高さぶんだけスタンプを上へ逃がす。
      if (stampEl && statsEl.offsetHeight) {
        stampEl.style.bottom = `${statsEl.offsetHeight + 10}px`;
      }
    }
    if (anyBorn) { this.opt.audio?.phrase?.(); }
    this._idiomPrimed = true;
  }

  renderStats(res, wi) {
    // 詳細は1行に圧縮する。格は見出しとスタンプ、特性は見出しチップにある。
    // 戦闘中の武器カードは文とゲージだけにしたので、Lv・威力・性質タグ・
    // 攻撃間隔はここで全部見られるようにする。自然さの内訳や0の値は出さない。
    const wrap = el('div', { class: 'wrow-stats' });
    if (!res.active) return wrap;
    const st = res.stats || {};
    wrap.append(el('span', { class: 'stat' }, `Lv${wi.level}`));
    if (st.dmg) wrap.append(el('span', { class: 'stat up' }, `威力 ${Math.round(st.dmg)}`));
    for (const t of weaponTags(res, wi, KIND_LABEL)) wrap.append(el('span', { class: 'stat prop' }, t));
    if (st.rate) wrap.append(el('span', { class: 'stat' }, `間隔 ${(1 / st.rate).toFixed(1)}秒`));
    if (res.fusion) wrap.append(el('span', { class: 'stat fusion' }, `融合 ${res.fusion.name}`));
    if (res.compose) {
      wrap.append(el('span', { class: 'stat compose' },
        `合成 ${KIND_LABEL[res.compose.main] || res.compose.main}→${KIND_LABEL[res.compose.sub] || res.compose.sub}`));
    }
    return wrap;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 語彙
  // ───────────────────────────────────────────────────────────────────────────
  /** 語の効果の合計 (並び替え用のざっくりした強さ)。 */
  lexEffectTotal(w) {
    let sum = 0;
    for (const v of Object.values(w.fx || {})) {
      if (typeof v === 'number') sum += Math.abs(v);
    }
    for (const v of Object.values(w.player || {})) {
      if (typeof v === 'number') sum += Math.abs(v);
    }
    return sum;
  }

  /** 語の効果を文字にしたもの (検索用)。 */
  lexEffectText(w) {
    const lines = [];
    for (const [k, v] of Object.entries(w.fx || {})) {
      if (!v) continue;
      lines.push(`${FX_LABEL[k] || k} ${v}`);
    }
    for (const [k, v] of Object.entries(w.player || {})) {
      if (!v) continue;
      lines.push(`体 ${PS_LABEL[k] || k} ${v}`);
    }
    return lines.join(' ');
  }

  renderLexicon() {
    const box = this.lexiconEl;
    clear(box);

    // 検索と並び替え。**置き場 (data-place) は実スロットの番号のまま**。
    // 見た目の順を変えても、ドラッグとタップの行き先がずれない。
    const q = this.lexQuery || '';
    const filled = this.run.lexicon
      .map((w, i) => ({ w, i }))
      .filter(({ w }) => !!w);
    let view = filled;
    if (q) {
      view = view.filter(({ w }) => w.text.includes(q) || this.lexEffectText(w).includes(q));
    }
    if (this.lexSort !== 'slot') {
      view = [...view];
      const byName = (a, b) => a.w.text.localeCompare(b.w.text, 'ja');
      if (this.lexSort === 'name') {
        view.sort(byName);
      } else if (this.lexSort === 'rank') {
        view.sort((a, b) => rankIndex(b.w.text) - rankIndex(a.w.text)
          || this.lexEffectTotal(b.w) - this.lexEffectTotal(a.w) || byName(a, b));
      } else {
        view.sort((a, b) => this.lexEffectTotal(b.w) - this.lexEffectTotal(a.w) || byName(a, b));
      }
    }

    const renderChip = (w, i) => {
      const cat = CATEGORIES[w.cat] || CATEGORIES.modifier;
      const info = WORDS[w.text];
      const node = el('div', {
        class: 'pword'
          + (this.armed === w ? ' armed' : '')
          + (this.forgetMode ? ' forgetable' : '')
          // 体に効く効果 (p.) を持つ語は、部位強化でもそのまま効く
          + (info?.player ? ' is-self' : ''),
        style: { borderColor: cat.color },
        title: this.forgetMode
          ? `${w.text} を忘れる（捨てる）`
          : `${w.text} [${cat.name}]\nタップで選んで、文の語か行の余白をタップすると置けます。`
            + (this.run.canCraftFromWord(w) ? '\n選ぶと詳細欄のボタンで新しい文も作れます。' : '')
            + (info?.player ? `\n体にも効く: ${selfLine(info.player)}` : ''),
      }, el('span', {}, w.text));
      // 語彙は1マス1語。同じ語が複数あればマスも複数出るので、個数バッジは付けない
      // (付けると「強×2」のマスともう1マスの「強」で3個に見える)。
      // ランクの印。文字でなく色ドットで示す (名前はツールチップ)。
      const rk = rankIndex(w.text);
      if (rk > 0) {
        const RANK_COLORS = ['#6b7383', '#12a58a', '#2f7fc4', '#8b5cf6', '#d9a406'];
        node.append(el('span', {
          class: 'pword-rank', style: { backgroundColor: RANK_COLORS[Math.min(RANK_COLORS.length - 1, rk)] },
          title: `ランク ${rk}`,
        }, ''));
      }
      const place = { kind: 'lexicon', index: i };
      this.makeDropTarget(node, place);
      if (this.forgetMode) this.makeTappable(node, () => this.onPoolTap(w));
      else this.makeDraggable(node, place, () => this.onPoolTap(w));
      // タイルのタップは選択だけ。以前は右上の「＋」がタイル中央まで
      // 覆っていて、選択のつもりのタップで新しい文が自動生成された。
      // 新しい文は、選んだ後に詳細欄へ出る専用ボタンでだけ作る。
      box.append(node);
    };

    if (this.lexSort === 'slot' && !q) {
      // 語のあるマスだけ描く。空きは「戻す先」として1マスだけ残す
      // (空の点線箱を12個並べると、語が無い画面に見える)。
      let emptyShown = false;
      for (const [i, w] of this.run.lexicon.entries()) {
        if (!w) {
          if (!emptyShown) {
            const slot = el('div', { class: 'pword empty' }, el('span', { class: 'pword-empty-label' }, '空き'));
            this.makeDropTarget(slot, { kind: 'lexicon', index: i });
            box.append(slot);
            emptyShown = true;
          }
          continue;
        }
        renderChip(w, i);
      }
      if (!filled.length) {
        box.append(el('div', { class: 'grow-words-empty' },
          '語彙は空。レベルアップで語を得ると並ぶ。'));
      }
    } else {
      if (!view.length) {
        box.append(el('div', { class: 'grow-words-empty' }, '見つからなかった。'));
      }
      for (const { w, i } of view) renderChip(w, i);
    }

    const nFilled = this.run.lexicon.filter(Boolean).length;
    this.lexiconCount.textContent = `${nFilled} / ${this.run.lexicon.length}`;
    this.lexiconCount.classList.toggle('full', this.run.lexiconFull);
    this.forgetBtn.classList.toggle('on', this.forgetMode);
    this.forgetBtn.textContent = this.forgetMode ? '忘れる (タップで捨てる)' : '忘れる';
    this.forgetBtn.disabled = nFilled === 0;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 詳細
  // ───────────────────────────────────────────────────────────────────────────
  renderDetail() {
    const d = this.detailEl;
    clear(d);

    // 直前の操作の結果。失敗した理由や、戻した語数を黙って捨てない。
    if (this.msg) {
      d.append(el('span', { class: 'dt msg' }, this.msg));
    }

    // 直前に接続詞を切り替えた語。その語に使える接続詞を全部見せる。
    // (どれが使えるかを毎回覚える必要をなくす。)
    if (!this.armed && !this.held && this.focusPlace) {
      const fw = this.padWordAt(this.focusPlace);
      const fsen = this.padSenOf(this.focusPlace);
      const fe = fsen && fsen.at(this.focusPlace.index);
      if (fw && fe) {
        d.append(el('span', { class: 'dt' }, `${fw.text}  ${fe.conn ? `接続詞 ${fe.conn.text}` : '接続詞なし'}`));
        d.append(this.connChips(fe, this.focusPlace));
        return; // 接続詞一覧を出したら既定の説明は重ねない (詳細欄が画面を溢れる)
      }
    }

    const sel = this.armed || (this.held && this.held.word) || null;
    if (!sel) {
      d.append(el('span', { class: 'dt' }, '文の中に語を自由に置く'));
      d.append(el('span', { class: 'dl' },
        '語彙の語をドラッグ、またはタップして文の語か余白をタップで置ける。'
        + '文の語はドラッグで並べ替え、語彙へ戻すこともできる。'));
      d.append(el('span', { class: 'dl' },
        '接続詞は語の右のマスをタップで一覧から選べる。語本体のタップでも順に回る。'));
      return;
    }
    if (this.held) {
      d.append(el('span', { class: 'dt' }, `${sel.text}  持ち上げ中`));
      d.append(el('span', { class: 'dl' },
        '文の語か行の余白をタップで移動。語彙をタップで語彙へ戻す。'
        + 'もう一度この語をタップで元のまま。'));
      return;
    }

    const info = WORDS[sel.text];
    const cat = CATEGORIES[info?.cat] || CATEGORIES.modifier;
    d.append(el('span', { class: 'dt' }, `${sel.text}  [${cat.name}]`));
    // 新しい文はこの専用ボタンでだけ作る。タイルのタップは選択のみ。
    const canCraft = !this.held && this.run.canCraftFromWord(sel);
    if (canCraft) d.append(this.renderCraftButton(sel, info));

    const fx = info?.fx || {};
    const parts = [];
    for (const [k, v] of Object.entries(fx)) {
      parts.push(`${FX_LABEL[k] || k} ${v > 0 ? '+' : ''}${round(v)}`);
    }
    if (info?.player) parts.push(`体 ${selfLine(info.player)}`);
    d.append(el('span', { class: 'dl' }, parts.length ? parts.join('  ') : '効果なし'));
    // 文の中にあるときだけ、その語に使える接続詞を全部見せる。
    // （語をタップすると一周する。どれが使えるかを毎回覚える必要をなくす。）
    const loc = this.run.findWordAnywhere(sel);
    if (loc && loc.where !== 'lexicon') {
      const place = { kind: 'slot', wi: loc.wi, wIdx: this.run.weapons.indexOf(loc.wi), index: loc.index };
      const sen = this.senOf(place);
      const e = sen && sen.at(loc.index);
      if (e) {
        d.append(this.connChips(e, place));
      }
    }
    if (canCraft) {
      // ボタン自体が案内になるので、長い説明は重ねない (詳細欄が溢れる)。
    } else if (info?.cat === 'element' || info?.cat === 'phenom') {
      d.append(el('span', { class: 'dl' },
        '属性・現象の語。述語を属性語の前に置くと撃つようになる（例：貫く鉄）。文末は語で閉じる。'));
    } else if (info?.cat === 'weapon') {
      d.append(el('span', { class: 'dl' },
        '武器語 (基本武器)。文の中に置くと攻撃の型が決まり、文の末尾にも置ける。'
        + '語彙からは引かず、レベルアップの 3 択でだけ得られる。'));
    } else {
      d.append(el('span', { class: 'dl' }, '文に置ける。並べた並びで文の力が上がる。'));
    }
  }

  renderHint() {
    const h = this.hintEl;
    clear(h);

    const have = new Set();
    for (const w of this.run.lexicon) if (w) have.add(w.text);
    for (const wi of this.run.weapons) for (const w of wi.sentence.words) have.add(w.text);

    h.append(el('p', {}, '漢字を積んだだけの文も成立しますが、送り仮名・助詞・接続詞で'
      + '文らしく組む（速く燃える剣、静かに癒す杖、聖なる光の弓）と文の力が大きく上がり、明確に強くなります。'
      + '接続詞 (送り仮名) は語ごとに決まっていて、直前の語にだけ付きます。'
      + '語をタップすると、その語の接続詞だけが順に切り替わり、一周したら無しになります。'
      + '連体 (〜る・〜い・〜な) は名詞を修飾し、連用 (〜く・〜に・〜り) は動詞・形容を修飾します。'
      + '「〜を」のあとには動作が要ります。'));
    const ROLE = { adn: '連体 (名詞を修飾)', adv: '連用 (動詞・形容を修飾)', case: '格' };
    const ct = el('table', { class: 'grammar' });
    for (const c of CONNECT_ORDER) {
      const info = CONNECTORS[c];
      ct.append(el('tr', {},
        el('td', { class: 'hc' }, c),
        el('td', {}, [...info.roles].map((r) => ROLE[r] || r).join(' / ')),
      ));
    }
    h.append(ct);

    const list = possibleCompounds(have, 20);
    if (!list.length) {
      h.append(el('p', {}, '今の語では熟語を作れない。レベルアップで語が増える。'));
      return;
    }
    h.append(el('p', {}, `今の語で作れる熟語 (${list.length} 種):`));
    const table = el('table');
    for (const c of list) {
      table.append(el('tr', {},
        el('td', { class: 'hc' }, c.phrase),
        el('td', {}, c.needs.join('＋')),
        el('td', {}, c.desc),
      ));
    }
    h.append(table);
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 操作
  // ───────────────────────────────────────────────────────────────────────────

  /**
   * 選んだ語から新しい文を作る専用ボタン (詳細欄に出す)。
   * 押すとその語を頭にした新しい武器の文が生まれる (最大 3 本)。
   * 属性語・現象語なら **特殊武器** — 攻撃できる動詞を述語に足すまで撃たない。
   * 語彙タイルの上には置かない。タイルのタップは選択だけに統一する。
   */
  renderCraftButton(word, info) {
    const special = info?.cat === 'element' || info?.cat === 'phenom';
    const b = el('button', {
      class: 'btn forge-craft-btn' + (special ? ' special' : ''), type: 'button',
      title: special
        ? `${word.text} — 特殊武器の文を作る (動詞を述べると撃てる)`
        : `${word.text} — この語で新しい武器の文を作る`,
      'aria-label': `${word.text} で新しい文を作る`,
    }, el('span', {}, `＋「${word.text}」で新しい文を作る`));
    this.makeTappable(b, () => this.craftFrom(word));
    return b;
  }

  /** 語を 1 つ使って新しい文を作る。語彙から語は移動する (消えない)。 */
  craftFrom(word) {
    if (this.suppressClick) return { ok: false, reason: 'ignore' };
    this.beginEdit();
    const r = this.run.craftWeaponFrom(word);
    if (r.ok) {
      this.msg = r.kind === 'special'
        ? `特殊武器「${word.text}」の文を作った — 攻撃できる動詞を述べると撃てる。`
        : `「${word.text}」で新しい文を作った。`;
      this.armed = null;
      this.held = null;
      this.opt.audio?.worn?.(r.wi ? r.wi.resolve(this.run.player.stats) : { active: true });
    } else {
      this.popEdit();
      this.msg = r.reasonText || `「${word.text}」からは文を作れない (${r.reason})。`;
      this.opt.audio?.broken?.();
    }
    this.opt.onChange?.();
    this.render();
    return r;
  }


  /** 文の語を全部語彙へ戻す (「空にする」ボタン)。 */
  clearSentence(sen) {
    if (this.suppressClick) return { ok: false, reason: 'ignore' };
    if (!sen || !sen.count) return { ok: false, reason: 'empty' };
    this.held = null;
    this.armed = null;
    this.beginEdit();
    // 後ろから戻す。語彙が満杯なら最古の 1 語が捨てる (toLexicon と同じ規則)。
    const left = [...sen.words];
    let n = 0;
    for (let i = left.length - 1; i >= 0; i--) {
      if (left[i] && this.run.toLexicon(left[i]).ok) n++;
    }
    this.msg = n ? `文を空にした — ${n} 語を語彙へ戻した。` : '文を空にした。';
    this.opt.audio?.tap?.();
    this.opt.onChange?.();
    this.render();
    return { ok: true, reason: 'cleared', count: n };
  }







  // ───────────────────────────────────────────────────────────────────────────
  // 共通の操作 (SenPad) に渡すもの
  //
  // タップ・ドラッグ・接続詞の一覧・取り消しは senpad.js の 1 つの実装。
  // ここは「語彙と武器の文」をそれが扱える形に橋渡しするだけ。
  // 部位強化も同じ土台を使うので、操作はどこでも同じになる。
  // ───────────────────────────────────────────────────────────────────────────

  padScope() { return [this.root]; }
  padPoolEl() { return this.lexiconEl; }
  padRows() { return this.rows; }
  padPlaceAt(ctx, index) { return { kind: 'slot', index, wi: ctx.wi, wIdx: ctx.wIdx }; }
  padPoolPlace() { return { kind: 'lexicon', index: -1 }; }
  padPoolItem(index) { return this.run.lexicon[index] || null; }

  /** 置き場のキー。描き直しても同じになるので data-place が安定する。 */
  padKeyOf(place) {
    if (!place) return '';
    if (place.kind === 'lexicon') return `L${place.index}`;
    return `W${place.wIdx ?? '?'}_${place.index}`;
  }

  padSenOf(place) { return this.senOf(place); }
  padWordAt(place) { return this.wordAt(place); }
  padConnAt(place) { return this.run.connAt(place); }

  padInsert(place, word) {
    const sen = this.senOf(place);
    if (!sen) return { ok: false, reason: 'range' };
    return this.run.insertInto(sen, place.index, word, place.wi || null);
  }
  padMove(from, to) { return this.run.moveWordTo(from, to); }
  padReturn(place) {
    const word = this.wordAt(place);
    if (!word) return { ok: false, reason: 'empty' };
    return this.run.toLexicon(word);
  }
  padSetConn(place, text) { return this.run.setConnAt(place, text ? makeWord(text) : null); }
  padCycle(place) { return this.run.cycleConnector(place); }
  padSnapshot() { return this.snapshot(); }
  padRestore(state) { this.restore(state); }
  padRender() { this.render(); }
  padChanged() { this.opt.onChange?.(); }
  padForget(word) {
    const gone = this.run.forgetWord(word);
    if (gone && !this.run.lexiconFreeCount) this.forgetMode = false;
    return gone;
  }
}
