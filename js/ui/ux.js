// ============================================================================
// UI/UX 契約の実行層 — Ver. 1.85
//
// ・表示設定（文字サイズ / 高コントラスト / 演出を控える）を全画面へ
// ・キーボードの現在地表示、モーダルの Esc / フォーカス閉じ込め
// ・HUD の危険帯と「次の一手」、3 択のプレビュー
//
// 表示だけ。ゲームの数値・判定には触れない。
// ============================================================================

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export const UX = {
  _modal: null,
  _returnFocus: null,
  _kbd: false,
  _nextSig: '',
};

export function announce(text) {
  const live = $('#uxLive');
  if (!live) return;
  live.textContent = '';
  requestAnimationFrame(() => { live.textContent = String(text || ''); });
}

// ── 表示設定 ────────────────────────────────────────────────────────────────
export function applyDisplaySettings() {
  const s = (window.__wordrogue?.save?.data?.settings) || {};
  const root = document.documentElement;
  root.dataset.uiText = s.uiText || 'md';
  root.dataset.contrast = s.highContrast ? 'high' : '';
  root.dataset.motion = s.reduceMotion ? 'reduce' : '';
}

// ── HUD：危険と次の一手 ─────────────────────────────────────────────────────
export function hudAlert(text, level = 'warn', ms = 0) {
  const box = $('#uxAlert');
  const label = $('#uxAlertText');
  if (!box || !label) return;
  if (!text) {
    // 文字も消す。残すと次のラン開始直後に前戦の警告が一瞬見える。
    clearTimeout(UX._alertTimer);
    label.textContent = '';
    box.classList.remove('is-on');
    return;
  }
  label.textContent = text;
  box.dataset.level = level;
  box.classList.add('is-on');
  clearTimeout(UX._alertTimer);
  if (ms > 0) UX._alertTimer = setTimeout(() => box.classList.remove('is-on'), ms);
}

export function hudNext(html) {
  const box = $('#uxNext');
  const label = $('#uxNextText');
  if (!box || !label) return;
  const sig = String(html || '');
  if (sig === UX._nextSig) return;
  UX._nextSig = sig;
  label.innerHTML = sig;
  box.classList.toggle('is-on', !!sig);
}

// ── 3 択のプレビュー（数値は作らない） ─────────────────────────────────────
export function choicePreview(run, w, fxLine) {
  if (!run || !w) return '';
  const canNew = typeof run.canCraftFromWord === 'function' ? run.canCraftFromWord(w) : false;
  if (canNew) return '武器の頭になる\n新しい文を作れる';
  const active = (run.weapons || [])
    .map((wi) => { try { return wi.resolve?.(run.player.stats); } catch { return null; } })
    .filter((r) => r && r.active);
  if (!active.length) return '文がまだ無い。語を並べて文にする';
  const shortest = active.slice().sort((a, b) => (a.text || '').length - (b.text || '').length)[0];
  if ((shortest.text || '').length >= 16) return 'いまの文は 16 文字。1 語外してから足す';
  // 漢字を積んだだけの文は、送り仮名・助詞で文らしくすると強くなる。
  const natural = shortest.evalResult?.natural || 0;
  return natural < 1.5
    ? `${shortest.text}に足せる\n文らしく組むと強くなる`
    : `${shortest.text}に足せる`;
}

// ── モーダル ────────────────────────────────────────────────────────────────
function focusables(root) {
  return $$('button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])', root)
    .filter((el) => !el.disabled && el.offsetParent !== null);
}
export function openModal(el) {
  if (!el) return;
  if (UX._modal && UX._modal !== el) closeModal(UX._modal);
  UX._modal = el;
  UX._returnFocus = document.activeElement;
  el.setAttribute('aria-modal', 'true');
  for (const sib of $$('#app > .layer')) {
    if (sib === el) continue;
    if (!sib.hidden) { sib.dataset.uxInert = '1'; sib.setAttribute('inert', ''); }
  }
  const first = focusables(el)[0];
  requestAnimationFrame(() => { try { (first || el).focus({ preventScroll: true }); } catch {} });
}
export function closeModal(el) {
  const target = el || UX._modal;
  if (!target) return false;
  target.hidden = true;
  for (const sib of $$('#app > .layer[data-ux-inert]')) {
    sib.removeAttribute('inert');
    delete sib.dataset.uxInert;
  }
  if (UX._modal === target) UX._modal = null;
  const back = UX._returnFocus;
  UX._returnFocus = null;
  if (back && document.contains(back)) {
    requestAnimationFrame(() => { try { back.focus({ preventScroll: true }); } catch {} });
  }
  return true;
}
export function modalIsOpen() { return !!UX._modal && !UX._modal.hidden; }

function trapTab(e) {
  if (!modalIsOpen()) return;
  const list = focusables(UX._modal);
  if (!list.length) return;
  const first = list[0], last = list[list.length - 1];
  if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!UX._modal.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
}

// ── 起動 ────────────────────────────────────────────────────────────────────
export function installUx() {
  applyDisplaySettings();

  // キーボード利用中だけ、操作ヒントを出す。
  window.addEventListener('keydown', (e) => {
    if (['Tab', 'Enter', ' ', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key) && !UX._kbd) {
      UX._kbd = true;
      document.documentElement.classList.add('ux-using-kbd');
    }
  }, true);
  window.addEventListener('pointerdown', () => {
    if (UX._kbd) { UX._kbd = false; document.documentElement.classList.remove('ux-using-kbd'); }
  }, { passive: true });
  const hint = document.createElement('div');
  hint.className = 'ux-kbd-hint';
  hint.textContent = 'Tab で移動 ・ Enter で決定 ・ Esc で戻る';
  document.body.appendChild(hint);

  // スキップリンク
  const skip = $('#uxSkip');
  if (skip) {
    skip.addEventListener('click', (e) => {
      e.preventDefault();
      const target = $('#mainActions') || $('#app');
      if (!target) return;
      if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
      target.focus({ preventScroll: true });
      announce('本文へ移動しました');
    });
  }

  // モーダル（初回説明・物語）は Esc で閉じ、Tab を閉じ込める。
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') { trapTab(e); return; }
    if (e.key !== 'Escape' || !modalIsOpen()) return;
    e.preventDefault();
    e.stopPropagation();
    closeModal();
  }, true);
  document.addEventListener('focusin', (e) => {
    if (modalIsOpen() || UX._modal?.contains(e.target)) return;
    const back = $$('.layer.screen').filter((el) => !el.hidden).pop()
      || ($('#hudPaused') && !$('#hudPaused').hidden ? $('#hudPaused') : null);
    if (!back) return;
    if (back.contains(e.target)) return;
    const first = focusables(back)[0];
    if (first) { try { first.focus({ preventScroll: true }); } catch {} }
  }, true);

  window.__wrUx = { announce, hudAlert, hudNext, choicePreview, applyDisplaySettings, openModal, closeModal, modalIsOpen };
  return UX;
}
