// 語辞書と文判定の単体テスト。  node test/words.test.js
import { WORDS, DRAWABLE, DRAWABLE_ALL, SIMPLE_POOL, CONNECTOR_SET, CONNECTOR_LIST, segment, evaluate, makeWord, drawWord, drawWeaponWord, WORDS_BY_CAT, DUPLICATES, PHRASE_BONUS, CONNECTORS, findCompound, WEAPON_WORDS, isWeaponWord, SHAPE_WORDS, isShapeWord } from '../js/data/words.js';
import { canConnect, connectorFor, formOf, POS, connectorsAfter, formAfter, COMPOUND_POOLS } from '../js/data/words.connect.js';
import { NOUN_POOL } from '../js/data/words.pool.js';
import { CATEGORIES as CATALOG } from '../js/data/words.core.js';
import { makeRng } from '../js/core/util.js';

let pass = 0, fail = 0;
const ok = (cond, msg) => {
  if (cond) { pass++; }
  else { fail++; console.log('  FAIL:', msg); }
};
const sec = (t) => console.log(`\n== ${t} ==`);

sec('辞書の健全性');
ok(Object.keys(WORDS).length > 200, `語数太少: ${Object.keys(WORDS).length}`);
ok(DRAWABLE.length > 150, `引ける語が少ない: ${DRAWABLE.length}`);
// **武器語 (基本武器) は語彙から引けない** — レベルアップの 3 択でだけ得る。
// 弾・環・玉・壁 のような物の語はただの語 (効果) なので語彙に出る。
// **「形態語」という分類は無い** — 辞書にも一覧にも出さない。
for (const w of WEAPON_WORDS) {
  ok(!DRAWABLE.includes(w), `武器語「${w}」が語彙から引ける`);
  ok(!DRAWABLE_ALL.includes(w), `武器語「${w}」が語彙 (動詞込み) から引ける`);
  ok(!SIMPLE_POOL.includes(w), `武器語「${w}」が開始語彙の補充に出る`);
}
for (const w of ['弾', '環', '玉', '壁', '球', '石', '輪', '盾', '網', '矢', '珠', '還', '戈']) {
  // 武器語ではない物の語は、ただの語 (効果) として扱う。
  ok(WORDS[w] && WORDS[w].cat === 'modifier', `物の語「${w}」が効果として無い`);
  ok(!isWeaponWord(w), `物の語「${w}」が武器語として登録されている`);
  ok(DRAWABLE_ALL.includes(w), `物の語「${w}」が語彙から引けない (ただの語のはず)`);
  // 形の語として並びの判定にだけ掛かる (分類ではない)。
  ok(isShapeWord(w) === SHAPE_WORDS.has(w), `形の語の判定が揃っていない: ${w}`);
}
// 分類に「形態」は無い。辞書のタブにも出さない。
ok(CATALOG.form === undefined, 'カテゴリに「形態」が残っている');
ok(WORDS_BY_CAT.form === undefined, 'WORDS_BY_CAT に「形態」が残っている');
ok(Object.values(WORDS).every((w) => w.cat !== 'form'), 'カテゴリ form の語が残っている');
ok(Object.values(WORDS).every((w) => (w.cats || []).indexOf('form') < 0), 'cats に form が残っている');
ok(WORDS['剣'] && WORDS['銃'] && WORDS['環'], '武器語・物の語が辞書から消えている');
for (const w of Object.keys(WORDS)) {
  ok(typeof w === 'string' && w.length > 0, `不正な語: ${JSON.stringify(w)}`);
  ok(!/[\s]/.test(w), `語に空白を含む: ${JSON.stringify(w)}`);
  ok(w.length <= 5, `語が長すぎる: ${w}(${w.length})`);
  // 体に効く効果は分類ではなく語が持つキー (テーブルの `p.`) で決まる。
  ok(!WORDS[w].player || Object.values(WORDS[w].player).every((v) => typeof v === 'number'),
    `player の形が不正: ${w}`);
  ok(WORDS[w].cat !== 'buff', `古い「自身」カテゴリの語が残っている: ${w}`);
}
console.log(`  語合計 ${Object.keys(WORDS).length} / 引ける ${DRAWABLE.length} / 接続詞 ${CONNECTOR_SET.size}`);
console.log('  種別:', Object.entries(WORDS_BY_CAT).map(([k, v]) => `${k}=${v.length}`).join(' '));
ok(DUPLICATES.length === 0, `語の重複定義: ${JSON.stringify(DUPLICATES)}`);

sec('自身語という分類は無い');
{
  // 「体に効く語」を別カテゴリにすると、武器の文で使えない語が増える。
  // なので 体をきたえる語も 効果語・物の語・動詞のまま、持つキーだけで区別する。
  ok(CATALOG.buff === undefined, 'buff カテゴリが CATEGORIES に残っている');
  ok(WORDS_BY_CAT.buff === undefined, 'WORDS_BY_CAT に buff が残っている');
  const body = Object.keys(WORDS).filter((w) => WORDS[w].player);
  ok(body.length === 0, `自身語は削除された: ${body.join(' ')}`);
  // それぞれの語は、体だけの効果だけでなく武器側の効果も持つ (部位専用語を作らない)。
  const weaponless = body.filter((w) => !Object.keys(WORDS[w].fx).length);
  ok(weaponless.length === 0, `武器の側で何も効果の無い語: ${weaponless.join(' ')}`);
  // 武器の文の中で普通に読める (p. を持つ語でも文は成立する)。
  const SENT = {
    甲: ['甲', 'を', '斬', 'る', '刃'], 鞘: ['鞘', 'を', '斬', 'る', '刃'],
    鍔: ['鍔', 'を', '斬', 'る', '刃'], 釘: ['釘', 'を', '斬', 'る', '刃'],
    槌: ['槌', 'を', '斬', 'る', '刃'],
    晶: ['晶', 'を', '斬', 'る', '刃'], 柄: ['柄', 'を', '斬', 'る', '刃'],
    鍛: ['鋼', 'を', '鍛', 'えた', '刃'],
    浴: ['光', 'を', '浴', 'びる', '刃'],
    骨: ['骨', 'を', '斬', 'る', '刃'], 魂: ['魂', 'を', '吸', 'う', '刃'],
    浸: ['毒', 'に', '浸', 'す', '刃'], 錆: ['錆', 'びた', '鉄', 'の', '刃'],
    癒: ['焔', 'を', '癒', 'す', '杖'],
  };
  for (const [w, ws] of Object.entries(SENT)) {
    const r = evaluate(ws.map(makeWord), { minContent: 2, tail: ws[ws.length - 1] });
    ok(r.valid, `「${ws.join('')}」が文にならない: ${r.reasonText}`);
    ok(!!WORDS[w], `「${w}」が辞書に無い`);
  }
  console.log(`  体に効く語 ${body.length}`);
}

sec('分割');
ok(JSON.stringify(segment('火球')) === JSON.stringify(['火', '球']), `火球 -> ${JSON.stringify(segment('火球'))}`);
// 送り仮名は 1 つの接続詞として割れる (複数字でも)。
for (const [s, want] of [
  ['爆ぜる', ['爆', 'ぜる']], ['斬られた', ['斬', 'られた']], ['斬された', ['斬', 'された']],
  ['妙な', ['妙', 'な']], ['静かな', ['静', 'かな']], ['確かな', ['確', 'かな']],
  ['滑らかな', ['滑', 'らかな']], ['凍える', ['凍', 'える']], ['大きな', ['大', 'きな']],
  ['明るい', ['明', 'るい']], ['呪いの', ['呪', 'いの']], ['穏やかな', ['穏', 'やかな']],
]) {
  ok(JSON.stringify(segment(s)) === JSON.stringify(want), `${s} -> ${JSON.stringify(segment(s))}`);
}
// 「確か」「静か」「滑らか」を 2 語の辞書項目には置かない。
for (const w of ['静か', '確か', '滑らか', '適切', '確実', '緻密', '妖艶', '華美', '豪快', '良質', '明快', '優美']) {
  ok(!WORDS[w], `「${w}」が辞書にある (1 漢字語 + 送り仮名で作るので不要)`);
}
// 分割は辞書引きなので「斬 + された」は割れる。結べるかはプールで見る。
ok(!canConnect(WORDS['斬'], 'された'), '「斬された」が結べてしまう');
ok(!canConnect(WORDS['静'], 'な'), '「静」に「な」が付いてしまう (静な は無い)');
ok(canConnect(WORDS['静'], 'かな'), '「静」に「かな」が付かない (静かな が作れない)');
ok(segment('あいか') === null, 'あいか が分割できてしまった');
ok(segment('の') !== null, 'の が分割できない');
ok(segment('')?.length === 0, '空文字の処理');

sec('文の成立');
// makeWord は辞書に無い語を弾く。文判定は生データを渡して試す。
const E = (...ws) => evaluate(ws.map((w) => (typeof w === 'string' ? { text: w } : w)));
const EW = (...ws) => E(...ws.map(makeWord));

let r = E('火', 'の', '球');
ok(r.valid, '「火の球」が不成立');
ok(r.segments.length === 3, `分割数 ${r.segments.length}`);
ok(r.element === 'fire', `属性 ${r.element}`);

// 火球 は辞書 (JMdict) に載っている実在の熟語。辞書から拾って登録してある。
r = E('火', '球');
ok(r.valid, '「火球」が不成立');
ok(r.idiom?.phrase === '火球', `「火球」が熟語にならない: ${r.idiom?.phrase}`);

// 辞書に無い組み合わせは熟語にしない (造語にボーナスを付けない)。
r = E('焔', '弾');
ok(r.valid, '「焔弾」が不成立');
ok(!r.idiom, `辞書に無い「焔弾」に熟語が乗る: ${r.idiom?.phrase}`);

r = E('毒', '蝕', '弾');
ok(r.valid, '「毒蝕弾」が不成立');
ok(r.idiom?.phrase === '毒蝕弾', `熟語が乗らない: ${r.idiom?.phrase}`);
ok(r.grade === 'idiom', `評価 ${r.grade}`);

r = E('火', '弾');
ok(r.valid, '「火弾」が不成立');

r = E('の', 'い', 'な');
ok(!r.valid, '接続詞だけの文が成立してしまった');
ok(r.reason === 'noparticle', `理由 ${r.reason}`);

r = E('あ', 'い');
ok(!r.valid, '分割不能な語が成立してしまった');
ok(r.reason === 'unseg', `理由 ${r.reason}`);

