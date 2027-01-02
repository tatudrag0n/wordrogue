// ============================================================================
// ワードローグ — ラン (1 ステージのプレイ単位)
//
// 状態遷移:
//   playing -> clear | dead
// paused は時間だけを止めるフラグ。言葉鍛冶を開いている間も世界は止まる。
// ============================================================================

import { TAU, clamp, dist2, rng, angleDiff } from '../core/util.js';
import { getStage, fieldFor } from '../data/stages.js';
import { ENEMIES } from '../data/enemies.js';
import {
  makeWord, drawWord, drawSimple, drawWeaponWord, ELEMENTS, CONNECTOR_SET, CONNECTOR_LIST,
  WORDS, isWeaponWord, weaponHeadKind,
} from '../data/words.js?v=3.67';
import { isConnector } from '../data/words.connect.js';
import { WEAPONS, startingWeaponsFor, WEAPON_MAX, defForForm, canCraftFrom } from '../data/weapons.js?v=3.67';
import { resolvePlayerStats, BASE_PLAYER } from './stats.js';
import { normPartEntries } from './parts.js';
import { WeaponInst } from './weapon.js?v=3.67';
import { startWeaponMotion, motionLead, advanceWeaponMotion, motionPose, isImpactFrame } from './motions.js?v=3.67';
import { fireWeapon, fireSubAction, damage as damageEnemy, attackShape } from './combat.js?v=3.67';
import {
  makeEnemy, makeBullet, makePickup, makeField,
  updateEnemy, updateBullet, hitsEnemy, ensureHitSet, applyKnock,
} from './entities.js';

// ダッシュ。1 秒あたりの消費量と回復量。
export const DASH_COST = 34;           // 押している間、毎秒 34 消費
export const DASH_MULT = 3.1;           // 移動速度の 3.1 倍
export const STAMINA_REGEN = 26;        // 回復は毎秒 26
export const DASH_RECOVER_DELAY = 0.28; // ダッシュをやめてから回復が始まるまでの秒数

// 経験値などのピックアップ。吸引の効き方と、軌道が暴れないための上限。
export const PICKUP_MAGNET = 120;   // 吸引が掛かり始める距離 (px)
export const PICKUP_VMAX = 430;      // 吸引中の最高速度 (px/s)
export const PICKUP_STEER = 9;       // 目標速度へ寄る速さ (大きいほど不离れない)

// レベルアップの 3 択。選ばないと時間切れで 1 番目が自動採用される。
export const WORD_CHOICES = 3;

// 弾が飛んでいるあいだに落とす属性の尾。属性ごとの粒の形。
// 命中時 (elementHitFx) と同じ形を使って、飛んでいる弾も属性らしく見せる。
const ELEMENT_TRAIL = {
  fire:    { shape: 'ember',   life: 0.3,  r: 1.6, grav: -20 },
  ice:     { shape: 'crystal', life: 0.3,  r: 1.6 },
  thunder: { shape: 'spark',   life: 0.18, r: 1.3 },
  poison:  { shape: 'bubble',  life: 0.45, r: 1.8, grav: -24 },
  light:   { shape: 'spark',   life: 0.24, r: 1.3 },
  dark:    { shape: 'smoke',   life: 0.4,  r: 2.2 },
  wind:    { shape: 'gust',    life: 0.28, r: 1.8 },
  water:   { shape: 'dot',     life: 0.3,  r: 1.5 },
  nature:  { shape: 'leaf',    life: 0.4,  r: 1.7 },
  steel:   { shape: 'shard',   life: 0.24, r: 1.5 },
  blood:   { shape: 'ink',     life: 0.32, r: 1.8 },
  earth:   { shape: 'shard',   life: 0.3,  r: 1.7 },
  gold:    { shape: 'spark',   life: 0.26, r: 1.4 },
};
export const CHOICE_TIME = 20;         // 選べる秒数
export const LEXICON_MAX = 30;        // 語彙の容量の上限

/**
 * 部位強化から来る語彙の枠。頭に入れた賢い語 (賢・智・心...) で広がる。
 * 廃止した恒久強化「語彙」(言玉で 1 個ずつ買う) の受け皿。
 */
function partLexiconBonus(parts) {
  return Math.max(0, Math.round(resolvePlayerStats(parts || []).lexicon || 0));
}

/** レベルアップの 3 択に武器語 (剣・弾・銃…) が入る確率。他の語より低い。 */
export const FORM_CHOICE_CHANCE = 0.22;

