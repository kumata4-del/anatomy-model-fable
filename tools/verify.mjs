// 動作確認スクリプト: ヘッドレスの Chrome / Edge で index.html を file:// から開き、主要な機能を自動で確かめる。
// 実行: node tools/verify.mjs [--browser edge] [--shots]
//   --shots を付けると .tmp/verify-*.png にスクリーンショットを保存する。
import puppeteer from 'puppeteer-core';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const wantEdge = args.includes('--browser') && args[args.indexOf('--browser') + 1] === 'edge';
const shots = args.includes('--shots');
const chrome = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'];
const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'];
const exe = (wantEdge ? edge : [...chrome, ...edge]).find((p) => fs.existsSync(p));
if (!exe) { console.error('Chrome / Edge が見つかりません'); process.exit(2); }

// 保存された設定の影響を受けないよう、毎回まっさらなプロファイルで起動する
const profile = path.join(ROOT, '.tmp', wantEdge ? 'verify-profile-edge' : 'verify-profile-chrome');
fs.rmSync(profile, { recursive: true, force: true });
fs.mkdirSync(profile, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: exe, headless: true, userDataDir: profile,
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--window-size=1500,950', '--hide-scrollbars'],
});
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${detail ? '  — ' + detail : ''}`);
};

async function open(query) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1500, height: 950, deviceScaleFactor: 1 });
  const logs = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`); });
  page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
  page.on('requestfailed', (r) => logs.push(`[requestfailed] ${r.url()}`));
  const t0 = Date.now();
  await page.goto(pathToFileURL(path.join(ROOT, 'index.html')).href + query, { waitUntil: 'load' });
  await page.waitForFunction('window.__anatomyReady === true', { timeout: 120000 });
  return { page, logs, ms: Date.now() - t0 };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(ROOT, '.tmp', `verify-${name}.png`) }); };

console.log(`browser: ${exe}`);

// ---------------------------------------------------------------- 1. ふつうに開く（アニメーションあり）
{
  const { page, logs, ms } = await open('');
  const info = await page.evaluate(() => ({
    stats: window.viewer.stats(),
    loading: document.getElementById('loading').hidden,
    title: document.title,
    protocol: location.protocol,
    webgl: !!window.viewer.renderer.getContext(),
  }));
  check('file:// で直接開ける', info.protocol === 'file:' && info.loading, `読み込み ${ms} ms`);
  check('全 1,724 部位のメッシュを読み込む', info.stats.parts === 1724, `parts=${info.stats.parts}`);
  check('起動時は皮膚・毛以外を表示', info.stats.shown === 1720, `shown=${info.stats.shown}, 三角形 ${Math.round(info.stats.tris).toLocaleString()}`);
  await sleep(700);
  await page.mouse.click(700, 330);
  await sleep(700);
  const sel = await page.evaluate(() => ({ n: window.app.state.sel.length, title: document.querySelector('.card-title')?.textContent, hash: location.hash }));
  check('3D 上のクリックで部位を選択し、解説を表示', sel.n === 1 && !!sel.title, `${sel.title} ${sel.hash}`);
  await shot(page, 'click');
  check('コンソールにエラー・警告なし（通常起動）', logs.length === 0, logs.slice(0, 3).join(' | '));
  await page.close();
}