r = E('火', '球', 'の', 'あ', 'い');
ok(!r.valid, '分割不能な語が成立してしまった');
ok(r.reason === 'unseg', `理由 ${r.reason}`);

r = E('矢');
ok(!r.valid, '1 語だけの文が成立してしまった');

r = E();
ok(!r.valid, '空の文が成立してしまった');
ok(r.reason === 'empty', `理由 ${r.reason}`);

sec('効果の合算');
r = E('焔', '裂', '徹', '弾');
ok(r.valid, '複合文が不成立');
ok(r.fx.burn > 0, `burn=${r.fx.burn}`);

ok(r.fx.split >= 3, `split=${r.fx.split}`);
ok(r.fx.pierce >= 2, `pierce=${r.fx.pierce}`);
ok(r.fx.dmg > 0, `dmg=${r.fx.dmg}`);
ok(typeof r.fx.power === 'number' && r.fx.power > 1, `power=${r.fx.power}`);

sec('長文');
const long = ['炎', '巨', '裂', '律', '導', '弾', '強'];
r = E(...long);
ok(r.valid, `長文が不成立: ${r.reasonText}`);
ok(r.content >= 6, `実効語数 ${r.content}`);

sec('属性の判定');
ok(E('火', '弾').element === 'fire', '火');
ok(E('氷', '弾').element === 'ice', '氷');
ok(E('電', '弾').element === 'thunder', '電');
ok(E('毒', '弾').element === 'poison', '毒');
ok(E('分裂', '弾').element === 'none', '属性なし');
ok(E('火', '氷', '弾').element === 'fire', '同数のときは先頭優先');

sec('表記ゆれ(全語が単独で分割可能であること)');
for (const w of Object.keys(WORDS)) {
  const s = segment(w);
  ok(!!s, `${w} が単独で分割できない`);
}

sec('熟語はすべて到達可能であること');
{
  // 武器語 (末尾語) は語彙から引けない。武器語を含む熟語は対象外。
  // 動詞は語彙から引ける (DRAWABLE_ALL)。爆発 = 爆 + 発 のような二字熟語に要る。
  const avail = new Set([...DRAWABLE_ALL, ...CONNECTOR_SET]);
  const unreachable = [];
  for (const key of Object.keys(PHRASE_BONUS)) {
    const segs = segment(key);
    if (!segs) { unreachable.push(`${key} (分割不能)`); continue; }
    if (segs.some((w) => WORDS[w]?.cat === 'weapon')) continue;
    const missing = segs.filter((w) => !avail.has(w));
    if (missing.length) unreachable.push(`${key} (語が無い: ${missing.join('/')})`);
  }
  if (unreachable.length) console.log('  到達不能:', unreachable.join('  '));
  ok(unreachable.length === 0, `到達不能な熟語が ${unreachable.length} 個ある`);

  // 熟語は分节辞書に載せてはいけない。載せると「火」「球」の連結が分割不能になる。
  for (const key of Object.keys(PHRASE_BONUS)) {
    ok(!WORDS[key], `熟語「${key}」が語辞書に入っている`);
  }
  for (const key of Object.keys(PHRASE_BONUS)) {
    const p = PHRASE_BONUS[key];
    ok(!!p && !!p.fx && Object.keys(p.fx).length > 0, `熟語「${key}」に効果が無い`);
    ok(!!p.name && !!p.desc, `熟語「${key}」の説明が無い`);
    ok(p.phrase === key, `熟語「${key}」の phrase が一致しない`);
  }
}

sec('熟語を作ると文の力が上がる (熟語ボーナス)');
{
  const PHRASE_BONUS_VALUE = 0.2;
  // 熟語が乗れば、それだけ 文の力 に固定で足される。
  const hit = evaluate([makeWord('毒'), makeWord('蝕'), makeWord('弾')], { tail: '弾' });
  ok(hit.valid, `「毒蝕弾」が不成立: ${hit.reasonText}`);
  ok(hit.idiom?.phrase === '毒蝕弾', `熟語が乗らない: ${hit.idiom?.phrase}`);
  ok(hit.phraseBonus === PHRASE_BONUS_VALUE,
    `熟語ボーナスが ${hit.phraseBonus} (期待 ${PHRASE_BONUS_VALUE})`);

  // 熟語的效果 (fx) も一緒に乗る。
  const same = evaluate([makeWord('毒'), makeWord('蝕'), makeWord('弾')], { tail: '弾' });
  const plain = evaluate([makeWord('毒'), makeWord('烈'), makeWord('弾')], { tail: '弾' });
  ok(same.fx.poison > plain.fx.poison || same.fx.pierce > plain.fx.pierce,
    `熟語の効果が入っていない: ${JSON.stringify(same.fx)} / ${JSON.stringify(plain.fx)}`);
  ok(same.fx.power > plain.fx.power, `熟語のほうが力が強い: ${same.fx.power} / ${plain.fx.power}`);

  // 熟語じゃない文には乗らない。
  ok(plain.idiom === null, `熟語でないのに乗った: ${plain.idiom?.phrase}`);
  ok(plain.phraseBonus === 0, `熟語でないのにボーナスがある: ${plain.phraseBonus}`);

  // 不成文では何も乗らない。
  const broken = evaluate([makeWord('毒')], { tail: '弾' });
  ok(!broken.valid, '不成文の判定が変わった');
  ok(broken.phraseBonus === 0, '不成文に熟語ボーナスがある');

  // すべての熟語について、ボーナスが fx.power に含まれていること。
  let missing = 0;
  for (const key of Object.keys(PHRASE_BONUS)) {
    const segs = segment(key);
    if (!segs) { missing++; continue; }
    const r = evaluate(segs.map(makeWord), { minContent: 2 });
    if (!r.valid) continue;                       // 文として成立しないものは対象外
    if (r.idiom?.phrase !== key) continue;        // 別の並びで評価されたものは対象外
    if (Math.abs(r.phraseBonus - PHRASE_BONUS[key].power) > 1e-9) missing++;
  }
  ok(missing === 0, `熟語ボーナスが見えない熟語が ${missing} 個`);
}