export class Run {
  /**
   * @param {object} opt
   * @param {number}  opt.stageId
   * @param {object}  opt.save
   * @param {object}  opt.audio
   * @param {number}  [opt.lexiconSize]
   * @param {string}[][opt.startingWords]
   * @param {string[]}[opt.weaponIds]
   */
  constructor(opt) {
    this.stage = getStage(opt.stageId);
    this.save = opt.save;
    this.audio = opt.audio;
    // 語彙の容量の土台。増えた分は部位強化の語 (頭の賢い語) から来る。
    this.lexiconBase = opt.lexiconSize ?? 16;
    this.rand = opt.rng || rng;
    // デイリーチャレンジの日付 ('YYYY-MM-DD')。通常ランは null。
    // 結果画面とシェアカードで「その日の挑戦」と分かるように保持する。
    this.daily = opt.daily || null;
    // 描画側から毎フレーム更新される画面サイズ。
    this.viewW = opt.viewW || 960;
    this.viewH = opt.viewH || 600;
    this.viewR = 480;

    // 部位強化の語 (メインメニューで設定)。戦闘中は変えられない。
    // メニューからは { name, words:[{text,conn}] } の形 (部位 = 1 文) で貰う。
    // 古い opt.partWords (語の flat な並び) もそのまま受けつける。
    this.partEntries = (opt.partEntries || []).map((p) => ({
      name: p?.name || '',
      words: normPartEntries(p?.words),
    })).filter((p) => p.words.length);
    this.partWords = (opt.partWords || []).filter((t) => WORDS[t] && !CONNECTOR_SET.has(t));
    if (!this.partEntries.length && this.partWords.length) {
      this.partEntries = this.partWords.map((t) => ({ name: '', words: [{ text: t, conn: null }] }));
    }

    // 語彙の枠。部位強化の語 (頭に入れた賢・智・心 など) のぶんだけ広がる。
    // 廃止した恒久強化「語彙」の受け皿で、ランをまたいで持ち越せる。
    this.lexiconGrown = partLexiconBonus(this.partEntries);

    this.player = {
      x: 0, y: 0, vx: 0, vy: 0,
      r: 13,
      hp: 100, maxHp: 100,
      level: 1, xp: 0, xpNext: 6,
      face: -Math.PI / 2,
      faceVis: -Math.PI / 2,
      invuln: 0, flash: 0, anim: 0,
      shield: 0,
      // 撃った瞬間の身体の動き (描画用)
      castFlash: 0, castDir: 0, castColor: '#d4a94e', castKind: 'shot',
      // スタミナとダッシュ
      stamina: 100, maxStamina: 100,
      dashing: false, dashCd: 0, dashTrail: [],
      stats: { ...BASE_PLAYER },
      alive: true,
    };

    /** @type {Array<object|null>} 語彙 */
    // 上限で切る。セーブの値がおかしくて配列が肥大化するのを防ぐ。
    const size = Math.min(LEXICON_MAX, this.lexiconBase + this.lexiconGrown);
    this.lexicon = new Array(size).fill(null);
    this.wordSeq = 0;   // 語彙から古い順に捨てるための通し番号
    /** レベルアップでまだ選んでいない 3 択の候補。 */
    this.pendingChoices = [];

    // ── 武器 ──
    // 最初は 1 つだけ。戦闘中に武器語を得ると新しい文を作れる (最大 3 つ)。
    this.weapons = [];
    const avail = startingWeaponsFor(this.stage.id);
    const wantIds = (opt.weaponIds && opt.weaponIds.length ? opt.weaponIds : [avail[0] || 'gun']).slice(0, 1);
    for (const id of wantIds) {
      if (!WEAPONS[id]) continue;
      if (!avail.includes(id)) continue;
      this.weapons.push(new WeaponInst(id, opt.weaponLevels?.[id] || 1));
    }
    if (!this.weapons.length) this.weapons.push(new WeaponInst(avail[0] || 'gun', 1));

    // ステージ開始時は武器名だけ。素振り (武器名単体) で攻撃できる。
    // 語を足すと文が強くなる。2 文字の武器 (鉄球・双剣・分身) は
    // 部品 2 つの語 (鉄+球) を隣り合わせで置く。
    for (const wi of this.weapons) {
      const seed = wi.def.seed || (wi.def.tail ? [wi.def.tail] : null);
      if (seed) for (const t of seed) wi.sentence.push(makeWord(t));
    }

    // 開始時の語彙には、文の材料を 3 語だけ渡す (修飾・動詞・属性)。
    // 最初の一文で「静かに燃える炎の剣」のように、文の意味が武器の
    // 性質になることと、長くすると強くなることを体験できるようにする
    // (本人指示 2027-01-01)。デッキにある語から優先順で選ぶので、
    // デッキを組み替えた人の配布もそのデッキに追随する。
    this.deckPool = new Set((opt.deckWords || []).filter((t) => WORDS[t] && !CONNECTOR_SET.has(t)));
    const openingPrefs = [
      ['静', '速', '強', '深', '大'],
      ['燃', '斬', '貫', '凍', '癒', '回'],
      ['炎', '雷', '聖', '氷', '風', '闇', '毒'],
    ];
    for (const prefs of openingPrefs) {
      const t = prefs.find((x) => this.deckPool.has(x));
      if (t) this.addWord(makeWord(t), true, true);
    }
    for (const w of (opt.extraWords || [])) this.addWord(makeWord(w.text), true, true);

    // ── ワールド ──
    this.t = 0;
    this.time = 0;
    this.state = 'playing';
    this.paused = false;
    this.waveIdx = 0;
    this.pending = [];
    this.boss = null;
    this.bossSpawned = false;
    /** 中ボス。章ボスとは別枠で、倒すと宝箱を落とす。 */
    this.midBoss = null;
    this.midBossSpawned = false;
    this.enemies = [];
    this.bullets = [];
    this.fields = [];
    /** 動作合成の副動作。主動作から少し遅れて発動する予約。 */
    this.pendingActions = [];
    /** 自律する分身 (式神)。武器語「分身」の武器が維持する。 */
    this.helpers = [];
    /** 庭の仕掛け。岩が障害物、湧き泉・墨の沼・突風がギミック。 */
    this.obstacles = [];
    this.gimmicks = [];
    this.buildField();
    this.pickups = [];
    this.slashes = [];
    this.rings = [];
    this.lightnings = [];
    this.beams = [];
    this.dmgTexts = [];
    this.corpses = [];
    /** 地面に残る墨の染み。敵の死骸より長く残り、戦場の履歴を見せる。 */
    this.decals = [];
    this.particles = [];
    this.bossBursts = [];
    /** 低体力の鼓動と残り時間の刻み。 */
    this._heartT = 0;
    this._tickAt = -1;
    /** 連続で拾った経験値の数 (音程を上げる)。 */
    this._xpStreak = 0;
    this._xpStreakT = 0;
    this.bossVictoryPending = false;

    this.kills = 0;
    this.dmgDealt = 0;
    /** 武器ごとの与ダメージ。defId → { name, dmg }。 */
    this.weaponDmg = new Map();
    this.dmgTaken = 0;
    this.shakeAmt = 0;
    this.shakeOn = false;      // 画面振動は既定 OFF (うっとおしい/光過敏配慮)
    this.reduceFlash = true;   // 点滅・強い光を抑える (光過敏/てんかん配慮) 既定 ON
    this.reducedMotion = false; // OS の「視差効果を減らす」
    this.fxScale = 1;          // 粒子量の倍率 (reducedMotion で下げる)
    this.particleCap = 500;    // 粒の上限。適応品質 (js/core/quality.js) が段階で下げる
    this._fxSeed = 0x9E3779B9; // 演出専用乱数の種
    this._lastFlash = -1;
    this.showDamage = true;
    /** 連斬。2.4 秒以内に倒すと繋がる。HUD が脈打つ。 */
    this.combo = 0;
    this.comboT = 0;
    this.comboPulse = 0;
    this.bestCombo = 0;
    /** 画面全体の一瞬の色。レベルアップ・ボス出現に使う。 */
    this.screenFlash = null;
    this.banner = null;
    this._stepT = 0;
    this.hint = '';
    this.hintT = 0;
    this.slowmo = 0;
    /** 直撃のヒットストップ (秒)。>0 の間、世界の進行を止める。 */
    this.hitstop = 0;
    this.magnetPulse = 0;
    this.chains = 0;
    this.crafts = 0;
    this.choiceSeq = 0;

    this.refreshStats(true);
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 能力
  // ───────────────────────────────────────────────────────────────────────────
  refreshStats(full = false) {
    const s = resolvePlayerStats(this.partEntries.length ? this.partEntries : this.partWords);
    const p = this.player;
    const ratio = p.maxHp > 0 ? clamp(p.hp / p.maxHp, 0, 1) : 1;
    p.stats = s;
    const newMax = Math.round(s.maxHp);
    if (full) {
      p.maxHp = newMax;
      p.hp = newMax;
      p.shield = Math.round(s.shield || 0);
    } else {
      const delta = newMax - p.maxHp;
      p.maxHp = newMax;
      p.hp = clamp(Math.round(p.hp + delta), 0, newMax);
      if (p.hp <= 0 && ratio > 0) p.hp = 1;
    }
    p.r = 13 * s.size;
  }

  /**
   * 武器の文が持つ「体に効く効果」の合計。
   * 装甲・盾・反射・吸引・経験値・回復は武器ステータスに入るだけでは
   * どこでも使われず、文に入れても無効だった (意味監査で発見)。
   * 成立している武器の文の fx から集計してプレイヤー側で使う。
   * 装甲は語データの「点」を割合へ直す (1点=3%、部位と同じ換算)。
   */
  weaponBonus() {
    const b = { armor: 0, shield: 0, reflect: 0, magnet: 0, xpMul: 0, regen: 0 };
    for (const wi of this.weapons || []) {
      const res = wi.resolve(this.player.stats);
      if (!res.active) continue;
      const fx = res.evalResult?.fx || {};
      b.armor += (fx.armor || 0) * 0.03;
      b.shield += fx.shield || 0;
      b.reflect += fx.reflect || 0;
      b.magnet += fx.magnet || 0;
      b.xpMul += fx.xpMul || 0;
      b.regen += fx.regen || 0;
    }
    return b;
  }

  /**
   * 語彙に語を入れる。空きがあればそのまま。
   * 満杯で force=false なら入れず、force=true なら最も古い 1 語を捨てる。
   * @returns {boolean} 入れたか
   */
  giveWord(word, force = false) {
    if (!word) return false;
    word.t = ++this.wordSeq;
    const i = this.lexicon.indexOf(null);
    if (i >= 0) {
      this.lexicon[i] = word;
      this.refreshStats();
      this.pushHint(`「${word.text}」を手に入れた`);
      return true;
    }
    if (!force) return false;
    // 満杯。最も古い 1 語を捨ててそこに入れる。
    // (枠が潰れてどの語か分からないときは末尾に足す — 昔のセーブの語彙など)
    const drop = this.oldestLexiconIndex();
    if (drop < 0) {
      this.lexicon[this.lexicon.length - 1] = word;
      this.refreshStats();
      this.pushHint(`「${word.text}」を手に入れた`);
      return true;
    }
    const lost = this.lexicon[drop];
    this.lexicon[drop] = word;
    this.refreshStats();
    this.pushHint(`「${word.text}」を手に入れた（「${lost.text}」は消えた）`);
    return true;
  }

  /** 語彙で最も古い語の位置。空なら -1。 */
  oldestLexiconIndex() {
    let drop = -1;
    let best = Infinity;
    for (let k = 0; k < this.lexicon.length; k++) {
      const w = this.lexicon[k];
      if (!w) continue;
      const t = w.t || 0;
      if (t < best) { best = t; drop = k; }
    }
    return drop;
  }

  /** 語彙の空き数。 */
  get lexiconFreeCount() { return this.lexicon.filter((x) => !x).length; }

  /** 語彙が満杯か。満杯のときは武器から語を外せない。 */
  get lexiconFull() { return this.lexiconFreeCount === 0; }

  /**
   * 語彙の容量を n 個増やす。
   * 戦闘中に広げる道は無い (枠はメニューの「部位強化」で決める)。
   */
  growLexicon(n = 1) {
    this.lexiconGrown += n;
    const want = Math.min(LEXICON_MAX, this.lexiconBase + this.lexiconGrown);
    while (this.lexicon.length < want) this.lexicon.push(null);
    return this.lexicon.length;
  }

  /**
   * レベルアップ。3 つの候補から 1 つを選べるようにする。
   * 接続詞は鍛冶の接続詞プールから無限に使えるので、ここでは出さない。
   */
  grantLevelWords(level) {
    const n = level % 5 === 0 ? 2 : 1;   // 5 の倍数のときは 2 回
    for (let i = 0; i < n; i++) this.offerWordChoices();
    // プレイヤー自身の強化はメニュー側 (部位強化) だけ。戦闘中は行わない。
  }

  /**
   * 3 つの候補を作って、選んでもらう。
   * 接続詞は出ない (語の横にあるので、文を作るとき、切り替えるだけ)。
   * 武器語 (基本武器 14 語) は他の語より低い確率で入る。
   *   環・弾・玉 のような物の語は武器語ではないので、ここでは出ない (語側で引ける)。
   * 選んでいる間はゲーム (敵・弾・ステージ時間) が止まる。
   * 選択 UI の制限時間が切れたら 1 番目を自動で取る。
   */
  offerWordChoices() {
    const pool = [];
    const seen = new Set();
    // 5 の倍数レベルでは 2 回連続で選ぶ。2 回目に同じ候補が並ぶと
    // 「選んだのに同じ3択が戻った」ように見えるので、待ち行列にある語は出さない。
    for (const c of this.pendingChoices) for (const w of c.words) seen.add(w.text);
    // 実ゲームでは候補の母集団を編成済みデッキに限定する。
    // テスト等でデッキ未指定の場合だけ従来の全語プールへフォールバック。
    const deckWords = [...(this.deckPool || [])].filter((t) => WORDS[t] && !CONNECTOR_SET.has(t));
    const candidateTexts = deckWords.length ? deckWords : null;
    if (this.rand() < FORM_CHOICE_CHANCE) {
      const weapons = (candidateTexts || Object.keys(WORDS)).filter((t) => isWeaponWord(t) && !this.ownedWeaponWords().has(t) && !seen.has(t));
      if (weapons.length) {
        const text = weapons[Math.floor(this.rand() * weapons.length)];
        pool.push(makeWord(text)); seen.add(text);
      }
    }
    for (let i = 0; i < WORD_CHOICES * 8 && pool.length < WORD_CHOICES; i++) {
      let w;
      if (candidateTexts) {
        const text = candidateTexts[Math.floor(this.rand() * candidateTexts.length)];
        w = makeWord(text);
      } else w = drawWord(this.rand);
      if (!w || seen.has(w.text)) continue;
      seen.add(w.text);
      pool.push(w);
    }
    if (!pool.length) return;
    this.pendingChoices.push({
      id: ++this.choiceSeq,
      words: pool,
      life: CHOICE_TIME,
    });
    this.onWordChoice?.(this.pendingChoices);
  }

  /** すでに入っている武器語 (基本武器)。候補が重複しないように除外する。 */
  ownedWeaponWords() {
    const out = new Set();
    for (const w of this.lexicon) if (w && isWeaponWord(w.text)) out.add(w.text);
    for (const wi of this.weapons) {
      for (const w of wi.sentence.words) if (isWeaponWord(w.text)) out.add(w.text);
    }
    return out;
  }

  /** @deprecated 名称が変わった。ownedWeaponWords を使うこと。 */
  ownedFormWords() { return this.ownedWeaponWords(); }

  /**
   * 3 択のうち 1 つを選んだ。
   * 語彙が満杯なら、捨てる語を選んでもらう (timeLeft で時間切れ)。
   * @param {number} id offerWordChoices が返した id
   * @param {number} index 0..WORD_CHOICES-1
   * @param {number|null} discardIndex 捨てる語の位置。null なら時間切れ扱い。
   * @returns {boolean} 成功したか
   */
  chooseWord(id, index, discardIndex = null) {
    const qi = this.pendingChoices.findIndex((c) => c.id === id);
    if (qi < 0) return false;
    const choice = this.pendingChoices[qi];
    const word = choice.words[index];
    if (!word) return false;
    this.pendingChoices.splice(qi, 1);
    // 連続選択の次回は、先頭になった時点から通常どおり20秒。
    if (this.pendingChoices[0]) this.pendingChoices[0].life = CHOICE_TIME;

    if (this.lexiconFull) {
      if (discardIndex === null) {
        // 時間切れ。最も古い語を自動で捨てる。
        const drop = this.oldestLexiconIndex();
        if (drop < 0) return false;
        const lost = this.lexicon[drop];
        this.lexicon[drop] = null;
        word.t = ++this.wordSeq;
        this.lexicon[drop] = word;
        this.refreshStats();
        this.pushHint(`「${word.text}」を手に入れた（「${lost.text}」は消えた）`);
        this.absorbFormWord(word);
        this.onWordChoice?.(this.pendingChoices);
        return true;
      }
      const victim = this.lexicon[discardIndex];
      if (!victim) return false;
      // 捨てる語が候補と同じなら、捨てたのに同じ語が入る.nvimになるので止める。
      if (choice.words.some((w) => w.text === victim.text)) {
        this.pushHint(`「${victim.text}」は候補と同じなので選べない`);
        return false;
      }
      this.lexicon[discardIndex] = null;
      word.t = ++this.wordSeq;
      this.lexicon[discardIndex] = word;
      this.refreshStats();
      this.pushHint(`「${victim.text}」を忘れて「${word.text}」を手に入れた`);
      // ここでも武器語は新しい文にする。満杯かどうかで挙動が変わるのは不具合だった。
      this.absorbWeaponWord(word);
      this.onWordChoice?.(this.pendingChoices);
      return true;
    }

    this.giveWord(word);
    this.absorbFormWord(word);
    this.onWordChoice?.(this.pendingChoices);
    return true;
  }

  /**
   * 武器語 (基本武器) を得ると、新しい文を作れる。
   * 武器は最大 3 つまで。3 つ埋まっていれば語彙に置いたままになる
   * (鍛冶で文を 1 つ外せば、そこから作れる)。
   *   弾・環・玉 のような物の語は武器語ではないので、文を作らない。
   * @returns {{ok:boolean, reason:string, wi?:object}}
   */
  absorbWeaponWord(word) {
    if (!word || !isWeaponWord(word.text)) return { ok: false, reason: 'notweapon' };
    if (this.weapons.length >= WEAPON_MAX) {
      this.pushHint(`武器は ${WEAPON_MAX} つまで。「${word.text}」は語彙に置いた — 鍛冶で文を 1 つ外すと作れる`);
      return { ok: false, reason: 'max' };
    }
    return this.craftWeaponFrom(word);
  }

  /** @deprecated 武器語 = 基本武器だけになった。absorbWeaponWord を使うこと。 */
  absorbFormWord(word) { return this.absorbWeaponWord(word); }

  /**
   * 語を 1 つ使って、新しい武器の文を作る。戦闘中の「文を鍛える」の核。
   *
   *   基本武器 (剣・銃・刃…) … 置いてすぐ攻撃の型が決まる。
   *   属性語・現象語 (光・雷・渦…) … **特殊武器**。攻撃できる動詞を述語に
   *     付けた瞬間から撃てる (文だけで成立していても動詞が無ければ撃たない)。
   *   弾・環・玉 のような物の語 … 武器語ではないので作れない。
   *
   * 語彙から語を 1 つ取り出して新しい文の頭にする。語は消えない (文へ移る)。
   * @param {object} word 語彙にある語
   * @returns {{ok:boolean, reason:string, wi?:object}}
   */
  craftWeaponFrom(word) {
    if (!word) return { ok: false, reason: 'noword' };
    const can = canCraftFrom(word.text);
    if (!can.ok) {
      const why = `「${word.text}」からは文を作れない。文の頭になれるのは`
        + '基本武器の語 (刃・剣・刀・斧・槌・槍・矛・牙・爪・弓・鞭・鎖・杖・拳・銃・針・鋏・鋸) と'
        + '属性語・現象語だけ';
      this.pushHint(why);
      return { ok: false, reason: can.reason, reasonText: why };
    }
    if (this.weapons.length >= WEAPON_MAX) {
      const why = `武器は ${WEAPON_MAX} つまで。使っていない文を 1 つ外してから作って`;
      this.pushHint(why);
      return { ok: false, reason: 'max', reasonText: why };
    }
    const loc = this.findWordAnywhere(word);
    if (loc) this.clearPlace(loc);
    const wi = new WeaponInst(`form:${word.text}`, 1);
    wi.sentence.push(word);
    this.weapons.push(wi);
    this.refreshStats();
    this.pushHint(can.kind === 'special'
      ? `特殊武器「${word.text}」の文を作った — 攻撃できる動詞を述べると撃てる`
      : `武器語「${word.text}」を得た — 新しい文「${wi.title}」`);
    return { ok: true, reason: 'made', kind: can.kind, wi };
  }

  /** 任意タイミングで空の武器スロットを作る (自由追加)。 */
  createBlankWeapon() {
    if (this.weapons.length >= WEAPON_MAX) {
      this.pushHint(`武器は ${WEAPON_MAX} つまで。使っていない文を 1 つ外してから作って`);
      return { ok: false, reason: 'max' };
    }
    // 武器語なしの空枠。
    const wi = new WeaponInst('blank', 1);
    this.weapons.push(wi);
    this.refreshStats();
    this.pushHint('新しい武器を作った — 語を並べると攻撃できる');
    return { ok: true, reason: 'blank', wi };
  }

  /**
   * 武器語から作った文 (武器) を外す。語は語彙へ戻るので消えない。
   * ステージ開始から持っている固定の武器は外せない。
   * 3 つの枠が埋まったままだと新しい武器語を取れないので、こっそり枠を
   * 占有できないようにするための出口 (取り外せない不具合の修正)。
   * @returns {{ok:boolean, reason:string, returned?:number}}
   */
  dropWeapon(wi) {
    if (!wi) return { ok: false, reason: 'nowi' };
    if (!wi.def.isForm) return { ok: false, reason: 'fixed' };
    if (this.weapons.length <= 1) return { ok: false, reason: 'last' };
    // 文の中の語は語彙へ戻す。満杯なら語彙の最古の 1 語を捨てる (toLexicon と同じ)。
    let n = 0;
    for (const w of [...wi.sentence.words]) if (this.toLexicon(w).ok) n++;
    const i = this.weapons.indexOf(wi);
    if (i >= 0) this.weapons.splice(i, 1);
    this.refreshStats();
    this.pushHint(`文「${wi.title || wi.def.name}」を外した${n ? ` — ${n} 語を語彙へ戻した` : ''}`);
    return { ok: true, reason: 'dropped', returned: n };
  }

  /** この語から新しい文 (武器) を作れるか。UI の + ボタンが読む。 */
  canCraftFromWord(word) {
    if (!word) return false;
    return canCraftFrom(word.text).ok && this.weapons.length < WEAPON_MAX;
  }

  /**
   * 語彙から 1 語を忘れる (捨てる)。
   * 武器の文にある語は入れない。
   * @returns {string|null} 忘れた語
   */
  forgetWord(word) {
    if (!word) return null;
    const i = this.lexicon.indexOf(word);
    if (i < 0) return null;
    this.lexicon[i] = null;
    this.refreshStats();
    this.pushHint(`「${word.text}」を忘れた`);
    return word.text;
  }

  /** 語彙に追加。満杯で replace=false なら false。 */
  addWord(word, silent = false, replace = false) {
    if (!word) return false;
    word.t = ++this.wordSeq;
    const i = this.lexicon.indexOf(null);
    if (i < 0) {
      if (!replace) return false;
      let drop = 0;
      for (let k = 1; k < this.lexicon.length; k++) {
        if ((this.lexicon[k].t || 0) < (this.lexicon[drop].t || 0)) drop = k;
      }
      this.lexicon[drop] = word;
    } else {
      this.lexicon[i] = word;
    }
    this.refreshStats();
    if (!silent) this.pushHint(`「${word.text}」を語彙に入れた`);
    return true;
  }

  removeWord(word) {
    const i = this.lexicon.indexOf(word);
    if (i < 0) return false;
    this.lexicon[i] = null;
    this.refreshStats();
    return true;
  }

  /** 語彙と武器スロットをまとめて検索する。 */
  findWord(word) {
    const i = this.lexicon.indexOf(word);
    if (i >= 0) return { where: 'lexicon', index: i, wi: null };
    for (const wi of this.weapons) {
      const k = wi.sentence.indexOf(word);
      if (k >= 0) return { where: 'slot', index: k, wi };
    }
    return null;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 接続詞 (枠と枠のあいだ)
  // ───────────────────────────────────────────────────────────────────────────

  /**
   * 文の置き場か。
   * slot / self = 語が置かれている場所、gap / selfgap = 語を入れる隙間。
   * 隙間も同じ文に属するので、並べ替えの移動先可以作为。
   */
  static isSenPlace(p) {
    return !!p && (p.kind === 'slot' || p.kind === 'gap');
  }

  /** 文の語がある置き場か (隙間は含まない)。 */
  static isWordPlace(p) {
    return !!p && p.kind === 'slot';
  }

  /** 置き場が属する文 (武器の文のみ)。 */
  sentenceOf(place) {
    if (!Run.isSenPlace(place)) return null;
    if (!place.wi) return null;
    return place.wi.sentence;
  }

  /** 置き場の語を取る。隙間に語は無いので null。 */
  wordAtPlace(place) {
    if (!Run.isWordPlace(place)) return null;
    const sen = this.sentenceOf(place);
    if (!sen) return null;
    const e = sen.at(place.index);
    return e ? e.word : null;
  }

  /** 置き場の接続詞を取る。語の直後に付いたもの。 */
  connAt(place) {
    if (!Run.isWordPlace(place)) return null;
    const e = this.sentenceOf(place)?.at(place.index);
    return e ? e.conn : null;
  }

  /**
   * 置き場の直後に接続詞を置く (null で外す)。
   * 戻り値は { ok, reason }。外すだけの操作も ok で返すので、
   * 呼び出し側は「外せなかった」と誤報しない。
   */
  setConnAt(place, word) {
    if (!Run.isWordPlace(place)) return { ok: false, reason: 'notconn' };
    const sen = this.sentenceOf(place);
    if (!sen) return { ok: false, reason: 'notconn' };
    const r = sen.setConnAt(place.index, word ? word.text : null);
    if (!r.ok) return r;
    if (place.wi) place.wi._sig = null;
    this.refreshStats();
    return r;
  }

  /**
   * 接続詞を枠と枠のあいだに置く。
   * 語彙や他の置き場にある同じ語は、先に外してから移す。
   */
  placeConnector(place, word) {
    if (!word) return { ok: false, reason: 'noword' };
    if (!Run.isWordPlace(place)) return { ok: false, reason: 'notconn' };
    const sen = this.sentenceOf(place);
    if (!sen) return { ok: false, reason: 'notconn' };
    if (!isConnector(word.text)) return { ok: false, reason: 'notconnector' };
    const r = sen.setConnAt(place.index, word.text);
    if (r.ok && place.wi) place.wi._sig = null;
    this.refreshStats();
    return r;
  }

  /**
   * 語の直後の接続詞を 1 つ進める。
   * 使える接続詞を順に回り、一周したら「接続詞なし」になる。
   * 語をタップしたときに呼ぶ。
   */
  cycleConnector(place) {
    if (!Run.isWordPlace(place)) return { ok: false, text: null, reason: 'notconn' };
    const sen = this.sentenceOf(place);
    if (!sen) return { ok: false, text: null, reason: 'notconn' };
    const r = sen.cycleConnAt(place.index);
    if (place.wi) place.wi._sig = null;
    this.refreshStats();
    return r;
  }

  /** 接続詞を外す。語は消えない。 */
  clearConnector(place) {
    if (!Run.isWordPlace(place)) return { ok: false, reason: 'notconn' };
    const sen = this.sentenceOf(place);
    if (!sen) return { ok: false, reason: 'notconn' };
    const e = sen.at(place.index);
    if (!e || !e.conn) return { ok: false, reason: 'empty' };
    e.conn = null;
    if (place.wi) place.wi._sig = null;
    this.refreshStats();
    return { ok: true, reason: 'cleared' };
  }

  /** 置き場から語を取り除く (語彙へは戻さない)。 */
  clearPlace(loc) {
    if (!loc) return;
    if (loc.where === 'lexicon') this.lexicon[loc.index] = null;
    else if (loc.wi) { loc.wi.sentence.removeAt(loc.index); loc.wi._sig = null; }
  }

  /**
   * 語彙へ戻す。
   *
   * 語彙が満杯でも、**語彙で最も古い 1 語を捨てて**空きを作る。
   * 文から外せないと文を短くできないので、ここだけは必ず通す。
   * `full` を返すのは語彙に 1 語も無いときだけ。
   * @returns {{ok:boolean, reason:string, lost?:string|null}}
   */
  toLexicon(word) {
    const loc = this.findWordAnywhere(word);
    if (!loc) return { ok: false, reason: 'notin' };
    // もう語彙にあるなら何もしない。
    if (loc.where === 'lexicon') return { ok: true, reason: 'already' };

    let free = this.lexicon.indexOf(null);
    let lost = null;
    if (free < 0) {
      // 満杯。語彙で最も古い 1 語を捨てる (語を得るのと同じ規則)。
      free = this.oldestLexiconIndex();
      if (free < 0) {
        this.pushHint('語彙が満杯。文から語を外せない');
        return { ok: false, reason: 'full' };
      }
      lost = this.lexicon[free];
    }
    this.clearPlace(loc);
    this.lexicon[free] = word;
    this.refreshStats();
    this.pushHint(lost
      ? `「${word.text}」を語彙に戻した（「${lost.text}」は消えた）`
      : `「${word.text}」を語彙に戻した`);
    return { ok: true, reason: 'moved', lost: lost ? lost.text : null };
  }

  /**
   * 語彙と全武器のスロットを検索する。
   * @returns {{where:string, index:number, wi:object|null, self?:number}|null}
   */
  findWordAnywhere(word) {
    return this.findWord(word);
  }

  /** 語を武器の文へ装着する。 */
  placeWordAnywhere(wi, slotIndex, word) {
    return this.insertInto(wi.sentence, slotIndex, word, wi);
  }

  /**
   * 文の index の位置に語を差し込む。
   * 語彙や他の文から取り除き、16 文字に収まるときだけ置く。
   * @param {Sentence} sen
   * @param {number} index
   * @param {object} word
   * @param {object} [wi] 武器の文なら、その武器 (キャッシュ用)
   */
  insertInto(sen, index, word, wi = null) {
    if (!word) return { ok: false, reason: 'noword' };
    if (isConnector(word.text)) return { ok: false, reason: 'notword' };
    const at = Math.max(0, Math.min(index, sen.count));
    if (!sen.fits(word.text, at)) {
      this.pushHint(`文は ${sen.maxLen} 文字まで。空きがない`);
      return { ok: false, reason: 'len' };
    }
    const loc = this.findWordAnywhere(word);
    if (loc) {
      const sameSen = loc.where === 'slot' && loc.wi === wi;
      if (sameSen && loc.index === at) return { ok: true, reason: 'same' };
      this.clearPlace(loc);
    }
    const r = sen.insertAt(at, word);
    if (!r.ok) return r;
    if (wi) wi._sig = null;
    this.refreshStats();
    return { ok: true, reason: 'placed' };
  }

  /**
   * 文の中の語を別の位置へ移す。文どうし、文と語彙の間。
   *
   * `to.index` はそのまま「挿入位置 (隙間)」として扱う。
   * 文の内側の移動は拔出きのぶんを Sentence.moveTo が引き受けるので、
   * ここで 1 を足し引きしてはいけない (二重になると並びがずれる)。
   * @param {{kind:string,index:number,wi?:object}} from
   * @param {{kind:string,index:number,wi?:object}} to
   */
  moveWordTo(from, to) {
    const word = this.wordAtPlace(from);
    if (!word) return { ok: false, reason: 'empty' };
    // 語彙へ戻す。落としたマスが埋まっていても、語彙の空きへ戻す。
    if (to.kind === 'lexicon') return this.toLexicon(word);
    const srcSen = this.sentenceOf(from);
    const dstSen = this.sentenceOf(to);
    if (!srcSen || !dstSen) return { ok: false, reason: 'range' };
    const same = srcSen === dstSen;
    if (!same && !dstSen.fits(word.text, to.index)) {
      this.pushHint(`文は ${dstSen.maxLen} 文字まで。空きがない`);
      return { ok: false, reason: 'len' };
    }
    if (same && to.index === from.index) return { ok: true, reason: 'same' };
    const at = to.index;
    if (same) {
      const r = srcSen.moveTo(from.index, at);
      if (r.ok && from.wi) from.wi._sig = null;
      this.refreshStats();
      return r;
    }
    srcSen.removeAt(from.index);
    if (from.wi) from.wi._sig = null;
    const r = dstSen.insertAt(Math.max(0, Math.min(at, dstSen.count)), word);
    if (to.wi) to.wi._sig = null;
    this.refreshStats();
    return r.ok ? { ok: true, reason: 'moved' } : { ok: false, reason: 'len' };
  }

  /** 語を武器の文に入れる。 */
  placeWord(wi, slotIndex, word) {
    if (!word) return { ok: false, reason: 'noword' };
    return this.placeWordAnywhere(wi, slotIndex, word);
  }

  /**
   * 2 つの置き場を入れ替える。ドラッグの入れ替えに使う。
   *
   * 置き場の種類:
   *   { kind: 'lexicon', index }    語彙
   *   { kind: 'slot', wi, index }  武器の文の語
   *   { kind: 'gap', wi, index }   武器の文の隙間 (語を入れる位置)
   *
   * 文どうし (語 ↔ 隙間) は「並べ替え」として扱う。
   * 文 → 語彙は moveWordTo が toLexicon に回すので、ここには来ない。
   * 語彙の空き数が増える入れ替えはしない (語が消えるため)。
   * @returns {{ok:boolean, reason:string}}
   */
  swapPlaces(a, b) {
    if (!a || !b) return { ok: false, reason: 'noword' };
    const sameTarget = a.kind === b.kind && a.index === b.index
      && (a.wi || null) === (b.wi || null);
    if (sameTarget) return { ok: true, reason: 'same' };

    // 文どうし (語 ↔ 隙間) は「並べ替え」として扱う。
    if (Run.isSenPlace(a) && Run.isSenPlace(b)) return this.moveWordTo(a, b);

    const get = (p) => {
      if (p.kind === 'lexicon') return this.lexicon[p.index] || null;
      return this.wordAtPlace(p);
    };
    const set = (p, w) => {
      if (p.kind === 'lexicon') { this.lexicon[p.index] = w; return; }
      const sen = this.sentenceOf(p);
      if (sen && sen.at(p.index)) sen.at(p.index).word = w;
    };

    const wa = get(a);
    const wb = get(b);
    if (!wa && !wb) return { ok: true, reason: 'empty' };

    // 入れ替え後の「語彙の埋まり具合」を数える。増えるなら入れ替えない。
    // 語彙が満杯なら空きセルがないので通常は起こらないが、容量の仕様が
    // 変わったときのために残しておく (語を消さないため)。
    let filled = this.lexicon.filter((x) => x).length;
    if (a.kind === 'lexicon') filled += (wb ? 1 : 0) - (wa ? 1 : 0);
    if (b.kind === 'lexicon') filled += (wa ? 1 : 0) - (wb ? 1 : 0);
    if (filled > this.lexicon.length) {
      this.pushHint('語彙が満杯。「忘れる」で空きを作ると入れ替えられる');
      return { ok: false, reason: 'full' };
    }
    if (a.wi) a.wi._sig = null;
    if (b.wi) b.wi._sig = null;

    set(a, wb);
    set(b, wa);
    this.refreshStats();
    return { ok: true, reason: 'swapped' };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 補助
  // ───────────────────────────────────────────────────────────────────────────
  pushHint(text) { this.hint = text; this.hintT = 2.6; }

  /**
   * 初回の操作ガイド。語の仕組みは「遊び方」とチュートリアルが説明するので、
   * ここではゲーム中に実際に必要になる操作だけを、必要になる順に出す。
   * 一度最後まで出したら保存して、次からは邪魔しない。
   */
  guideTick() {
    const touch = typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)').matches || (navigator.maxTouchPoints > 0 && window.innerWidth <= 720));
    const lines = touch ? [
      '画面ドラッグで移動。攻撃は自動',
      '走り続けると加速する。止まると戻る',
      '右上の「語」で言葉鍛冶。語を並べて文にすると強くなる',
    ] : [
      'WASD / 矢印 / 画面ドラッグで移動。攻撃は自動',
      '走り続けると加速する。止まると戻る',
      'Q か右上の「語」で言葉鍛冶。語を並べて文にすると強くなる',
    ];
    const step = this.guideStep || 0;
    if (step < lines.length) {
      if (this.time >= 3 + step * 14) {
        this.pushHint(lines[step]);
        this.hintT = 5;
        this.guideStep = step + 1;
      }
      return;
    }
    if (this.time >= 3 + lines.length * 14) {
      this.save.d.guide = 1;
      this.save.save?.();
    }
  }
  shake(v) { if (this.shakeOn && !this.reducedMotion) this.shakeAmt = Math.min(26, this.shakeAmt + v); }

  /**
   * 地面に戦闘の痕跡 (デカール) を残す (1.79)。
   * 上限は描画側が品質段階に応じて this.decalCap に入れる (未設定なら 96)。
   * 古いものから消す。kind は render 側の描き分け (ink/scorch/frost/
   * poison/crack/slash) に使う。ゲームの数値には一切触れない。
   */
  addDecal(d) {
    if (!d || !Number.isFinite(d.x) || !Number.isFinite(d.y)) return null;
    const life = d.life ?? d.maxLife ?? 6;
    const decal = {
      kind: 'ink', a: 0, color: '#1c2331', seed: (d.x * 0.021 + d.y * 0.013) % 1,
      ...d, life, maxLife: d.maxLife ?? life,
    };
    this.decals.push(decal);
    const cap = this.decalCap ?? 96;
    while (this.decals.length > cap) this.decals.shift();
    return decal;
  }

  /** 画面全体の一瞬の色。光過敏配慮: 頻度を毎秒 2 回以下に絞り、寿命も短く。 */
  flash(color, life) {
    if (this.reduceFlash) {
      if (this.time - this._lastFlash < 0.5) return;
      life = Math.min(life, 0.25);
    }
    this._lastFlash = this.time;
    this.screenFlash = { color, life, maxLife: life };
  }

  /** 画面中央の帯に出る大きな告知。ボス出現・討伐・中ボス用。 */
  setBanner(text, sub = '', kind = 'info') {
    const base = kind === 'boss' ? 2.4 : 1.8;
    const life = this.reducedMotion ? Math.min(base, 1.4) : base;
    this.banner = { text, sub, kind, life, maxLife: life };
  }

  /** 文の成立・熟語完成の祝祭。文字そのものが光って飛ぶ。 */
  sentenceFx(wi, res, idiom) {
    const text = res.fullText || wi.title || '';
    if (idiom && res.evalResult?.idiom) this.pushHint(`熟語「${res.evalResult.idiom.name}」が成立した`);
    else if (text) this.pushHint(`文が成立した「${text}」`);
    if (this.reducedMotion) return;
    const p = this.player;
    const chars = [...text].filter((c) => c.trim()).slice(0, 10);
    chars.forEach((ch, i) => {
      const off = (i - (chars.length - 1) / 2);
      this.particles.push({
        x: p.x + off * 17, y: p.y - 30,
        vx: off * 24, vy: -78 - Math.abs(off) * -6,
        r: idiom ? 9.5 : 8, life: 0.9, maxLife: 0.9,
        color: idiom ? '#c9971f' : '#e0482d', grav: -36, drag: 1.7,
        shape: 'glyph', char: ch, rot: off * 0.06,
      });
    });
    this.trimParticles();
    this.burst(p.x, p.y, idiom ? 26 : 16, idiom ? '#e8b425' : '#f0c25a', {
      spd: idiom ? 300 : 220, spdMin: 40, life: 0.6, r: 2, shape: 'spark', drag: 4,
    });
    this.rings.push({
      x: p.x, y: p.y, r: idiom ? 66 : 46, life: 0.45, maxLife: 0.45,
      color: idiom ? '#c9971f' : '#e0482d', hit: new Set(), thin: true,
    });
    if (!this.reduceFlash) this.flash(idiom ? '#e8b425' : '#f6d878', 0.26);
    if (idiom) this.audio.phrase?.(); else this.audio.conn?.();
  }

  /** 武器の解決結果の変化を見て、成立した瞬間だけ演出する。 */
  sentenceFxTick(wi, res) {
    const phrase = res?.evalResult?.idiom?.phrase || null;
    if (!wi._fxPrimed) {
      wi._fxPrimed = true; wi._fxActive = !!res.active; wi._fxPhrase = phrase;
      return;
    }
    const was = wi._fxActive;
    wi._fxActive = !!res.active;
    if (res.active && !was) this.sentenceFx(wi, res, !!phrase);
    else if (res.active && phrase && phrase !== wi._fxPhrase) this.sentenceFx(wi, res, true);
    wi._fxPhrase = phrase;
  }

  /** 粒の上限を超えたら古いものから捨てる。splice の詰め替えを避け、配列をインプレースで詰める。 */
  trimParticles() {
    const cap = this.particleCap ?? 500;
    const over = this.particles.length - cap;
    if (over > 0) {
      this.particles.copyWithin(0, over);
      this.particles.length = cap;
    }
  }

  burst(x, y, n, color, o = {}) {
    n = Math.round(n * (this.fxScale ?? 1));
    if (!(n > 0)) return;
    const spd = o.spd ?? 160;
    const spdMin = o.spdMin ?? spd * 0.25;
    const life = o.life ?? 0.55;
    const r = o.r ?? 3.2;
    const rMax = o.rMax ?? r * 1.4;
    for (let i = 0; i < n; i++) {
      const a = o.a != null ? o.a + (this._fxRand() - 0.5) * (o.spread ?? 0.8) : this._fxRand() * Math.PI * 2;
      const s = spdMin + this._fxRand() * (spd - spdMin);
      const l = life * (0.6 + this._fxRand() * 0.8);
      this.particles.push({
        x, y,
        vx: Math.cos(a) * s, vy: Math.sin(a) * s,
        r: r + this._fxRand() * (rMax - r),
        life: l, maxLife: l,
        color, grav: o.grav || 0, drag: o.drag ?? 3.2,
        curl: o.curl || 0,
        el: o.el || null, elSub: o.elSub || null,
        shape: o.shape || 'dot',
        char: o.chars ? o.chars[i % o.chars.length] : (o.char || null),
        rot: (this._fxRand() - 0.5) * 0.6,
      });
    }
    this.trimParticles();
  }

  /** 演出専用の乱数。 gameplay / くじの Math.random 系列を汚さない。 */
  _fxRand() {
    this._fxSeed = (this._fxSeed + 0x6D2B79F5) | 0;
    let t = Math.imul(this._fxSeed ^ (this._fxSeed >>> 15), 1 | this._fxSeed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  damageNumbers(x, y, v, crit) {
    if (!this.showDamage || this.dmgTexts.length > 70) return;
    this.dmgTexts.push({
      x: x + (this.rand() - 0.5) * 14, y: y - 8, v, crit: !!crit,
      life: crit ? 0.85 : 0.6, maxLife: crit ? 0.85 : 0.6,
      vy: crit ? -52 : -38,
    });
  }

  nearestEnemy(x, y, exclude = null, maxDist = Infinity) {
    let best = null, bd = maxDist * maxDist;
    for (const e of this.enemies) {
      if (e.dead) continue;
      if (exclude && exclude.includes(e.uid)) continue;
      const d2 = dist2(e.x, e.y, x, y);
      if (d2 < bd) { bd = d2; best = e; }
    }
    return best;
  }

  healPlayer(v) {
    const p = this.player;
    if (p.hp >= p.maxHp && p.shield <= 0) return;
    if (p.shield > 0) {
      const used = Math.min(p.shield, v);
      p.shield -= used;
      v -= used;
    }
    if (v > 0) p.hp = Math.min(p.maxHp, p.hp + v);
  }

  // ───────────────────────────────────────────────────────────────────────────
  // スポーン
  // ───────────────────────────────────────────────────────────────────────────
  // ── 箱庭の壁 ────────────────────────────────────────────────────────────
  /**
   * いま戦っている庭の大きさ。中心が原点で、x = ±w/2, y = ±h/2 が壁。
   * (ステージに arena が無い場合に備えて、庭の外側に十分な既定値を持つ)
   */
  get arenaRect() {
    const a = this.stage.arena;
    if (a && a.w > 0 && a.h > 0) return { w: a.w, h: a.h };
    return { w: 4800, h: 3600 };
  }

  /** 庭の内側 (壁から margin はなした領域) に座標を押し戻す。 */
  clampToArena(obj, margin = 0) {
    const a = this.arenaRect;
    const hw = Math.max(1, a.w / 2 - margin);
    const hh = Math.max(1, a.h / 2 - margin);
    obj.x = clamp(obj.x, -hw, hw);
    obj.y = clamp(obj.y, -hh, hh);
    return obj;
  }

  /** 庭の外に出ているか。弾が壁に当たって消えるのに使う。 */
  outsideArena(x, y, r = 0) {
    const a = this.arenaRect;
    return Math.abs(x) > a.w / 2 - r || Math.abs(y) > a.h / 2 - r;
  }

  // ── 庭の仕掛け (岩・湧き泉・墨の沼・突風) ──────────────────────────────────

  /**
   * ステージごとの岩とギミックを置く。
   * 出発点 (中央) と壁の際は空け、どうしも離して置く。
   */
  buildField() {
    const f = fieldFor(this.stage);
    const a = this.arenaRect;
    const placed = [];
    const put = (r, margin = 200) => {
      for (let tries = 0; tries < 50; tries++) {
        const x = this.rand.range(-a.w / 2 + margin, a.w / 2 - margin);
        const y = this.rand.range(-a.h / 2 + margin, a.h / 2 - margin);
        // 出発点の周りは必ず空ける。
        if (x * x + y * y < 210 * 210) continue;
        // 他の仕掛けとも離す。
        if (placed.some((o) => dist2(o.x, o.y, x, y) < (o.r + r + 130) ** 2)) continue;
        placed.push({ x, y, r });
        return { x, y, r };
      }
      return null;
    };
    for (let i = 0; i < f.rocks; i++) {
      const o = put(this.rand.range(34, 54));
      if (o) this.obstacles.push({ ...o, seed: this.rand() * TAU });
    }
    for (const kind of f.gimmicks) {
      if (kind === 'spring') {
        const o = put(44, 240);
        if (o) this.gimmicks.push({ kind, x: o.x, y: o.y, r: 44, cd: 0, hinted: false });
      } else if (kind === 'ink') {
        for (let k = 0; k < 2; k++) {
          const o = put(56, 210);
          if (o) this.gimmicks.push({ kind, x: o.x, y: o.y, r: 56, hinted: false });
        }
      } else if (kind === 'wind') {
        this.gimmicks.push({ kind, a: this.rand() * TAU, cd: 4 + this.rand() * 4, gustT: 0, hinted: false });
      }
    }
  }

  /** 岩から円 (体) を押し出す。めり込む向きの速度だけ殺すので、縁を滑る。 */
  collideObstacles(obj, r) {
    for (const o of this.obstacles) {
      const dx = obj.x - o.x, dy = obj.y - o.y;
      const d2 = dx * dx + dy * dy;
      const rr = r + o.r;
      if (d2 >= rr * rr || d2 < 1e-6) continue;
      const d = Math.sqrt(d2);
      const k = (rr - d) / d;
      obj.x += dx * k;
      obj.y += dy * k;
      if (obj.vx !== undefined) {
        const nx = dx / d, ny = dy / d;
        const dot = obj.vx * nx + obj.vy * ny;
        if (dot < 0) {
          obj.vx -= nx * dot;
          obj.vy -= ny * dot;
        }
      }
    }
  }

  /** 点が岩に当たるか。弾の消滅判定用。 */
  hitsObstacle(x, y, r = 0) {
    for (const o of this.obstacles) {
      const rr = r + o.r * 0.92;
      if (dist2(x, y, o.x, o.y) < rr * rr) return true;
    }
    return false;
  }

  /** 墨の沼のなかか。入っていると重くなる (1 → 普通どおり / 0.55 → 重い)。 */
  inkSlowAt(x, y) {
    for (const g of this.gimmicks) {
      if (g.kind !== 'ink') continue;
      if (dist2(x, y, g.x, g.y) < (g.r * 0.92) ** 2) return 0.55;
    }
    return 1;
  }

  /** 庭のギミックの動き。湧き泉の回復と、突風。 */
  gimmickTick(dt) {
    const p = this.player;
    for (const g of this.gimmicks) {
      if (g.kind === 'spring') {
        g.cd -= dt;
        if (g.cd <= 0 && p.alive && p.hp < p.maxHp
          && dist2(p.x, p.y, g.x, g.y) < (g.r * 0.8) ** 2) {
          g.cd = 0.4;
          this.healPlayer(p.maxHp * 0.012);
          if (!g.hinted) {
            g.hinted = true;
            this.pushHint('湧き泉 — 立っていると少しずつ回復する');
          }
          if (this.rand() < 0.6) {
            this.burst(p.x + (this.rand() - 0.5) * 26, p.y + (this.rand() - 0.5) * 12, 1,
              '#37b24d', { spd: 55, spdMin: 15, life: 0.7, r: 1.8, shape: 'leaf', grav: -26, drag: 3 });
          }
        }
      } else if (g.kind === 'wind') {
        if (g.gustT > 0) {
          g.gustT -= dt;
          const k = Math.min(1, g.gustT / 0.5);
          p.vx += Math.cos(g.a) * 300 * k * dt;
          p.vy += Math.sin(g.a) * 300 * k * dt;
          for (const e of this.enemies) {
            if (e.dead) continue;
            e.x += Math.cos(g.a) * 125 * k * dt;
            e.y += Math.sin(g.a) * 125 * k * dt;
          }
          if (g.gustT <= 0) g.cd = 5.5 + this.rand() * 3;
        } else {
          g.cd -= dt;
          if (g.cd <= 0) {
            g.gustT = 1.7;
            g.a = this.rand() * TAU;
            if (!g.hinted) {
              g.hinted = true;
              this.pushHint('突風 — 体が押される。読んで避ける');
            }
            // 吹き出しの木の葉。風の向きが一目で分かる。
            const cx = p.x - Math.cos(g.a) * 160;
            const cy = p.y - Math.sin(g.a) * 160;
            for (let i = 0; i < 10; i++) {
              this.burst(cx + (this.rand() - 0.5) * 200, cy + (this.rand() - 0.5) * 200, 1,
                '#8aa06a', { a: g.a, spread: 0.5, spd: 260, spdMin: 120, life: 0.8, r: 2, shape: 'leaf', drag: 1.2 });
            }
            this.audio.tone?.({ freq: 250, type: 'sine', dur: 0.45, vol: 0.04, slide: 1.5 });
          }
        }
      } else if (g.kind === 'ink') {
        if (!g.hinted && p.alive && dist2(p.x, p.y, g.x, g.y) < (g.r * 0.92) ** 2) {
          g.hinted = true;
          this.pushHint('墨の沼 — 足を取られる。敵もそう');
        }
      }
    }
  }

  /** 庭の内壁に沿った 1 点 (中心原点)。 */
  arenaEdgePoint(hw, hh) {
    switch (this.rand.int(4)) {
      case 0: return { x: -hw, y: this.rand.range(-hh, hh) };
      case 1: return { x: hw, y: this.rand.range(-hh, hh) };
      case 2: return { x: this.rand.range(-hw, hw), y: -hh };
      default: return { x: this.rand.range(-hw, hw), y: hh };
    }
  }

  /**
   * 敵が湧く座標を返す。
   *
   * 庭の外へは出せない (外は闇だから)。だから **プレイヤーの視界のすぐ外**、
   * 庭の内側に湧かせる。壁まで歩かせる旧方式だと、広い庭では敵が
   * 届くまで 10 秒以上かかり、画面に何も居ない時間ができてしまう。
   * 視界の外に置くので「突然目の前に現れる」ことはなく、
   * 出現の輪 (drawEnemies) が「今から来る」ことを伝える。
   * 庭が狭くて視界の外が取れないときは、いちばん遠い点に落とす。
   */
  edgeSpawn(pad = 0) {
    const p = this.player;
    const a = this.arenaRect;
    const inset = 40 + pad;                 // 壁の厚み (26) と体の分を空ける
    const vw = this.viewW || 960;
    const vh = this.viewH || 600;
    // 画面の外接円より少し外。広い画面でも狭い画面でも同じ理屈で外に出る。
    const ring = Math.max(vw, vh) * 0.56 + 70;
    const min = 300;
    let best = null, bestD = -1;
    for (let i = 0; i < 16; i++) {
      const ang = this.rand() * TAU;
      const rad = ring * (0.9 + this.rand() * 0.22);
      const raw = { x: p.x + Math.cos(ang) * rad, y: p.y + Math.sin(ang) * rad };
      const pt = this.clampToArena(raw, inset);
      const d = Math.hypot(pt.x - p.x, pt.y - p.y);
      // 画面矩形の外に出ているか (端ちょうどは外とみなす)。
      const outside = Math.abs(pt.x - p.x) >= vw / 2 || Math.abs(pt.y - p.y) >= vh / 2;
      if (outside && d >= min) return pt;
      if (d > bestD) { bestD = d; best = pt; }
    }
    // 全部画面内だった (狭い庭で壁際)。いちばん遠い点から湧く。
    return best || { x: 0, y: -(a.h / 2 - inset) };
  }

  /** ボス・中ボスの出現位置。プレイヤーからいちばん遠い縁に置く。 */
  farSpawnPoint(margin = 120) {
    const a = this.arenaRect;
    const hw = Math.max(60, a.w / 2 - margin);
    const hh = Math.max(60, a.h / 2 - margin);
    let best = { x: 0, y: -hh }, bd = -1;
    for (let i = 0; i < 10; i++) {
      const pt = this.arenaEdgePoint(hw, hh);
      const d = dist2(pt.x, pt.y, this.player.x, this.player.y);
      if (d > bd) { bd = d; best = pt; }
    }
    return best;
  }

  spawnEnemy(id, at) {
    const d = ENEMIES[id];
    if (!d) return null;
    const prog = clamp(this.time / this.stage.time, 0, 1);
    const st = this.stage.id;
    const hpScale = (1 + (st - 1) * 0.30) * (1 + prog * 0.75);
    const dmgScale = 1 + (st - 1) * 0.20;

    // 指定座標でも庭の外には出さない (壁の向こうに置かれないように)。
    const pos = at
      ? this.clampToArena({ x: at.x, y: at.y }, d.r + 30)
      : this.edgeSpawn(d.r + 24);
    // 乱数はランのシード付き乱数から引く。再現性のため Math.random は使わない。
    const e = makeEnemy(id, pos.x, pos.y, hpScale, dmgScale, this.rand);
    e.spawned = 0;
    if (!d.boss && !d.midBoss && this.rand() < 0.05) {
      e.elite = true; e.hp *= 6; e.maxHp *= 6; e.r *= 1.45; e.xp *= 8; e.dmg *= 1.5;
      e.words = [...(e.words || []), '強'];
    }
    if (d.boss || d.midBoss) {
      e.atkCd = 2.4; e.patIdx = 0; e.ring = 0; e.windup = 0; e.spawned = 1;
    }
    this.enemies.push(e);
    return e;
  }

  /** 各章の中ボス。ボスより早い時刻に現れ、倒すと宝箱を落とす。 */
  spawnMidBoss() {
    if (this.midBossSpawned || !this.stage.midBoss) return null;
    this.midBossSpawned = true;
    const e = this.spawnEnemy(this.stage.midBoss, this.farSpawnPoint(120));
    if (!e) return null;
    this.midBoss = e;
    this.audio.bossWarn?.();
    this.flash('#c9971f', 0.32);
    this.setBanner('中ボス接近', e.def.name, 'mid');
    this.pushHint(`中ボス ${e.def.name} が来る — 倒すと宝箱`);
    this.shake(8);
    return e;
  }

  spawnBoss() {
    if (this.bossSpawned || !this.stage.boss) return;
    this.bossSpawned = true;
    const e = this.spawnEnemy(this.stage.boss, this.farSpawnPoint(140));
    if (!e) return;
    this.boss = e;
    this.audio.boss();
    this.audio.bossWarn?.();
    this.flash('#b8332b', 0.55);
    this.setBanner('警告', `${e.def.name} が現れた`, 'boss');
    this.pushHint(`${e.def.name} が来る`);
    this.shake(16);
  }

  /** レベルアップの祝祭。画面の光・輪・金の粒で、育ったことを身体で見せる。 */
  levelBurst(level = 1) {
    const p = this.player;
    this.rings.push({
      x: p.x, y: p.y, r: 74 + Math.min(40, level * 3), life: 0.55, maxLife: 0.55,
      color: '#d9a406', hit: new Set(), thin: true,
    });
    this.rings.push({
      x: p.x, y: p.y, r: 42, life: 0.35, maxLife: 0.35,
      color: '#e8b425', hit: new Set(),
    });
    this.burst(p.x, p.y, 34, '#e8b425', {
      spd: 300, spdMin: 40, life: 0.8, r: 2.4, shape: 'spark', drag: 4.2,
    });
    this.burst(p.x, p.y, 14, '#fdf6dd', {
      spd: 200, spdMin: 20, life: 0.6, r: 2.8, shape: 'dot', drag: 5,
    });
    // 上昇する光の粒。レベルアップの高揚を形にする。
    this.burst(p.x, p.y, 12, '#f6d878', {
      spd: 120, spdMin: 40, life: 0.9, r: 2.0, shape: 'dot', drag: 2.5, grav: -140,
    });
    this.flash('#f1d488', 0.34);
    if (!this.reducedMotion) {
      this.burst(p.x, p.y - 18, 6, '#c9971f', {
        spd: 95, spdMin: 30, life: 0.85, r: 8.5, shape: 'glyph',
        chars: ['昇', '級'], grav: -70, drag: 2,
      });
    }
  }

  killEnemy(e, st) {
    if (e.dead) return;
    e.dead = true;
    this.kills++;
    // 連斬。前の一撃から 2.4 秒以内なら繋がる。
    this.combo = (this.comboT > 0 ? this.combo : 0) + 1;
    this.comboT = 2.4;
    this.comboPulse = 0.35;
    this.bestCombo = Math.max(this.bestCombo || 0, this.combo);
    if (this.combo >= 3) this.audio.combo?.(this.combo);
    this.corpses.push({ x: e.x, y: e.y, r: e.r, color: e.def.color, life: 0.4, maxLife: 0.4 });
    // 地面に残る痕跡。倒した跡が戦場に残る (1.79: とどめの属性で種類が
    // 変わる。炎で倒せば焦げ跡、氷なら結晶化した地面、毒なら染み)。
    // とどめの文が分からなければ、敵に残っていた状態異常から推定する。
    const killEl = (st && st.el) || (e.freeze > 0 || e.chill > 0 ? 'ice'
      : (e.burn > 0 || e.burnT > 0) ? 'fire'
        : (e.poison > 0 || e.poisonT > 0) ? 'poison' : 'none');
    const killKind = killEl === 'fire' ? 'scorch'
      : killEl === 'ice' ? 'frost'
        : killEl === 'poison' ? 'poison' : 'ink';
    const killLife = e.boss ? 22 : 13;
    this.addDecal({
      x: e.x + (this.rand ? (this.rand() - 0.5) * e.r : 0),
      y: e.y + (this.rand ? (this.rand() - 0.5) * e.r : 0),
      r: e.r * (e.boss ? 1.6 : 0.85),
      color: killKind === 'ink' ? e.def.color : (ELEMENTS[killEl]?.color || e.def.color),
      kind: killKind,
      life: killLife,
      maxLife: killLife,
      seed: (e.x * 0.021 + e.y * 0.013) % 1,
    });
    this.burst(e.x, e.y, e.boss ? 52 : Math.min(26, 12 + Math.round(e.r)), e.def.color, {
      spd: e.boss ? 360 : 240,
      life: e.boss ? 0.9 : 0.6,
      r: e.boss ? 5 : 3.4,
      shape: 'ink',
      drag: 2.8,
    });
    // 墨の粒に混ぜる火花。色が飛ぶので「倒した」手応えが出る。
    this.burst(e.x, e.y, e.boss ? 22 : 8, '#f0c25a', {
      spd: e.boss ? 400 : 280, spdMin: 80,
      life: e.boss ? 0.55 : 0.34, r: 1.8, shape: 'spark', drag: 5,
    });
    // 抜けていく魂の粒。上昇して消えるので「倒した」と読める。
    this.burst(e.x, e.y, e.boss ? 10 : 4, '#fffdf7', {
      spd: 90, spdMin: 30, life: 0.7, r: 2.0, shape: 'dot', drag: 2.5, grav: -160,
    });
    // 凍ったまま倒れた敵は、墨ではなく氷が砕ける。凍結・強い冷気で
    // 倒したことが絵で分かるように、結晶片を重力で落とす。
    if (e.freeze > 0 || (e.chill || 0) >= 0.3) {
      this.burst(e.x, e.y, e.boss ? 18 : 10, (ELEMENTS.ice || {}).color || '#7cc4e8', {
        spd: 250, spdMin: 60, life: 0.55, r: 2.4, shape: 'crystal', drag: 1.8, grav: 500, el: 'ice',
      });
    }
    // 撃破の輪。連斬が続くほど大きく広がる。
    this.rings.push({
      x: e.x, y: e.y, r: e.r * (2.2 + Math.min(3, this.combo * 0.25)),
      life: 0.32, maxLife: 0.32,
      color: e.def.color || '#d39a35', hit: new Set(), thin: true,
    });
    // 連斬の手応え。一瞬だけ世界がゆっくりになる (ボスはより長く)。
    // 毎撃ではなく連斬/ボスに絞る — 常時 slowmo は出現演出のタイミングをずらす。
    if (e.boss) this.slowmo = Math.max(this.slowmo, 0.06);
    if (this.combo >= 3) this.slowmo = Math.max(this.slowmo, 0.05);
    if (e.boss) {
      this.rings.push({
        x: e.x, y: e.y, r: 180, life: 0.7, maxLife: 0.7,
        color: e.def.color || '#d39a35', hit: new Set(),
      });
    }
    this.audio.kill();

    const xp = e.xp * (1 + (this.stage.id - 1) * 0.12);
    const n = clamp(Math.floor(xp / 2.5), 1, 6);
    const per = Math.max(1, Math.ceil(xp / n));
    for (let i = 0; i < n; i++) this.pickups.push(makePickup(e.x, e.y, 'xp', per));
    if (this.rand.chance(0.025)) this.pickups.push(makePickup(e.x, e.y, 'heal', 14));

    if (e.midBoss) {
      // 中ボスの宝箱。中身は拾ったときにランダムな言葉 2 個。
      this.pickups.push(makePickup(e.x, e.y, 'chest', 1));
      for (let i = 0; i < 8; i++) this.pickups.push(makePickup(e.x, e.y, 'xp', Math.ceil(e.xp / 8)));
      this.rings.push({
        x: e.x, y: e.y, r: 120, life: 0.55, maxLife: 0.55,
        color: '#c9971f', hit: new Set(), thin: true,
      });
      this.shake(14);
      this.audio.explode();
      this.setBanner('中ボス討伐', e.def.name, 'mid');
      this.flash('#e8b425', 0.32);
      this.pushHint(`中ボス ${e.def.name} を討伐 — 宝箱が落ちた`);
    }

    if (e.boss) {
      this.bossBursts.push({ x: e.x, y: e.y, life: 2.2, maxLife: 2.2, color: e.def.color || '#d39a35' });
      this.shake(26);
      this.audio.explode();
      this.setBanner('討伐', `${e.def.name} を討ち取った`, 'boss');
      this.flash('#e8b425', 0.4);
      if (!this.reducedMotion) this.slowmo = Math.max(this.slowmo, 0.14);
      this.pushHint(`${e.def.name} を討伐した!`);
      this.bossVictoryPending = true;
      for (let i = 0; i < 30; i++) this.pickups.push(makePickup(e.x, e.y, 'xp', Math.ceil(e.xp / 30)));
    }

    if (st && st.split > 0) this.spawnSplit(e, st);
  }

  spawnSplit(e, st) {
    const n = Math.round(st.split);
    const dmg = Math.max(1, (st.dmg || 1) * 0.45);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU + this.rand.angle() * 0.4;
      const b = makeBullet({
        x: e.x, y: e.y,
        vx: Math.cos(a) * 306, vy: Math.sin(a) * 306,
        r: 4 * (st.size || 1), size: (st.size || 1) * 0.8,
        life: 0.75, pierce: 0,
        burn: st.burn, poison: st.poison, chill: st.chill,
        color: (ELEMENTS[st.el] || ELEMENTS.none).color,
        kindName: 'split',
      });
      b.st = { ...st, split: 0, dmg, el: st.el, crit: 0, critDmg: 1.5, lifesteal: 0, knock: 0 };
      this.bullets.push(b);
    }
  }

  // ───────────────────────────────────────────────────────────────────────────
  // ダメージ
  // ───────────────────────────────────────────────────────────────────────────
  damage(e, st, opt) {
    if (!e || e.dead || !st) return;
    const before = Math.max(0, e.hp);
    const d = damageEnemy(this, e, st, opt);
    if (d > 0) this.dmgDealt += Math.min(d, before);
    // 直撃の手応え。武器の直接ヒットだけ、短く世界を止める (ヒットストップ)。
    // DoT・オーラ・弾の間接ダメージでは止めない (opt.direct が目印)。
    // 1.78: 止める長さを「一撃の重さ」で変える。敵の体力に対する割合が
    // 大きい一撃ほど長く止まり、撃破の一撃はさらに止まる。軽い連打は
    // 短く、槌のような重い一撃は長く — 武器の性格が手に伝わる。
    // reducedMotion では止めない。reduceFlash では半分ほどに弱める
    // (点滅抑制の設定に、時間の凍結も連動させる)。威力・間隔は不変。
    if (d > 0 && opt?.direct && !this.reducedMotion) {
      const weight = Math.min(1, d / Math.max(1, e.maxHp || 1));
      let hs = 0.032 + weight * 0.05 + (opt.crit ? 0.018 : 0);
      if (e.hp <= 0 && !e.boss) hs = Math.max(hs, 0.085);   // 撃破の一撃
      if (this.reduceFlash) hs *= 0.55;
      this.hitstop = Math.max(this.hitstop, Math.min(hs, 0.11));
    }
  }

  hurtPlayer(amount) {
    const p = this.player;
    if (p.invuln > 0 || !p.alive || this.state !== 'playing') return;
    const wb = this.weaponBonus();
    const armor = Math.min(0.75, (p.stats.armor || 0) + wb.armor);
    let dmg = Math.max(1, Math.round(amount * (1 - armor)));
    // 盾は被弾を吸収する。部位の盾 (p.shield) と武器文の盾の合計が使える。
    const shieldPool = (p.shield || 0) + Math.max(0, wb.shield - (this._wShieldUsed || 0));
    if (shieldPool > 0) {
      const absorbed = Math.min(shieldPool, dmg);
      const fromWeapon = Math.min(absorbed, Math.max(0, wb.shield - (this._wShieldUsed || 0)));
      this._wShieldUsed = (this._wShieldUsed || 0) + fromWeapon;
      p.shield = Math.max(0, (p.shield || 0) - (absorbed - fromWeapon));
      dmg -= absorbed;
    }
    // 被ダメージは実際に減ったHP分だけ数える。最後の一撃の過剰分まで
    // 数えると、最大HP+回復量を超えた数字が結果画面に出る。
    this.dmgTaken += Math.min(dmg, Math.max(0, p.hp));
    p.hp -= dmg;
    p.invuln = 0.6;
    p.flash = 1;
    this.shake(8);
    this.audio.hurt();
    this.slowmo = 0.06;
    // 朱の飛沫と衝撃の輪。被弾を「見て」理解できるようにする。
    this.burst(p.x, p.y, 12, '#b8332b', {
      spd: 230, life: 0.5, r: 2.6, shape: 'ink', drag: 4,
    });
    this.burst(p.x, p.y, 6, '#e8a30a', {
      spd: 300, spdMin: 120, life: 0.24, r: 1.5, shape: 'spark', drag: 6,
    });
    this.rings.push({
      x: p.x, y: p.y, r: 30, life: 0.28, maxLife: 0.28,
      color: '#b8332b', hit: new Set(),
    });

    // 反射 (部位 + 武器文)。
    const rf = (p.stats.reflect || 0) + wb.reflect;
    if (rf > 0) {
      const near = this.nearestEnemy(p.x, p.y, null, 96);
      if (near) {
        this.damage(near, {
          dmg: amount * rf * 2, crit: 0, critDmg: 1.5, lifesteal: 0, pierce: 1, knock: 60,
          wid: 'reflect', wname: '反射',
        }, { crit: false, knock: 60 });
      }
    }

    if (p.hp <= 0) {
      p.hp = 0;
      p.alive = false;
      this.state = 'dead';
      // 死亡は finish() を通らないので、ここでも武器名を現在の文に揃える。
      // 鍛冶で「斬鋏」に変えた直後に倒れると結果が「鋏」のまま残っていた。
      this.syncWeaponDmgNames();
      // 最期の大きな墨染みと閃光。
      this.burst(p.x, p.y, 34, '#1c2331', {
        spd: 330, spdMin: 40, life: 1.0, r: 4.2, shape: 'ink', drag: 2.6,
      });
      this.burst(p.x, p.y, 22, '#c1432b', {
        spd: 280, spdMin: 90, life: 0.7, r: 2.2, shape: 'spark', drag: 3.6,
      });
      this.rings.push({
        x: p.x, y: p.y, r: 150, life: 0.9, maxLife: 0.9,
        color: '#b8332b', hit: new Set(),
      });
      this.shake(20);
      this.audio.lose();
      this.onDeath?.();
    }
  }

  // ───────────────────────────────────────────────────────────────────────────
  // メイン更新
  // ───────────────────────────────────────────────────────────────────────────
  update(dt, input) {
    for (const wi of this.weapons) wi.wantFire = true; // 自動攻撃
    // レベルアップの選択中は世界を完全に止める。進むのは選択 UI の
    // 制限時間だけ。敵・弾・プレイヤー・ステージ時間はもちろん、
    // バナーやボス撃破の後処理 (fxTick) も進めない。fxTick を回すと
    // 選択中にボス撃破の finish が発火して、取得語を使えないまま
    // クリアになった (プレイ確認22:50)。メインループが paused を
    // 立てるので、paused の判定より先にここで受ける。
    if (this.state === 'playing' && this.pendingChoices.length) {
      // ドラッグ移動中に3択が出ると、指を離すまでカードを押せない。
      // その間も制限時間が減ると「20秒のはずが15秒で自動確定した」ように
      // 見えるので、スティックを掴んでいる間はタイマーを止める。
      if ((!this.paused || this._choiceHeld) && !input?.stickState?.().active) {
        this.choiceTick(dt);
      }
      return;
    }

    if (this.paused || this.state !== 'playing') {
      // 通知の寿命は止めない。鍛冶で作った武器の通知が、戻ったあとも
      // 残り続けて見えるのを防ぐ。
      if (this.hintT > 0) this.hintT -= dt;
      this.fxTick(dt); return;
    }

    if (this.slowmo > 0) this.slowmo = Math.max(0, this.slowmo - dt);
    // ヒットストップ: 直撃の瞬間だけ、世界を一瞬だけ止める。
    // 12 の原則のタイミング (重さの演出)。モーションの held (姿勢の
    // 静止) とは別に、敵・弾・時間の進行そのものを凍らせる。描画と
    // 粒子は進むので、着弾の閃光と破片だけが動いて見える。
    if (this.hitstop > 0) {
      this.hitstop = Math.max(0, this.hitstop - dt);
      this._lastDt = 0;
      this.fxTick(dt);
      return;
    }
    const d = dt * (this.slowmo > 0 ? 0.35 : 1);
    this._lastDt = d;

    this.t += d;
    this.time += d;
    if (this.hintT > 0) this.hintT -= dt;
    // 初めての 1 戦だけ、操作を順に案内する。
    if (this.save?.d && this.save.d.guide === 0) this.guideTick();
    if (this.shakeAmt > 0) this.shakeAmt = Math.max(0, this.shakeAmt - dt * 34);
    if (this.magnetPulse > 0) this.magnetPulse = Math.max(0, this.magnetPulse - dt * 3);
    // 連斬は途切れると消える。HUD の脈も一緒に戻す。
    if (this.comboT > 0) {
      this.comboT -= dt;
      if (this.comboT <= 0) this.combo = 0;
    }
    if (this.comboPulse > 0) this.comboPulse = Math.max(0, this.comboPulse - dt * 4);
    if (this.screenFlash) {
      this.screenFlash.life -= dt;
      if (this.screenFlash.life <= 0) this.screenFlash = null;
    }
    if (this.boss && this.boss.dead) this.boss = null;
    if (this.midBoss && this.midBoss.dead) this.midBoss = null;

    // 低体力の鼓動。体力が減るほど間隔が詰まる。
    const p = this.player;
    const low = p.maxHp > 0 ? 1 - p.hp / p.maxHp : 0;
    if (p.alive && low > 0.55) {
      this._heartT -= dt;
      if (this._heartT <= 0) {
        this._heartT = 0.95 - (low - 0.55) * 1.1;
        this.audio.heartbeat?.(low);
      }
    } else {
      this._heartT = 0;
    }

    // 残り 10 秒は 1 秒ごとに刻む。
    if (!this.stage.boss) {
      const left = this.stage.time - this.time;
      if (left > 0 && left <= 10) {
        const sec = Math.ceil(left);
        if (sec !== this._tickAt) { this._tickAt = sec; this.audio.tickUrgent?.(); }
      }
    }

    this.playerTick(d, input);
    this.gimmickTick(d);
    this.waveTick();
    this.weaponTick(d);
    this.pendingTick(d);
    this.helperTick(d);
    this.spiralTick(d);
    this.ringTick(d);
    this.motionTick(d);
    this.enemyTick(d);
    this.bulletTick(d);
    this.fieldTick(d);
    this.pickupTick(d);
    this.choiceTick(d);
    this.contactTick();
    // 弾の吹き飛ばしや爆風で、壁の外へ出た敵がこのフレームのうちに戻る。
    // (enemyTick のあとに吹き飛ばしが入るので、ここでもう一度だけ押さえ直す)
    for (const e of this.enemies) this.clampToArena(e, e.r);
    this.sweep();
    this.fxTick(dt);

    if (!this.stage.boss && this.time >= this.stage.time) this.finish(true);
  }

  /**
   * 3 択の制限時間。時間切れなら 1 番目を自動で取る。
   * 語彙が満杯なら、1 番目を「捨てる」の設定に入れる。
   */
  choiceTick(dt) {
    if (!this.pendingChoices.length) return;
    // 制限時間が進むのは表示中の先頭だけ。連続レベルアップ (あと2回) で
    // 待ち行列の2回目まで同時に減ると、1回目を選んだ時点で残り数秒しか
    // 無く自動選択されてしまう。2回目は先頭になった瞬間から20秒数える。
    const c = this.pendingChoices[0];
    c.life -= dt;
    if (c.life > 0) return;
    // 時間切れ。1 番目を自動採用する (満杯なら最も古い語を捨てる)。
    // chooseWord の中で pendingChoices から取り除かれる。
    this.chooseWord(c.id, 0, null);
    this.onWordChoiceExpired?.(c);
    // 次が先頭になったら、生成時に減っていた分も含めて満タンに戻す。
    const next = this.pendingChoices[0];
    if (next) next.life = CHOICE_TIME;
  }

  playerTick(dt, input) {
    const p = this.player;
    if (p.invuln > 0) p.invuln -= dt;
    if (p.flash > 0) p.flash = Math.max(0, p.flash - dt * 3);
    if (p.castFlash > 0) p.castFlash = Math.max(0, p.castFlash - dt * 6);
    p.anim += dt;
    // 向きは一瞬で回さない。目と武器の向きが滑らかに追う。
    const turn = clamp(dt * 15, 0, 1);
    p.faceVis += angleDiff(p.faceVis, p.face) * turn;

    const ax = input?.ax || 0, ay = input?.ay || 0;
    const moving = Math.hypot(ax, ay) > 0.08;

    // ── ダッシュ ──
    // スペースを押している間だけ。スタミナを交会しながら加速する。
    const wasDashing = p.dashing;
    const wantDash = moving && (p.accel = Math.min(1, (p.accel||0) + dt * 0.8)) > 0.35;
    if (wantDash) {
      
      p.dashCd = DASH_RECOVER_DELAY;
      p.dashing = true;
    } else {
      p.dashing = false;
    }
    // 押し始めの 1 フレームだけ、音と砂煙を出す。
    if (p.dashing && !wasDashing) {
      this.audio.dash?.();
      this.burst(p.x, p.y, 7, '#cf9a3f', {
        a: p.face + Math.PI, spread: 1.15, spd: 250, spdMin: 70,
        life: 0.3, r: 1.8, shape: 'spark', drag: 6,
      });
      this.rings.push({
        x: p.x, y: p.y, r: 22, life: 0.22, maxLife: 0.22,
        color: '#c9862b', hit: new Set(),
      });
    }
    if (p.dashCd > 0) p.dashCd -= dt;
    if (!p.dashing && p.dashCd <= 0) {
      p.stamina = Math.min(p.maxStamina, p.stamina + STAMINA_REGEN * dt);
    }

    // 入力がなければその場で止まる。ダッシュ中だけ向いている方向へ進む。
    let dirX = 0, dirY = 0;
    if (moving) {
      dirX = ax; dirY = ay;
      p.face = input.angle;
    } else if (p.dashing) {
      dirX = Math.cos(p.face);
      dirY = Math.sin(p.face);
    }
    if (!moving) { p.accel = 0;
      // 摩擦。放したキーの勢いが残らないようにする。
      const f = Math.exp(-18 * dt);
      p.vx *= f;
      p.vy *= f;
      if (Math.abs(p.vx) < 1) p.vx = 0;
      if (Math.abs(p.vy) < 1) p.vy = 0;
    } else {
      // 墨の沼は足を取る。ただしダッシュであれば抜けられる。
      const ink = p.dashing ? 1 : this.inkSlowAt(p.x, p.y);
      const spd = p.stats.spd * (1 + 0.6 * (p.accel||0)) * ink;
      const k = Math.min(1, (p.dashing ? 26 : 16) * dt);
      p.vx += (dirX * spd - p.vx) * k;
      p.vy += (dirY * spd - p.vy) * k;
    }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    // 庭の壁。外には出られない (箱庭)。岩にもめり込まない。
    this.collideObstacles(p, p.r);
    this.clampToArena(p, p.r);

    // 歩いた跡の墨。速く動くほど薄く小さく散る。
    const speed = Math.hypot(p.vx, p.vy);
    if (speed > 150 && !p.dashing) {
      this._stepT = (this._stepT || 0) - dt;
      if (this._stepT <= 0) {
        this._stepT = 0.16;
        const back = Math.atan2(-p.vy, -p.vx) + (this.rand() - 0.5) * 0.8;
        this.burst(p.x + Math.cos(back) * p.r * 0.6, p.y + Math.sin(back) * p.r * 0.6,
          1, 'rgba(82, 64, 38, .6)', {
            a: back, spread: 0.3, spd: 34, spdMin: 8,
            life: 0.26, r: 1.5, shape: 'ink', drag: 9,
          });
      }
    } else {
      this._stepT = 0;
    }

    // 残像。
    if (p.dashing) {
      p.dashTrail.push({ x: p.x, y: p.y, a: p.face, life: 0.22, maxLife: 0.22 });
      if (p.dashTrail.length > 14) p.dashTrail.shift();
    }
    for (let i = p.dashTrail.length - 1; i >= 0; i--) {
      p.dashTrail[i].life -= dt;
      if (p.dashTrail[i].life <= 0) p.dashTrail.splice(i, 1);
    }

    // ダッシュ中は敵を弾き飛ばし、体当たりで傷つける。
    // 弾きは毎フレーム、斬りは敵ごとにクールダウンを置いて連続ヒットを防ぐ。
    if (p.dashing) {
      for (const e of this.enemies) {
        if (e.dead) continue;
        const rr = p.r + e.r + 10;
        if (dist2(e.x, e.y, p.x, p.y) > rr * rr) continue;
        const a = Math.atan2(e.y - p.y, e.x - p.x);
        e.x += Math.cos(a) * 260 * dt;
        e.y += Math.sin(a) * 260 * dt;
        if ((e.dashHitCd || 0) > 0) continue;
        e.dashHitCd = 0.55;
        this.dashStrike(e, a);
      }
    }
    for (const e of this.enemies) {
      if (e.dashHitCd > 0) e.dashHitCd -= dt;
    }

    const regenTotal = (p.stats.regen || 0) + this.weaponBonus().regen;
    if (regenTotal > 0 && p.hp < p.maxHp) p.hp = Math.min(p.maxHp, p.hp + regenTotal * dt);
  }

  /**
   * ダッシュの体当たり。体の周囲を短く薙いで、敵を切る。
   * 威力は素手の定数 × 攻撃倍率。文の武器ではないので熟語斬りは起きない。
   * @param {object} e 敵
   * @param {number} a 敵の方向
   */
  dashStrike(e, a) {
    const p = this.player;
    const st = {
      wid: 'dash', wname: '体当たり',
      dmg: 7 * (p.stats.atk || 1) * (p.stats.atkMul || 1),
      crit: 0, critDmg: 1.5, lifesteal: 0, cutPower: 0, cutChance: 0,
      knock: 40, size: 1, el: 'none', pierce: 0, area: 0,
    };
    const reach = p.r + 34;
    // 見た目は短い斬撃。当たる範囲と同じ扇を描く (モーションを持たない古い形)。
    this.slashes.push({
      x: p.x, y: p.y, a,
      r: reach, arc: 1.5,
      life: 0.22, maxLife: 0.22,
      color: '#c9862b', el: 'none',
      hit: new Set([e.uid]),
    });
    this.burst(e.x, e.y, 5, '#c9862b', {
      spd: 210, spdMin: 60, life: 0.24, r: 1.8, shape: 'spark', drag: 6,
    });
    // 体当たりの衝撃の輪。
    this.rings.push({
      x: e.x, y: e.y, r: 15, life: 0.2, maxLife: 0.2,
      color: '#c9862b', hit: new Set(), thin: true,
    });
    this.audio.dashSlash?.();
    this.damage(e, st, { crit: false, knock: st.knock, element: 'none' });
  }

  waveTick() {
    const st = this.stage;
    while (this.waveIdx < st.waves.length && this.time >= st.waves[this.waveIdx].at) {
      for (const [id, n] of st.waves[this.waveIdx].list) {
        for (let i = 0; i < n; i++) this.pending.push({ t: this.time + this.rand() * 2.2, id });
      }
      this.waveIdx++;
    }
    for (let i = this.pending.length - 1; i >= 0; i--) {
      if (this.time >= this.pending[i].t) {
        this.spawnEnemy(this.pending[i].id);
        this.pending.splice(i, 1);
      }
    }
    if (st.midBoss && !this.midBossSpawned
      && this.time >= (st.midBossAt ?? st.time * 0.5)) this.spawnMidBoss();
    if (st.boss && !this.bossSpawned && this.time >= st.time) this.spawnBoss();
  }

  weaponTick(dt) {
    for (const wi of this.weapons) {
      const res = wi.resolve(this.player.stats);
      wi._res = res;
      this.sentenceFxTick(wi, res);
      if (wi.flash > 0) wi.flash = Math.max(0, wi.flash - dt * 4);

      if (!res.active) {
        // 不成文。出力ゼロ。軌道だけが回る。
        wi.motion = null;
        wi.orbitAngle += dt * 0.8;
        continue;
      }
      const st = res.stats;

      if (st.kind === 'orbit') {
        // 軌道刃は攻撃モーションではなく、周回そのものが動き。
        wi.motion = null;
        this.orbitTick(wi, st, dt);
        continue;
      }
      if (st.kind === 'flail') {
        // 鉄球。鎖についた鉄の塊が、体のまわりを旋回し続ける。
        wi.motion = null;
        this.flailTick(wi, st, dt);
        continue;
      }
      if (st.kind === 'aura') {
        // 常時展開する城壁は、攻撃ではなく息づかいで見せる。
        wi.motion = null;
        this.auraTick(wi, st, dt);
        continue;
      }
      if (st.kind === 'helper') {
        // 分身は撃つのではなく、維持する。動きと攻撃は helperTick が担う。
        wi.motion = null;
        this.helperWeaponTick(wi, st);
        continue;
      }

      const interval = 1 / Math.max(0.05, st.rate);
      // 攻撃の直前、予備動作だけを先に始める。打撃の瞬間が攻撃の瞬間に
      // 重なるよう、打撃までの時間だけ早く振り始める。当たり判定は cd が
      // 0 になった瞬間 (fireWeapon) なので、威力と間隔は従来どおり。
      if (!wi.motion && wi.cd > 0 && wi.wantFire) {
        const lead = motionLead(wi, res, interval);
        if (wi.cd <= lead) {
          const tgt = this.nearestEnemy(this.player.x, this.player.y);
          const aim = tgt
            ? Math.atan2(tgt.y - this.player.y, tgt.x - this.player.x)
            : this.player.face;
          startWeaponMotion(wi, res, aim, {
            interval, elapsed: 0, ...attackShape(st, this.player.stats),
          });
        }
      }

      wi.cd -= dt;
      if (wi.cd <= 0 && wi.wantFire) {
        wi.wantFire = false;
        wi.cd = interval;
        wi.cdMax = interval;
        if (!wi.motion) {
          const tgt = this.nearestEnemy(this.player.x, this.player.y);
          const aim = tgt ? Math.atan2(tgt.y - this.player.y, tgt.x - this.player.x) : this.player.face;
          startWeaponMotion(wi, res, aim, { interval, elapsed: motionLead(wi, res, interval), ...attackShape(st, this.player.stats) });
        }
        fireWeapon(this, wi, res);
      }
    }
  }

  /**
   * 動作合成の副動作の予約を進める。遅延が尽きたら、その時点の文で
   * 再解決してから発動する (途中で文が変わっていたら発動しない)。
   */
  pendingTick(dt) {
    if (!this.pendingActions.length) return;
    for (let i = this.pendingActions.length - 1; i >= 0; i--) {
      const pa = this.pendingActions[i];
      pa.delay -= dt;
      if (pa.delay > 0) continue;
      this.pendingActions.splice(i, 1);
      fireSubAction(this, pa.wi, pa.aim, pa.subKind);
    }
  }

  /**
   * 武器の見た目のモーションだけを進める。攻撃の当たり判定とは無関係。
   * 寿命が切れたら構えに戻る (lastMotion は残すので、直前の振りは読める)。
   */
  motionTick(dt) {
    for (const wi of this.weapons) {
      if (!wi.motion) continue;
      const prev = wi.motion.elapsed || 0;
      const alive = advanceWeaponMotion(wi.motion, dt);
      // 打撃の瞬間を跨いだら、武器種ごとの着弾の手応えを 1 回だけ出す。
      if (isImpactFrame(wi.motion, prev, wi.motion.elapsed)) this.motionImpactFx(wi, wi.motion);
      if (!alive) wi.motion = null;
    }
  }

  /**
   * 打撃瞬間の小さな着弾エフェクト (見た目と粒子だけ。当たり判定・威力は不変)。
   * 位置は打撃ポーズの刃先。配慮フラグ: reducedMotion では出さず、
   * reduceFlash では粒の数を半分にする。shake は既定 OFF のまま触らない。
   */
  motionImpactFx(wi, m) {
    if (this.reducedMotion) return;
    const pose = motionPose({ ...m, elapsed: m.impactAt });
    if (!pose) return;
    const p = this.player;
    const ang = m.family === 'thrust' || m.family === 'ranged' || m.family === 'cast'
      ? m.baseAim : pose.angle;
    const distK = m.style === 'smash' ? 0.62 : 0.88;
    const x = p.x + Math.cos(ang) * m.reach * distK;
    const y = p.y + Math.sin(ang) * m.reach * distK;
    let n = 6, color = m.color || '#d4a94e', o = { spd: 190, spdMin: 50, life: 0.32, r: 1.7, shape: 'spark', drag: 5 };
    if (m.sig === 'smash-crack' || m.sig === 'smash-chop' || m.sig === 'quake-ring') {
      n = 11; color = '#b09a6a'; o = { spd: 170, spdMin: 40, life: 0.45, r: 2.6, shape: 'smoke', drag: 3.5 };
      this.burst(x, y, 5, '#8a6f42', { spd: 240, spdMin: 70, life: 0.3, r: 1.8, shape: 'shard', drag: 4 });
    } else if (m.sig === 'saw-push-pull' || m.sig === 'snip-two-stage') {
      n = 9; color = '#ffd98a';
    } else if (m.sig === 'needle-rapid') {
      n = 5; o = { ...o, spd: 260, life: 0.22 };
    } else if (m.sig === 'punch-rush') {
      n = 8; o = { ...o, shape: 'dot', spd: 230 };
    } else if (m.sig === 'claw-stagger' || m.sig === 'bite-snap') {
      n = 7; o = { ...o, a: ang, spread: 0.9 };
    } else if (m.sig === 'gun-recoil-shell') {
      n = 4; color = '#d8d8d8'; o = { spd: 70, spdMin: 20, life: 0.4, r: 2.4, shape: 'smoke', drag: 2.5 };
    } else if (m.sig === 'cast-circle' || m.sig === 'orb-charge') {
      n = 8; o = { ...o, shape: 'dot', spd: 150 };
    } else if (m.sig === 'beam-charge') {
      n = 7; color = '#fff3c9'; o = { ...o, shape: 'spark', spd: 230, life: 0.24 };
    } else if (m.sig === 'bolt-call') {
      n = 8; color = '#ffe066'; o = { ...o, shape: 'spark', spd: 280, life: 0.2 };
    } else if (m.sig === 'whip-crack' || m.sig === 'chain-link-wave') {
      n = 6; color = '#fff3c9';
    } else if (m.sig === 'iai-flash') {
      n = 4; color = '#e8ecf2'; o = { ...o, spd: 150, life: 0.25 };
    }
    if (this.reduceFlash) n = Math.max(2, Math.round(n / 2));
    this.burst(x, y, n, color, o);
  }

  /** 軌道刃。生存する体数を保つ。 */
  orbitTick(wi, st, dt) {
    const want = Math.max(1, Math.round(st.orbit) + 1);
    const w = 1.1 + st.rate * 0.25;
    wi.orbitAngle += dt * w;
    const radius = (44 + (st.area || 0)) * (this.player.stats.size || 1) * (0.7 + st.size * 0.4);
    const col = (ELEMENTS[st.el] || ELEMENTS.none).color;

    for (let i = 0; i < want; i++) {
      const a = wi.orbitAngle + (i / want) * TAU;
      const b = makeBullet({
        x: this.player.x + Math.cos(a) * radius,
        y: this.player.y + Math.sin(a) * radius,
        vx: 0, vy: 0,
        r: 9 * st.size * (this.player.stats.size || 1),
        size: st.size, life: 0.2, pierce: 99,
        orbit: { a, r: radius, w },
        color: col, kindName: 'orbit',
      });
      b.st = st; b.wi = wi; b.continuous = true;
      this.bullets.push(b);
    }
  }

  auraTick(wi, st, dt) {
    wi.cd -= dt;
    if (wi.cd <= 0) {
      wi.cd = 1 / Math.max(0.05, st.rate);
      fireWeapon(this, wi, wi._res);
    }
  }

  /**
   * 鉄球。鎖についた鉄の塊を、体のまわりを旋回させ続ける。
   * 球の位置は描画 (drawWeaponSpirits) も見る。攻撃は rate ごとの「掃き」で、
   * 球のいまの場所に短い当たり (field) を置く。見える球がそのまま当たる。
   * @param {object} wi WeaponInst (kind: flail)
   * @param {object} st resolve 済みステータス
   * @param {number} dt
   */
  flailTick(wi, st, dt) {
    const p = this.player;
    const want = Math.max(1, Math.round(st.count || 1));
    const balls = wi.flailBalls || (wi.flailBalls = []);
    while (balls.length < want) {
      balls.push({ off: (balls.length / want) * TAU, a: 0, x: p.x, y: p.y });
    }
    while (balls.length > want) balls.pop();
    for (let i = 0; i < balls.length; i++) balls[i].off = (i / balls.length) * TAU;

    // 重いぶん、回りはじめはゆっくり。rate が上がると加速する。
    const w = 2.1 + st.rate * 0.45;
    wi.orbitAngle = (wi.orbitAngle || 0) + dt * w;
    const radius = clamp((st.range || 100) * 0.62, 44, 250) * (p.stats.size || 1)
      + (st.area || 0) * 0.6;

    wi.cd -= dt;
    const strike = wi.cd <= 0;
    if (strike) wi.cd = 1 / Math.max(0.05, st.rate || 1);

    for (const ball of balls) {
      const a = wi.orbitAngle + ball.off;
      ball.a = a;
      ball.x = p.x + Math.cos(a) * radius;
      ball.y = p.y + Math.sin(a) * radius;
      if (!strike) continue;
      // 鉄球が掃く瞬間。球のいまの場所に、短い当たりと掃きの弧。
      this.fields.push(makeField(ball.x, ball.y, 15 * (st.size || 1) * (p.stats.size || 1), st.dmg, {
        wid: st.wid, wname: st.wname,
        life: 0.12,
        element: st.el, elSub: st.elSub || null,
        knock: st.knock || 90,
      }));
      // 掃きの弧。球の進行方向 (接線) に短く走る一閃。
      this.slashes.push({
        x: ball.x, y: ball.y,
        a: a + Math.PI / 2, r: 26 * (st.size || 1), arc: 1.9,
        life: 0.15, maxLife: 0.15,
        color: (ELEMENTS[st.el] || ELEMENTS.none).color, el: st.el, elSub: st.elSub || null,
        hit: new Set(),
      });
      this.burst(ball.x, ball.y, 4, (ELEMENTS[st.el] || ELEMENTS.none).color, {
        spd: 150, spdMin: 40, life: 0.22, r: 2, shape: 'shard', drag: 5,
      });
    }
    if (strike) {
      this.audio.tone?.({ freq: 92, type: 'square', dur: 0.09, vol: 0.06, slide: 0.4 });
      this.shake(1.6);
    }
  }

  /**
   * 鞭の渦。手元から外へらせん状に走り、通ったところを斬る。
   * doWhip が spiral 付きの輪を置き、ここが先端の位置で当たりを刻む。
   * 見えている渦の帯と、当たる範囲が同じ幅になる。
   * @param {number} dt
   */
  spiralTick(dt) {
    for (const s of this.rings) {
      if (!s.spiral || !s.st || s.life <= 0) continue;
      const maxLife = s.maxLife || 0.6;
      const prev = 1 - s.life / maxLife;
      const now = 1 - Math.max(0, s.life - dt) / maxLife;
      if (now <= 0) continue;
      const reach = s.reach || 100;
      const r0 = reach * prev;
      const r1 = reach * now;
      const st = s.st;
      // 渦の帯の太さ。描画の鞭の幅と揃える。
      const band = 12 + 7 * (st.size || 1);
      for (const e of this.enemies) {
        if (e.dead || s.hit.has(e.uid)) continue;
        const d = Math.hypot(e.x - s.x, e.y - s.y);
        if (d > r1 + e.r || d < r0 - e.r) continue;
        s.hit.add(e.uid);
        this.damage(e, st, {
          crit: this.rand() < (st.crit || 0),
          knock: st.knock,
          element: s.el,
        });
        this.burst(e.x, e.y, 3, s.color, {
          spd: 170, spdMin: 50, life: 0.22, r: 1.8, shape: 'spark', drag: 6,
        });
      }
    }
  }

  /**
   * 意味ごとの輪 (nova / inward / reap)。spiralTick が鞭の渦を担うのに対し、
   * こちらは氷結の拡大陣・吸引の収縮渦・血刃の返り帯を担う。
   * 見た目 (drawRings) と同じ半径進行で当たるので、見えた範囲がそのまま当たる。
   */
  ringTick(dt) {
    for (const s of this.rings) {
      if (s.life <= 0 || !s.st) continue;
      const maxLife = s.maxLife || 0.5;
      const prev = 1 - s.life / maxLife;
      const now = 1 - Math.max(0, s.life - dt) / maxLife;
      if (now <= 0) continue;
      const reach = s.reach || 100;
      const st = s.st;
      if (s.nova) {
        const r0 = reach * prev, r1 = reach * now;
        for (const e of this.enemies) {
          if (e.dead || s.hit.has(e.uid)) continue;
          const d = Math.hypot(e.x - s.x, e.y - s.y);
          if (d > r1 + e.r || d < r0 - e.r) continue;
          s.hit.add(e.uid);
          this.damage(e, st, { crit: this.rand() < (st.crit || 0), element: s.el, chill: st.chill, freeze: st.freeze });
        }
      } else if (s.inward) {
        const r0 = reach * (1 - prev), r1 = reach * (1 - now);
        for (const e of this.enemies) {
          if (e.dead) continue;
          const d = Math.hypot(e.x - s.x, e.y - s.y) || 1;
          if (d < reach) {
            const pull = 140 * dt;
            e.x += ((s.x - e.x) / d) * pull;
            e.y += ((s.y - e.y) / d) * pull;
          }
          if (s.hit.has(e.uid)) continue;
          if (d > r0 + e.r || d < r1 - e.r) continue;
          s.hit.add(e.uid);
          this.damage(e, st, { crit: this.rand() < (st.crit || 0), element: s.el });
        }
      } else if (s.reap) {
        const r0 = reach * (1 - prev), r1 = reach * (1 - now);
        for (const e of this.enemies) {
          if (e.dead || s.hit.has(e.uid)) continue;
          const d = Math.hypot(e.x - s.x, e.y - s.y);
          if (d > r0 + e.r || d < r1 - e.r) continue;
          s.hit.add(e.uid);
          this.damage(e, st, { crit: this.rand() < (st.crit || 0), element: s.el });
        }
        if (now >= 1 && !s.healed) {
          s.healed = true;
          this.healPlayer(Math.max(1, (st.dmg || 0) * (st.lifesteal || 0.05) * 2));
        }
      }
    }
  }

  /**
   * 分身の数を保つ。文が破れたり武器を外したりしたら、helperTick が霧散させる。
   * @param {object} wi WeaponInst (kind: helper)
   * @param {object} st resolve 済みステータス
   */
  helperWeaponTick(wi, st) {
    const want = Math.max(1, Math.round(st.count || 1));
    const mine = this.helpers.filter((h) => h.wi === wi);
    if (mine.length > want) {
      let extra = mine.length - want;
      for (let i = this.helpers.length - 1; i >= 0 && extra > 0; i--) {
        if (this.helpers[i].wi === wi) { this.helpers.splice(i, 1); extra--; }
      }
    }
    while (mine.length < want) {
      const a = this.rand() * TAU;
      const p = this.player;
      this.helpers.push({
        x: p.x + Math.cos(a) * 26, y: p.y + Math.sin(a) * 26,
        vx: 0, vy: 0, r: 7 * (st.size || 1),
        wi, st: { ...st },
        el: st.el || 'none',
        color: (ELEMENTS[st.el] || ELEMENTS.none).color,
        glyph: wi.def.glyph || wi.def.name || '分身',
        cd: this.rand() * 0.5,
        atkT: 0,
        born: 0,
        face: a,
      });
      mine.push(this.helpers.at(-1));
    }
  }

  /**
   * 分身の振る舞い。目の前の敵へ飛んでいって斬りつけ、いなければ
   * プレイヤーのまわりを漂う。敵の攻撃は当たらない (霊なので)。
   * @param {number} dt
   */
  helperTick(dt) {
    const p = this.player;
    // 武器を外した / 文が破れた分身は、その場で霧散する。
    for (let i = this.helpers.length - 1; i >= 0; i--) {
      const h = this.helpers[i];
      if (!this.weapons.includes(h.wi) || !(h.wi._res && h.wi._res.active)) {
        this.helpers.splice(i, 1);
      }
    }
    for (const h of this.helpers) {
      h.born += dt;
      if (h.cd > 0) h.cd -= dt;
      if (h.atkT > 0) h.atkT -= dt;
      // 文が変わったら性能を追従させる。
      if (h.wi._res?.active) h.st = h.wi._res.stats;
      const spd = Math.max(500, (h.st.speed || 300)) * 0.62;
      let tx = p.x + Math.cos(h.face + this.t * 0.9) * 46;
      let ty = p.y + Math.sin(h.face + this.t * 0.9) * 46;
      let go = false;
      const tgt = this.nearestEnemy(h.x, h.y);
      if (tgt && dist2(tgt.x, tgt.y, h.x, h.y) < (this.viewR * 1.1) ** 2) {
        tx = tgt.x; ty = tgt.y; go = true;
        const d = Math.hypot(tgt.x - h.x, tgt.y - h.y) || 1;
        // 射程の縁で留まるのではなく、体ごと突っ込む。
        const hitR = tgt.r + h.r + 6;
        if (d < hitR && h.cd <= 0) {
          h.cd = 1 / Math.max(0.05, h.st.rate || 1);
          h.atkT = 0.18;
          h.face = Math.atan2(tgt.y - h.y, tgt.x - h.x);
          const reach = 20 + 14 * (h.st.size || 1);
          this.slashes.push({
            x: h.x, y: h.y, a: h.face, r: reach, arc: 1.7,
            life: 0.2, maxLife: 0.2,
            color: h.color, el: h.el, elSub: h.st.elSub || null, hit: new Set(),
          });
          // 式神の一閃。小さな輪がはじける。
          this.rings.push({
            x: h.x, y: h.y, r: 11 * (h.st.size || 1), life: 0.16, maxLife: 0.16,
            color: h.color, hit: new Set(), thin: true,
          });
          this.damage(tgt, h.st, { crit: rng() < (h.st.crit || 0), knock: h.st.knock, element: h.el });
        }
      }
      const dx = tx - h.x, dy = ty - h.y;
      const dd = Math.hypot(dx, dy) || 1;
      const k = Math.min(1, 7 * dt);
      h.vx += ((dx / dd) * (go ? spd : spd * 0.5) - h.vx) * k;
      h.vy += ((dy / dd) * (go ? spd : spd * 0.5) - h.vy) * k;
      h.x += h.vx * dt;
      h.y += h.vy * dt;
      this.clampToArena(h, h.r);
      if (dd > 8) h.face = Math.atan2(dy, dx);
    }
  }

  enemyTick(dt) {
    // 敵 AI は Run 自身をコンテキストとして受け取る。
    // bossRing / bossBreath などの行動は Run に定義されている。
    const ctx = this;
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      if (e.dead) { this.enemies.splice(i, 1); continue; }
      if (e.spawned < 1) {
        e.spawned += dt * 2.4;
        if (e.spawned < 1) continue;
      }
      updateEnemy(e, ctx, dt);
      // 墨の沼は敵の足も取る。動いたぶんを沼の重さで減らす。
      const slow = this.inkSlowAt(e.x, e.y);
      if (slow < 1) {
        const px = e._fx ?? e.x, py = e._fy ?? e.y;
        e.x = px + (e.x - px) * slow;
        e.y = py + (e.y - py) * slow;
      }
      e._fx = e.x; e._fy = e.y;
      // 庭の壁。突進や爆風で外へ吹き飛んでも、次のフレームで内側へ戻す。
      // 岩にもめり込まない。
      this.collideObstacles(e, e.r);
      this.clampToArena(e, e.r);
      // 状態異常 (燃焼・毒) のダメージで倒れた場合も、直接攻撃と同じ
      // 報酬・墨・連斬を通す。以前はここで dead にしてしまい、
      // killEnemy が早期 return して経験値が落ちなかった。
      if (e.hp <= 0) this.killEnemy(e, null);
    }
  }

  bulletTick(dt) {
    const ctx = { enemies: this.enemies, player: this.player, t: this.t };
    const lim = (this.viewR * 2.4) ** 2;
    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const b = this.bullets[i];
      if (b.dead) { this.bullets.splice(i, 1); continue; }

      // 地走りの亀裂は delay のあいだ潜み、順に走る。
      if (b.delay > 0) { b.delay -= dt; continue; }

      updateBullet(b, ctx, dt);
      // 暗黒球は消えるときに縮退して引き込む。
      if (b.dead && b.kindName === 'void') { this.voidImplode(b); }
      if (b.dead) { this.bullets.splice(i, 1); continue; }

      // 竜巻は巻き込んだ敵を引き寄せて刻む。
      if (b.kindName === 'gale') {
        b.tickCd = (b.tickCd || 0) - dt;
        for (const e of this.enemies) {
          if (e.dead) continue;
          const d = Math.hypot(e.x - b.x, e.y - b.y) || 1;
          if (d < b.r * 2.4) {
            const pull = 120 * dt;
            e.x += ((b.x - e.x) / d) * pull;
            e.y += ((b.y - e.y) / d) * pull;
            if (b.tickCd <= 0) {
              this.damage(e, b.st || { dmg: b.dmg }, { crit: this.rand() < ((b.st || {}).crit || 0), element: b.element });
            }
          }
        }
        if (b.tickCd <= 0) b.tickCd = 0.25;
      }

      // 属性の尾。飛んでいるあいだも属性の粒を落としてイメージを強める。
      if (b.element && b.element !== 'none' && !b.enemy) {
        b.trailCd = (b.trailCd || 0) - dt;
        if (b.trailCd <= 0) {
          b.trailCd = 0.06;
          const tf = ELEMENT_TRAIL[b.element];
          if (tf) {
            if (b.element === 'wind') {
              // 風の尾は、粒が流れに乗る。弾の後ろへ放ち、渦巻きながら
              // 流れる (curl)。副属性があれば粒に色と象徴が渡る (聖なる風)。
              const back = Math.atan2(b.vy, b.vx) + Math.PI;
              this.burst(b.x, b.y, 1, b.color, {
                a: back, spread: 0.7, spd: 90, spdMin: 40, life: tf.life * 1.5, r: tf.r,
                shape: tf.shape, drag: 1.6, grav: 0,
                el: 'wind', elSub: b.elSub || b.st?.elSub || null,
                curl: ((b.uid || 0) % 2 ? 1 : -1) * 2.6,
              });
            } else {
              this.burst(b.x, b.y, 1, b.color, { spd: 20, spdMin: 5, life: tf.life, r: tf.r, shape: tf.shape, drag: 3, grav: tf.grav || 0 });
            }
          }
        }
      }

      // 壁に当たった弾は消える。爆弾はその場で炸裂する。
      // 軌道を回る刃 (orbit) はプレイヤーの周囲に毎フレーム作り直すので、
      // 壁際で欠けないように除く。
      if (!b.orbit && !b.continuous && this.outsideArena(b.x, b.y, b.r)) {
        if (b.kindName === 'bomb') this.explode(b, b.st);
        this.bullets.splice(i, 1);
        continue;
      }
      // 岩に当たった弾も消える。軌道刃と式神の攻撃は岩を縫うように通る。
      if (!b.orbit && !b.continuous && this.hitsObstacle(b.x, b.y, b.r * 0.8)) {
        if (b.kindName === 'bomb') this.explode(b, b.st);
        else {
          this.burst(b.x, b.y, 4, b.color || '#8a8f98', {
            spd: 120, spdMin: 40, life: 0.2, r: 1.6, shape: 'shard', drag: 6,
          });
        }
        this.bullets.splice(i, 1);
        continue;
      }

      // 爆弾は敵に触れたら炸る。
      if (b.kindName === 'bomb') {
        if (this.nearestEnemy(b.x, b.y, null, 20 + b.r)) {
          this.explode(b, b.st);
          this.bullets.splice(i, 1);
          continue;
        }
      }
      if (b.enemy) {
        // 敵の弾。プレイヤーに当たったら 1 回だけダメージを与えて消える。
        const p = this.player;
        const rr = b.r + p.r;
        if (dist2(b.x, b.y, p.x, p.y) <= rr * rr) {
          this.hurtPlayer(b.dmg || 1);
          this.bullets.splice(i, 1);
        }
        continue;
      }

      const st = b.st || {
        dmg: b.dmg || 5, crit: 0, critDmg: 1.5, lifesteal: 0, pierce: 0, knock: 0, size: 1, el: 'none',
      };
      const hit = ensureHitSet(b);

      for (let j = 0; j < this.enemies.length; j++) {
        const e = this.enemies[j];
        if (e.dead || hit.has(e.uid)) continue;
        if (!hitsEnemy(e, b)) continue;
        hit.add(e.uid);

        this.damage(e, st, {
          crit: this.rand() < (st.crit || 0),
          knock: st.knock,
          element: b.element || st.el,
          burn: b.burn, poison: b.poison, chill: b.chill, shock: b.shock, freeze: b.freeze,
        });

        if (b.pierce > 0) {
          // 貫通の軌跡。弾が敵を突き抜けたことを、体を貫く細い線で残す。
          // 見た目だけのエフェクト (hit は空で、判定は持たない)。
          const pa = Math.atan2(b.vy, b.vx);
          this.slashes.push({
            x: e.x - Math.cos(pa) * e.r * 0.9, y: e.y - Math.sin(pa) * e.r * 0.9,
            a: pa, r: e.r * 2.4, life: 0.16, maxLife: 0.16,
            color: b.color, el: b.element || null, elSub: b.elSub || b.st?.elSub || null,
            thrust: true, hit: new Set(),
          });
        }
        if (b.pierce > 0) b.pierce--;
        else b.dead = true;

        if (b.explode > 0) { this.explode(b, st); b.dead = true; }

        if (b.bounceLeft > 0) {
          b.bounceLeft--;
          b.vx *= -0.85; b.vy *= -0.85;
          if (b.pierce <= 0) b.pierce = 2;
          hit.clear();
        }
        if (b.dead) break;
      }

      if (!b.dead && !b.orbit && !b.continuous && dist2(b.x, b.y, this.player.x, this.player.y) > lim) {
        b.dead = true;
      }
      if (b.dead) this.bullets.splice(i, 1);
    }
  }

  /** 暗黒球の縮退。消える瞬間に周囲を引き込んで潰す。 */
  voidImplode(b) {
    const st = b.st || { dmg: b.dmg || 5 };
    const rad = (b.r * 3 + (st.area || 0)) * (st.size || 1);
    this.rings.push({ x: b.x, y: b.y, spiral: true, inward: true, turns: 1.6, baseAim: 0, reach: rad, life: 0.35, maxLife: 0.35, color: b.color, el: b.element, st: { ...st }, hit: new Set() });
    this.burst(b.x, b.y, 10, b.color || '#5f3dc4', { spd: 120, spdMin: 30, life: 0.4, r: 2.4, shape: 'smoke', drag: 4 });
    this.audio.tone?.({ freq: 160, type: 'sine', dur: 0.2, vol: 0.06, slide: -0.8 });
  }

  explode(b, st) {
    const r = 40 + (st?.area || 0) + (b.explode || 0) * 0.55;
    const el = b.element || st?.el || 'none';
    this.fields.push(makeField(b.x, b.y, r, Math.max(1, (st?.dmg || 6) * 0.8), {
      wid: st?.wid, wname: st?.wname,
      life: 0.3,
      element: el,
      burn: b.burn, poison: b.poison, chill: b.chill, shock: b.shock, freeze: b.freeze,
      knock: st?.knock,
    }));
    this.audio.explode();
    this.audio.elemHit?.(el);
    this.shake(5 + (b.explode || 0) * 0.07);
    const c = b.color || '#e8762a';
    // 地面に残る属性の痕跡。爆発のあった場所がしばらく読める (1.79:
    // 炎の爆発は焦げ跡、氷は結晶化として長く残る)。
    this.addDecal({
      x: b.x, y: b.y, r: r * 0.55, color: c,
      kind: el === 'fire' ? 'scorch' : el === 'ice' ? 'frost' : el === 'poison' ? 'poison' : 'ink',
      life: 15, maxLife: 15, seed: (b.x * 0.017 + b.y * 0.011) % 1,
    });
    this.rings.push({
      x: b.x, y: b.y, r: r * 0.9, life: 0.3, maxLife: 0.3,
      color: c, el, hit: new Set(),
    });
    // 遅れて広がる外側の衝撃波 (見た目だけの細い輪)。爆心→衝撃波の
    // 二段で「規模」が読める。当たり判定は持たない。
    this.rings.push({
      x: b.x, y: b.y, r: r * 1.3, life: 0.48, maxLife: 0.48,
      color: c, el, hit: new Set(), thin: true,
    });
    const fxShape = el === 'fire' ? 'ember'
      : el === 'ice' ? 'crystal'
        : el === 'thunder' ? 'spark'
          : el === 'poison' ? 'bubble'
            : el === 'dark' ? 'smoke'
              : el === 'nature' ? 'leaf'
                : el === 'wind' ? 'gust'
                  : el === 'earth' || el === 'steel' ? 'shard'
                    : 'ink';
    // 破片の重さは属性で変える。土・鋼の塊と氷片は落ち、炎は昇る。
    const fxGrav = el === 'fire' ? -150
      : el === 'earth' || el === 'steel' ? 720
        : el === 'ice' ? 520
          : el === 'poison' ? -90
            : 300;
    this.burst(b.x, b.y, 14, c, {
      spd: 280, life: 0.55, r: 2.6, shape: fxShape, drag: 3, grav: fxGrav, el, elSub: b.st?.elSub || null,
    });
    this.burst(b.x, b.y, 8, '#f0c25a', {
      spd: 320, spdMin: 100, life: 0.3, r: 1.6, shape: 'spark', drag: 5,
    });
    // 爆心の白い芯。紙の上でも一瞬「炸けた」と読める大きさで出す。
    this.burst(b.x, b.y, 5, '#fffdf7', {
      spd: 130, spdMin: 30, life: 0.18, r: 2.2, shape: 'dot', drag: 6, el, elSub: b.st?.elSub || null,
    });
    // 上昇する残煙。爆発は一瞬で終わらず、煙が少し残る。
    this.burst(b.x, b.y, 5, c, {
      spd: 55, spdMin: 15, life: 0.85, r: 3.6, shape: 'smoke', drag: 2.2, grav: -72,
      el, elSub: b.st?.elSub || null,
    });
  }

  /** フィールドが敵 1 体に当たる処理 (1 回きり / tick 共通)。 */
  fieldHit(e, f) {
    this.damage(e, {
      dmg: f.dmg, crit: 0, critDmg: 1.5, lifesteal: 0, pierce: 99, knock: f.knock, el: f.element,
      heal: f.heal, enemyHeal: f.enemyHeal,
      wid: f.wid, wname: f.wname,
    }, {
      crit: false, knock: f.knock, element: f.element,
      burn: f.burn, poison: f.poison, chill: f.chill, shock: f.shock, freeze: f.freeze,
    });
    if (f.knock) {
      const a = Math.atan2(e.y - f.y, e.x - f.x);
      applyKnock(e, a, f.knock * 0.1);
    }
  }

  fieldTick(dt) {
    for (let i = this.fields.length - 1; i >= 0; i--) {
      const f = this.fields[i];
      f.life -= dt;
      if (f.attached) { f.x = this.player.x; f.y = this.player.y; }
      if (f.life <= 0) { this.fields.splice(i, 1); continue; }
      if (f.hostile) continue; // 敵側の場は見た目だけ。敵同士・発生源には当てない

      if (f.tick > 0) {
        // 継続型の場 (融合の蒸気・吹雪・泥・汚染)。中にいる敵へ
        // tick 秒ごとに当て直すので、通り過ぎた敵にも、残った敵にも効く。
        if (!f.hitAt) f.hitAt = new Map();
        for (const e of this.enemies) {
          if (e.dead) continue;
          if (dist2(e.x, e.y, f.x, f.y) > (f.r + e.r) ** 2) continue;
          const last = f.hitAt.get(e.uid);
          if (last !== undefined && this.t - last < f.tick) continue;
          f.hitAt.set(e.uid, this.t);
          this.fieldHit(e, f);
        }
        continue;
      }

      for (const e of this.enemies) {
        if (e.dead || f.hitIds.has(e.uid)) continue;
        if (dist2(e.x, e.y, f.x, f.y) > (f.r + e.r) ** 2) continue;
        f.hitIds.add(e.uid);
        this.fieldHit(e, f);
      }
    }
  }

  pickupTick(dt) {
    const p = this.player;
    const magnet = PICKUP_MAGNET * ((p.stats.magnet || 1) + this.weaponBonus().magnet) * (1 + this.magnetPulse);
    for (let i = this.pickups.length - 1; i >= 0; i--) {
      const q = this.pickups[i];
      q.t += dt;
        // 経験値は拾えなかったら消えるべきではない。

      if (q.life > 0) {
        q.life -= dt;
        if (q.life <= 0) { this.pickups.splice(i, 1); continue; }
      }

      const dx = p.x - q.x, dy = p.y - q.y;
      const d = Math.hypot(dx, dy);
      if (d < magnet && d > 0.001) {
        // 加速し放題にしていたのが振動の原因だった。
        // 速度を「目標値に寄せる」形に変える。
        // 目標速度は遠いほど速く、近いほど遅くするので、
        // 通り過ぎたり引き返されたりせず、するすると为中心的滑る。
        const t = 1 - d / magnet;
        const target = PICKUP_VMAX * (0.30 + 0.70 * t);
        const a = Math.atan2(dy, dx);
        const k = 1 - Math.exp(-PICKUP_STEER * dt);
        q.vx += (Math.cos(a) * target - q.vx) * k;
        q.vy += (Math.sin(a) * target - q.vy) * k;
        q.pulling = 1;
      } else {
        const damp = Math.exp(-3.2 * dt);
        q.vx *= damp; q.vy *= damp;
        q.pulling = 0;
      }
      q.x += q.vx * dt;
      q.y += q.vy * dt;

      if (d < p.r + q.r) {
        this.collect(q);
        this.pickups.splice(i, 1);
      }
    }
  }

  collect(q) {
    const p = this.player;
    if (q.type === 'xp') {
      p.xp += q.value * ((p.stats.xpMul || 1) + this.weaponBonus().xpMul);
      this._xpStreak = Math.min(8, this._xpStreak + 1);
      this._xpStreakT = 0.55;
      this.audio.xp?.(this._xpStreak);
      while (p.xp >= p.xpNext) {
        p.xp -= p.xpNext;
        p.level++;
        // 必要経験値は段々きつく。序盤は流れるように、終盤は重く。
        p.xpNext = Math.round(6 + p.level * 5 + p.level ** 1.9);
        this.grantLevelWords(p.level);
        this.onLevelUp?.(p.level);
      }
    } else if (q.type === 'heal') {
      this.healPlayer(q.value);
      this.audio.heal?.();
      // 緑の葉が舞い、足元に小さな輪が広がる。回復したことを色で見せる。
      this.burst(p.x, p.y, 9, '#37b24d', {
        spd: 130, spdMin: 20, life: 0.55, r: 2.1, shape: 'leaf',
        grav: -26, drag: 4,
      });
      this.rings.push({
        x: p.x, y: p.y, r: 24, life: 0.34, maxLife: 0.34,
        color: '#37b24d', hit: new Set(),
      });
      this.pushHint(`回復 ${q.value}`);
    } else if (q.type === 'chest') {
      this.openChest();
    }
  }

  /**
   * 宝箱を開ける。ランダムな言葉を 2 個入手する。
   * 語彙が満杯なら、giveWord の規則で最も古い語が入れ替わる。
   * @returns {object[]} 入手した語
   */
  openChest() {
    const words = this.randomChestWords(2);
    if (!words.length) return [];
    const got = [];
    const lost = [];
    for (const word of words) {
      if (this.lexiconFull) {
        const drop = this.oldestLexiconIndex();
        const victim = drop >= 0 ? this.lexicon[drop] : null;
        if (victim) lost.push(victim.text);
      }
      if (this.giveWord(word, true)) got.push(word);
    }
    if (!got.length) return [];
    const p = this.player;
    this.burst(p.x, p.y, 18, '#e8b425', {
      spd: 210, spdMin: 30, life: 0.75, r: 2.4, shape: 'spark', drag: 4,
    });
    this.burst(p.x, p.y, 8, '#fffdf7', {
      spd: 130, spdMin: 20, life: 0.45, r: 2.0, shape: 'dot', drag: 5,
    });
    this.rings.push({
      x: p.x, y: p.y, r: 54, life: 0.5, maxLife: 0.5,
      color: '#e8b425', hit: new Set(), thin: true,
    });
    this.audio.gachaReveal?.(false);
    const names = got.map((w) => `「${w.text}」`).join('');
    const lostNames = [...new Set(lost)].map((t) => `「${t}」`).join('');
    this.pushHint(`宝箱から ${names} を手に入れた`
      + (lostNames ? `（${lostNames} は消えた）` : ''));
    return got;
  }

  /** 宝箱用のランダムな語。デッキがあればその中から、無ければ全語彙から。 */
  randomChestWords(n) {
    const deck = [...(this.deckPool || [])].filter((t) => WORDS[t] && !CONNECTOR_SET.has(t));
    const out = [];
    const seen = new Set();
    for (let tries = 0; tries < 80 && out.length < n; tries++) {
      let word = null;
      if (deck.length >= n) word = makeWord(deck[this.rand.int(deck.length)]);
      else word = drawWord(this.rand);
      if (!word || seen.has(word.text)) continue;
      seen.add(word.text);
      out.push(word);
    }
    return out;
  }

  contactTick() {
    const p = this.player;
    for (const e of this.enemies) {
      if (e.dead || e.spawned < 1 || e.burrowed) continue;
      const rr = p.r + e.r;
      if (dist2(e.x, e.y, p.x, p.y) > rr * rr) continue;
      this.hurtPlayer(e.dmg);
      if (!p.alive) return;
      const a = Math.atan2(e.y - p.y, e.x - p.x);
      p.vx -= Math.cos(a) * 190;
      p.vy -= Math.sin(a) * 190;
    }
  }

  /** 各エフェクトの後片付け。経過時間で life を進める。 */
  sweep() {
    const dec = (arr) => {
      for (let i = arr.length - 1; i >= 0; i--) {
        arr[i].life -= this._lastDt;
        if (arr[i].life <= 0) arr.splice(i, 1);
      }
    };
    dec(this.slashes);
    dec(this.rings);
    dec(this.lightnings);
    dec(this.beams);
    dec(this.corpses);
    dec(this.decals);
    // 拾うのが途切れたら音程を戻す。
    this._xpStreakT = Math.max(0, this._xpStreakT - this._lastDt);
    if (this._xpStreakT <= 0) this._xpStreak = 0;
    // 粒子 (burst) の移動と寿命。死んだ粒は splice せずインプレースに詰める
    // (毎フレームの配列コピーを無くし、スマホの GC 負担を減らす)。
    {
      let w = 0;
      for (let i = 0; i < this.particles.length; i++) {
        const q = this.particles[i];
        q.life -= this._lastDt;
        if (q.life <= 0) continue;
        q.x += q.vx * this._lastDt;
        q.y += q.vy * this._lastDt;
        q.vy += (q.grav || 0) * this._lastDt;
        // curl: 速度の向きが回る (風の粒が流れに乗って渦巻く)。演出専用。
        if (q.curl) {
          const ca = Math.cos(q.curl * this._lastDt), sa = Math.sin(q.curl * this._lastDt);
          const nvx = q.vx * ca - q.vy * sa;
          q.vy = q.vx * sa + q.vy * ca;
          q.vx = nvx;
        }
        const drag = Math.pow(0.06, (q.drag ?? 3.2) * this._lastDt);
        q.vx *= drag;
        q.vy *= drag;
        this.particles[w++] = q;
      }
      this.particles.length = w;
    }
    for (let i = this.dmgTexts.length - 1; i >= 0; i--) {
      const t = this.dmgTexts[i];
      t.life -= this._lastDt;
      t.y += t.vy * this._lastDt;
      t.vy *= Math.pow(0.06, this._lastDt);
      if (t.life <= 0) this.dmgTexts.splice(i, 1);
    }
  }

  fxTick(dt = 0) {
    if (this.banner) {
      this.banner.life -= dt;
      if (this.banner.life <= 0) this.banner = null;
    }
    for (const fx of this.bossBursts || []) fx.life = Math.max(0, fx.life - dt);
    if (this.bossBursts) {
      let w = 0;
      for (let i = 0; i < this.bossBursts.length; i++) {
        if (this.bossBursts[i].life > 0) this.bossBursts[w++] = this.bossBursts[i];
      }
      this.bossBursts.length = w;
    }
    if (this.bossVictoryPending && !this.bossBursts.length) {
      this.bossVictoryPending = false;
      this.finish(true);
    }
  }

  // ───────────────────────────────────────────────────────────────────────────
  // ボス行動
  // ───────────────────────────────────────────────────────────────────────────
  bossRing(b) {
    const n = 14;
    for (let i = 0; i < n; i++) this.spawnEnemyShot(b.x, b.y, (i / n) * TAU, 210, 14, '#5f3dc4');
    this.shake(6);
  }

  bossBreath(b) {
    const a = Math.atan2(this.player.y - b.y, this.player.x - b.x);
    for (let i = -3; i <= 3; i++) {
      this.spawnEnemyShot(b.x, b.y, a + i * 0.17, 210, 16, '#cf4a12');
    }
    this.shake(8);
  }
  bossSpiral(b) {
    const n = 24;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU + (this.time || 0) * 2;
      this.spawnEnemyShot(b.x, b.y, a, 160 + i * 4, 12, '#7048b8');
    }
    this.shake(10);
  }

