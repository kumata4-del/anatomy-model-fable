// カタログ（window.ANATOMY_CATALOG）を扱いやすい形に展開し、検索・配色の補助関数を提供する。

/** 検索用の正規化: 全角/半角・大文字小文字・カタカナ/ひらがな・空白や中黒の違いを吸収する */
export function norm(s) {
  return (s || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/[\s・･,、。.\-‐－―()（）［］\[\]「」]/g, '');
}

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function hexToHsl(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  let h = 0, s = 0;
  if (mx !== mn) {
    const d = mx - mn;
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    if (mx === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  return [h, s, l];
}

function hslToHex(h, s, l) {
  const f = (p, q, t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  let r, g, b;
  if (s === 0) r = g = b = l;
  else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = f(p, q, h + 1 / 3);
    g = f(p, q, h);
    b = f(p, q, h - 1 / 3);
  }
  const to = (v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0');
  return '#' + to(r) + to(g) + to(b);
}

/** 同じカード内・同じ系統内でも隣り合う部位を見分けやすいよう、色相と明度をわずかにずらす */
function jitter(hex, key, amount) {
  const [h, s, l] = hexToHsl(hex);
  const k = hash(key);
  const a = ((k & 255) / 255 - 0.5) * 2;
  const b = (((k >> 8) & 255) / 255 - 0.5) * 2;
  const c = (((k >> 16) & 255) / 255 - 0.5) * 2;
  return hslToHex((h + a * 0.012 * amount + 1) % 1, Math.min(1, Math.max(0, s + b * 0.06 * amount)), Math.min(0.95, Math.max(0.08, l + c * 0.05 * amount)));
}

const ROUGHNESS = {
  skeletal: 0.78, muscular: 0.56, heart: 0.5, artery: 0.42, vein: 0.42, respiratory: 0.55, digestive: 0.5,
  urinary: 0.5, reproductive: 0.55, endocrine: 0.5, lymphoid: 0.5, nervous: 0.6, sensory: 0.45, integument: 0.72,
};

export const SIDE_LABEL = { L: '（左）', R: '（右）', '': '' };

export function buildData(catalog, manifest) {
  const systems = catalog.systems.map((s, i) => ({ ...s, index: i, cards: [], parts: [], groups: [] }));
  const sysById = new Map(systems.map((s) => [s.id, s]));

  const cards = catalog.cards.map((c, i) => ({
    index: i,
    id: c.id, ja: c.ja, kana: c.kana, en: c.en,
    sys: sysById.get(c.sys), group: c.group || '',
    color: c.color || sysById.get(c.sys).color,
    alpha: c.alpha || 1,
    summary: c.summary || '', role: c.role || [], detail: c.detail || [], clinic: c.clinic || [],
    relatedIds: c.related || [], nerveTags: c.nerves || [],
    parts: [], items: [], innervates: [],
  }));
  const cardById = new Map(cards.map((c) => [c.id, c]));

  const parts = [];
  const partById = new Map();
  for (const [id, ja, kana, en, side, ci, src] of catalog.parts) {
    if (!manifest.parts[id]) continue;
    const card = cards[ci];
    const p = { id, ja, kana, en, side: side || '', card, src, label: ja + SIDE_LABEL[side || ''], item: null, color: '' };
    parts.push(p);
    partById.set(id, p);
    card.parts.push(p);
    card.sys.parts.push(p);
  }

  // 「項目」= 同じカード内で同じ名前をもつ部位（左右一対など）をまとめたもの
  for (const c of cards) {
    const byName = new Map();
    for (const p of c.parts) {
      let it = byName.get(p.ja);
      if (!it) {
        it = { ja: p.ja, kana: p.kana, en: p.en.replace(/\b(left|right)\s+/i, ''), card: c, parts: [], key: c.id + '/' + p.ja };
        byName.set(p.ja, it);
        c.items.push(it);
      }
      it.parts.push(p);
      p.item = it;
    }
    const amount = c.items.length > 1 ? 1.6 : 1;
    for (const it of c.items) {
      const col = jitter(c.color, it.key, amount);
      for (const p of it.parts) p.color = col;
    }
    c.sys.cards.push(c);
  }

  // 系統 → グループ → カード
  for (const s of systems) {
    const gmap = new Map();
    for (const c of s.cards) {
      if (!gmap.has(c.group)) gmap.set(c.group, { name: c.group, sys: s, cards: [], key: s.id + '/' + c.group });
      gmap.get(c.group).cards.push(c);
    }
    s.groups = [...gmap.values()];
  }

  // 関連カード・神経支配の逆引き
  for (const c of cards) {
    c.related = c.relatedIds.map((id) => cardById.get(id)).filter(Boolean);
    c.nerveCards = c.nerveTags.map((t) => cardById.get('n-' + t)).filter(Boolean);
    for (const n of c.nerveCards) n.innervates.push(c);
  }

  // 検索インデックス
  const index = [];
  for (const c of cards) {
    index.push({ kind: 'card', card: c, item: null, keys: [norm(c.ja), norm(c.kana), norm(c.en), c.id.replace(/-/g, '')], text: null });
    for (const it of c.items) {
      if (it.ja === c.ja) continue;
      index.push({ kind: 'item', card: c, item: it, keys: [norm(it.ja), norm(it.kana), norm(it.en)], text: null });
    }
  }

  function search(query, limit = 60) {
    const q = norm(query);
    if (!q) return [];
    const scored = [];
    for (const e of index) {
      let best = 0;
      for (const k of e.keys) {
        if (!k) continue;
        if (k === q) best = Math.max(best, 100);
        else if (k.startsWith(q)) best = Math.max(best, 70 - Math.min(20, k.length - q.length));
        else if (k.includes(q)) best = Math.max(best, 40 - Math.min(20, k.length - q.length));
      }
      if (best) scored.push({ e, score: best + (e.kind === 'card' ? 3 : 0) });
    }
    scored.sort((a, b) => b.score - a.score || a.e.card.index - b.e.card.index);
    const out = scored.slice(0, limit).map((s) => ({ kind: s.e.kind, card: s.e.card, item: s.e.item, where: '' }));
    // 名前で十分に見つからなければ、解説文の全文からも探す（2 文字以上）
    if (out.length < limit && q.length >= 2) {
      const seen = new Set(out.filter((o) => o.kind === 'card').map((o) => o.card));
      for (const c of cards) {
        if (seen.has(c)) continue;
        if (!c._text) c._text = norm([c.summary, c.role.join(' '), c.detail.map((d) => d[0] + d[1]).join(' '), c.clinic.join(' ')].join(' '));
        if (c._text.includes(q)) {
          out.push({ kind: 'card', card: c, item: null, where: '解説文' });
          if (out.length >= limit) break;
        }
      }
    }
    return out;
  }

  const styleOf = (id) => {
    const p = partById.get(id);
    return { color: p.color, roughness: ROUGHNESS[p.card.sys.id] ?? 0.6, alpha: p.card.alpha };
  };

  return { systems, sysById, cards, cardById, parts, partById, search, styleOf };
}