sec('二字熟語 (発電・電熱 …) と熟語の接続詞');
{
  const EV = (ws, tail) => evaluate(ws.map(makeWord), tail ? { tail } : {});
  const two = Object.keys(PHRASE_BONUS).filter((k) => PHRASE_BONUS[k].tier === 2);
  const three = Object.keys(PHRASE_BONUS).filter((k) => PHRASE_BONUS[k].tier === 3);
  // 手で書いた熟語 (src が dict でないもの)。辞書から拾った熟語はここに含めない。
  const handTwo = two.filter((k) => PHRASE_BONUS[k].src !== 'dict');
  ok(two.length >= 30, `二字熟語の数 ${two.length}`);
  ok(handTwo.length >= 30 && handTwo.length <= 120, `手書きの二字熟語の数 ${handTwo.length}`);
  ok(handTwo.every((k) => PHRASE_BONUS[k].phrase === k && !!PHRASE_BONUS[k].desc),
    '手書きの二字熟語に説明が無い');
  ok(three.every((k) => k.length >= 3), '三字熟語に 2 文字のものがある');
  for (const k of two) {
    const p = PHRASE_BONUS[k];
    ok(k.length === 2, `二字熟語「${k}」が 2 文字でない`);
    ok([...k].every((c) => WORDS[c]), `二字熟語「${k}」に辞書の無い語`);
    // 形を表す語 (刃・弾・球・光・雷…) は手書きの二字熟語に使わない (火球のずれの再発防止)。
    // 辞書に実在する熟語 (雷光・光速) は形の語を含んでよい。
    // 約束は実在の名詞で、束は形ではなく「たば」の意味。例外的に認める。
    const formOk = k === '約束';
    if (p.src !== 'dict' && !formOk) {
      ok([...k].every((c) => !isShapeWord(c)), `二字熟語「${k}」に形の語`);
    }
    // 効果は三字熟語より小さい。
    ok(p.power < PHRASE_BONUS['毒蝕弾'].power && p.natural < PHRASE_BONUS['毒蝕弾'].natural,
      `二字熟語「${k}」の加点が三字熟語以上`);
  }
  // 熟語の接続詞プールの形は全部、接続詞の一覧にある。
  for (const k of Object.keys(COMPOUND_POOLS)) {
    for (const e of COMPOUND_POOLS[k].pool) ok(!!CONNECTORS[e.k], `熟語「${k}」の形「${e.k}」が接続詞に無い`);
  }

  // 二字熟語「必殺」は、熟語全体を名詞句にして「必殺の刃」と結べる。
  let r = EV(['必', '殺', 'の', '刃'], '刃');
  ok(r.valid, `「必殺の刃」が不成立: ${r.reason} ${r.reasonText}`);
  ok(r.idiom?.phrase === '必殺', `必殺の熟語効果が乗らない: ${r.idiom?.phrase}`);
  const genitive = r.compounds.find((c) => c.connector === 'の');
  ok(genitive?.phrase && genitive.source === '必殺' && genitive.role === 'case' && genitive.next === 'noun',
    `「の」が熟語「必殺」に結びつかない: ${JSON.stringify(genitive)}`);
  ok(r.fx.crit > 0 && r.fx.critDmg > 0, '必殺の効果が武器性能に反映されない');

  // 熟語由来の動詞形は述語として働き、動詞の型が武器に反映される。
  r = EV(['爆', '裂', 'する', '刃'], '刃');
  ok(r.valid && r.predicated, `「爆裂する刃」が述語として成立しない: ${r.reasonText}`);
  ok(r.compounds.some((c) => c.phrase && c.source === '爆裂' && c.pred),
    `爆裂の述語形が認識されない: ${JSON.stringify(r.compounds)}`);

  // 電熱 … 二字熟語として検出される。
  r = EV(['電', '熱', '剣'], '剣');
  ok(r.valid, `「電熱剣」が不成立: ${r.reasonText}`);
  ok(r.idiom?.phrase === '電熱', `電熱が熟語にならない: ${r.idiom?.phrase}`);
  ok(Math.abs(r.phraseBonus - 0.1) < 1e-9, `二字熟語のボーナス ${r.phraseBonus}`);
  ok(findCompound('炎電熱剣')?.phrase === '電熱', 'findCompound が電熱を拾わない');

  // 発電する剣 … 熟語「発電」に する が付く。述語・連体。熟語ボーナスも乗る。
  r = EV(['発', '電', 'する', '剣'], '剣');
  ok(r.valid, `「発電する剣」が不成立: ${r.reasonText}`);
  ok(r.idiom?.phrase === '発電', `発電が熟語にならない: ${r.idiom?.phrase}`);
  const c = r.compounds.find((x) => x.connector === 'する');
  ok(c && c.phrase && c.source === '発電' && c.role === 'adn' && c.pred,
    `する が熟語「発電」に付いていない: ${JSON.stringify(c)}`);
  ok(r.predicated, '発電する が述語にならない');
  ok(r.phraseBonus > 0 && r.fx.shock > 0, `発電の効果が乗らない: ${r.phraseBonus} / ${r.fx.shock}`);
  ok(r.fx.power > EV(['電', '剣'], '剣').fx.power, '発電する剣が電剣より弱い');

  // 爆風 … 名詞の二字熟語 (する は付けない)。爆風する は作れない。
  r = EV(['爆', '風', '剣'], '剣');
  ok(r.valid, `「爆風剣」が不成立: ${r.reasonText}`);
  ok(r.idiom?.phrase === '爆風', `爆風が熟語にならない: ${r.idiom?.phrase}`);
  ok(r.fx.explode > 0, `爆風の効果が乗らない: ${r.fx.explode}`);
  ok(EV(['爆', '風']).idiom?.phrase === '爆風', '爆風 単体が熟語にならない');
  // 爆風 の中の 爆 は動詞だが、熟語は 1 つの名詞。動作として数えない。
  ok(r.verbs === 0, `「爆風」の中の動詞を数えている: ${r.verbs}`);
  ok(!r.naturalParts.some((p) => p.key === 'topicverb' || p.key === 'verb'),
    `「爆風剣」が動詞の文として評価されている: ${JSON.stringify(r.naturalParts)}`);
  // 爆風する は作れない (不自然なため)。
  r = EV(['爆', '風', 'する', '剣'], '剣');
  ok(!r.valid, `「爆風する剣」が成立してしまう: ${r.reasonText}`);

  // 電する … 熟語になっていなければ不成立のまま。
  r = EV(['電', 'する', '剣'], '剣');
  ok(!r.valid && r.reason === 'floatconn', `「電する剣」が成立してしまう: ${r.reason}`);
  r = EV(['炎', 'の', '電', 'する', '剣'], '剣');
  ok(!r.valid && r.reason === 'floatconn', `「炎の電する剣」が成立してしまう: ${r.reason}`);
  // 接続詞を挟むと熟語ではない (発の電する)。
  r = EV(['発', 'の', '電', 'する', '剣'], '剣');
  ok(!r.valid, '「発の電する剣」が成立してしまう');
  ok(!canConnect(WORDS['電'], 'する'), '電 に する が付いてしまう');
  ok(canConnect(WORDS['電'], 'する', ['発']), '発電 に する が付かない');
  ok(connectorsAfter(['発', '電'])[0] === 'する', `発電 の接続詞の先頭が する でない: ${connectorsAfter(['発', '電'])}`);
  ok(connectorsAfter(['電']).every((k) => k !== 'する'), '電 だけで する が出る');
  ok(formAfter(['炎', '発', '電'], 'する')?.source === '発電', '語列の末尾の熟語を拾わない');

  // 熟語の形の前後の規則も効く。
  r = EV(['炎', 'の', '爆', '発', 'する', '剣'], '剣');
  ok(r.valid, `「炎の爆発する剣」が不成立: ${r.reasonText}`);
  r = EV(['氷', 'を', '凍', '結', 'する', '剣'], '剣');
  ok(r.valid, `「氷を凍結する剣」が不成立: ${r.reasonText}`);
  ok(r.naturalParts.some((p) => p.key === 'object'), '「〜を凍結する」が目的語にならない');
  r = EV(['凍', '結', 'された', '剣'], '剣');
  ok(r.valid && r.idiom?.phrase === '凍結', `「凍結された剣」: ${r.reasonText} / ${r.idiom?.phrase}`);
  // された を持たない熟語には付かない。
  r = EV(['発', '電', 'された', '剣'], '剣');
  ok(!r.valid, '「発電された剣」が成立してしまう');

  // 最長一致: 三字熟語が二字熟語より勝つ。
  ok(EV(['凍', '結', '環'], '環').idiom?.phrase === '凍結環', '凍結環 より 凍結 が勝った');
  ok(EV(['大', '地', '震'], '震').idiom?.phrase === '大地震', '大地震 より 二字熟語が勝った');
  ok(EV(['感', '電', '弾'], '弾').idiom?.phrase === '感電弾', '感電弾 より 感電 が勝った');

  // 鍛冶の文: 「発」「電」と並べると「電」の接続詞に する が出る (先頭)。
  const { Sentence } = await import('../js/game/sentence.js');
  const sen = new Sentence();
  sen.push(makeWord('発')); sen.push(makeWord('電'));
  ok(sen.connOptions(1)[0] === 'する', `電 の接続詞の先頭が する でない: ${sen.connOptions(1)}`);
  ok(sen.connForm(1, 'する')?.source === '発電', 'connForm が熟語を返さない');
  ok(sen.setConnAt(1, 'する').ok, '発電 に する を置けない');
  ok(sen.text === '発電する', `文面 ${sen.text}`);
  // 間に接続詞を挟むと熟語でなくなる → する は出ない。
  const sen2 = new Sentence();
  sen2.push(makeWord('発')); sen2.push(makeWord('電'));
  sen2.setConnAt(0, 'の');
  ok(!sen2.connOptions(1).includes('する'), '発の電 に する が出る');
  ok(!sen2.setConnAt(1, 'する').ok, '発の電 に する が置けてしまう');
  // 16 文字の上限は熟語の形にも効く。
  const sen3 = new Sentence();
  for (const w of ['炎', '氷', '毒', '霧', '風', '砂', '発', '電', '炎', '氷', '毒', '霧', '風', '砂']) sen3.push(makeWord(w));
  sen3.push(makeWord('鉄'));
  ok(sen3.len === 15, `長さ ${sen3.len}`);
  ok(!sen3.connOptions(7).includes('する'), '16 文字を超えるのに する が出る');
}

sec('接続詞は語彙から引けない (鍛冶のプールで無限)');
{
  // 接続詞は 3 択に出ない。鍛冶下部の接続詞プールから無限に置く。
  const connInPool = DRAWABLE_ALL.filter((w) => WORDS[w].cat === 'connect');
  ok(connInPool.length === 0, `DRAWABLE_ALL に接続詞が混じっている: ${connInPool.join('/')}`);
  ok(DRAWABLE_ALL.length === DRAWABLE.length + WORDS_BY_CAT.verb.length,
    `DRAWABLE_ALL = DRAWABLE + 動詞になるはず: ${DRAWABLE_ALL.length} / ${DRAWABLE.length} + ${WORDS_BY_CAT.verb.length}`);
  ok(!DRAWABLE.includes('の'), 'DRAWABLE に接続詞が混じっている');

  // 実際に引けないこと。4000 回引いても接続詞は 0。
  const seen = new Map();
  for (let i = 0; i < 4000; i++) {
    const w = drawWord(makeRng(i * 2654435761 % 4294967296));
    if (w) seen.set(w.cat, (seen.get(w.cat) || 0) + 1);
  }
  ok(!seen.get('connect'), `4000 回の抽選に接続詞が混じった: ${JSON.stringify([...seen])}`);
  const total = [...seen.values()].reduce((a, b) => a + b, 0);
  ok(total === 4000, `抽選が 4000 回行われていない: ${total}`);
  console.log(`  4000 回の抽選: 接続詞 0 / 実質語 100% (接続詞はプールから無限)`);
}

sec('格の接続詞は語彙に混ざらない');
{
  // 使わない助詞・助動詞の語は辞書から消えている。
  const gone = ['だけ', 'ほど', 'ずつ',
    'こそ', 'さえ', 'など', 'ながら', 'ばかり', 'さらに', 'なり', 'べし'];
  for (const w of gone) ok(!WORDS[w], `旧接続語「${w}」が辞書に残っている`);
  // 格の接続詞は接続詞としてだけ残る。実質語 (名詞・動詞) にはならないので、
  // 語の後ろに付いて文をつなぐだけで、語彙 (3 択) には出ない。
  const connOnly = ['の', 'と', 'も', 'や', 'を', 'に', 'へ', 'で',
    'から', 'まで', 'より', 'が', 'は', 'する'];
  for (const w of connOnly) {
    ok(!!WORDS[w], `接続詞「${w}」が辞書に無い`);
    ok(CONNECTOR_SET.has(w), `「${w}」が接続詞として登録されていない`);
    ok(!DRAWABLE.includes(w) && !DRAWABLE_ALL.includes(w),
      `接続詞「${w}」が語彙に出ている`);
  }
  ok(WORDS_BY_CAT.grammar === undefined, 'grammar カテゴリが残っている');
  ok(WORDS_BY_CAT.aux === undefined, 'aux カテゴリが残っている');
}

