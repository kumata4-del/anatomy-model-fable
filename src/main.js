// 人体模型（3D 解剖アトラス）のアプリ本体。状態管理と UI を担当する。
import { Viewer } from './viewer.js';
import { buildData } from './data.js';
import { createQuiz } from './quiz.js';
import { esc, icon, leadIn, richValue, fmt } from './dom.js';

const $ = (id) => document.getElementById(id);
const store = {
  get(key, fallback) {
    try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* file:// で保存できない環境では黙って諦める */ }
  },
};

const PRESETS = [
  { id: 'standard', label: '標準', title: '皮膚以外のすべての系統', on: ['skeletal', 'muscular', 'heart', 'artery', 'vein', 'respiratory', 'digestive', 'urinary', 'reproductive', 'endocrine', 'lymphoid', 'nervous', 'sensory'] },
  { id: 'skeleton', label: '骨格', title: '骨・軟骨・靱帯', on: ['skeletal'] },
  { id: 'musculo', label: '筋と骨格', title: '骨格系と筋系', on: ['skeletal', 'muscular'] },
  { id: 'circ', label: '循環器', title: '心臓・動脈・静脈（骨格は薄く表示）', on: ['heart', 'artery', 'vein'], ghost: { skeletal: 0.16 } },
  { id: 'viscera', label: '内臓', title: '呼吸器・消化器・泌尿器・生殖器・内分泌・リンパ・心臓（骨格は薄く表示）', on: ['heart', 'respiratory', 'digestive', 'urinary', 'reproductive', 'endocrine', 'lymphoid'], ghost: { skeletal: 0.16 } },
  { id: 'neuro', label: '脳と感覚器', title: '神経系と感覚器（骨格は薄く表示）', on: ['nervous', 'sensory'], ghost: { skeletal: 0.16 } },
  { id: 'surface', label: '体表', title: '皮膚と毛', on: ['integument'] },
  { id: 'landmark', label: '体表と骨格', title: '皮膚を半透明にして骨格を透かす（体表からの骨の位置）', on: ['skeletal'], ghost: { integument: 0.3 } },
];

