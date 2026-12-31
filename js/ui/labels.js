// ============================================================================
// ワードローグ — UI 用の日本語ラベル
//
// 効果のキーと日本語名の対応。forge / hud / 辞書 で共有する。
// 同じ表を複数に書くと片方だけ古くなるので、ここに 1 つだけ置く。
// ============================================================================

/** 武器側の効果。 */
export const FX_LABEL = {
  dmg: '威力', rate: '攻撃/秒', speed: '速さ', count: '数', pierce: '貫通',
  split: '分裂', bounce: '反射', chain: '連鎖', orbit: '回転', size: '大きさ',
  area: '範囲', range: '間合い', arc: '扇', spread: '散り', crit: '会心',
  critDmg: '会心威力', homing: '追尾', duration: '持続', explode: '爆発',
  burn: '炎上', poison: '毒', chill: '減速', shock: '感電', freeze: '凍結',
  lifesteal: '吸血', regen: '回復', shield: 'シールド', knock: '撃退',
  recoil: '反動', magnet: '吸引', slowImmune: '減速耐性', reflect: '反射',
  armor: '装甲', power: '文力',
  // 素の値は足し算、「〜Pct」は掛け算。
  atkMul: '攻撃', dmgMul: '威力', hpMul: '体力', xpMul: '経験値',
  atkMulPct: '攻撃倍率', xpMulPct: '経験値倍率',
  dmgMulPct: '威力倍率', hpMulPct: '体力倍率',
};

/** プレイヤー自身の効果 (部位強化から来る)。 */
export const PS_LABEL = {
  hp: '体力', spd: '移動', atk: '攻撃', armor: '装甲', crit: '会心',
  regen: '回復', lifesteal: '吸血', luck: '幸運', magnet: '吸引',
  xp: '経験値', size: '大きさ', shield: 'シールド', critDmg: '会心威力',
};

/**
 * 文の性質タグ。鍛冶と戦闘中武器カードで同じものを出す。
 * 文中の属性・動詞の性質は全部出す (雷弓=連鎖、雷燃える氷=連鎖+炎上+凍結)。
 * 付いているのに見えないと、文の意味が伝わらない。
 * @param {object} res WeaponInst.resolve の結果
 * @param {object} wi WeaponInst
 * @param {object} kindLabel KIND_LABEL
 * @returns {string[]}
 */
export function weaponTags(res, wi, kindLabel) {
  if (!res?.active) return [];
  const st = res.stats || {};
  const EL_TAG = { thunder: '連鎖', fire: '炎上', ice: '凍結', wind: '押し出し', water: '押し波', dark: '吸い込み', light: '光柱', poison: '毒霧', earth: '衝撃波', steel: '鉄片', blood: '吸血', nature: '減速場', gold: '跳弾' };
  const tags = new Set();
  for (const e2 of (res.elements || [])) if (EL_TAG[e2]) tags.add(EL_TAG[e2]);
  if (st.burn > 0) tags.add('炎上');
  if (st.poison > 0) tags.add('毒');
  if (st.freeze > 0) tags.add('凍結');
  else if (st.chill > 0 && !tags.has('凍結')) tags.add('減速');
  if (st.shock > 0) tags.add('感電');
  if (st.chain > 0) tags.add('連鎖');
  if (st.bounce > 0) tags.add('跳弾');
  if (st.split > 0) tags.add('分裂');
  if (st.orbit > 0) tags.add('周回');
  if (st.homing > 0.05) tags.add('追尾');
  if (st.explode > 0) tags.add('爆発');
  if (st.lifesteal > 0) tags.add('吸血');
  if (st.regen > 0) tags.add('回復');
  if (st.shield > 0) tags.add('盾');
  if ((res.evalResult?.fx?.armor || 0) > 0) tags.add('装甲');
  if ((res.evalResult?.fx?.magnet || 0) > 0) tags.add('吸引');
  if (st.knock >= 30) tags.add('撃退');
  // 斬の語は斬撃の性質を持つ。槌斬のように形が地走りでも斬撃タグで示す。
  const wordTexts = (wi?.sentence?.entries || []).map((e) => e.word?.text);
  if (wordTexts.includes('斬') && res.kind !== 'slash') tags.add('斬撃');
  if (st.pierce > 0 && (kindLabel?.[res.kind] || '') !== '貫通' && (wi?.def?.trait || '') !== '貫通') tags.add(`貫通${Math.round(st.pierce)}`);
  return [...tags];
}

/** 1 行にまとめる。0 近い項目は捨てる。 */
export function fxLine(fx, label, limit = 3) {
  const parts = [];
  for (const [k, v] of Object.entries(fx || {})) {
    if (Math.abs(v) < 0.01) continue;
    const n = Math.round(v * 100) / 100;
    parts.push(`${label[k] || k}${v > 0 ? '+' : ''}${n}`);
  }
  return parts.slice(0, limit).join(' ');
}