sec('語ごとの接続詞プール');
{
  const content = Object.keys(WORDS).filter((w) => !CONNECTOR_SET.has(w));
  const conns = Object.keys(CONNECTORS);

  // 全語に品詞とプールがある。
  for (const w of content) {
    ok(!!WORDS[w].pos && Object.values(POS).includes(WORDS[w].pos), `「${w}」の品詞が不明: ${WORDS[w].pos}`);
    ok(Array.isArray(WORDS[w].pool), `「${w}」にプールが無い`);
  }
  // canConnect はプールにあるかどうかだけ。connectorFor はプールの順そのまま。
  for (const w of content) {
    const pool = WORDS[w].pool.map((e) => e.k);
    ok(JSON.stringify(connectorFor(WORDS[w])) === JSON.stringify(pool), `「${w}」の connectorFor がプールと違う`);
    for (const c of conns) {
      ok(canConnect(WORDS[w], c) === pool.includes(c), `「${w}」+「${c}」の canConnect がプールと違う`);
    }
    // 形には役割がある。格は next を持つ。
    for (const e of WORDS[w].pool) {
      ok(['adn', 'adv', 'case'].includes(e.role), `「${w}${e.k}」の役割が不明: ${e.role}`);
      if (e.role === 'case') ok(['noun', 'verb', 'pred'].includes(e.next), `「${w}${e.k}」の格に next が無い`);
      ok(e.k.length <= 4, `「${w}${e.k}」の送り仮名が長すぎる`);
    }
  }
  // 名詞は共通の NOUN_POOL。並列 (と・も・や)、格 (を・に・へ)、
  // 手段と起点と到達と比較 (で・から・まで・より)、主体 (が・は) を持つ。
  // 4 つだけだったころは「炎と剣」「炎で斬る」が作れなかった。
  ok(JSON.stringify(connectorFor(WORDS['焔']))
    === JSON.stringify(['の', 'と', 'も', 'や', 'を', 'に', 'へ', 'で', 'から', 'まで', 'より', 'が', 'は']),
    `「焔」のプール: ${connectorFor(WORDS['焔'])}`);
  // 生の {text} でも同じプールを引く (辞書の外の呼び出し)。
  ok(canConnect({ text: '焔' }, 'を'), '「焔を」が結べない');
  ok(!canConnect({ text: 'の' }, 'の'), '接続詞どうしで結合できてしまう');
  ok(!canConnect(null, 'の'), '直前の語が無いのに結合できてしまう');
  ok(!canConnect(WORDS['焔'], '焔'), '語を接続詞として結べてしまう');

  // 旧例外表・旧ハックは残っていない。
  for (const k of ['せし']) ok(!CONNECTORS[k], `旧接続詞「${k}」が残っている`);
  ok(JSON.stringify(CONNECTOR_LIST.slice().sort()) === JSON.stringify(conns.slice().sort()),
    'CONNECTOR_LIST と CONNECTORS が不一致');

  const has = (w, c) => ok(canConnect(WORDS[w], c), `「${w}${c}」が結べない`);
  const hasNot = (w, c) => ok(!canConnect(WORDS[w], c), `「${w}${c}」が結べている (日本語に無い)`);

  // ユーザーが挙げた不自然な形は全部消えている。
  hasNot('斬', 'された'); hasNot('回', 'せし'); hasNot('凍', 'ける'); hasNot('舞', 'く');
  hasNot('滑', 'かな'); hasNot('冷', 'つ');
  // 代わりに本当の送り仮名がある。
  has('斬', 'る'); has('斬', 'られた'); has('斬', 'り');
  has('凍', 'る'); has('凍', 'える');
  has('滑', 'らかな'); has('静', 'かな'); has('妙', 'な'); has('妙', 'に');
  has('速', 'く'); has('速', 'い'); has('舞', 'う'); has('冷', 'たい'); has('冷', 'える');
  has('回', 'る'); has('回', 'す'); has('回', 'り'); has('回', 'された');
  has('呪', 'う'); has('呪', 'われた'); has('呪', 'いの');
  has('大', 'きな'); has('小', 'さな'); has('明', 'るい'); has('爆', 'ぜる');
  has('急', 'な'); has('急', 'に'); has('急', 'ぐ');
  // 品詞を混ぜない。
  hasNot('妙', 'い'); hasNot('強', 'な'); hasNot('静', 'な'); hasNot('巨', 'な');
  hasNot('焔', 'する'); hasNot('焔', 'かな'); hasNot('焔', 'く'); hasNot('強', 'かな');
  hasNot('融', 'く'); hasNot('嚇', 'む'); hasNot('潰', 'ける'); hasNot('穿', 'く'); hasNot('焦', 'ける');
  hasNot('温', 'つ'); hasNot('重', 'つ'); hasNot('通', 'い');
  // 同じ送り仮名でも役割は語ごと。
  ok(formOf(WORDS['速'], 'く').role === 'adv', '「速く」が連用でない');
  ok(formOf(WORDS['貫'], 'く').role === 'adn', '「貫く」が連体でない');
  ok(formOf(WORDS['妙'], 'に').role === 'adv', '「妙に」が連用でない');
  ok(formOf(WORDS['焔'], 'に').role === 'case', '「焔に」が格でない');

  // 「語 + 接続詞」が 1 語に潰れない (送り仮名ごとに 1 つの接続詞として割れる)。
  for (const w of content) {
    for (const c of connectorFor(WORDS[w])) {
      const segs = segment(w + c);
      ok(segs && segs.length === 2 && segs[0] === w && segs[1] === c,
        `「${w}+${c}」が合成語として分割できない: ${JSON.stringify(segs)}`);
    }
  }

  // 行き止まりを作らない。どの語も 1 つ以上の形を持つ。
  const dead = content.filter((w) => connectorFor(WORDS[w]).length === 0);
  ok(dead.length === 0, `接続詞が付かない語がある: ${dead.join(' ')}`);

  console.log(`  語 ${content.length} / 接続詞 ${conns.length} 種 / 結合できる組 ${content.reduce((s, w) => s + connectorFor(WORDS[w]).length, 0)}`);
}

sec('プールの形で文が読めること');
{
  const E2 = (...ws) => evaluate(ws.map(makeWord), { minContent: 2, tail: ws[ws.length - 1] });
  const good = [
    ['斬', 'られた', '刃'],                       // 斬られた刃
    ['凍', 'える', '刃'],                         // 凍える刃
    ['滑', 'らかな', '刃'],                       // 滑らかな刃
    ['焔', 'を', '斬', 'る', '刃'],               // 焔を斬る刃
    ['霜', 'を', '蝕', 'む', '刃'],               // 霜を蝕む刃
    ['踏', 'む', '焔', 'を', '斬', 'る', '刃'],   // 踏む焔を斬る刃
    ['溶', 'ける', '毒', 'を', '斬', 'る', '刃'], // 溶ける毒を斬る刃
    ['圧', 'する', '毒', 'を', '斬', 'る', '刃'], // 圧する毒を斬る刃
    ['小', 'さな', '焔', 'を', '斬', 'る', '刃'], // 小さな焔を斬る刃
    ['大', 'きな', '焔', 'の', '刃'],             // 大きな焔の刃
    ['急', 'に', '斬', 'る', '妙', 'な', '刃'],   // 急に斬る妙な刃
    ['急', 'な', '焔', 'を', '斬', 'る', '刃'],   // 急な焔を斬る刃
    ['速', 'く', '斬', 'る', '妙', 'な', '刃'],   // 速く斬る妙な刃
    ['毒', 'を', '回', 'す', '妙', 'な', '刃'],   // 毒を回す妙な刃
    ['毒', 'を', '回', 'り', '斬', 'る', '刃'],   // 毒を回り斬る刃
    ['静', 'かな', '焔', 'を', '斬', 'る', '刃'], // 静かな焔を斬る刃
    ['確', 'かな', '毒', 'を', '斬', 'る', '刃'], // 確かな毒を斬る刃
    ['穏', 'やかな', '焔', 'の', '弾'],           // 穏やかな焔の弾
    ['貫', 'く', '毒', 'を', '斬', 'る', '刃'],   // 貫く毒を斬る刃
    ['呪', 'いの', '毒', 'を', '斬', 'る', '刃'], // 呪いの毒を斬る刃
    ['呪', 'いを', '斬', 'る', '刃'],             // 呪いを斬る刃
    ['必', 'ず', '斬', 'る', '刃'],               // 必ず斬る刃
    ['焔', 'に', '強', 'い', '刃'],               // 焔に強い刃
    ['冷', 'たい', '毒', 'の', '弾'],             // 冷たい毒の弾
    ['雷', 'の', '響', 'く', '刃'],               // 雷の響く刃
    ['震', 'えし', '刃'],                         // 震えし刃 (過去の連体「〜し」)
    ['焔', 'の', '斬', 'られた', '剣'],           // 焔の斬られた剣 (「の」は連体節の主語にもなる)
    ['天', '焦', 'がす', '滅', '亡', 'の', '光'], // 天焦がす滅亡の光 (熟語「滅亡」が名詞句の頭)
    ['溶', 'かされた', '刃'],                     // 溶かされた刃 (受身)
    ['燃', 'やされた', '刃'],                     // 燃やされた刃 (受身)
    ['滅', 'ぼされた', '刃'],                     // 滅ぼされた刃 (受身)
    ['掘', 'られた', '刃'],                       // 掘られた刃 (受身)
    ['斬', 'って', '燃', 'える', '刃'],           // 斬って燃える刃 (て形は動詞へ)
    ['焔', 'を', '斬', 'って', '燃', 'える', '刃'], // 焔を斬って燃える刃
  ];
  for (const ws of good) {
    const r = E2(...ws);
    ok(r.valid, `「${ws.join('')}」が不成立: ${r.reasonText}`);
  }
  const bad = [
    [['斬', 'された', '刃'], 'floatconn'],         // 斬された … 斬 のプールに された は無い
    [['震', 'の', '刃'], 'floatconn'],             // 震の刃 … 震は用言の語幹。「の」では名詞化しない
    [['凍', 'ける', '刃'], 'floatconn'],           // 凍ける
    [['滑', 'かな', '刃'], 'floatconn'],           // 滑かな
    [['舞', 'く', '刃'], 'floatconn'],             // 舞く
    [['冷', 'つ', '刃'], 'floatconn'],             // 冷つい
    [['回', 'せし', '刃'], 'unseg'],               // せし は辞書から消えた
    [['速', 'く', '焔', 'の', '刃'], 'connnoun'],  // 速く焔 … 連用のあとに名詞
    [['妙', 'に', '刃'], 'connnoun'],              // 妙に刃
    [['焔', 'を', '剣'], 'noobject'],              // 焔を剣
    [['焔', 'を', '強', 'い', '剣'], 'noobject'],  // 焔を強い剣 … を は動作が要る
    [['斬', 'る', '速', 'く', '斬', 'る', '剣'], 'connnoun'], // 斬る速く … 連体のあとに連用
    [['斬', 'って', '刃'], 'connnoun'],            // 斬って刃 … て形は名詞に係れない
    [['焔', 'の', '斬', '剣'], 'connnoun'],        // の のあとに裸の動詞
  ];
  const ER = (...ws) => evaluate(ws.map((t) => ({ text: t })), { minContent: 2, tail: ws[ws.length - 1] });
  for (const [ws, why] of bad) {
    const r = ER(...ws);
    ok(!r.valid && r.reason === why, `「${ws.join('')}」→ valid=${r.valid} reason=${r.reason} (期待 ${why})`);
  }
  // 同じ接続詞の重複は成立。ただし減点。
  const dup = E2('風', 'の', '潮', 'の', '銃');
  ok(dup.valid, `「風の潮の銃」が不成立: ${dup.reasonText}`);
  ok(dup.naturalParts.some((p) => p.key === 'dupconn'), '「風の潮の銃」に重複の減点が無い');
  // 裸の語幹が武器語に付くと減点 (不成立にはしない)。熟語の中は語幹複合として認める。
  const bare = evaluate(['電', '貫', '弓'].map(makeWord), { minContent: 2 });
  ok(bare.valid && bare.naturalParts.some((p) => p.key === 'bareform'),
    '「電貫弓」に裸語幹の減点が無い');
  const phraseBare = evaluate(['必', '殺', '刃'].map(makeWord), { minContent: 2 });
  ok(phraseBare.valid && !phraseBare.naturalParts.some((p) => p.key === 'bareform'),
    '熟語「必殺刃」に裸語幹の減点がある');
  const connForm = evaluate(['電', '貫', 'く', '弓'].map(makeWord), { minContent: 2 });
  ok(connForm.valid && !connForm.naturalParts.some((p) => p.key === 'bareform'),
    '「電貫く弓」に裸語幹の減点がある');
  const single = E2('風', 'の', '潮', '銃');
  ok(!single.naturalParts.some((p) => p.key === 'dupconn'), '重複していないのに減点がある');
  // 同じ「く」でも、形容の連用 (強く) と動詞の連体 (貫く) は役割が違う。
  // 使われ方が違えば重複として減点しない。
  const kuAdj = E2('強', 'く', '速', 'く', '斬', 'る', '刃');
  ok(kuAdj.valid && kuAdj.naturalParts.some((p) => p.key === 'dupconn'),
    '形容の「く」の重複が減点されていない');
  const kuVerb = E2('強', 'く', '斬', 'って', '貫', 'く', '刃');
  ok(kuVerb.valid, `「強く斬って貫く刃」が不成立: ${kuVerb.reasonText}`);
  ok(!kuVerb.naturalParts.some((p) => p.key === 'dupconn'),
    '形容の「く」と動詞の「く」が重複とみなされた');
  console.log(`  ${good.length} 通り成立 / ${bad.length} 通りは理由つきで落ちる / 重複は減点`);
}

