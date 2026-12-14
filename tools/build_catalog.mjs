// content/*.txt（解説カードと部位名の定義）+ build/raw/parts.json → app/data/catalog.js
//
// content の書式（1 ファイル = 複数カード）:
//   # コメント
//   @@ sys=skeletal; group=頭蓋骨; color=#e9dfc8     … 以降のカードの既定値
//   == card-id | 日本語名 | よみ | English name      … カード開始
//   概要: 文章
//   役割: 箇条 / 箇条 / 箇条
//   任意のキー: 値                                    … 「詳細」表の 1 行になる
//   神経: 腋窩神経（C5・C6） {axillary}                … {} 内は神経タグ（神経支配ビュー・クイズ用）
//   臨床: 箇条 / 箇条
//   関連: card-id, card-id
//   色: #rrggbb
//   部位: english base name | 日本語名 | よみ          … BodyParts3D の部位（左右は自動）。名称省略時はカード名
//   部位*: {ord} rib | 第{n}肋骨 | だい{nk}ろっこつ | 1-12   … 連番展開
//   除外: english base name                           … 収録しない部位
//   部位名の前に「L:」「R:」を付けると片側だけを指す（左右で別の臓器になる心臓・肝など）。
//   @@ に side=none を書くと、その区画の部位には（左）（右）の自動表示を付けない。
//
// 実行: node tools/build_catalog.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONTENT = path.join(ROOT, 'content');
const OUT = path.join(ROOT, 'app', 'data');

export const SYSTEMS = [
  { id: 'skeletal', ja: '骨格系', en: 'Skeletal system', color: '#e9dfc8', desc: '骨・軟骨・靱帯' },
  { id: 'muscular', ja: '筋系', en: 'Muscular system', color: '#b5483e', desc: '骨格筋・腱' },
  { id: 'heart', ja: '心臓', en: 'Heart', color: '#b23a3a', desc: '心臓壁・弁・冠血管' },
  { id: 'artery', ja: '動脈', en: 'Arteries', color: '#d7392c', desc: '体循環・肺循環の動脈' },
  { id: 'vein', ja: '静脈', en: 'Veins', color: '#3d64c6', desc: '体循環・門脈系・肺の静脈' },
  { id: 'respiratory', ja: '呼吸器系', en: 'Respiratory system', color: '#d9a5a0', desc: '鼻・喉頭・気管・肺' },
  { id: 'digestive', ja: '消化器系', en: 'Digestive system', color: '#d6a27c', desc: '口腔〜肛門、肝・胆・膵' },
  { id: 'urinary', ja: '泌尿器系', en: 'Urinary system', color: '#a8604c', desc: '腎・尿管・膀胱・尿道' },
  { id: 'reproductive', ja: '生殖器系', en: 'Reproductive system', color: '#cf93a4', desc: '男性生殖器' },
  { id: 'endocrine', ja: '内分泌系', en: 'Endocrine system', color: '#d9a441', desc: '下垂体・甲状腺・副腎など' },
  { id: 'lymphoid', ja: 'リンパ・免疫系', en: 'Lymphoid system', color: '#8a5a7c', desc: '脾臓・胸腺' },
  { id: 'nervous', ja: '神経系', en: 'Nervous system', color: '#e2c8b0', desc: '脳・脳室・脳神経' },
  { id: 'sensory', ja: '感覚器', en: 'Sense organs', color: '#cfd6dc', desc: '眼・耳' },
  { id: 'integument', ja: '外皮', en: 'Integument', color: '#e2b497', desc: '皮膚・毛' },
  { id: 'reference', ja: '神経支配（解説のみ）', en: 'Nerve reference', color: '#e8d25a', desc: '3D 形状のない解説カード' },
];

const ORD = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth'];
const NUM_KANA = ['', 'いち', 'に', 'さん', 'よん', 'ご', 'ろく', 'なな', 'はち', 'きゅう', 'じゅう', 'じゅういち', 'じゅうに'];

export function baseName(en) {
  return en.toLowerCase().replace(/\b(left|right)\b/g, '').replace(/\s+/g, ' ').trim().replace(/ of$/, '');
}

// 「L:name」「R:name」は片側だけを指す → キーは "name|L" / "name|R"
function partKey(en) {
  const m = en.match(/^([LR]):\s*(.*)$/);
  return m ? baseName(m[2]) + '|' + m[1] : baseName(en);
}

function parseRange(s) {
  const out = [];
  for (const tok of s.split(',')) {
    const m = tok.trim().match(/^(\d+)-(\d+)$/);
    if (m) for (let i = +m[1]; i <= +m[2]; i++) out.push(i);
    else if (tok.trim()) out.push(+tok.trim());
  }
  return out;
}