function boot() {
  const manifest = window.ANATOMY_MESH_MANIFEST;
  const catalog = window.ANATOMY_CATALOG;
  if (!manifest || !catalog) {
    fatal('データファイル（app/data/）を読み込めませんでした。フォルダごと移動・解凍されているか確認してください。');
    return;
  }
  const data = buildData(catalog, manifest);
  let viewer;
  try {
    viewer = new Viewer($('viewport'), { styleOf: data.styleOf });
  } catch (e) {
    fatal('3D 表示（WebGL）を初期化できませんでした。Chrome か Edge の最新版で開き、ハードウェア アクセラレーションを有効にしてください。');
    console.error(e);
    return;
  }
  const params = new URLSearchParams(location.search);
  const testMode = params.has('test');

  // ------------------------------------------------------------------ 状態
  const state = {
    mode: 'study',
    layers: {},
    hidden: new Set(),
    isolate: null,
    sel: [],
    primary: null,
    card: null,
    xray: false,
    autoXray: false,
    clip: { axis: null, t: 0.5, flip: false },
    expanded: new Set(),
    ready: false,
  };
  // 起動時はいつも「標準」（皮膚以外のすべて）から始める
  for (const s of data.systems) {
    if (s.id === 'reference') continue;
    state.layers[s.id] = { on: s.id !== 'integument', opacity: 1 };
  }
  const ui = testMode ? {} : store.get('anatomy.ui.v1', {});
  const appEl = $('app');
  const narrow = () => window.innerWidth < 1080;
  if (ui.left === false || narrow()) appEl.classList.add('left-closed');
  if (ui.right === false) appEl.classList.add('right-closed');

  const app = { data, viewer, state, testMode };
  window.app = app;
  window.viewer = viewer;

  // ------------------------------------------------------------------ 表示制御
  function isShown(p) {
    if (state.isolate) return state.isolate.has(p.id);
    const l = state.layers[p.card.sys.id];
    return !!l && l.on && !state.hidden.has(p.id);
  }

  function applyVisibility() {
    const on = [];
    const off = [];
    for (const p of data.parts) (isShown(p) ? on : off).push(p.id);
    viewer.setShown(off, false);
    viewer.setShown(on, true);
    $('shown-count').textContent = `${fmt(on.length)} / ${fmt(data.parts.length)} 部位を表示中`;
    return on.length;
  }

  function applyOpacity(sysId) {
    const s = data.sysById.get(sysId);
    viewer.setLayerOpacity(s.parts.map((p) => p.id), state.layers[sysId].opacity);
  }

  function saveLayers() { /* レイヤーの状態は保存しない（開くたびに全身の標準表示から始める） */ }

  function setLayer(sysId, on) {
    state.layers[sysId].on = on;
    if (on && state.isolate) state.isolate = null;
    applyVisibility();
    saveLayers();
    renderTree();
    updateToolbar();
  }

  function applyPreset(preset) {
    for (const id of Object.keys(state.layers)) {
      const isOn = preset.on.includes(id);
      const ghost = preset.ghost ? preset.ghost[id] : 0;
      state.layers[id].on = isOn || !!ghost;
      state.layers[id].opacity = ghost || 1;
      applyOpacity(id);
    }
    state.hidden.clear();
    state.isolate = null;
    applyVisibility();
    saveLayers();
    renderTree();
    updateToolbar();
    const ids = data.parts.filter((p) => preset.on.includes(p.card.sys.id)).map((p) => p.id);
    viewer.setView('front', preset.id === 'neuro' ? ids : null);
    toast(`表示プリセット：${preset.label}`);
  }

  /** リストや検索から選んだ部位が見えるように、レイヤー・個別非表示・単独表示を調整する */
  function ensureVisible(parts) {
    const turnedOn = [];
    for (const p of parts) {
      const l = state.layers[p.card.sys.id];
      if (state.isolate) state.isolate.add(p.id);
      if (!l.on) { l.on = true; turnedOn.push(p.card.sys.ja); }
      state.hidden.delete(p.id);
    }
    if (turnedOn.length) {
      toast(`「${[...new Set(turnedOn)].join('・')}」を表示しました`);
      saveLayers();
    }
    applyVisibility();
  }

  function hideSelection() {
    if (!state.sel.length) return toast('非表示にする部位を選択してください');
    const n = state.sel.length;
    for (const id of state.sel) {
      state.hidden.add(id);
      if (state.isolate) state.isolate.delete(id);
    }
    const label = selectionTitle();
    clearSelection({ keepPanel: false });
    applyVisibility();
    renderTree();
    updateToolbar();
    toast(`${label}${n > 1 ? `（${n} 部位）` : ''}を非表示にしました　A：すべて表示`);
  }

  function toggleIsolate() {
    if (state.isolate) {
      state.isolate = null;
      toast('単独表示を解除しました');
    } else {
      if (!state.sel.length) return toast('単独表示にする部位を選択してください');
      state.isolate = new Set(state.sel);
      if (state.xray) setXray(false);
      viewer.focus(state.sel, { margin: 1.7 });
      toast('選択した部位だけを表示しています　I：解除');
    }
    applyVisibility();
    renderTree();
    updateToolbar();
  }

  function showAll() {
    state.hidden.clear();
    state.isolate = null;
    applyVisibility();
    renderTree();
    updateToolbar();
    toast('個別の非表示と単独表示を解除しました');
  }

  function setXray(on, auto = false) {
    state.xray = on;
    state.autoXray = on && auto;
    viewer.setXray(on);
    updateToolbar();
  }

  function setClip(patch) {
    Object.assign(state.clip, patch);
    viewer.setClip(state.clip.axis, state.clip.t, state.clip.flip);
    renderClip();
    updateToolbar();
  }

  // ------------------------------------------------------------------ 選択
  function selectionTitle() {
    if (!state.sel.length || !state.primary) return state.card ? state.card.ja : '';
    if (state.card && state.card.sys.id === 'reference') return state.card.ja;
    const first = data.partById.get(state.primary);
    if (state.sel.length === 1) return first.label;
    const set = new Set(state.sel);
    const sameItem = first.item.parts.length === set.size && first.item.parts.every((p) => set.has(p.id));
    if (sameItem) return first.item.ja;
    const c = first.card;
    if (c.parts.length === set.size && c.parts.every((p) => set.has(p.id))) return c.ja;
    return `${first.label} ほか ${set.size - 1} 部位`;
  }

  /**
   * @param {string[]} ids
   * @param {{primary?:string, source?:'3d'|'list', focus?:boolean, card?:object}} opt
   */
  function selectParts(ids, opt = {}) {
    ids = ids.filter((id) => data.partById.has(id));
    if (!ids.length) return clearSelection();
    const primary = opt.primary && ids.includes(opt.primary) ? opt.primary : ids[0];
    state.sel = ids;
    state.primary = primary;
    state.card = opt.card || data.partById.get(primary).card;
    if (opt.source === 'list') {
      ensureVisible(ids.map((id) => data.partById.get(id)));
      if (!state.xray && !state.isolate) setXray(true, true);
    }
    viewer.setSelection(ids, opt.source === '3d' && ids.length > 1 ? primary : null);
    // 一覧・検索から選んだときは、小さな部位でも周囲（どこにあるか）が分かる距離で止める。さらに寄るのは「寄る」（F）。
    if (opt.source === 'list' || opt.focus) viewer.focus(ids, { margin: ids.length > 40 ? 1.25 : 1.9, minRadius: 0.06 });
    revealInTree(state.card, data.partById.get(primary).item);
    renderPanel();
    renderTree();
    updateToolbar();
    updateHash();
    if (narrow() && opt.source === '3d') appEl.classList.remove('right-closed');
  }

  function selectItem(item, source = 'list') {
    selectParts(item.parts.map((p) => p.id), { source });
  }

  function selectCard(card, source = 'list') {
    if (!card.parts.length) {
      // 3D 形状のない解説カード（神経）
      state.sel = [];
      state.primary = null;
      state.card = card;
      viewer.setSelection([]);
      if (state.autoXray) setXray(false);
      revealInTree(card, null);
      renderPanel();
      renderTree();
      updateToolbar();
      updateHash();
      return;
    }
    selectParts(card.parts.map((p) => p.id), { source, card });
  }

  function clearSelection({ keepPanel = false } = {}) {
    state.sel = [];
    state.primary = null;
    if (!keepPanel) state.card = null;
    viewer.setSelection([]);
    if (state.autoXray) setXray(false);
    renderPanel();
    renderTree();
    updateToolbar();
    updateHash();
  }

  function highlightInnervated(card) {
    const parts = card.innervates.flatMap((c) => c.parts);
    if (!parts.length) return;
    ensureVisible(parts);
    state.sel = parts.map((p) => p.id);
    state.primary = state.sel[0];
    state.card = card;
    viewer.setSelection(state.sel, null);
    if (!state.xray) setXray(true, true);
    viewer.focus(state.sel, { margin: 1.25 });
    renderPanel();
    renderTree();
    updateToolbar();
    toast(`${card.ja} が支配する ${card.innervates.length} 項目（${parts.length} 部位）を強調表示しています`);
  }

  function updateHash() {
    if (testMode) return;
    let h = '';
    if (state.primary) h = '#p=' + encodeURIComponent(state.primary);
    else if (state.card) h = '#c=' + encodeURIComponent(state.card.id);
    try { history.replaceState(null, '', location.pathname + location.search + h); } catch { /* file:// でも通常は動く */ }
  }

  function applyHash() {
    const m = location.hash.match(/^#([pc])=(.+)$/);
    if (!m) return false;
    const v = decodeURIComponent(m[2]);
    if (m[1] === 'p' && data.partById.has(v)) { selectParts([v], { source: 'list' }); return true; }
    if (m[1] === 'c' && data.cardById.has(v)) { selectCard(data.cardById.get(v)); return true; }
    return false;
  }

  // ------------------------------------------------------------------ ツリー
  const treeEl = $('tree');

  function revealInTree(card, item) {
    state.expanded.add(card.sys.id);
    state.expanded.add(card.sys.id + '/' + card.group);
    if (item && card.items.length > 1) state.expanded.add('card:' + card.id);
    state._scrollTo = item && card.items.length > 1 && item.ja !== card.ja ? 'item:' + item.key : 'card:' + card.id;
  }

  function cardVisibility(card) {
    let shown = 0;
    for (const p of card.parts) if (isShown(p)) shown++;
    return shown === 0 ? 'none' : shown === card.parts.length ? 'all' : 'some';
  }

  function renderTree() {
    const selSet = new Set(state.sel);
    const selItems = new Set();
    for (const id of state.sel) selItems.add(data.partById.get(id).item);
    let html = '';
    for (const s of data.systems) {
      const isRef = s.id === 'reference';
      const open = state.expanded.has(s.id);
      const layer = state.layers[s.id];
      html += `<div class="tnode tsys${open ? ' open' : ''}${!isRef && !layer.on ? ' off' : ''}">`;
      html += `<div class="trow" role="treeitem" aria-expanded="${open}" data-act="toggle" data-key="${esc(s.id)}" tabindex="0">`
        + `<span class="caret"></span><span class="dot" style="background:${s.color}"></span>`
        + `<span class="tlabel">${esc(s.ja)}</span>`
        + `<span class="tcount">${isRef ? s.cards.length : fmt(s.parts.length)}</span>`
        + (isRef ? '<span class="eye-spacer"></span>' : `<button type="button" class="eye" data-act="layer" data-sys="${esc(s.id)}" aria-pressed="${layer.on}" title="${esc(s.ja)}の表示／非表示" aria-label="${esc(s.ja)}の表示／非表示">${icon(layer.on ? 'eye' : 'eyeOff')}</button>`)
        + '</div>';
      if (open) {
        html += '<div class="tchildren">';
        if (!isRef) {
          const pct = Math.round(layer.opacity * 100);
          html += `<label class="opacity-row"><span>不透明度</span><input type="range" min="5" max="100" step="5" value="${pct}" data-act="opacity" data-sys="${esc(s.id)}" aria-label="${esc(s.ja)}の不透明度"><output>${pct}%</output></label>`;
        } else {
          html += '<div class="tnote">3D 形状のない解説カードです。開くと、その神経が支配する構造を 3D 上で強調表示できます。</div>';
        }
        for (const g of s.groups) {
          const gopen = state.expanded.has(g.key);
          html += `<div class="tnode tgroup${gopen ? ' open' : ''}">`
            + `<div class="trow" role="treeitem" aria-expanded="${gopen}" data-act="toggle" data-key="${esc(g.key)}" tabindex="0"><span class="caret"></span><span class="tlabel">${esc(g.name || 'その他')}</span><span class="tcount">${g.cards.length}</span></div>`;
          if (gopen) {
            html += '<div class="tchildren">';
            for (const c of g.cards) {
              const multi = c.items.length > 1;
              const copen = multi && state.expanded.has('card:' + c.id);
              const active = state.card === c;
              const vis = c.parts.length ? cardVisibility(c) : 'all';
              html += `<div class="tnode tcard${copen ? ' open' : ''}">`
                + `<div class="trow${active ? ' active' : ''}${vis === 'none' ? ' dim' : ''}" role="treeitem" data-row="card:${esc(c.id)}">`
                + (multi ? `<button type="button" class="caret-btn" data-act="toggle" data-key="card:${esc(c.id)}" aria-label="部位の一覧を開閉"><span class="caret"></span></button>` : '<span class="caret-spacer"></span>')
                + `<button type="button" class="tlink" data-act="card" data-card="${esc(c.id)}">${esc(c.ja)}</button>`
                + (multi ? `<span class="tcount">${c.items.length}</span>` : '')
                + (c.parts.length ? `<button type="button" class="eye small" data-act="cardvis" data-card="${esc(c.id)}" aria-pressed="${vis !== 'none'}" title="この構造の表示／非表示" aria-label="${esc(c.ja)}の表示／非表示">${icon(vis === 'none' ? 'eyeOff' : 'eye')}</button>` : '')
                + '</div>';
              if (copen) {
                html += '<div class="tchildren">';
                for (const it of c.items) {
                  const iactive = selItems.has(it) && it.parts.some((p) => selSet.has(p.id));
                  const sides = it.parts.map((p) => p.side).filter(Boolean).sort().join('');
                  html += `<div class="trow titem${iactive ? ' active' : ''}" role="treeitem" data-row="item:${esc(it.key)}"><span class="caret-spacer"></span>`
                    + `<button type="button" class="tlink" data-act="item" data-card="${esc(c.id)}" data-item="${esc(it.ja)}">${esc(it.ja)}</button>`
                    + (sides === 'LR' ? '<span class="badge">左右</span>' : sides === 'L' ? '<span class="badge">左</span>' : sides === 'R' ? '<span class="badge">右</span>' : '')
                    + '</div>';
                }
                html += '</div>';
              }
              html += '</div>';
            }
            html += '</div>';
          }
          html += '</div>';
        }
        html += '</div>';
      }
      html += '</div>';
    }
    const top = treeEl.scrollTop;
    treeEl.innerHTML = html;
    treeEl.scrollTop = top;
    if (state._scrollTo) {
      const row = treeEl.querySelector(`[data-row="${CSS.escape(state._scrollTo)}"]`);
      state._scrollTo = null;
      if (row) row.scrollIntoView({ block: 'nearest' });
    }
  }

  treeEl.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]');
    if (!t || !treeEl.contains(t)) return;
    const act = t.dataset.act;
    if (act === 'opacity') return;
    if (act === 'layer') {
      e.stopPropagation();
      setLayer(t.dataset.sys, !state.layers[t.dataset.sys].on);
    } else if (act === 'toggle') {
      const k = t.dataset.key;
      if (state.expanded.has(k)) state.expanded.delete(k); else state.expanded.add(k);
      renderTree();
    } else if (act === 'card') {
      selectCard(data.cardById.get(t.dataset.card));
    } else if (act === 'item') {
      const c = data.cardById.get(t.dataset.card);
      const it = c.items.find((i) => i.ja === t.dataset.item);
      if (it) selectItem(it);
    } else if (act === 'cardvis') {
      const c = data.cardById.get(t.dataset.card);
      const vis = cardVisibility(c);
      if (vis === 'none') ensureVisible(c.parts);
      else for (const p of c.parts) { state.hidden.add(p.id); if (state.isolate) state.isolate.delete(p.id); }
      applyVisibility();
      renderTree();
      updateToolbar();
    }
  });
  treeEl.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.trow[data-act="toggle"]')) {
      e.preventDefault();
      e.target.click();
    }
  });
  treeEl.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.act !== 'opacity') return;
    const sysId = t.dataset.sys;
    state.layers[sysId].opacity = +t.value / 100;
    t.nextElementSibling.textContent = t.value + '%';
    applyOpacity(sysId);
  });
  treeEl.addEventListener('change', (e) => { if (e.target.dataset.act === 'opacity') saveLayers(); });

  // プリセット
  $('presets').innerHTML = PRESETS.map((p) => `<button type="button" class="chip" data-preset="${p.id}" title="${esc(p.title)}">${esc(p.label)}</button>`).join('');
  $('presets').addEventListener('click', (e) => {
    const b = e.target.closest('[data-preset]');
    if (b) applyPreset(PRESETS.find((p) => p.id === b.dataset.preset));
  });

  // ------------------------------------------------------------------ 解説パネル
  const panelEl = $('panel');

  function chipFor(card) {
    return `<button type="button" class="chip link" data-act="card" data-card="${esc(card.id)}"><span class="dot" style="background:${card.sys.color}"></span>${esc(card.ja)}</button>`;
  }

  function renderWelcome() {
    const nRef = data.sysById.get('reference').cards.length;
    return `<div class="panel-scroll"><div class="welcome">
      <h1>部位をクリックすると解説が開きます</h1>
      <p class="lead">骨・筋・血管・内臓・脳など ${fmt(data.parts.length)} 部位を、${data.cards.length - nRef} 枚の解説カード（役割・起始停止・神経支配・臨床との関連）と ${nRef} 枚の神経解説カードで学べます。</p>
      <h2>基本の操作</h2>
      <dl class="ops">
        <dt>左ドラッグ</dt><dd>回転</dd>
        <dt>右ドラッグ</dt><dd>平行移動</dd>
        <dt>ホイール</dt><dd>拡大・縮小（カーソルの位置へ寄る）</dd>
        <dt>クリック</dt><dd>部位を選択（同じ場所をもう一度クリックすると、その奥の部位）</dd>
        <dt>ダブルクリック</dt><dd>その部位に寄る</dd>
      </dl>
      <h2>深いところを見るには</h2>
      <ul class="tips">
        <li><kbd>H</kbd> 選んだ部位を非表示にして、下の層を出す</li>
        <li><kbd>X</kbd> 透視：選んだ部位以外を薄くする</li>
        <li><kbd>I</kbd> 単独表示：選んだ部位だけを表示する</li>
        <li>左の一覧で系統ごとに表示・不透明度を切り替える</li>
        <li>下のツールバーの「断面」で体を平面で切る</li>
      </ul>
      <h2>調べる・覚える</h2>
      <ul class="tips">
        <li>上の検索欄は、漢字・よみがな・英語のどれでも探せます（<kbd>/</kbd> で移動）</li>
        <li>筋の「神経」欄から神経の解説カードを開くと、その神経が支配する筋をまとめて強調表示できます</li>
        <li>右上の「クイズ」で、名称当てと場所当ての小テストができます</li>
      </ul>
      <p class="fine">学習用の教材です。記載は標準的な解剖学・臨床医学の知識に基づきますが、試験や診療にあたっては成書・最新のガイドラインで確認してください。形状は 1 体の男性モデル（BodyParts3D）に基づき、個人差・変異は反映していません。</p>
      <p class="fine"><button type="button" class="textlink" data-act="about">データの出典とライセンス</button></p>
    </div></div>`;
  }

  function renderPanel() {
    if (state.mode === 'quiz') { panelEl.innerHTML = quiz.render(); return; }
    const card = state.card;
    if (!card) { panelEl.innerHTML = renderWelcome(); return; }
    const isRef = card.sys.id === 'reference';
    const primary = state.primary && !isRef ? data.partById.get(state.primary) : null;
    const title = isRef ? card.ja : selectionTitle();
    const single = primary && state.sel.length === 1 ? primary : null;
    const subItem = !!primary && title !== card.ja;
    const kana = single ? single.kana : subItem && primary.item.ja === title ? primary.item.kana : card.kana;
    const en = single ? single.en : subItem && primary.item.ja === title ? primary.item.en : card.en;

    let h = '<div class="panel-scroll" tabindex="-1">';
    h += `<div class="card-head" style="--c:${card.color}">`
      + `<div class="crumb"><span class="dot" style="background:${card.sys.color}"></span>${esc(card.sys.ja)}${card.group ? ` <span class="sep">›</span> ${esc(card.group)}` : ''}</div>`
      + `<h1 class="card-title">${esc(title)}</h1>`
      + `<div class="card-kana">${esc(kana)}</div>`
      + `<div class="card-en" lang="en">${esc(en)}</div>`
      + '</div>';

    if (isRef && card.innervates.length) {
      h += `<div class="actions"><button type="button" class="btn primary wide" data-act="innervated">${icon('focus')}支配する構造を 3D で強調表示</button></div>`;
    } else if (state.sel.length) {
      h += '<div class="actions">'
        + `<button type="button" class="btn" data-act="focus" title="この部位に寄る（F）">${icon('focus')}寄る</button>`
        + `<button type="button" class="btn${state.xray ? ' on' : ''}" data-act="xray" aria-pressed="${state.xray}" title="選択以外を薄くする（X）">${icon('xray')}透視</button>`
        + `<button type="button" class="btn${state.isolate ? ' on' : ''}" data-act="isolate" aria-pressed="${!!state.isolate}" title="選択した部位だけを表示（I）">${icon('isolate')}単独</button>`
        + `<button type="button" class="btn" data-act="hide" title="選択した部位を非表示（H）">${icon('eyeOff')}隠す</button>`
        + '</div>';
    }

    if (subItem) {
      h += `<div class="belongs">以下は <button type="button" class="textlink" data-act="card" data-card="${esc(card.id)}">${esc(card.ja)}</button> の解説です</div>`;
    }

    if (card.summary) h += `<section><h2>概要</h2><p>${esc(card.summary)}</p></section>`;
    if (card.role.length) h += `<section><h2>役割・はたらき</h2><ul class="bul">${card.role.map((r) => `<li>${leadIn(r)}</li>`).join('')}</ul></section>`;
    if (card.detail.length) {
      h += '<section><h2>詳細</h2><dl class="detail">';
      for (const [k, v] of card.detail) {
        h += `<dt>${esc(k)}</dt><dd>${richValue(v)}`;
        if (k === '神経' && card.nerveCards.length) h += `<div class="chips inline">${card.nerveCards.map(chipFor).join('')}</div>`;
        h += '</dd>';
      }
      h += '</dl></section>';
    }
    if (card.clinic.length) h += `<section class="clinic"><h2>臨床との関連</h2><ul class="bul">${card.clinic.map((r) => `<li>${leadIn(r)}</li>`).join('')}</ul></section>`;

    if (isRef && card.innervates.length) {
      h += `<section><h2>この神経が支配する構造（${card.innervates.length}）</h2><div class="chips">${card.innervates.map(chipFor).join('')}</div></section>`;
    }
    if (card.items.length > 1) {
      const selSet = new Set(state.sel);
      h += `<section><h2>このカードの部位（${card.items.length}）</h2><div class="items">`;
      for (const it of card.items) {
        const on = it.parts.some((p) => selSet.has(p.id));
        const sides = it.parts.map((p) => p.side).filter(Boolean).sort().join('');
        h += `<button type="button" class="item${on ? ' on' : ''}" data-act="item" data-card="${esc(card.id)}" data-item="${esc(it.ja)}"><span class="swatch" style="background:${it.parts[0].color}"></span><span class="item-ja">${esc(it.ja)}</span>${sides === 'LR' ? '<span class="badge">左右</span>' : ''}<span class="item-en" lang="en">${esc(it.en)}</span></button>`;
      }
      h += `</div><button type="button" class="textlink" data-act="card" data-card="${esc(card.id)}">すべての部位を選択</button></section>`;
    }
    if (card.related.length) h += `<section><h2>関連する構造</h2><div class="chips">${card.related.map(chipFor).join('')}</div></section>`;

    const notes = [];
    if (single && single.src === 1) notes.push('この部位の形状は BodyParts3D 3.0 版のデータを 4.0 版の体格に合わせて変形したものです。隣り合う部位との境界にわずかなずれがあることがあります。');
    if (single) notes.push(`部位 ID：${esc(single.id)}`);
    if (notes.length) h += `<p class="fine">${notes.join('<br>')}</p>`;
    h += '</div>';
    panelEl.innerHTML = h;
    panelEl.firstElementChild.scrollTop = 0;
  }

  panelEl.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const act = t.dataset.act;
    if (state.mode === 'quiz') { quiz.onAction(act, t); return; }
    if (act === 'card') selectCard(data.cardById.get(t.dataset.card));
    else if (act === 'item') {
      const c = data.cardById.get(t.dataset.card);
      const it = c.items.find((i) => i.ja === t.dataset.item);
      if (it) selectItem(it);
    } else if (act === 'focus') viewer.focus(state.sel, { margin: 1.7 });
    else if (act === 'xray') { setXray(!state.xray); renderPanel(); }
    else if (act === 'isolate') { toggleIsolate(); renderPanel(); }
    else if (act === 'hide') hideSelection();
    else if (act === 'innervated') highlightInnervated(state.card);
    else if (act === 'about') openAbout();
  });
  panelEl.addEventListener('change', (e) => { if (state.mode === 'quiz') quiz.onChange(e.target); });

  // ------------------------------------------------------------------ ツールバー
  const toolbarEl = $('toolbar');
  const VIEWS = [['front', '前'], ['back', '後'], ['right', '右'], ['left', '左'], ['top', '上'], ['bottom', '下']];

  function updateToolbar() {
    const hiddenN = state.hidden.size;
    let h = '<div class="tb-group" role="group" aria-label="視点">';
    h += '<span class="tb-label">視点</span>';
    for (const [id, label] of VIEWS) h += `<button type="button" class="tb-btn txt" data-act="view" data-view="${id}" title="${label}から見る">${label}</button>`;
    h += `<button type="button" class="tb-btn" data-act="reset" title="全身を表示（R）" aria-label="全身を表示">${icon('home')}</button>`;
    h += '</div>';
    if (state.mode === 'quiz') { toolbarEl.innerHTML = h; return; }
    h += '<div class="tb-group" role="group" aria-label="表示">';
    h += `<button type="button" class="tb-btn lbl${state.xray ? ' on' : ''}" data-act="xray" aria-pressed="${state.xray}" title="透視：選択した部位以外を薄くする（X）">${icon('xray')}<span>透視</span></button>`;
    h += `<button type="button" class="tb-btn lbl${state.isolate ? ' on' : ''}" data-act="isolate" aria-pressed="${!!state.isolate}" title="単独表示：選択した部位だけを表示する（I）">${icon('isolate')}<span>単独</span></button>`;
    h += `<button type="button" class="tb-btn lbl" data-act="hide" title="選択した部位を非表示にする（H）"${state.sel.length ? '' : ' disabled'}>${icon('eyeOff')}<span>隠す</span></button>`;
    h += `<button type="button" class="tb-btn lbl" data-act="showall" title="個別の非表示・単独表示を解除（A）"${hiddenN || state.isolate ? '' : ' disabled'}>${icon('eye')}<span>すべて表示${hiddenN ? `<b class="pill">${hiddenN}</b>` : ''}</span></button>`;
    h += '</div><div class="tb-group" role="group" aria-label="その他">';
    h += `<button type="button" class="tb-btn lbl${state.clip.axis ? ' on' : ''}" data-act="clip" aria-pressed="${!!state.clip.axis}" aria-expanded="${!clipEl.hidden}" title="断面：体を平面で切る（C）">${icon('clip')}<span>断面</span></button>`;
    h += `<button type="button" class="tb-btn" data-act="shot" title="いまの表示を画像（PNG）で保存" aria-label="画像を保存">${icon('camera')}</button>`;
    h += '</div>';
    toolbarEl.innerHTML = h;
  }

  toolbarEl.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]');
    if (!t || t.disabled) return;
    const act = t.dataset.act;
    if (act === 'view') viewer.setView(t.dataset.view, visibleIds());
    else if (act === 'reset') resetView();
    else if (act === 'xray') {
      if (!state.xray && !state.sel.length) toast('部位を選択すると、それ以外が薄く表示されます');
      setXray(!state.xray);
      if (state.mode === 'study') renderPanel();
    } else if (act === 'isolate') { toggleIsolate(); if (state.mode === 'study') renderPanel(); }
    else if (act === 'hide') hideSelection();
    else if (act === 'showall') showAll();
    else if (act === 'clip') toggleClipPop();
    else if (act === 'shot') saveShot();
  });

  function visibleIds() {
    const ids = [];
    for (const p of data.parts) if (isShown(p)) ids.push(p.id);
    return ids.length && ids.length < data.parts.length * 0.5 ? ids : null;
  }
  function resetView() { viewer.setView('front', visibleIds()); }

  function saveShot() {
    const url = viewer.snapshot('#12161c');
    const a = document.createElement('a');
    const name = (selectionTitle() || '人体模型').replace(/[\\/:*?"<>|]/g, '_');
    a.href = url;
    a.download = `${name}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast('画像を保存しました（ダウンロード フォルダ）');
  }

  // 断面
  const clipEl = $('clip-pop');
  const AXES = [[null, 'なし'], ['x', '左右'], ['z', '前後'], ['y', '上下']];
  function renderClip() {
    const c = state.clip;
    let h = '<div class="clip-row" role="group" aria-label="切る向き">';
    for (const [a, label] of AXES) h += `<button type="button" class="seg${c.axis === a ? ' on' : ''}" data-axis="${a || ''}" aria-pressed="${c.axis === a}">${label}</button>`;
    h += '</div>';
    h += `<label class="clip-row"><span class="clip-cap">位置</span><input type="range" min="0" max="100" value="${Math.round(c.t * 100)}" data-act="clip-t" aria-label="断面の位置"${c.axis ? '' : ' disabled'}></label>`;
    h += `<div class="clip-row"><button type="button" class="seg wide" data-act="clip-flip"${c.axis ? '' : ' disabled'}>${icon('flip')}残す側を反転</button></div>`;
    clipEl.innerHTML = h;
  }
  function toggleClipPop(force) {
    clipEl.hidden = force === undefined ? !clipEl.hidden : !force;
    if (!clipEl.hidden) renderClip();
    updateToolbar();
  }
  clipEl.addEventListener('click', (e) => {
    const a = e.target.closest('[data-axis]');
    if (a) return setClip({ axis: a.dataset.axis || null, t: 0.5 });
    if (e.target.closest('[data-act="clip-flip"]')) setClip({ flip: !state.clip.flip });
  });
  clipEl.addEventListener('input', (e) => {
    if (e.target.dataset.act !== 'clip-t') return;
    state.clip.t = +e.target.value / 100;
    viewer.setClip(state.clip.axis, state.clip.t, state.clip.flip);
  });

  // ------------------------------------------------------------------ 検索
  const searchInput = $('search-input');
  const resultsEl = $('search-results');
  let results = [];
  let cursor = 0;

  function renderResults() {
    if (!results.length) {
      resultsEl.innerHTML = searchInput.value.trim() ? '<div class="sr-empty">見つかりませんでした。よみがな・英語でも検索できます。</div>' : '';
      resultsEl.hidden = !searchInput.value.trim();
      return;
    }
    resultsEl.innerHTML = results.map((r, i) => {
      const name = r.item ? r.item.ja : r.card.ja;
      const en = r.item ? r.item.en : r.card.en;
      const sub = r.item ? `${r.card.sys.ja} › ${r.card.ja}` : `${r.card.sys.ja}${r.card.group ? ' › ' + r.card.group : ''}`;
      return `<button type="button" class="sr${i === cursor ? ' cur' : ''}" role="option" aria-selected="${i === cursor}" data-i="${i}"><span class="dot" style="background:${r.card.sys.color}"></span><span class="sr-main"><span class="sr-name">${esc(name)}</span><span class="sr-en" lang="en">${esc(en)}</span></span><span class="sr-sub">${esc(sub)}${r.where ? ` ・${esc(r.where)}に一致` : ''}</span></button>`;
    }).join('');
    resultsEl.hidden = false;
    const cur = resultsEl.querySelector('.cur');
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  }
  function chooseResult(i) {
    const r = results[i];
    if (!r) return;
    resultsEl.hidden = true;
    searchInput.blur();
    if (r.item) selectItem(r.item); else selectCard(r.card);
  }
  searchInput.addEventListener('input', () => {
    results = data.search(searchInput.value, 40);
    cursor = 0;
    renderResults();
  });
  searchInput.addEventListener('focus', () => { if (searchInput.value.trim()) renderResults(); });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); cursor = Math.min(results.length - 1, cursor + 1); renderResults(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); cursor = Math.max(0, cursor - 1); renderResults(); }
    else if (e.key === 'Enter') { e.preventDefault(); chooseResult(cursor); }
    else if (e.key === 'Escape') { resultsEl.hidden = true; searchInput.blur(); }
  });
  resultsEl.addEventListener('mousedown', (e) => e.preventDefault());
  resultsEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-i]');
    if (b) chooseResult(+b.dataset.i);
  });
  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('.search')) resultsEl.hidden = true;
    if (!clipEl.hidden && !e.target.closest('#clip-pop') && !e.target.closest('[data-act="clip"]')) toggleClipPop(false);
  });

  // ------------------------------------------------------------------ 3D 上の操作
  const tipEl = $('tooltip');
  let lastClick = null;

  viewer.on('hover', (hit, e) => {
    if (!hit || !e || (state.mode === 'quiz' && !quiz.allowNames())) { tipEl.hidden = true; return; }
    const p = data.partById.get(hit.id);
    tipEl.innerHTML = `<span class="dot" style="background:${p.card.sys.color}"></span><span class="tip-ja">${esc(p.label)}</span><span class="tip-en" lang="en">${esc(p.en)}</span>`;
    tipEl.hidden = false;
    const r = $('stage').getBoundingClientRect();
    const x = Math.min(e.clientX - r.left + 16, r.width - tipEl.offsetWidth - 8);
    const y = Math.min(e.clientY - r.top + 18, r.height - tipEl.offsetHeight - 8);
    tipEl.style.transform = `translate(${Math.max(4, x)}px, ${Math.max(4, y)}px)`;
  });

  viewer.on('pick', (hit, e, all) => {
    tipEl.hidden = true;
    if (state.mode === 'quiz') { quiz.onPick(hit, all); return; }
    if (!hit) {
      if (state.sel.length || state.card) clearSelection();
      lastClick = null;
      return;
    }
    let target = hit;
    const now = performance.now();
    // 同じ場所をもう一度クリック → 光線上のひとつ奥の部位へ
    if (lastClick && state.primary && all.length > 1 && now - lastClick.t > 450 && Math.hypot(e.clientX - lastClick.x, e.clientY - lastClick.y) < 6) {
      const i = all.findIndex((h) => h.id === state.primary);
      if (i >= 0) target = all[(i + 1) % all.length];
    }
    lastClick = { x: e.clientX, y: e.clientY, t: now };
    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      const set = new Set(state.sel);
      if (set.has(target.id)) set.delete(target.id); else set.add(target.id);
      if (!set.size) return clearSelection();
      selectParts([...set], { primary: set.has(target.id) ? target.id : [...set][0], source: '3d' });
    } else {
      selectParts([target.id], { source: '3d' });
    }
  });
  viewer.on('dblpick', (hit) => { if (state.mode === 'study') viewer.focus([hit.id], { margin: 1.8 }); });

  // 体の左右の表示（解剖学的な左右は、正面から見ると画面の左右と逆になる）
  const markR = $('side-r');
  const markL = $('side-l');
  let markTimer = 0;
  function updateSideMarks() {
    markTimer = 0;
    // カメラの右方向ベクトル（+X = 体の左、+Z = 体の前）のうち、強い成分で画面左右の向きを示す
    const e = viewer.camera.matrixWorld.elements;
    const rx = e[0];
    const rz = e[2];
    if (Math.abs(rx) >= Math.abs(rz)) {
      markR.textContent = rx > 0 ? '右' : '左';
      markL.textContent = rx > 0 ? '左' : '右';
    } else {
      markR.textContent = rz > 0 ? '後' : '前';
      markL.textContent = rz > 0 ? '前' : '後';
    }
  }
  viewer.on('change', () => { if (!markTimer) markTimer = setTimeout(updateSideMarks, 80); });

  // ------------------------------------------------------------------ トースト・ダイアログ
  const toastEl = $('toast');
  let toastTimer = 0;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 3200);
  }

  const dlg = $('dlg');
  function openDialog(html) {
    dlg.innerHTML = `<form method="dialog" class="dlg-inner"><button class="icon-btn dlg-close" aria-label="閉じる">${icon('close')}</button>${html}</form>`;
    if (!dlg.open) dlg.showModal();
  }
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) dlg.close();
    const t = e.target.closest('[data-act="about"]');
    if (t) { e.preventDefault(); openAbout(); }
  });

  function openHelp() {
    openDialog(`<h1>使い方</h1>
      <div class="help-cols">
      <div><h2>マウス・タッチ</h2><dl class="ops">
        <dt>左ドラッグ／1 本指</dt><dd>回転</dd>
        <dt>右ドラッグ／2 本指</dt><dd>平行移動</dd>
        <dt>ホイール／ピンチ</dt><dd>拡大・縮小</dd>
        <dt>クリック</dt><dd>選択。同じ場所をもう一度クリックで奥の部位</dd>
        <dt>Ctrl / Shift + クリック</dt><dd>複数選択に追加・解除</dd>
        <dt>ダブルクリック</dt><dd>その部位に寄る</dd>
        <dt>何もない所をクリック</dt><dd>選択を解除</dd>
      </dl></div>
      <div><h2>キーボード</h2><dl class="ops keys">
        <dt><kbd>/</kbd></dt><dd>検索</dd>
        <dt><kbd>F</kbd></dt><dd>選択した部位に寄る</dd>
        <dt><kbd>H</kbd></dt><dd>選択した部位を隠す</dd>
        <dt><kbd>I</kbd></dt><dd>単独表示の切り替え</dd>
        <dt><kbd>X</kbd></dt><dd>透視の切り替え</dd>
        <dt><kbd>A</kbd></dt><dd>隠した部位をすべて表示</dd>
        <dt><kbd>C</kbd></dt><dd>断面の設定</dd>
        <dt><kbd>R</kbd></dt><dd>全身を表示</dd>
        <dt><kbd>1</kbd>〜<kbd>6</kbd></dt><dd>前・後・右・左・上・下から見る</dd>
        <dt><kbd>Esc</kbd></dt><dd>選択を解除</dd>
      </dl></div></div>
      <h2>左右について</h2>
      <p>名称の（左）（右）は、模型の人物にとっての左右（解剖学的な左右）です。正面から見ると画面の右側が体の左側になります。画面の両端に「右」「左」の目印を表示しています。</p>
      <p class="fine"><button type="button" class="textlink" data-act="about">データの出典とライセンス</button></p>`);
  }

  function openAbout() {
    openDialog(`<h1>データの出典とライセンス</h1>
      <h2>3D 形状データ</h2>
      <p><b>BodyParts3D</b> © ライフサイエンス統合データベースセンター licensed under CC 表示 4.0 国際（CC BY 4.0）</p>
      <p>BodyParts3D 4.0 版（および不足する部位について 3.0 版）のポリゴンデータを、このアプリで表示できるよう簡略化・圧縮して収録しています。3.0 版由来の部位は 4.0 版の体格に合わせて位置と形を変形しています。重複する形状の除去、左右の表記の修正など、一部に編集を加えています。</p>
      <h2>解説文</h2>
      <p>各部位の解説（概要・役割・詳細・臨床との関連）は、標準的な解剖学・生理学・臨床医学の知識に基づいてこのアプリのために書き下ろしたものです。学習用であり、診療上の判断の根拠にはしないでください。</p>
      <h2>収録していない主な構造</h2>
      <p>末梢神経（眼窩内の神経を除く）、脊髄、甲状腺・副甲状腺、耳下腺、中耳・内耳、女性生殖器、リンパ節・リンパ管、外頸動脈の枝の多くは、元データに形状がないため収録していません。神経支配は「神経支配（解説のみ）」のカードで補っています。</p>
      <h2>ソフトウェア</h2>
      <p>three.js（MIT License）、three-mesh-bvh（MIT License）、meshoptimizer（MIT License）を使用しています。ライセンス全文は同梱の <code>NOTICE.md</code> を参照してください。</p>`);
  }

  // ------------------------------------------------------------------ モード
  function setMode(mode) {
    if (state.mode === mode) return;
    if (mode === 'quiz') {
      clearSelection();
      toggleClipPop(false);
      state.mode = 'quiz';
      appEl.classList.add('mode-quiz');
      appEl.classList.remove('right-closed');
      quiz.enter();
    } else {
      quiz.leave();
      state.mode = 'study';
      appEl.classList.remove('mode-quiz');
    }
    resetView(); // 直前の拡大表示（体内にもぐった視点など）を持ち越さない
    for (const b of document.querySelectorAll('.mode-tabs [data-mode]')) b.setAttribute('aria-selected', String(b.dataset.mode === mode));
    renderPanel();
    renderTree();
    updateToolbar();
  }
  document.querySelector('.mode-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mode]');
    if (b) setMode(b.dataset.mode);
  });

  // ------------------------------------------------------------------ 上部バー・キーボード
  $('btn-sidebar').innerHTML = icon('layers');
  $('btn-help').innerHTML = icon('help');
  $('btn-panel').innerHTML = icon('panel');
  document.querySelector('.search-icon').innerHTML = icon('search');
  const saveUi = () => store.set('anatomy.ui.v1', { left: !appEl.classList.contains('left-closed'), right: !appEl.classList.contains('right-closed') });
  $('btn-sidebar').addEventListener('click', () => { appEl.classList.toggle('left-closed'); saveUi(); });
  $('btn-panel').addEventListener('click', () => { appEl.classList.toggle('right-closed'); saveUi(); });
  $('btn-help').addEventListener('click', openHelp);

  document.addEventListener('keydown', (e) => {
    if (dlg.open) return;
    const tag = e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (state.mode === 'quiz') {
      if (quiz.onKey(k)) e.preventDefault();
      return;
    }
    if (k === '/') { e.preventDefault(); searchInput.focus(); searchInput.select(); }
    else if (k === '?') openHelp();
    else if (k === 'escape') { if (!clipEl.hidden) toggleClipPop(false); else clearSelection(); }
    else if (k === 'f') { if (state.sel.length) viewer.focus(state.sel, { margin: 1.7 }); }
    else if (k === 'h') hideSelection();
    else if (k === 'i') { toggleIsolate(); renderPanel(); }
    else if (k === 'x') { setXray(!state.xray); renderPanel(); }
    else if (k === 'a') showAll();
    else if (k === 'c') toggleClipPop();
    else if (k === 'r') resetView();
    else if (k >= '1' && k <= '6') viewer.setView(VIEWS[+k - 1][0], visibleIds());
  });

  // ------------------------------------------------------------------ クイズ
  Object.assign(app, {
    selectParts, selectItem, selectCard, clearSelection, applyVisibility, applyOpacity, setXray, setMode, toast,
    renderPanel, renderTree, updateToolbar, isShown, resetView, highlightInnervated, applyPreset, presets: PRESETS,
    setLayer, hideSelection, toggleIsolate, showAll, setClip, store,
  });
  const quiz = createQuiz(app);
  app.quiz = quiz;

  // ------------------------------------------------------------------ 読み込み
  renderTree();
  renderPanel();
  updateToolbar();
  const loadFill = $('loading-fill');
  const loadText = $('loading-text');
  const t0 = performance.now();
  if (testMode) viewer._startTween = function (toPos, toTarget) { this.jumpTo(toPos.toArray(), toTarget.toArray()); };
  viewer.load(manifest, data.parts.map((p) => p.id), 'app/data/', (done, total) => {
    loadFill.style.width = `${Math.round((done / total) * 100)}%`;
    loadText.textContent = `形状データを読み込んでいます… ${done} / ${total}`;
  }).then(() => {
    for (const id of Object.keys(state.layers)) if (state.layers[id].opacity < 1) applyOpacity(id);
    applyVisibility();
    viewer.setView('front');
    if (viewer._tween) viewer._tween.ms = 1;
    updateSideMarks();
    appEl.classList.remove('is-loading');
    $('loading').hidden = true;
    state.ready = true;
    state.loadMs = Math.round(performance.now() - t0);
    setTimeout(() => {
      applyHash();
      window.__anatomyReady = true;
    }, 60);
  }).catch((err) => {
    console.error(err);
    fatal(`${err.message || err}`);
  });
  window.addEventListener('hashchange', () => { if (state.ready && state.mode === 'study') applyHash(); });
}

function fatal(msg) {
  const el = document.getElementById('loading');
  if (!el) { alert(msg); return; }
  el.hidden = false;
  el.innerHTML = `<div class="loading-box error"><div class="loading-title">表示できませんでした</div><div class="loading-text">${esc(msg)}</div></div>`;
}

boot();
