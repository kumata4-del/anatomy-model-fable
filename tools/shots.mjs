// 開発用: 1 回のブラウザ起動で複数のスクリーンショットを撮る。
// 使い方: node tools/shots.mjs steps.json [query] [--size WxH] [--dpr N]
//   各ステップには eval（事前に実行する JS）、move/click/modclick/drag/wheel/key/type（入力操作）、after（操作後に実行する JS）を指定できる。
//   steps.json = [{ "name": "front", "eval": "viewer.setView('front')", "wait": 300 }, ...]
import puppeteer from 'puppeteer-core';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const steps = JSON.parse(fs.readFileSync(path.resolve(ROOT, args[0]), 'utf8'));
const query = args[1] && !args[1].startsWith('--') ? args[1] : '';
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const [w, h] = opt('size', '1500x950').split('x').map(Number);
const exe = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p));
const browser = await puppeteer.launch({
  executablePath: exe, headless: true, userDataDir: path.join(ROOT, '.tmp', 'chrome-profile'),
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', `--window-size=${w},${h}`, '--hide-scrollbars'],
});
const page = await browser.newPage();
await page.setViewport({ width: w, height: h, deviceScaleFactor: Number(opt('dpr', '1')) });
const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
page.on('requestfailed', (r) => logs.push(`[requestfailed] ${r.url()} ${r.failure()?.errorText}`));
await page.goto(pathToFileURL(path.join(ROOT, 'index.html')).href + query, { waitUntil: 'load' });
await page.waitForFunction('window.__anatomyReady === true', { timeout: 120000 }).catch(() => logs.push('[timeout] ready flag not set'));
for (const s of steps) {
  if (s.eval) {
    const r = await page.evaluate(`(async()=>{ ${s.eval} })()`).catch((e) => 'EVAL ERROR: ' + e.message);
    if (r !== undefined && r !== null) console.log(`${s.name}:`, typeof r === 'string' ? r : JSON.stringify(r));
  }
  if (s.move) await page.mouse.move(s.move[0], s.move[1]);
  if (s.click) await page.mouse.click(s.click[0], s.click[1], s.mods ? {} : {});
  if (s.modclick) { await page.keyboard.down(s.modclick[2]); await page.mouse.click(s.modclick[0], s.modclick[1]); await page.keyboard.up(s.modclick[2]); }
  if (s.drag) { await page.mouse.move(s.drag[0], s.drag[1]); await page.mouse.down(); await page.mouse.move(s.drag[2], s.drag[3], { steps: 8 }); await page.mouse.up(); }
  if (s.wheel) { await page.mouse.move(s.wheel[0], s.wheel[1]); await page.mouse.wheel({ deltaY: s.wheel[2] }); }
  if (s.key) await page.keyboard.press(s.key);
  if (s.type) await page.keyboard.type(s.type);
  if (s.after) {
    await new Promise((r) => setTimeout(r, s.afterWait ?? 250));
    const r = await page.evaluate(`(async()=>{ ${s.after} })()`).catch((e) => 'EVAL ERROR: ' + e.message);
    if (r !== undefined && r !== null) console.log(`${s.name} (after):`, typeof r === 'string' ? r : JSON.stringify(r));
  }
  await new Promise((r) => setTimeout(r, s.wait ?? 350));
  if (s.name && !s.noshot) {
    const clip = s.clip ? { clip: s.clip } : {};
    await page.screenshot({ path: path.join(ROOT, '.tmp', s.name + '.png'), ...clip });
  }
}
if (logs.length) console.log(logs.slice(0, 60).join('\n'));
await browser.close();