function parseContent() {
  const files = fs.readdirSync(CONTENT).filter((f) => f.endsWith('.txt')).sort();
  const cards = [];
  const partMap = new Map(); // base -> {card, ja, kana, file, line}
  const excluded = new Set();
  const errors = [];
  for (const file of files) {
    const lines = fs.readFileSync(path.join(CONTENT, file), 'utf8').replace(/^﻿/, '').split(/\r?\n/);
    let defaults = { sys: 'skeletal', group: '', color: '', side: '' };
    let card = null;
    let lastKey = null;
    const err = (i, msg) => errors.push(`${file}:${i + 1}: ${msg}`);
    const addPart = (i, en, ja, kana) => {
      const b = partKey(en);
      if (partMap.has(b)) return err(i, `部位が重複: ${b}（${partMap.get(b).file}）`);
      partMap.set(b, { card: card.id, ja: ja || card.ja, kana: kana || card.kana, file, line: i + 1, noSide: card.noSide || /\|[LR]$/.test(b) });
    };
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      if (!raw.trim() || raw.startsWith('#')) continue;
      if (raw.startsWith('@@')) {
        for (const kv of raw.slice(2).split(';')) {
          const m = kv.trim().match(/^(\w+)=(.*)$/);
          if (m) defaults[m[1]] = m[2].trim();
        }
        card = null;
        continue;
      }
      if (raw.startsWith('==')) {
        const f = raw.slice(2).split('|').map((s) => s.trim());
        if (f.length < 4) { err(i, 'カード見出しは「== id | 日本語 | よみ | English」'); continue; }
        card = {
          id: f[0], ja: f[1], kana: f[2], en: f[3], sys: defaults.sys, group: defaults.group,
          color: defaults.color || '', noSide: defaults.side === 'none', summary: '', role: [], detail: [], clinic: [], related: [], nerves: [],
        };
        if (cards.some((c) => c.id === card.id)) err(i, `カード ID が重複: ${card.id}`);
        if (!SYSTEMS.some((s) => s.id === card.sys)) err(i, `未知の系統: ${card.sys}`);
        cards.push(card);
        lastKey = null;
        continue;
      }
      if (/^\s{2,}\S/.test(raw) && card && lastKey) {
        // 継続行
        lastKey(raw.trim());
        continue;
      }
      const m = raw.match(/^([^:：]{1,24})[:：]\s*(.*)$/);
      if (!m || !card) { err(i, '解釈できない行: ' + raw.slice(0, 40)); continue; }
      const key = m[1].trim();
      let val = m[2].trim();
      lastKey = null;
      if (key === '概要') { card.summary = val; lastKey = (t) => { card.summary += t; }; }
      else if (key === '役割') card.role.push(...val.split(' / ').map((s) => s.trim()).filter(Boolean));
      else if (key === '臨床') card.clinic.push(...val.split(' / ').map((s) => s.trim()).filter(Boolean));
      else if (key === '関連') card.related.push(...val.split(',').map((s) => s.trim()).filter(Boolean));
      else if (key === '色') card.color = val;
      else if (key === '不透明度') card.alpha = parseFloat(val);
      else if (key === '部位') {
        for (const ent of val.split(';;')) {
          const f = ent.split('|').map((s) => s.trim());
          if (f[0]) addPart(i, f[0], f[1], f[2]);
        }
      } else if (key === '部位*') {
        const f = val.split('|').map((s) => s.trim());
        if (f.length < 4) { err(i, '部位* は「英語パターン | 日本語 | よみ | 範囲」'); continue; }
        for (const n of parseRange(f[3])) {
          const sub = (t) => t.replaceAll('{ord}', ORD[n]).replaceAll('{n}', String(n)).replaceAll('{nk}', NUM_KANA[n]);
          addPart(i, sub(f[0]), sub(f[1]), sub(f[2]));
        }
      } else if (key === '除外') {
        for (const ent of val.split(';;')) if (ent.trim()) excluded.add(partKey(ent.trim()));
      } else {
        if (key === '神経') {
          const t = val.match(/\{([^}]*)\}\s*$/);
          if (t) {
            card.nerves.push(...t[1].split(',').map((s) => s.trim()).filter(Boolean));
            val = val.replace(/\s*\{[^}]*\}\s*$/, '');
          }
        }
        const row = [key, val];
        card.detail.push(row);
        lastKey = (t) => { row[1] += t; };
      }
    }
  }
  return { cards, partMap, excluded, errors };
}

