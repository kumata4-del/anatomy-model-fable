// build/raw/{parts.json, meshes.bin} → app/data/meshes/chunk-NN.js + app/data/mesh-manifest.js
//
// 各部位のメッシュを簡略化 (meshoptimizer) → 16bit 量子化 → meshopt 圧縮し、
// file:// で直接開いても読める「クラシックスクリプト (JS) 内の base64」として書き出す。
//
// 実行: node tools/pack_meshes.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MeshoptSimplifier, MeshoptEncoder } from 'meshoptimizer';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RAW = path.join(ROOT, 'build', 'raw');
const OUT = path.join(ROOT, 'app', 'data');
const OUT_MESH = path.join(OUT, 'meshes');

// BodyParts3D 座標 (mm, x=左, y=後, z=上) → three.js 座標 (m, X=左, Y=上, Z=前)
const SHIFT_Y_BP = 100.8; // 体の前後中心を Z=0 に
const SHIFT_Z_BP = 78.2; // 足底を Y=0 に
const SCALE = 0.001;

const CHUNK_BYTES = 1_400_000;

function targetFaces(nf, part) {
  if (part.en === 'skin') return 60000;
  if (nf <= 900) return nf;
  return Math.min(nf, Math.max(900, Math.round(34 * Math.sqrt(nf))));
}

async function main() {
  await MeshoptSimplifier.ready;
  await MeshoptEncoder.ready;
  const parts = JSON.parse(fs.readFileSync(path.join(RAW, 'parts.json'), 'utf8'));
  const bin = fs.readFileSync(path.join(RAW, 'meshes.bin'));
  let order = parts.map((p, i) => i);
  // 読み込み順: catalog があればその優先度（骨→筋→…）に従う
  const orderFile = path.join(ROOT, 'build', 'part-order.json');
  let include = null;
  if (fs.existsSync(orderFile)) {
    const ids = JSON.parse(fs.readFileSync(orderFile, 'utf8'));
    const rank = new Map(ids.map((id, i) => [id, i]));
    include = rank;
    order = order.filter((i) => rank.has(parts[i].id)).sort((a, b) => rank.get(parts[a].id) - rank.get(parts[b].id));
    console.log(`part-order.json: ${order.length}/${parts.length} parts included`);
  }

  fs.rmSync(OUT_MESH, { recursive: true, force: true });
  fs.mkdirSync(OUT_MESH, { recursive: true });

  const manifest = { format: 1, chunks: [], parts: {} };
  let chunkBufs = [];
  let chunkSize = 0;
  let totalIn = 0;
  let totalOut = 0;
  let totalVerts = 0;
  let totalBytes = 0;

  const flush = () => {
    if (!chunkBufs.length) return;
    const idx = manifest.chunks.length;
    const buf = Buffer.concat(chunkBufs);
    const name = `chunk-${String(idx).padStart(2, '0')}.js`;
    const b64 = buf.toString('base64');
    fs.writeFileSync(path.join(OUT_MESH, name), `window.__ANATOMY_MESH_CHUNK__(${idx},"${b64}");\n`);
    manifest.chunks.push({ file: `meshes/${name}`, bytes: buf.length });
    totalBytes += b64.length;
    chunkBufs = [];
    chunkSize = 0;
  };

  for (const pi of order) {
    const p = parts[pi];
    const vBytes = p.nv * 12;
    const fBytes = p.nf * 12;
    const src = new Float32Array(bin.buffer.slice(bin.byteOffset + p.offset, bin.byteOffset + p.offset + vBytes));
    const idxSrc = new Uint32Array(bin.buffer.slice(bin.byteOffset + p.offset + vBytes, bin.byteOffset + p.offset + vBytes + fBytes));

    // 座標変換
    const pos = new Float32Array(p.nv * 3);
    for (let i = 0; i < p.nv; i++) {
      pos[i * 3] = src[i * 3] * SCALE;
      pos[i * 3 + 1] = (src[i * 3 + 2] + SHIFT_Z_BP) * SCALE;
      pos[i * 3 + 2] = -(src[i * 3 + 1] + SHIFT_Y_BP) * SCALE;
    }

    // 簡略化
    const tf = targetFaces(p.nf, p);
    let indices = idxSrc;
    if (tf < p.nf) {
      const maxErr = p.en === 'skin' ? 0.0015 : 0.0009; // [m] 絶対誤差の上限
      const [res] = MeshoptSimplifier.simplify(idxSrc, pos, 3, tf * 3, maxErr, ['ErrorAbsolute']);
      indices = res;
    }
    // 未使用頂点の除去 + 並べ替え（圧縮率のため）
    const [remap, unique] = MeshoptEncoder.reorderMesh(indices, true, true);
    const nv = unique;
    const pos2 = new Float32Array(nv * 3);
    for (let i = 0; i < p.nv; i++) {
      const r = remap[i];
      if (r === 0xffffffff) continue;
      pos2[r * 3] = pos[i * 3];
      pos2[r * 3 + 1] = pos[i * 3 + 1];
      pos2[r * 3 + 2] = pos[i * 3 + 2];
    }
    // bbox + 16bit 量子化
    const mn = [Infinity, Infinity, Infinity];
    const mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < nv; i++) {
      for (let k = 0; k < 3; k++) {
        const v = pos2[i * 3 + k];
        if (v < mn[k]) mn[k] = v;
        if (v > mx[k]) mx[k] = v;
      }
    }
    const q = new Uint16Array(nv * 4);
    for (let i = 0; i < nv; i++) {
      for (let k = 0; k < 3; k++) {
        const ext = mx[k] - mn[k] || 1;
        q[i * 4 + k] = Math.round(((pos2[i * 3 + k] - mn[k]) / ext) * 65535);
      }
    }
    const ni = indices.length;
    const vEnc = MeshoptEncoder.encodeVertexBuffer(new Uint8Array(q.buffer), nv, 8);
    const iEnc = MeshoptEncoder.encodeIndexBuffer(new Uint8Array(indices.buffer, indices.byteOffset, ni * 4), ni, 4);

    if (chunkSize + vEnc.length + iEnc.length > CHUNK_BYTES && chunkSize > 0) flush();
    const ci = manifest.chunks.length;
    const vOff = chunkSize;
    chunkBufs.push(Buffer.from(vEnc));
    chunkSize += vEnc.length;
    const iOff = chunkSize;
    chunkBufs.push(Buffer.from(iEnc));
    chunkSize += iEnc.length;
    const r5 = (x) => Math.round(x * 1e5) / 1e5;
    manifest.parts[p.id] = [ci, vOff, vEnc.length, iOff, iEnc.length, nv, ni, ...mn.map(r5), ...mx.map(r5)];
    totalIn += p.nf;
    totalOut += ni / 3;
    totalVerts += nv;
  }
  flush();
  fs.writeFileSync(path.join(OUT, 'mesh-manifest.js'), `window.ANATOMY_MESH_MANIFEST=${JSON.stringify(manifest)};\n`);
  console.log(
    `parts ${order.length}  faces ${totalIn} -> ${totalOut}  verts ${totalVerts}  chunks ${manifest.chunks.length}  js bytes ${(totalBytes / 1e6).toFixed(1)} MB`
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