sec('枠は語だけ、接続詞はあいだに置き換える');
{
  const { composeSegments, composeText } = await import('../js/data/words.js');
  const slots = [makeWord('弾'), makeWord('焔')];
  const connects = [makeWord('く'), makeWord('の')];
  const segs = composeSegments(slots, connects, makeWord('銃'));
  ok(segs.map((w) => w.text).join('/') === '弾/く/焔/の/銃',
    `文の並びが違う: ${segs.map((w) => w.text).join('/')}`);
  ok(composeText(slots, connects, makeWord('銃')) === '弾く焔の銃',
    `文面が違う: ${composeText(slots, connects, makeWord('銃'))}`);
  // 4 枠 + 3 接続詞でも語は 4 つ。接続詞が枠を潰さない。
  const four = [1, 2, 3, 4].map(() => makeWord('刃'));
  const three = [1, 2, 3].map(() => makeWord('の'));
  ok(composeSegments(four, three, makeWord('剣')).length === 8,
    '接続詞が枠の数だけ増える');
}

sec('日本語として読めない文は落ちること');
{
  const E2 = (...ws) => evaluate(ws.map((w) => ({ text: w })));

  // ここで落ちているのが昔バグった例。
  // 「刃剣」「貫を剣」「焔貫を剛された刃剣」のような形は日本語に無い。
  let r = evaluate(
    ['焔', '貫', 'を', '剛', 'られた', '刃', '剣'].map(makeWord),
    { minContent: 4, tail: '剣' },
  );
  ok(!r.valid, `「焔貫を剛られた刃剣」が成立してしまった: ${r.reasonText}`);

  // 用言・形が末尾語を直接修飾できない。
  r = evaluate(['斬', '剣'].map(makeWord), { minContent: 2, tail: '剣' });
  ok(!r.valid && r.reason === 'tailverb', `「斬剣」の理由 ${r.reason}`);

  // 熟語は 1 つの名詞。中の語が動詞でも末尾語を修飾できる。
  // 「爆裂」の裂は動詞だが、「爆裂弾」は日本語として正しい。
  r = evaluate(['爆', '裂', '弾'].map(makeWord), { minContent: 3, tail: '弾' });
  ok(r.valid, `「爆裂弾」が成立しない: ${r.reasonText}`);
  r = evaluate(['貫', '通', '剣'].map(makeWord), { minContent: 3, tail: '剣' });
  ok(r.valid, `「貫通剣」が成立しない: ${r.reasonText}`);

  // 末尾語を opt でだけ渡す呼び方でも、直前の語は同じ語を見なければならない。
  // 以前は配列の後ろから 2 つ目を決め打ちしていたため、この呼び方では
  // 熟語の頭の語 (昇龍 の 昇・爆風 の 爆) を見て tailverb で落ちていた (1.68 で修正)。
  r = evaluate(['昇', '龍'].map(makeWord), { minContent: 2, tail: '刃' });
  ok(r.valid, `「昇龍+刃」(末尾語は opt) が成立しない: ${r.reasonText}`);
  r = evaluate(['爆', '風'].map(makeWord), { minContent: 2, tail: '刃' });
  ok(r.valid, `「爆風+刃」(末尾語は opt) が成立しない: ${r.reasonText}`);
  r = evaluate(['貫', '通'].map(makeWord), { minContent: 2, tail: '刃' });
  ok(r.valid, `「貫通+刃」(末尾語は opt) が成立しない: ${r.reasonText}`);
  // 熟語でない素の動詞が末尾語を直接修飾するケースは、どちらの呼び方でも落ちる。
  r = evaluate(['炎', '斬'].map(makeWord), { minContent: 2, tail: '刃' });
  ok(!r.valid && r.reason === 'tailverb', `「炎斬+刃」の理由 ${r.reason}`);
  r = evaluate(['炎', '斬', '刃'].map(makeWord), { minContent: 3, tail: '刃' });
  ok(!r.valid && r.reason === 'tailverb', `「炎斬刃」の理由 ${r.reason}`);

  // 動詞語幹 + 龍 の熟語 (昇龍・飛龍・潜龍・雲龍・斬龍) は手書き登録 (1.68)。
  // 辞書生成の熟語に龍が 0 件で、未登録のままだと熟語として扱われなかった。
  for (const tail of ['刃', '剣', '拳']) {
    r = evaluate(['昇', '龍', tail].map(makeWord), { minContent: 3, tail });
    ok(r.valid && r.idioms.some((i) => i.phrase === '昇龍'),
      `「昇龍${tail}」が成立しない/熟語にならない: ${r.reasonText}`);
  }
  for (const head of ['飛', '潜', '雲', '斬']) {
    r = evaluate([head, '龍', '刃'].map(makeWord), { minContent: 3, tail: '刃' });
    ok(r.valid && r.idioms.some((i) => i.phrase === `${head}龍`),
      `「${head}龍刃」が成立しない/熟語にならない: ${r.reasonText}`);
  }
  // 属性語どうしの実在語 (霹靂・麒麟・薔薇・檸檬) も熟語として乗る。
  for (const [a, b, tail] of [['霹', '靂', '刃'], ['麒', '麟', '剣'], ['薔', '薇', '刃'], ['檸', '檬', '刃']]) {
    r = evaluate([a, b, tail].map(makeWord), { minContent: 3, tail });
    ok(r.valid && r.idioms.some((i) => i.phrase === a + b),
      `「${a}${b}${tail}」が成立しない/熟語にならない: ${r.reasonText}`);
  }
  // 連体形の正規ルートは従来どおり通る。
  r = evaluate(['昇', 'る', '龍', '刃'].map(makeWord), { minContent: 3, tail: '刃' });
  ok(r.valid, `「昇る龍刃」が成立しない: ${r.reasonText}`);

  r = evaluate(['刃', '剣'].map(makeWord), { minContent: 2, tail: '剣' });
  ok(!r.valid && r.reason === 'tailform', `「刃剣」の理由 ${r.reason}`);

  // 接続詞を挟んでも「刃剣」は日本語に無い。
  r = evaluate(
    ['焔', 'を', '斬', 'られた', '刃', '剣'].map(makeWord),
    { minContent: 4, tail: '剣' },
  );
  ok(!r.valid && r.reason === 'tailform',
    `「焔を斬られた刃剣」が成立した: ${r.valid}`);

  // 名詞句の頭が属性・効果なら通る。
  r = evaluate(
    ['焔', 'を', '斬', 'られた', '剛', '剣'].map(makeWord),
    { minContent: 4, tail: '剣' },
  );
  ok(r.valid, `「焔を斬られた剛剣」が不成立: ${r.reasonText}`);

  // 「〜を」は目的語を取る。後ろに動詞 (=動作) が無ければ落ちる。
  r = evaluate(['焔', 'を', '剣'].map(makeWord), { minContent: 2, tail: '剣' });
  ok(!r.valid && r.reason === 'noobject', `「焔を剣」の理由 ${r.reason}`);

  // 動詞のあとに名詞が直接来るものは無い。「焔を斬剣」 ✗ →「斬る剣」 ✓
  r = evaluate(['焔', 'を', '斬', '剣'].map(makeWord), { minContent: 3, tail: '剣' });
  ok(!r.valid, '「焔を斬剣」が成立してしまった');

  // 正しい言い方なら通る。
  r = evaluate(['焔', 'を', '斬', 'る', '剣'].map(makeWord), { minContent: 3, tail: '剣' });
  ok(r.valid, `「焔を斬る剣」が不成立: ${r.reasonText}`);
  r = evaluate(['焔', 'を', '斬', 'られた', '剣'].map(makeWord), { minContent: 3, tail: '剣' });
  ok(r.valid, `「焔を斬られた剣」が不成立: ${r.reasonText}`);
  // 「斬された」は斬のプールに無い。宙に浮く。
  r = evaluate(['焔', 'を', '斬', 'された', '剣'].map(makeWord), { minContent: 3, tail: '剣' });
  ok(!r.valid && r.reason === 'floatconn', `「焔を斬された剣」の理由 ${r.reason}`);

  // 連用形の接続詞のあとに名詞は来ない。「焔の硬く剣」 ✗ →「焔の硬い剣」 ✓
  r = evaluate(['焔', 'の', '硬', 'く', '剣'].map(makeWord), { minContent: 3, tail: '剣' });
  ok(!r.valid && r.reason === 'connnoun', `「焔の硬く剣」の理由 ${r.reason}`);
  r = evaluate(['焔', 'の', '硬', 'い', '剣'].map(makeWord), { minContent: 3, tail: '剣' });
  ok(r.valid, `「焔の硬い剣」が不成立: ${r.reasonText}`);

  // 形容は連体形。「焔を斬る硬く剣」 ✗ →「焔を斬る硬い剣」 ✓
  r = evaluate(['焔', 'を', '斬', 'る', '硬', 'く', '剣'].map(makeWord),
    { minContent: 3, tail: '剣' });
  ok(!r.valid && r.reason === 'connnoun', `「焔を斬る硬く剣」の理由 ${r.reason}`);
  r = evaluate(['焔', 'を', '斬', 'る', '硬', 'い', '剣'].map(makeWord),
    { minContent: 3, tail: '剣' });
  ok(r.valid, `「焔を斬る硬い剣」が不成立: ${r.reasonText}`);

  // 接続詞が直前の語に結べないものは壊れた文。「焔剛された剣」 ✗
  r = evaluate(['焔', '剛', 'された', '剣'].map(makeWord), { minContent: 3, tail: '剣' });
  ok(!r.valid && r.reason === 'floatconn', `「焔剛された剣」の理由 ${r.reason}`);

  r = evaluate(['焔', 'の', '斬', 'られた', '剣'].map(makeWord), { minContent: 3, tail: '剣' });
  ok(r.valid, `「焔の斬られた剣」が不成立: ${r.reasonText}`);

  // 属性語を頭に置くと、主題が立って最も自然。
  r = evaluate(['青', '焔', 'を', '斬', 'られた', '刃'].map(makeWord),
    { minContent: 3, tail: '刃' });
  ok(r.valid, `「青焔を斬られた刃」が不成立: ${r.reasonText}`);
  ok(r.naturalParts.some((p) => p.key === 'topic'), '属性で始まる文に主題の加点が無い');

  // 連用形「〜に」(妙に) のあとに名詞は来ない。格の「〜に」と区別する。
  r = evaluate(['焔', 'の', '妙', 'に', '剣'].map(makeWord), { minContent: 3, tail: '剣' });
  ok(!r.valid && r.reason === 'connnoun', `「焔の妙に剣」の理由 ${r.reason}`);
  // 同じ「に」を 2 回 (格と連用)。不成立ではなく減点。
  r = evaluate(['焔', 'に', '妙', 'に', '斬', 'る', '剣'].map(makeWord), { minContent: 3, tail: '剣' });
  ok(r.valid && r.naturalParts.some((p) => p.key === 'dupconn'), `「焔に妙に斬る剣」が減点つきで成立しない: ${r.reasonText}`);
  r = evaluate(['妙', 'に', '斬', 'る', '剣'].map(makeWord), { minContent: 2, tail: '剣' });
  ok(r.valid, `「妙に斬る剣」が不成立: ${r.reasonText}`);

  // 「響く刃」は動詞の「〜く」が連体形なので、名詞を修飾できる。
  r = evaluate(['雷', 'の', '響', 'く', '刃'].map(makeWord), { minContent: 3, tail: '刃' });
  ok(r.valid, `「雷の響く刃」が不成立: ${r.reasonText}`);

  console.log('  読めない文は落ちる / 正しい言い方だけが通る');
}