function main() {
  const { cards, partMap, excluded, errors } = parseContent();
  const rawParts = JSON.parse(fs.readFileSync(path.join(ROOT, 'build', 'raw', 'parts.json'), 'utf8'));
  const cardIndex = new Map(cards.map((c, i) => [c.id, i]));
  const warn = [];

  // 部位 → カードの対応付け
  const parts = [];
  const missing = new Map();
  const usedBases = new Set();
  for (const p of rawParts) {
    const b = baseName(p.en);
    const bs = b + '|' + p.side;
    if (excluded.has(bs)) { usedBases.add(bs); continue; }
    if (excluded.has(b)) { usedBases.add(b); continue; }
    const m = partMap.get(bs) || partMap.get(b);
    if (!m) { missing.set(b, (missing.get(b) || '') + (p.side || '-')); continue; }
    usedBases.add(partMap.has(bs) ? bs : b);
    parts.push({ id: p.id, ja: m.ja, kana: m.kana, en: p.en, side: m.noSide ? '' : p.side, card: cardIndex.get(m.card), src: p.src });
  }
  for (const b of partMap.keys()) if (!usedBases.has(b)) warn.push(`部位名がデータに存在しない: "${b}" (${partMap.get(b).file}:${partMap.get(b).line})`);
  for (const b of excluded) if (!usedBases.has(b)) warn.push(`除外指定がデータに存在しない: "${b}"`);

  // 検証
  for (const c of cards) {
    for (const r of c.related) if (!cardIndex.has(r)) errors.push(`カード ${c.id}: 関連先が存在しない: ${r}`);
    if (!c.summary) warn.push(`カード ${c.id}: 概要がない`);
    if (!c.role.length) warn.push(`カード ${c.id}: 役割がない`);
    if (!/^[぀-ヿー・\s（）()0-9A-Za-z、]+$/.test(c.kana)) warn.push(`カード ${c.id}: よみに仮名以外: ${c.kana}`);
  }
  const nerveIds = new Set(cards.filter((c) => c.sys === 'reference').map((c) => c.id));
  for (const c of cards) for (const n of c.nerves) if (!nerveIds.has('n-' + n)) warn.push(`カード ${c.id}: 神経タグ ${n} の解説カード (n-${n}) がない`);
  const cardHasPart = new Set(parts.map((p) => p.card));
  for (const [i, c] of cards.entries()) if (!cardHasPart.has(i) && c.sys !== 'reference') warn.push(`カード ${c.id}: 対応する 3D 部位がない`);

  // 書き出し（系統→カード順に並べ、メッシュの読み込み順もこれに合わせる）
  const sysOrder = new Map(SYSTEMS.map((s, i) => [s.id, i]));
  parts.sort((a, b) => (sysOrder.get(cards[a.card].sys) - sysOrder.get(cards[b.card].sys)) || (a.card - b.card) || a.en.localeCompare(b.en));
  const catalog = {
    systems: SYSTEMS,
    cards: cards.map((c) => ({
      id: c.id, ja: c.ja, kana: c.kana, en: c.en, sys: c.sys, group: c.group, color: c.color || undefined,
      summary: c.summary, role: c.role, detail: c.detail, clinic: c.clinic, related: c.related,
      nerves: c.nerves.length ? c.nerves : undefined,
      alpha: c.alpha && c.alpha < 1 ? c.alpha : undefined,
    })),
    parts: parts.map((p) => [p.id, p.ja, p.kana, p.en, p.side, p.card, p.src === '4.0' ? 0 : p.src === '3.0w' ? 1 : 2]),
  };
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'catalog.js'), `window.ANATOMY_CATALOG=${JSON.stringify(catalog)};\n`);
  fs.mkdirSync(path.join(ROOT, 'build'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'build', 'part-order.json'), JSON.stringify(parts.map((p) => p.id)));

  const bySys = {};
  for (const p of parts) bySys[cards[p.card].sys] = (bySys[cards[p.card].sys] || 0) + 1;
  console.log(`cards ${cards.length}  parts ${parts.length}/${rawParts.length}  missing base names ${missing.size}`);
  console.log('parts by system:', JSON.stringify(bySys));
  const chars = cards.reduce((n, c) => n + c.summary.length + c.role.join('').length + c.detail.map((d) => d[1]).join('').length + c.clinic.join('').length, 0);
  console.log(`content chars ${chars}`);
  if (missing.size) {
    const list = [...missing.entries()].map(([b, s]) => b + (/^(LR|RL)$/.test(s) ? '' : `[${s}]`));
    fs.writeFileSync(path.join(ROOT, 'build', 'missing-names.txt'), list.join('\n'));
    if (process.argv.includes('--missing')) console.log('MISSING:\n' + list.join(' | '));
  }
  if (warn.length && !process.argv.includes('--quiet')) console.log('WARN:\n  ' + warn.slice(0, 80).join('\n  '));
  if (errors.length) {
    console.log('ERROR:\n  ' + errors.join('\n  '));
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
