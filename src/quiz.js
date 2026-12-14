// クイズモード: 名称当て（4 択）と場所当て（3D 上をクリック）。成績は localStorage に保存する。
import { esc, icon, shuffle, fmt } from './dom.js';

const KEY = 'anatomy.quiz.v1';
const TYPES = [
  ['mix', '両方'],
  ['name', '名称を答える（4 択）'],
  ['locate', '場所を当てる（3D をクリック）'],
];

export function createQuiz(app) {
  const { data, viewer, state } = app;
  const banner = document.getElementById('quiz-banner');
  const systems = data.systems.filter((s) => s.id !== 'reference' && s.cards.reduce((n, c) => n + c.items.length, 0) >= 4);

  let stats = app.store.get(KEY, null);
  if (!stats || typeof stats !== 'object' || !stats.items) stats = { items: {}, answered: 0, correct: 0, sessions: 0 };
  const saved = app.store.get(KEY + '.cfg', null);
  const cfg = {
    systems: new Set((saved && saved.systems ? saved.systems : ['skeletal', 'muscular']).filter((id) => systems.some((s) => s.id === id))),
    type: saved && TYPES.some((t) => t[0] === saved.type) ? saved.type : 'mix',
    count: saved && [10, 20, 30].includes(saved.count) ? saved.count : 10,
    weak: false,
  };
  if (!cfg.systems.size) cfg.systems.add('skeletal');

  const q = { phase: 'setup', list: [], idx: 0, score: 0, snap: null };

  const saveStats = () => app.store.set(KEY, stats);
  const saveCfg = () => app.store.set(KEY + '.cfg', { systems: [...cfg.systems], type: cfg.type, count: cfg.count });
  const weakCount = () => Object.values(stats.items).filter(([c, w]) => w > 0 && w >= c).length;
  const isWeak = (it) => { const s = stats.items[it.key]; return !!s && s[1] > 0 && s[1] >= s[0]; };

  // ---------------------------------------------------------------- 出題
  function candidates() {
    const out = [];
    for (const s of systems) {
      if (!cfg.systems.has(s.id)) continue;
      for (const c of s.cards) for (const it of c.items) out.push(it);
    }
    return out;
  }

  function distractors(target) {
    const names = new Set([target.ja]);
    const out = [];
    const take = (items) => {
      for (const it of shuffle(items)) {
        if (out.length >= 3) return;
        if (names.has(it.ja)) continue;
        names.add(it.ja);
        out.push(it.ja);
      }
    };
    const c = target.card;
    const group = c.sys.cards.filter((x) => x.group === c.group).flatMap((x) => x.items);
    take(group);
    take(c.sys.cards.flatMap((x) => x.items));
    take(data.cards.filter((x) => x.parts.length).flatMap((x) => x.items));
    return out;
  }

  function build(retryItems = null) {
    let pool = retryItems || candidates();
    if (!retryItems && cfg.weak) {
      const weak = pool.filter(isWeak);
      if (weak.length >= 4) pool = weak;
    }
    const n = Math.min(retryItems ? retryItems.length : cfg.count, pool.length);
    // できるだけ別々のカードから出す
    const seenCards = new Set();
    const picked = [];
    const rest = [];
    for (const it of shuffle(pool)) {
      if (picked.length < n && !seenCards.has(it.card)) { seenCards.add(it.card); picked.push(it); } else rest.push(it);
    }
    while (picked.length < n && rest.length) picked.push(rest.shift());
    q.list = picked.map((it) => {
      const type = cfg.type === 'mix' ? (Math.random() < 0.5 ? 'name' : 'locate') : cfg.type;
      const base = { item: it, type, result: null, picked: null };
      if (type === 'name') base.choices = shuffle([it.ja, ...distractors(it)]);
      return base;
    });
    q.idx = 0;
    q.score = 0;
  }

  function current() { return q.list[q.idx]; }

  function showSystem(sys) {
    state.isolate = new Set(sys.parts.map((p) => p.id));
    viewer.setLayerOpacity(sys.parts.map((p) => p.id), 1);
    app.applyVisibility();
  }

  function viewDir(ids) {
    const c = viewer.centerOf(ids) || [0, 1, 0];
    const back = c[2] < -0.02;
    return [Math.max(-0.35, Math.min(0.35, c[0] * 2.2)), 0.12, back ? -1 : 1];
  }

  function present() {
    const cur = current();
    const ids = cur.item.parts.map((p) => p.id);
    showSystem(cur.item.card.sys);
    if (cur.type === 'name') {
      viewer.setSelection(ids, null);
      app.setXray(true);
      viewer.focus(ids, { margin: 2.6, dir: viewDir(ids) });
    } else {
      viewer.setSelection([]);
      app.setXray(false);
      viewer.setView('front', cur.item.card.sys.parts.map((p) => p.id));
    }
    q.phase = 'question';
    renderBanner();
    app.renderPanel();
  }

  function record(ok) {
    const cur = current();
    cur.result = ok;
    if (ok) q.score++;
    const s = stats.items[cur.item.key] || (stats.items[cur.item.key] = [0, 0]);
    s[ok ? 0 : 1]++;
    stats.answered++;
    if (ok) stats.correct++;
    saveStats();
    // 正解の部位を見せる
    const ids = cur.item.parts.map((p) => p.id);
    viewer.setSelection(ids, null);
    app.setXray(true);
    if (cur.type === 'locate') viewer.focus(ids, { margin: 2.6, dir: viewDir(ids) });
    q.phase = 'answered';
    renderBanner();
    app.renderPanel();
  }

  function answerChoice(i) {
    const cur = current();
    if (q.phase !== 'question' || cur.type !== 'name' || !cur.choices[i]) return;
    cur.picked = cur.choices[i];
    record(cur.picked === cur.item.ja);
  }

  function next() {
    if (q.phase !== 'answered') return;
    if (q.idx + 1 >= q.list.length) return finish();
    q.idx++;
    present();
  }

  function finish() {
    q.phase = 'result';
    stats.sessions++;
    saveStats();
    viewer.setSelection([]);
    app.setXray(false);
    banner.hidden = true;
    app.renderPanel();
  }

  function start(retryItems = null) {
    build(retryItems);
    if (!q.list.length) { app.toast('出題できる部位がありません。出題範囲を選んでください。'); return; }
    saveCfg();
    present();
  }

  // ---------------------------------------------------------------- 表示
  function renderBanner() {
    const cur = current();
    if (!cur || q.phase === 'setup' || q.phase === 'result') { banner.hidden = true; return; }
    const prog = `<span class="qb-prog">${q.idx + 1} / ${q.list.length}</span>`;
    let text;
    if (q.phase === 'question') {
      text = cur.type === 'name'
        ? '黄色く光っている部位の名称は？'
        : `<b>「${esc(cur.item.ja)}」</b>をクリックしてください`;
    } else {
      text = `<span class="qb-res ${cur.result ? 'ok' : 'ng'}">${icon(cur.result ? 'check' : 'cross')}${cur.result ? '正解' : '不正解'}</span>　<b>${esc(cur.item.ja)}</b>`;
    }
    banner.innerHTML = `${prog}<span class="qb-text">${text}</span>`;
    banner.hidden = false;
  }

  function renderSetup() {
    const total = candidates().length;
    const acc = stats.answered ? Math.round((stats.correct / stats.answered) * 100) : null;
    const wc = weakCount();
    let h = '<div class="panel-scroll"><div class="quiz">';
    h += '<h1>クイズ</h1><p class="lead">3D 模型を使った小テストです。出題中は名称のヒント（ツリー・検索・ホバー表示）が隠れます。</p>';
    h += '<h2>出題範囲</h2><div class="q-systems">';
    for (const s of systems) {
      const n = s.cards.reduce((m, c) => m + c.items.length, 0);
      h += `<label class="q-check"><input type="checkbox" data-q="sys" value="${esc(s.id)}"${cfg.systems.has(s.id) ? ' checked' : ''}><span class="dot" style="background:${s.color}"></span><span>${esc(s.ja)}</span><span class="q-n">${n}</span></label>`;
    }
    h += '</div>';
    h += '<h2>出題形式</h2><div class="q-radios">';
    for (const [id, label] of TYPES) h += `<label class="q-check"><input type="radio" name="q-type" data-q="type" value="${id}"${cfg.type === id ? ' checked' : ''}><span>${label}</span></label>`;
    h += '</div>';
    h += '<h2>問題数</h2><div class="q-radios row">';
    for (const n of [10, 20, 30]) h += `<label class="q-check"><input type="radio" name="q-count" data-q="count" value="${n}"${cfg.count === n ? ' checked' : ''}><span>${n} 問</span></label>`;
    h += '</div>';
    h += `<label class="q-check weak"><input type="checkbox" data-q="weak"${cfg.weak ? ' checked' : ''}${wc >= 4 ? '' : ' disabled'}><span>苦手な部位だけ出題する${wc ? `（${wc} 件）` : ''}</span></label>`;
    h += `<button type="button" class="btn primary wide big" data-act="q-start"${total ? '' : ' disabled'}>${icon('next')}はじめる<span class="q-total">対象 ${fmt(total)} 項目</span></button>`;
    h += '<div class="q-stats">';
    h += acc === null
      ? '<p class="fine">まだ成績はありません。</p>'
      : `<p class="fine">これまでの成績：${fmt(stats.answered)} 問中 ${fmt(stats.correct)} 問正解（正答率 ${acc}%）・${stats.sessions} 回実施　<button type="button" class="textlink" data-act="q-reset">成績を消去</button></p>`;
    h += '</div></div></div>';
    return h;
  }

  function renderQuestion() {
    const cur = current();
    const c = cur.item.card;
    const answered = q.phase === 'answered';
    let h = '<div class="panel-scroll"><div class="quiz">';
    h += `<div class="q-head"><span class="q-step">第 ${q.idx + 1} 問 / ${q.list.length} 問</span><span class="q-score">正解 ${q.score}</span></div>`;
    h += `<div class="q-bar"><div style="width:${((q.idx + (answered ? 1 : 0)) / q.list.length) * 100}%"></div></div>`;
    h += `<div class="crumb"><span class="dot" style="background:${c.sys.color}"></span>${esc(c.sys.ja)}</div>`;
    if (cur.type === 'name') {
      h += '<h1 class="q-title">黄色く光っている部位の名称は？</h1>';
      h += '<div class="q-choices">';
      cur.choices.forEach((name, i) => {
        let cls = '';
        if (answered) cls = name === cur.item.ja ? ' right' : name === cur.picked ? ' wrong' : ' muted';
        h += `<button type="button" class="q-choice${cls}" data-act="q-choice" data-i="${i}"${answered ? ' disabled' : ''}><kbd>${i + 1}</kbd><span>${esc(name)}</span>${answered && name === cur.item.ja ? icon('check') : answered && name === cur.picked ? icon('cross') : ''}</button>`;
      });
      h += '</div>';
      if (!answered) h += '<p class="fine">模型はドラッグで回せます。数字キー 1〜4 でも答えられます。</p>';
    } else {
      h += `<h1 class="q-title">「${esc(cur.item.ja)}」はどこ？</h1>`;
      h += `<p class="q-kana">${esc(cur.item.kana)}　<span lang="en">${esc(cur.item.en)}</span></p>`;
      if (!answered) h += `<p>模型を回して、<b>${esc(cur.item.ja)}</b> をクリックしてください。${c.sys.ja}だけを表示しています。深い所にある部位は、その真上をクリックすれば正解になります。</p><button type="button" class="btn wide" data-act="q-giveup">わからない（答えを見る）</button>`;
    }
    if (answered) {
      h += `<div class="q-feedback ${cur.result ? 'ok' : 'ng'}"><div class="q-verdict">${icon(cur.result ? 'check' : 'cross')}${cur.result ? '正解' : '不正解'}</div>`;
      if (cur.type === 'locate' && !cur.result && cur.picked) h += `<p>クリックしたのは「${esc(cur.picked)}」でした。正しい位置を黄色で示しています。</p>`;
      if (cur.type === 'locate' && !cur.result && !cur.picked) h += '<p>正しい位置を黄色で示しています。</p>';
      h += `<p class="q-answer"><b>${esc(cur.item.ja)}</b>（${esc(cur.item.kana)}）<span lang="en">${esc(cur.item.en)}</span></p>`;
      if (cur.item.ja !== c.ja) h += `<p class="fine">解説カード：${esc(c.ja)}</p>`;
      if (c.summary) h += `<p>${esc(c.summary)}</p>`;
      if (c.role.length) h += `<ul class="bul">${c.role.slice(0, 2).map((r) => `<li>${esc(r)}</li>`).join('')}</ul>`;
      h += '</div>';
      h += `<button type="button" class="btn primary wide big" data-act="q-next">${icon('next')}${q.idx + 1 >= q.list.length ? '結果を見る' : '次の問題へ'}<span class="q-total">Enter</span></button>`;
    }
    h += '<button type="button" class="textlink q-quit" data-act="q-setup">クイズを中止する</button>';
    h += '</div></div>';
    return h;
  }

  function renderResult() {
    const n = q.list.length;
    const pct = Math.round((q.score / n) * 100);
    const wrong = q.list.filter((x) => !x.result);
    const msg = pct === 100 ? '全問正解です。' : pct >= 80 ? 'よくできました。' : pct >= 50 ? 'あと一息です。間違えた部位を見直しましょう。' : '解説を読み直してから、もう一度挑戦しましょう。';
    let h = '<div class="panel-scroll"><div class="quiz">';
    h += `<h1>結果</h1><div class="q-result"><div class="q-big">${q.score}<small> / ${n}</small></div><div class="q-pct">正答率 ${pct}%</div><p>${msg}</p></div>`;
    h += '<h2>問題ごとの結果</h2><div class="q-list">';
    q.list.forEach((x, i) => {
      h += `<button type="button" class="q-row ${x.result ? 'ok' : 'ng'}" data-act="q-review" data-i="${i}" title="学習モードでこの部位の解説を開く">${icon(x.result ? 'check' : 'cross')}<span class="q-row-name">${esc(x.item.ja)}</span><span class="q-row-type">${x.type === 'name' ? '名称' : '場所'}</span></button>`;
    });
    h += '</div><p class="fine">行をクリックすると、学習モードでその部位の解説を開きます。</p>';
    if (wrong.length) h += `<button type="button" class="btn primary wide big" data-act="q-retry">${icon('next')}間違えた ${wrong.length} 問をもう一度</button>`;
    h += `<button type="button" class="btn wide" data-act="q-again">同じ設定で新しい問題</button>`;
    h += `<button type="button" class="btn wide" data-act="q-setup">設定に戻る</button>`;
    h += '</div></div>';
    return h;
  }

  // ---------------------------------------------------------------- 公開 API
  return {
    get phase() { return q.phase; },
    get questions() { return q.list; },
    config: cfg,
    allowNames() { return q.phase !== 'question'; },
    render() {
      if (q.phase === 'setup') return renderSetup();
      if (q.phase === 'result') return renderResult();
      return renderQuestion();
    },
    enter() {
      q.snap = { isolate: state.isolate, hidden: new Set(state.hidden), clipAxis: state.clip.axis };
      if (state.clip.axis) app.setClip({ axis: null });
      q.phase = 'setup';
      banner.hidden = true;
    },
    leave() {
      banner.hidden = true;
      viewer.setSelection([]);
      app.setXray(false);
      if (q.snap) {
        state.isolate = q.snap.isolate;
        state.hidden = q.snap.hidden;
        q.snap = null;
      }
      for (const id of Object.keys(state.layers)) app.applyOpacity(id);
      app.applyVisibility();
      q.phase = 'setup';
    },
    start,
    answerChoice,
    next,
    onAction(act, el) {
      if (act === 'q-start') start();
      else if (act === 'q-choice') answerChoice(+el.dataset.i);
      else if (act === 'q-next') next();
      else if (act === 'q-giveup') { if (q.phase === 'question') { current().picked = null; record(false); } }
      else if (act === 'q-retry') start(q.list.filter((x) => !x.result).map((x) => x.item));
      else if (act === 'q-again') start();
      else if (act === 'q-setup') {
        q.phase = 'setup';
        banner.hidden = true;
        viewer.setSelection([]);
        app.setXray(false);
        state.isolate = q.snap ? q.snap.isolate : null;
        for (const id of Object.keys(state.layers)) app.applyOpacity(id);
        app.applyVisibility();
        app.renderPanel();
      } else if (act === 'q-review') {
        const it = q.list[+el.dataset.i].item;
        app.setMode('study');
        app.selectItem(it);
      } else if (act === 'q-reset') {
        stats = { items: {}, answered: 0, correct: 0, sessions: 0 };
        saveStats();
        cfg.weak = false;
        app.renderPanel();
        app.toast('成績を消去しました');
      }
    },
    onChange(el) {
      const kind = el.dataset.q;
      if (kind === 'sys') {
        if (el.checked) cfg.systems.add(el.value); else cfg.systems.delete(el.value);
        app.renderPanel();
      } else if (kind === 'type') cfg.type = el.value;
      else if (kind === 'count') cfg.count = +el.value;
      else if (kind === 'weak') { cfg.weak = el.checked; app.renderPanel(); }
    },
    onPick(hit, all) {
      if (q.phase !== 'question') return;
      const cur = current();
      if (cur.type !== 'locate' || !hit) return;
      const target = new Set(cur.item.parts.map((p) => p.id));
      const front = all[0].distance;
      // 光線が貫いた手前 3 層以内（奥行き 25 mm 以内）に正解の部位があれば正解とする
      const ok = all.slice(0, 3).some((h) => target.has(h.id) && h.distance - front < 0.025);
      cur.picked = data.partById.get(hit.id).label;
      record(ok);
    },
    onKey(k) {
      if (q.phase === 'question' && current().type === 'name' && k >= '1' && k <= '4') { answerChoice(+k - 1); return true; }
      if (q.phase === 'answered' && (k === 'enter' || k === ' ' || k === 'n')) { next(); return true; }
      return false;
    },
  };
}