// ---------------------------------------------------------------- 2. 機能ごとの確認（アニメーションなし）
{
  const { page, logs } = await open('?test=1');
  const ev = (fn, ...a) => page.evaluate(fn, ...a);

  const integrity = await ev(() => {
    const d = window.app.data;
    const bad = [];
    for (const p of d.parts) if (!p.card || !p.ja || !p.kana) bad.push('part ' + p.id);
    for (const c of d.cards) {
      if (!c.summary || !c.role.length) bad.push('card ' + c.id + ' 本文なし');
      if (c.relatedIds.length !== c.related.length) bad.push('card ' + c.id + ' 関連リンク切れ');
      if (c.nerveTags.length !== c.nerveCards.length) bad.push('card ' + c.id + ' 神経リンク切れ');
      if (c.sys.id !== 'reference' && !c.parts.length) bad.push('card ' + c.id + ' 部位なし');
      if (c.sys.id === 'reference' && !c.innervates.length && !c.related.length) bad.push('card ' + c.id + ' 孤立');
    }
    const chars = d.cards.reduce((n, c) => n + c.summary.length + c.role.join('').length + c.detail.map((x) => x[1]).join('').length + c.clinic.join('').length, 0);
    return { bad, cards: d.cards.length, ref: d.sysById.get('reference').cards.length, chars, clinic: d.cards.filter((c) => c.clinic.length).length };
  });
  check('すべての部位に解説カードが対応し、リンク切れがない', integrity.bad.length === 0, integrity.bad.slice(0, 5).join(', ') || `カード ${integrity.cards}（うち神経解説 ${integrity.ref}）、本文 約 ${Math.round(integrity.chars / 1000)} 千字、臨床メモあり ${integrity.clinic} 枚`);

  // ホバー
  await page.mouse.move(700, 330);
  await sleep(300);
  const tip = await ev(() => ({ hidden: document.getElementById('tooltip').hidden, text: document.getElementById('tooltip').textContent }));
  check('ホバーで名称ツールチップ', !tip.hidden && tip.text.length > 1, tip.text);

  // クリック → もう一度クリックで奥へ → 隠す → すべて表示
  await page.mouse.click(700, 330);
  await sleep(300);
  const first = await ev(() => window.app.state.primary);
  await sleep(600);
  await page.mouse.click(700, 330);
  await sleep(300);
  const second = await ev(() => window.app.state.primary);
  check('同じ場所の再クリックで奥の部位を選択', first && second && first !== second, `${first} → ${second}`);
  await page.keyboard.press('h');
  await sleep(200);
  const hid = await ev(() => ({ hidden: window.app.state.hidden.size, shown: window.viewer.stats().shown }));
  check('H で選択部位を非表示', hid.hidden === 1 && hid.shown === 1719);
  await page.keyboard.press('a');
  await sleep(200);
  check('A ですべて表示に戻る', (await ev(() => window.viewer.stats().shown)) === 1720);

  // 検索
  const search = async (q) => {
    await ev((q) => { const i = document.getElementById('search-input'); i.value = q; i.dispatchEvent(new Event('input')); }, q);
    return ev(() => [...document.querySelectorAll('#search-results .sr-name')].slice(0, 3).map((e) => e.textContent));
  };
  const s1 = await search('さんかくきん');
  const s2 = await search('deltoid');
  const s3 = await search('ヒラメ');
  const s4 = await search('Trendelenburg');
  check('検索：よみがな・英語・カタカナ・解説文の語で見つかる', s1[0] === '三角筋' && s2[0] === '三角筋' && s3.some((x) => x.includes('ヒラメ筋')) && s4.length > 0, `${s1[0]} / ${s2[0]} / ${s3[0]} / ${s4[0]}`);
  await ev(() => { document.getElementById('search-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  await sleep(300);

  // 一覧から選択（深部の臓器）
  const panc = await ev(() => {
    const a = window.app;
    a.selectCard(a.data.cardById.get('pancreas'));
    return { n: a.state.sel.length, xray: a.state.xray, title: document.querySelector('.card-title').textContent, sections: [...document.querySelectorAll('#panel h2')].map((e) => e.textContent) };
  });
  check('一覧から選ぶと透視表示で深部の臓器が見える', panc.n > 0 && panc.xray && panc.title.includes('膵'), `${panc.title}: ${panc.sections.join('・')}`);
  await sleep(300);
  await shot(page, 'pancreas');

  // パネル内のリンク
  const rel = await ev(() => {
    const chip = document.querySelector('#panel .chips .chip');
    const name = chip.textContent;
    chip.click();
    return { name, card: window.app.state.card.ja };
  });
  check('「関連する構造」のリンクで移動', rel.card === rel.name, `${rel.name}`);

  // レイヤー・プリセット・不透明度
  const layer = await ev(() => {
    const a = window.app;
    a.clearSelection();
    a.setLayer('muscular', false);
    const off = window.viewer.stats().shown;
    a.setLayer('muscular', true);
    return { off, on: window.viewer.stats().shown };
  });
  check('系統ごとの表示切り替え', layer.off === 1720 - 468 && layer.on === 1720, `筋系オフ ${layer.off} / オン ${layer.on}`);
  const presets = await ev(() => window.app.presets.map((p) => { window.app.applyPreset(p); return p.label + ':' + window.viewer.stats().shown; }));
  check('表示プリセット', presets.length === 8 && presets.every((x) => +x.split(':')[1] > 0), presets.join(' '));
  await ev(() => window.app.applyPreset(window.app.presets[0]));

  // 単独表示・断面・視点
  const iso = await ev(() => {
    const a = window.app;
    a.selectCard(a.data.cardById.get('femur'));
    a.toggleIsolate();
    const n = window.viewer.stats().shown;
    a.toggleIsolate();
    a.clearSelection();
    return n;
  });
  check('単独表示', iso === 2, `大腿骨（左右）= ${iso} 部位`);
  const clip = await ev(() => {
    const a = window.app;
    a.setClip({ axis: 'x', t: 0.5 });
    const on = !!window.viewer.clip.axis;
    window.viewer.setView('left');
    return on;
  });
  await sleep(300);
  await shot(page, 'clip');
  check('断面表示', clip);
  await ev(() => { window.app.setClip({ axis: null }); window.viewer.setView('front'); });

  // 神経の解説カード
  const nerve = await ev(() => {
    const a = window.app;
    const c = a.data.cardById.get('n-radial');
    a.selectCard(c);
    document.querySelector('[data-act="innervated"]').click();
    return { n: a.state.sel.length, cards: c.innervates.length, title: document.querySelector('.card-title').textContent };
  });
  check('神経カードから支配筋をまとめて強調', nerve.n > 10 && nerve.cards >= 8, `${nerve.title}: ${nerve.cards} 項目・${nerve.n} 部位`);
  await sleep(300);
  await shot(page, 'nerve');

  // 画像保存
  const snap = await ev(() => window.viewer.snapshot().length);
  check('表示の画像化（PNG）', snap > 20000, `${Math.round(snap / 1024)} KB`);

  // クイズ
  const quiz = await ev(async () => {
    const a = window.app;
    a.setMode('quiz');
    a.quiz.config.type = 'name';
    a.quiz.config.count = 10;
    a.quiz.start();
    const qs = a.quiz.questions;
    const n = qs.length;
    const tipHidden = !a.quiz.allowNames();
    let ok = 0;
    for (let i = 0; i < n; i++) {
      const q = qs[i];
      const right = q.choices.indexOf(q.item.ja);
      const pick = i % 2 === 0 ? right : (right + 1) % q.choices.length;
      document.querySelectorAll('.q-choice')[pick].click();
      if (q.result) ok++;
      document.querySelector('[data-act="q-next"]').click();
    }
    const phase = a.quiz.phase;
    const big = document.querySelector('.q-big')?.textContent;
    return { n, ok, phase, big, tipHidden, choices4: qs.every((q) => q.choices.length === 4 && new Set(q.choices).size === 4) };
  });
  check('クイズ（名称 4 択）：出題・採点・結果', quiz.n === 10 && quiz.ok === 5 && quiz.phase === 'result' && quiz.choices4 && quiz.tipHidden, `10 問中 ${quiz.ok} 問正解 → 表示「${quiz.big}」`);
  await shot(page, 'quiz-result');
  const locate = await ev(async () => {
    const a = window.app;
    a.quiz.onAction('q-setup');
    a.quiz.config.type = 'locate';
    a.quiz.config.systems.clear();
    a.quiz.config.systems.add('skeletal');
    a.quiz.start();
    const q = a.quiz.questions[0];
    // 正解の部位を画面中央に置き、中央をクリックしたことにする
    const ids = [q.item.parts[0].id];
    const c = window.viewer.centerOf(ids);
    const tries = [[0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0.01], [0, -1, 0.01]];
    let result = null;
    for (const dir of tries) {
      window.viewer.focus(ids, { margin: 3, dir });
      await new Promise((r) => setTimeout(r, 120));
      const r = window.viewer.renderer.domElement.getBoundingClientRect();
      const all = window.viewer.pickAll(r.left + r.width / 2, r.top + r.height / 2);
      if (all.length && all[0].id === ids[0]) { a.quiz.onPick(all[0], all); result = q.result; break; }
    }
    const banner = document.getElementById('quiz-banner').textContent;
    a.setMode('study');
    return { result, name: q.item.ja, banner, shown: window.viewer.stats().shown, center: c };
  });
  check('クイズ（場所当て）：3D 上のクリックで正誤判定、終了後に表示を復元', locate.result === true && locate.shown === 1720, `${locate.name} → ${locate.banner}`);

  check('コンソールにエラー・警告なし（機能確認中）', logs.length === 0, logs.slice(0, 3).join(' | '));
  await page.close();
}

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} / ${results.length} 項目 OK`);
process.exit(failed.length ? 1 : 0);