sec('自然さと完成度で力が決まること');
{
  const P = (tail, ...ws) => evaluate([...ws, tail].map(makeWord), { minContent: 3, tail });
  // 同じ実数 (3 語) でも、自然な文のほうが強い。
  const plain = P('剣', '刃', '必');               // 刃必剣 … 形で始まり羅列
  const bare = P('剣', '焔', '妙');            // 焔妙剣 … 形容が落のまま
  const attr = P('剣', '焔', '妙', 'な');       // 焔妙な剣 … 連体形がある
  const full = P('剣', '焔', 'を', '斬', 'る');  // 焔を斬る剣 … 一文として閉じている
  ok(plain.valid && bare.valid && attr.valid && full.valid, '比較用の文が成立していない');
  ok(bare.fx.power > plain.fx.power,
    `属性で始まらないと強くならない: ${plain.fx.power} -> ${bare.fx.power}`);
  ok(attr.fx.power > bare.fx.power,
    `形容の連体形にしないと強くならない: ${bare.fx.power} -> ${attr.fx.power}`);
  ok(full.fx.power > attr.fx.power,
    `完成した一文のほうが強い: ${attr.fx.power} -> ${full.fx.power}`);

  // 形容の語幹のまま末尾語に置くと減点される。
  ok(bare.naturalParts.some((p) => p.key === 'bareadj'),
    '形容が連体形でない減点が無い');
  ok(!attr.naturalParts.some((p) => p.key === 'bareadj'),
    '「妙な剣」に形容の減点が付いている');

  // 判定の内訳が見える。
  ok(full.naturalParts.some((p) => p.key === 'object'), '目的語が数えられていない');
  ok(full.naturalParts.some((p) => p.key === 'predicated'), '述語が数えられていない');
  ok(plain.naturalParts.some((p) => p.key === 'topicform'), '形で始まる減点が無い');  // 修飾が 4 つ重なると名詞の列になる。
  const list = P('剣', '焔', '妙', 'な', '必', '律', '巨', '撃');
  ok(list.valid, '修飾 4 連結が成立していない');
  ok(list.naturalParts.some((p) => p.key === 'enumeration'), '羅列の減点が無い');
  ok(list.natural < attr.natural,
    `羅列のほうが自然: ${list.natural} vs ${attr.natural}`);

  // 宙に浮く接続詞は文を壊す。結べた形しか作れない。
  const float = P('剣', '焔', 'の', '妙', 'く'); // 妙(な形容) には く が付かない
  ok(!float.valid, `宙に浮く接続詞で成立してしまった: ${float.reasonText}`);
  const bound = P('剣', '焔', 'の', '硬', 'い');
  ok(bound.valid && bound.fx.power > attr.fx.power,
    `結べた接続詞のほうが強い: ${attr.fx.power} -> ${bound.fx.power}`);

  // 述語を置いたあとに残る語が末尾語を修飾しない (ぶら下がる) と減点。
  //   「焔を斬る妙刃」… な形容詞の語幹「妙」では刃を修飾できない。
  //   「焔を斬る硬刃」   … い形容詞の語幹複合は刃を修飾するので減点しない。
  const dangling = P('剣', '焔', 'を', '斬', 'る', '妙');
  ok(dangling.valid, `「焔を斬る妙剣」が不成立: ${dangling.reasonText}`);
  ok(dangling.naturalParts.some((p) => p.key === 'dangling'), '述語のぶら下げ減点が無い');
  const tailmod = P('剣', '焔', 'を', '斬', 'る', '硬');
  ok(tailmod.valid && !tailmod.naturalParts.some((p) => p.key === 'dangling'),
    '末尾語を修飾する語がぶら下がり扱いされた');
  ok(full.fx.power > dangling.fx.power,
    `ぶら下げると強くならない: ${dangling.fx.power} -> ${full.fx.power}`);

  // 評価も自然さで上がる。
  const gradeOf = (r) => r.grade;
  ok(gradeOf(full) === 'great', `完成した一文が絶句にならない: ${full.grade}`);
  ok(gradeOf(attr) === 'idiom', `属性文が名文にならない: ${attr.grade}`);
  ok(gradeOf(plain) === 'plain', `読めない並びが名文以上になった: ${plain.grade}`);

  // 連体形で結べた文頭 (凍える剣・溶かされた剣) は自然なので減点しない。
  const boundHead = evaluate(['凍', 'える', '剣'].map(makeWord), { minContent: 2 });
  ok(boundHead.valid && !boundHead.naturalParts.some((p) => p.key === 'topicverb'),
    '「凍える剣」に動詞で始まる減点がある');
  const passiveHead = evaluate(['溶', 'かされた', '剣'].map(makeWord), { minContent: 2 });
  ok(passiveHead.valid && !passiveHead.naturalParts.some((p) => p.key === 'topicverb'),
    '「溶かされた剣」に動詞で始まる減点がある');
  // 同じ語の繰り返し (炎を燃やす炎) は減点。語が違う同じ属性 (炎焔) は減点しない。
  const dupWord = evaluate(['炎', 'を', '燃', 'やす', '炎'].map(makeWord), { minContent: 2 });
  ok(dupWord.valid && dupWord.naturalParts.some((p) => p.key === 'dupword'),
    '「炎を燃やす炎」に同じ語の減点が無い');
  // 受身 (受けた側) の語は効果が半減する。「撫でる」のような攻撃でない動詞は辞書に無い。
  for (const gone of ['撫', '舐', '嗅', '跨']) ok(!WORDS[gone], `攻撃でない動詞「${gone}」が残っている`);
  const passDmg = evaluate(['斬', 'られた', '剣'].map(makeWord), { minContent: 2 });
  const actDmg = evaluate(['斬', 'る', '剣'].map(makeWord), { minContent: 2 });
  ok(passDmg.valid && passDmg.fx.dmg < actDmg.fx.dmg,
    `「斬られた剣」が「斬る剣」より弱くなっていない: ${passDmg.fx.dmg} vs ${actDmg.fx.dmg}`);
  const diffWord = evaluate(['炎', '焔', '弾'].map(makeWord), { minContent: 2 });
  ok(diffWord.valid && !diffWord.naturalParts.some((p) => p.key === 'dupword'),
    '「炎焔弾」に同じ語の減点がある');

  console.log(`  文の力 「刃必剣」=${plain.fx.power.toFixed(2)}`
    + ` / 「焔妙な剣」=${attr.fx.power.toFixed(2)}`
    + ` / 「焔を斬る剣」=${full.fx.power.toFixed(2)}`);
}