  bossSummon(b) {
    const pool = ['swarm', 'bat', 'slime'];
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU;
      this.spawnEnemy(pool[this.rand.int(pool.length)], {
        x: b.x + Math.cos(a) * 64, y: b.y + Math.sin(a) * 64,
      });
    }
    this.audio.tone({ freq: 300, type: 'sawtooth', dur: 0.3, vol: 0.08, slide: 0.5 });
  }

  bossSlam(b) {
    // 叩きつけの衝撃は敵側の攻撃。場は見た目だけにし、ボス自身や
    // 周りの敵を傷つけたり、与ダメージに数えたりしない。
    this.fields.push(makeField(b.x, b.y, 190, 30, {
      hostile: true,
      life: 0.4, element: 'earth', knock: 140, chill: 0.2,
    }));
    this.shake(18);
    this.audio.explode();
    if (dist2(this.player.x, this.player.y, b.x, b.y) < 190 ** 2) this.hurtPlayer(18);
  }

  bossDrain(b) {
    const p = this.player;
    if (dist2(p.x, p.y, b.x, b.y) < 320 ** 2) {
      p.hp = Math.max(1, p.hp - 8);
      this.damageNumbers(p.x, p.y, 8, false);
    }
    this.lightnings.push({
      x1: b.x, y1: b.y, x2: p.x, y2: p.y, life: 0.25, maxLife: 0.25, color: '#7048b8',
    });
  }

  spawnEnemyShot(x, y, a, speed, dmg, color, r = 8) {
    this.bullets.push(makeBullet({
      x, y, vx: Math.cos(a) * speed, vy: Math.sin(a) * speed,
      r, size: 1, life: 5, pierce: 0,
      dmg: Math.max(1, dmg || 1),
      color: color || '#f88', kindName: 'eshot', enemy: true,
    }));
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 終幕
  // ───────────────────────────────────────────────────────────────────────────
  /** 武器別与ダメージの名前を現在の文に揃える。名前の追随はダメージ発生時に
   *  しか起きないので、鍛冶で文を変えた直後に終わると旧名のまま残る。 */
  syncWeaponDmgNames() {
    for (const wi of this.weapons || []) {
      const rec = this.weaponDmg?.get(wi.uid);
      if (rec && wi.title) rec.name = wi.title;
    }
  }

  finish(cleared) {
    if (this.state !== 'playing') return;
    this.state = cleared ? 'clear' : 'dead';
    this.syncWeaponDmgNames();
    this.pendingChoices = [];
    this.onWordChoice?.([]);
    if (cleared) {
      const p = this.player;
      this.burst(p.x, p.y, 30, '#e8b425', { spd: 280, spdMin: 40, life: 0.8, r: 2.4, shape: 'spark', drag: 3.5 });
      if (!this.reducedMotion) {
        this.burst(p.x, p.y - 16, 6, '#c9971f', { spd: 90, spdMin: 30, life: 0.9, r: 9, shape: 'glyph', chars: ['制', '覇'], grav: -60, drag: 2 });
      }
      this.flash('#f1d488', 0.35);
      this.audio.win(); this.onClear?.();
    }
  }

  get score() {
    // どれか 1 つでも NaN になると全体が NaN になり、表示が 0 に化ける。
    const num = (v) => (Number.isFinite(v) ? v : 0);
    // 経過時間分は最初の3秒を数えない。開始直後に何もしていないのに
    // スコア4が入っているように見えるのを防ぐ (開始時は0)。
    return Math.max(0, Math.round(
      num(this.kills) * 12 + Math.max(0, num(this.time) - 3) * 6
      + num(this.dmgDealt) * 0.05 + Math.max(0, num(this.player?.level) - 1) * 40));
  }

  /** 武器の現状を UI 用にまとめる。 */
  weaponReport() {
    return this.weapons.map((wi) => {
      const res = wi.resolve(this.player.stats);
      return { wi, res, ok: res.active };
    });
  }
}
