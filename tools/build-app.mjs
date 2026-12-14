// src/main.js → app/app.js（three.js 等をすべて同梱した単一のクラシックスクリプト）
// file:// で index.html を直接開いても動くよう、ES Modules ではなく IIFE で出力する。
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const result = await build({
  entryPoints: [path.join(ROOT, 'src', 'main.js')],
  bundle: true,
  format: 'iife',
  target: ['chrome110', 'edge110', 'firefox115', 'safari16'],
  outfile: path.join(ROOT, 'app', 'app.js'),
  minify: !process.argv.includes('--dev'),
  sourcemap: false,
  legalComments: 'none',
  logLevel: 'info',
  metafile: true,
});
const out = Object.values(result.metafile.outputs)[0];
console.log(`app.js ${(out.bytes / 1024).toFixed(0)} KB`);