sec('連用修飾と連体の重なりを評価すること');
{
  const E3 = (...ws) => evaluate(ws.map(makeWord));
  const target = E3('静', 'かに', '燃', 'える', '聖', 'なる', '炎');
  ok(target.valid, `「${target.text}」が不成立: ${target.reasonText}`);
  ok(target.naturalParts.some((p) => p.key === 'adverbial'),
    '連用修飾 (静かに→燃える) が加点されていない');
  ok(target.naturalParts.some((p) => p.key === 'modifierchain'),
    '連体の重なり (燃える・聖なる→炎) が加点されていない');
  ok(target.grade === 'great',
    `「${target.text}」が絶句にならない: ${target.natural} / ${target.grade}`);

  // 連用修飾だけ、連体の重なりだけでは絶句にしない。
  const advOnly = E3('静', 'かに', '燃', 'える', '炎');
  ok(advOnly.grade === 'idiom', `連用修飾だけの「${advOnly.text}」が ${advOnly.grade}`);
  ok(target.natural > advOnly.natural, `連体が重なる文のほうが弱い: ${target.natural} <= ${advOnly.natural}`);
  const chainOnly = E3('燃', 'える', '聖', 'なる', '炎');
  ok(chainOnly.grade === 'idiom', `連体の重なりだけの「${chainOnly.text}」が ${chainOnly.grade}`);

  // 連用形 (斬り) は述語として二重に数えない。文を閉じる連体 (裂く) だけ +0.6。
  const cut = E3('斬', 'り', '裂', 'く', '剣');
  const predCount = cut.naturalParts.filter((p) => p.key === 'predicated').length;
  ok(predCount === 1, `「斬り裂く剣」の述語加点が ${predCount} 回ある`);
  ok(cut.grade === 'idiom', `「斬り裂く剣」が ${cut.grade}`);
  console.log(`  「${target.text}」自然さ ${target.natural.toFixed(2)} / ${target.grade}`
    + ` / 「${advOnly.text}」${advOnly.natural.toFixed(2)}`
    + ` / 「${chainOnly.text}」${chainOnly.natural.toFixed(2)}`);
}

sec('接続詞の規則');
{
  const E2 = (...ws) => evaluate(ws.map((w) => ({ text: w })));

  // 例1 … 接続詞なし。4 つの修飾語 + 末尾語。
  let r = E2('焔', '妙', '貫', '疾', '剣');
  ok(r.valid, `例1 が不成立: ${r.reasonText}`);
  ok(r.compounds.length === 0, `例1 に合成がある: ${r.compounds.map((c) => c.text)}`);
  ok(r.segments.join('/') === '焔/妙/貫/疾/剣', `例1 の分割 ${r.segments.join('/')}`);

  // 例2 … 焔の爆ぜる妙な剛剣。格 → 連体節 → 連体 の順。
  r = E2('焔', 'の', '爆', 'ぜる', '妙', 'な', '剛', '剣');
  ok(r.valid, `例2 が不成立: ${r.reasonText}`);
  ok(r.compounds.map((c) => c.text).join(',') === '焔の,爆ぜる,妙な',
    `例2 の合成 ${r.compounds.map((c) => c.text).join(',')}`);
  ok(r.conn.floats.length === 0, `例2 に宙に浮く接続詞がある: ${r.conn.floats}`);

  // な形容詞の「〜な」は名詞を修飾できる。
  r = E2('焔', 'を', '斬', 'る', '妙', 'な', '剛', '剣');
  ok(r.valid, `な形容詞の連体が成立しない: ${r.reasonText}`);

  // 「巨な刃」は日本語に無い。な形容のなは「巨」には付かない。
  r = E2('焔', 'を', '斬', 'る', '巨', 'な', '剣');
  ok(!r.valid, `「巨な」が成立してしまった: ${r.reasonText}`);

  // 例3 … のが 2 回。日本語として読めるので成立。重複は減点。
  r = E2('風', 'の', '潮', 'の', '銃');
  ok(r.valid, `例3「風の潮の銃」が不成立: ${r.reasonText}`);
  ok(r.naturalParts.some((p) => p.key === 'dupconn'), '例3 に重複の減点が無い');

  // NG2 … 接続詞どうしが直接隣れる (「焔を斬られたの剣」)。
  //   順序 (昇順 / 降順) はどちらも成立する。接続詞の連続だけが壊れる。
  r = E2('焔', 'を', '斬', 'られた', 'の', '剣');
  ok(!r.valid, 'NG2 が成立してしまった');
  ok(r.reason === 'floatconn', `NG2 の理由 ${r.reason}`);
  ok(/「の」/.test(r.reasonText), `NG2 の説明 ${r.reasonText}`);

  // NG3 … その語のプールに無い接続詞。「焔剛された剣」 ✗
  r = E2('焔', '剛', 'された', '剣');
  ok(!r.valid && r.reason === 'floatconn', `NG3 の理由 ${r.reason}`);

  // NG3b … い形容詞に「〜な」は付かない。「速な剣」 ✗
  r = E2('焔', '速', 'な', '剣');
  ok(!r.valid && r.reason === 'floatconn', `NG3b の理由 ${r.reason}`);

  // NG3c … プールに する が無い語には付かない。「焔する剣」 ✗
  r = E2('焔', 'する', '剛', '剣');
  ok(!r.valid && r.reason === 'floatconn', `NG3c の理由 ${r.reason}`);

  // NG3d … 「強つ」は強のプールに無い。 ✗
  r = E2('焔', '強', 'つ', '剛', '剣');
  ok(!r.valid && r.reason === 'floatconn', `NG3d の理由 ${r.reason}`);

  // NG4 … 連用形のあとに名詞。「焔の硬く剣」 ✗
  r = E2('焔', 'の', '硬', 'く', '剣');
  ok(!r.valid && r.reason === 'connnoun', `NG4 の理由 ${r.reason}`);

  // NG5 … 「〜を」のあとに動詞が無い。「焔を剣」 ✗
  r = E2('焔', 'を', '剣');
  ok(!r.valid && r.reason === 'noobject', `NG5 の理由 ${r.reason}`);

  console.log('  例1・例2 成立 / NG1〜NG5 不成立');
}

sec('文末は語で閉じる (接続詞で終わる文は不成文)');
{
  const E = (...ws) => evaluate(ws.map(makeWord), { minContent: 2, tail: ws[ws.length - 1] });
  // 接続詞は語に付くもので、文を閉じない。
  const particleTail = evaluate(['風', 'の', '潮', 'の'].map(makeWord), { minContent: 2 });
  ok(!particleTail.valid && particleTail.reason === 'tailconn',
    `「風の潮の」→ valid=${particleTail.valid} reason=${particleTail.reason} (期待 tailconn)`);
  const verbTail = evaluate(['焔', 'を', '斬', 'る'].map(makeWord), { minContent: 2 });
  ok(!verbTail.valid && verbTail.reason === 'tailconn',
    `「焔を斬る」→ valid=${verbTail.valid} reason=${verbTail.reason} (期待 tailconn)`);
  // 最後に語を置けば、同じ並びが成立する。
  ok(E('風', 'の', '潮', 'の', '銃').valid, '「風の潮の銃」が成立しない');
  ok(E('焔', 'を', '斬', 'る', '剣').valid, '「焔を斬る剣」が成立しない');
  // 実質語が足りない文は、そちらの理由が先に出る。
  const few = evaluate(['火', 'の'].map(makeWord), { minContent: 2 });
  ok(!few.valid && few.reason === 'onelexeme',
    `「火の」の理由 ${few.reason} (期待 onelexeme)`);
  console.log('  接続詞で終わる文は tailconn / 語を足すと成立');
}

