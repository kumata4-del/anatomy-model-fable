// 文字列テンプレートで UI を組み立てるための小さな補助関数群。

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
}

export function fmt(n) {
  return Number(n).toLocaleString('ja-JP');
}

/** 「見出し：説明」の形の文は、見出し部分を強調して拾い読みしやすくする */
export function leadIn(text) {
  const m = String(text).match(/^([^：。]{1,30})：([\s\S]+)$/);
  if (!m) return esc(text);
  return `<b>${esc(m[1])}</b>：${esc(m[2])}`;
}

/** 詳細欄の値。「A：…／B：…」のように並列された値は箇条書きにする */
export function richValue(v) {
  const segs = String(v).split('／').map((s) => s.trim()).filter(Boolean);
  if (segs.length >= 2) {
    const led = segs.filter((s) => /^[^：。]{1,30}：/.test(s)).length;
    if (led >= Math.ceil(segs.length * 0.6)) return `<ul class="sub">${segs.map((s) => `<li>${leadIn(s)}</li>`).join('')}</ul>`;
  }
  return leadIn(v);
}

const PATHS = {
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M3 3l18 18"/><path d="M10.6 5.1A9.7 9.7 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.5 6.6A17.3 17.3 0 0 0 2 12s3.6 7 10 7a9.6 9.6 0 0 0 4.3-1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  focus: '<circle cx="12" cy="12" r="3"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>',
  xray: '<rect x="3" y="3" width="18" height="18" rx="3" stroke-dasharray="3 3"/><circle cx="12" cy="12" r="4"/>',
  isolate: '<circle cx="12" cy="12" r="4"/><path d="M3 8V5a2 2 0 0 1 2-2h3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3"/>',
  home: '<path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v9.5h13V10"/>',
  clip: '<path d="M4 20 20 4"/><path d="M4 4h7v7H4z" stroke-dasharray="2.5 2.5"/><path d="M13 13h7v7h-7z"/>',
  camera: '<path d="M4 8h3l1.5-2.5h7L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z"/><circle cx="12" cy="13.5" r="3.5"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.3a2.6 2.6 0 0 1 5 .9c0 1.8-2.5 2.2-2.5 4"/><path d="M12 17.3v.2"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 13 9 5 9-5"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M14.5 4v16"/>',
  flip: '<path d="M12 3v18"/><path d="M8 7 4 12l4 5V7Z"/><path d="m16 7 4 5-4 5V7Z" stroke-dasharray="2.5 2.5"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  cross: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  next: '<path d="M5 12h14M13 6l6 6-6 6"/>',
};

export function icon(name) {
  return `<svg class="ic" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name] || ''}</svg>`;
}

export function shuffle(arr, rnd = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
