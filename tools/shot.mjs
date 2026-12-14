// ヘッドレス Chrome/Edge で index.html を file:// から開き、スクリーンショットを撮る開発用ツール。
// 例: node tools/shot.mjs out.png "?view=front&sys=skeletal" [--eval "js"] [--size 1400x900]
import puppeteer from 'puppeteer-core';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const out = args[0] || '.tmp/shot.png';
const query = args[1] && !args[1].startsWith('--') ? args[1] : '';
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const [w, h] = opt('size', '1500x950').split('x').map(Number);
const evalJs = opt('eval', '');
const candidates = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
];
const exe = candidates.find((p) => fs.existsSync(p));
const browser = await puppeteer.launch({
  executablePath: exe,
  headless: true,
  userDataDir: path.join(ROOT, '.tmp', 'chrome-profile'),
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--allow-file-access-from-files=false', `--window-size=${w},${h}`, '--hide-scrollbars'],
});
const page = await browser.newPage();
await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
page.on('requestfailed', (r) => logs.push(`[requestfailed] ${r.url()} ${r.failure()?.errorText}`));
const url = pathToFileURL(path.join(ROOT, 'index.html')).href + query;
const t0 = Date.now();
await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction('window.__anatomyReady === true', { timeout: 120000 }).catch((e) => logs.push('[timeout] ready flag not set'));
const loadMs = Date.now() - t0;
if (evalJs) {
  const r = await page.evaluate(`(async()=>{ ${evalJs} })()`).catch((e) => 'EVAL ERROR: ' + e.message);
  if (r !== undefined) console.log('eval result:', typeof r === 'string' ? r : JSON.stringify(r));
}
await new Promise((r) => setTimeout(r, Number(opt('wait', '600'))));
await page.screenshot({ path: path.resolve(ROOT, out) });
console.log(`saved ${out}  load ${loadMs} ms`);
if (logs.length) console.log(logs.slice(0, 40).join('\n'));
await browser.close();