sec('連用修飾語が目的語句を越えて述語に係ること');
{
  const E = (ws) => evaluate(ws.map(makeWord), { minContent: 2 });
  // 必須の武器文。連用形 → 後方の述語の係りが解決する。
  const required = [
    ['敵', 'を', '深', 'く', '斬', 'る', '剣'],
    ['深', 'く', '敵', 'を', '斬', 'る', '剣'],
    ['敵', 'を', '静', 'かに', '斬', 'る', '剣'],
    ['静', 'かに', '敵', 'を', '斬', 'る', '剣'],
    ['敵', 'を', '必', 'ず', '斬', 'る', '剣'],
    ['必', 'ず', '敵', 'を', '斬', 'る', '剣'],
    ['敵', 'を', '強', 'く', '斬', 'る', '剣'],
    ['強', 'く', '敵', 'を', '斬', 'る', '剣'],
    ['敵', 'を', '深', 'く', '静', 'かに', '斬', 'る', '剣'],
    ['深', 'く', '静', 'かに', '敵', 'を', '斬', 'る', '剣'],
    ['敵', 'を', '深', 'く', '斬', 'り', '裂', 'く', '剣'],
    ['深', 'く', '敵', 'を', '斬', 'り', '裂', 'く', '剣'],
    ['敵', 'を', '深', 'く', '貫', 'く', '剣'],
    ['深', 'く', '敵', 'を', '貫', 'く', '剣'],
    ['敵', 'の', '剣', 'を', '深', 'く', '斬', 'る', '剣'],
    ['深', 'く', '敵', 'の', '剣', 'を', '斬', 'る', '剣'],
    ['敵', 'に', '深', 'く', '刺', 'す', '剣'],
    ['敵', 'を', '深', 'く', '刺', 'す', '剣'],
  ];
  for (const ws of required) {
    const r = E(ws);
    ok(r.valid, `「${ws.join('')}」が不成立: ${r.reasonText || r.reason}`);
    if (!r.valid) continue;
    ok(r.naturalParts.some((p) => p.key === 'adverbial'),
      `「${ws.join('')}」に連用修飾の加点が無い`);
    if (ws.includes('を')) {
      ok(r.naturalParts.some((p) => p.key === 'object'),
        `「${ws.join('')}」に目的語の加点が無い`);
    }
  }

  // 連用修飾が目的語句の前でも後でも、目的語と述語の関係は同じ。
  const plain = E(['敵', 'を', '斬', 'る', '剣']);
  const deepAfter = E(['敵', 'を', '深', 'く', '斬', 'る', '剣']);
  const deepBefore = E(['深', 'く', '敵', 'を', '斬', 'る', '剣']);
  ok(plain.valid && deepAfter.valid && deepBefore.valid, '比較用の文が不成立');
  ok(deepAfter.natural >= plain.natural,
    `「敵を深く斬る剣」が「敵を斬る剣」より自然さで負ける: ${deepAfter.natural} < ${plain.natural}`);
  ok(Math.abs(deepAfter.natural - deepBefore.natural) < 1e-9,
    `連用修飾の位置で自然さが逆転: ${deepAfter.natural} / ${deepBefore.natural}`);
  ok(deepAfter.fx.power >= plain.fx.power,
    `「敵を深く斬る剣」が「敵を斬る剣」より弱い: ${deepAfter.fx.power} < ${plain.fx.power}`);

  // 敵 は分類が効果語でも、を で名詞句として使われているので
  // 「効果で始まる」の減点を付けない。敵 だけの特例にはしない。
  ok(!deepAfter.naturalParts.some((p) => p.key === 'topicmod'),
    '「敵を深く斬る剣」に効果で始まる減点がある');
  ok(!deepBefore.naturalParts.some((p) => p.key === 'topicmod'),
    '「深く敵を斬る剣」に効果で始まる減点がある');
  const nounOnly = Object.keys(WORDS).filter((w) => {
    if (CONNECTOR_SET.has(w)) return false;
    const pool = WORDS[w].pool || [];
    return pool.length === 4
      && pool.every((e, i) => e.k === ['の', 'を', 'に', 'へ'][i] && e.role === 'case');
  });
  const modNouns = nounOnly.filter((w) => WORDS[w].cat === 'modifier');
  for (const w of modNouns) {
    const r = E([w, 'を', '斬', 'る', '剣']);
    ok(r.valid, `名詞用法の「${w}を」が不成立: ${r.reasonText}`);
    ok(!r.naturalParts.some((p) => p.key === 'topicmod'),
      `名詞用法の「${w}を」に効果で始まる減点がある`);
  }
  console.log(`  必須 ${required.length} 文 / 名詞だけのプール ${nounOnly.length} 語`
    + ` (効果語 ${modNouns.length} 語)`);

  // 述語が無い形は、連用形 + 名詞でも通さない。
  const bad = [
    [['敵', 'を', '深', 'く'], 'tailconn'],
    [['深', 'く', '敵'], 'connnoun'],
    [['敵', 'を', '深', 'く', '剣'], 'noobject'],
    [['深', 'く', '剣'], 'connnoun'],
    [['深', 'く', '敵', 'の', '剣'], 'connnoun'],
    [['敵', 'を', '燃', 'える', '剣'], 'intransitive'],
    [['焔', 'の', '斬', 'る', '剣'], 'subjectverb'],
    [['敵', 'を', '深', 'く', '斬', 'る'], 'tailconn'],
    [['深', 'く', '敵', 'を', '斬', 'る'], 'tailconn'],
    [['敵', 'を', '深', 'く', '燃', 'える', '剣'], 'intransitive'],
  ];
  for (const [ws, why] of bad) {
    const r = E(ws);
    ok(!r.valid && r.reason === why,
      `「${ws.join('')}」→ valid=${r.valid} reason=${r.reason} (期待 ${why})`);
  }
  const blade = evaluate(['刃', '剣'].map(makeWord), { minContent: 2, tail: '剣' });
  ok(!blade.valid && blade.reason === 'tailform', `「刃剣」の理由 ${blade.reason}`);

  // 16 文字の上限は Sentence が守る。17 文字目は入らない。
  const { Sentence } = await import('../js/game/sentence.js');
  const sen = new Sentence();
  for (const w of ['敵', '深', '静', '斬', '剣']) {
    ok(sen.push(makeWord(w)).ok, `「${w}」が入らない`);
  }
  ok(sen.setConnAt(0, 'を').ok && sen.setConnAt(1, 'く').ok
    && sen.setConnAt(2, 'かに').ok && sen.setConnAt(3, 'る').ok,
    '「敵を深く静かに斬る剣」の接続詞が置けない');
  ok(sen.text === '敵を深く静かに斬る剣', `文面 ${sen.text}`);
  ok(sen.len === 10, `文字数 ${sen.len} (期待 10)`);
  ok(sen.evaluate({ minContent: 2 }).valid, '10 文字の文が不成立');
  // 16 文字まで伸ばせる。17 文字目は入らない。
  for (const w of ['聖', '雷', '風', '氷', '炎', '毒']) sen.insertAt(sen.count, makeWord(w));
  ok(sen.len === 16, `16 文字まで伸ばせない: ${sen.len} / ${sen.text}`);
  const over = sen.insertAt(sen.count, makeWord('刃'));
  ok(!over.ok && over.reason === 'len', `16 文字を超えて入った: ${JSON.stringify(over)} / ${sen.text}`);
  ok(sen.len === 16, `上限を超えた: ${sen.len}`);
}

sec('接続詞の順序 (両方向を許す)');
{
  const E2 = (...ws) => evaluate(ws.map((w) => ({ text: w })));
  // 降順 (格 -> 説明 -> 述語) も成立。
  ok(E2('焔', 'の', '爆', 'ぜる', '剣').valid, 'の -> ぜる が通らない');
  ok(E2('焔', 'の', '燃', 'える', '妙', 'な', '剣').valid, 'の -> える が通らない');
  ok(E2('神', 'の', '撃', 'つ', '剣').valid, 'の -> つ が通らない');
  ok(E2('焔', 'を', '斬', 'られた', '潮', 'の', '剣').valid, 'られた -> の が通らない');
  // 昇順 (述語 -> 格) も成立。「圧する毒の針」のように自然な並び。
  ok(E2('圧', 'する', '毒', 'の', '針').valid, 'する -> の が通らない');
  ok(E2('爆', 'ぜる', '焔', 'の', '剣').valid, 'ぜる -> の (体言) が通らない');
  // 形容の接続詞 (く・い・な・つ) は日本語では置く場所が自由。
  //   い形容詞の連体は「い」、な形容詞の連体は「な」。
  ok(E2('速', 'い', '焔', 'を', '斬', 'る', '妙', 'な', '剣').valid,
    '「速い…妙な」の形容の連体が通らない');
  // 連用形は目的語句を越えて後方の述語に係れる。名詞に係るのではない。
  ok(E2('速', 'く', '焔', 'を', '斬', 'る', '妙', 'な', '剣').valid,
    '「速く焔を斬る妙な剣」が通らない (連用形 + 目的語 + 述語)');
  ok(E2('焔', 'を', '斬', 'る', '妙', 'な', '剣').valid,
    '「焔を斬る妙な剣」が通らない');
  // 接続詞どうしが直接隣れる並びだけは落ちる (直前の語に結べない = 宙に浮く)。
  ok(!E2('焔', 'する', 'の', '剣').valid, 'するの の連続が通ってしまう');
  // 同じ接続詞の 2 回目は不成立ではなく減点。
  const d2 = E2('火', 'の', '焔', 'の', '弾');
  ok(d2.valid && d2.naturalParts.some((p) => p.key === 'dupconn'), '「火の焔の弾」が減点つきで成立しない');
  ok(d2.natural < E2('火', 'の', '焔', '弾').natural + 0.55, '重複の減点が効いていない');
}

sec('接続詞は文を成立させない');
{
  const E2 = (...ws) => evaluate(ws.map((w) => ({ text: w })));
  let r = E2('の', 'い', 'な');
  ok(!r.valid, '接続詞だけの文が成立している');
  r = E2('火', 'の', 'の');
  ok(!r.valid, '実質語 1 つに接続詞を足しても成立している');
  r = E2('火', 'の', '球');
  ok(r.valid, '「火の球」が不成立');
  ok(r.segments.length === 3, `分割数 ${r.segments.length}`);
  // 合成できたぶんだけ文の力が上がる。
  const short = E2('火', '弾');
  const bound = E2('火', 'の', '弾');
  ok(bound.fx.power > short.fx.power, `文の力: ${short.fx.power} -> ${bound.fx.power}`);
  // 結べない接続詞 (宙に浮く) は文を壊す。「火の斬く弾」 ✗
  const float = E2('火', 'の', '斬', 'く', '弾');
  ok(!float.valid, '宙に浮く接続詞で成立してしまった');
  console.log(`  文の力 「火弾」=${short.fx.power.toFixed(2)} / 「火の弾」=${bound.fx.power.toFixed(2)} / 「火の斬く弾」= 不成文`);
}

sec('文が実際に読める形で作れること');
{
  const E2 = (...ws) => evaluate(ws.map((w) => ({ text: w })));
  const cases = [
    [['力', '刃', '火', '球'], true],
    [['志', '弾', '電', '矢'], true],
    [['火', 'の', '弾', '疾速'], true],
    [['力', '刃', '弾'], false],
    [['力', '弾', '刃'], false],
    [['力', 'の'], false],
    [['力'], false],
  ];
  for (const [ws, want] of cases) {
    const r = E2(...ws);
    ok(r.valid === want, `「${ws.join('')}」valid=${r.valid} (期待 ${want})`);
  }
}

sec('自然な文が不自然な文より弱くならないこと');
{
  // ランダムな文を生成して、自然さ（natural）が高いのに威力（power）が低い逆転が無いか確認
  const pool = Object.keys(WORDS).filter((w) => WORDS[w].cat !== 'connect' && w.length === 1);
  const E = (ws) => evaluate(ws.map((t) => ({ text: t })), { minContent: 2, tail: ws[ws.length - 1] });
  let violations = 0;
  let sample = 0;
  // 決定的な RNG（再現性のため）
  let seed = 0x9e3779b9;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 0xffffffff; };
  for (let i = 0; i < 3000; i++) {
    const la = 2 + Math.floor(rnd() * 3);
    const lb = 2 + Math.floor(rnd() * 3);
    const a = []; const b = [];
    for (let k = 0; k < la; k++) a.push(pool[Math.floor(rnd() * pool.length)]);
    for (let k = 0; k < lb; k++) b.push(pool[Math.floor(rnd() * pool.length)]);
    const ea = E(a); const eb = E(b);
    if (!ea.valid || !eb.valid) continue;
    sample++;
    // 自然さは熟語ボーナスを含めた総合で比べる（熟語は自然な文の一部）
    const effA = ea.natural * 0.38 + ea.phraseBonus;
    const effB = eb.natural * 0.38 + eb.phraseBonus;
    if (effA > effB + 1e-9 && ea.fx.power < eb.fx.power - 1e-9) {
      violations++;
      if (violations <= 3) console.log(`  逆転例: 「${ea.text}」 natural=${ea.natural.toFixed(2)} phrase=${ea.phraseBonus.toFixed(2)} power=${ea.fx.power.toFixed(2)} < 「${eb.text}」 natural=${eb.natural.toFixed(2)} phrase=${eb.phraseBonus.toFixed(2)} power=${eb.fx.power.toFixed(2)}`);
    }
  }
  console.log(`  チェック ${sample} 件 / 逆転 ${violations} 件`);
  ok(violations === 0, `自然なのに弱い文が ${violations} 件ある（power が natural に勝てていない）`);
}

console.log(`\n---- 合格 ${pass} / 不合格 ${fail} ----`);
process.exit(fail ? 1 : 0);
