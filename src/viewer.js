// 3D ビューア本体（three.js）。部位メッシュの読み込み・表示制御・ピッキング・カメラ操作を担当する。
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { MeshoptDecoder } from 'meshoptimizer/decoder';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

const HILITE = new THREE.Color('#ffd84a');
const HILITE_EMISSIVE = new THREE.Color('#ff9d00');
const GROUP_EMISSIVE = new THREE.Color('#c9820a');
const HOVER_EMISSIVE = new THREE.Color('#5fb7ff');
const BLACK = new THREE.Color(0, 0, 0);

function b64ToBytes(b64) {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(b64);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export class Viewer {
  /**
   * @param {HTMLElement} container
   * @param {{styleOf:(id:string)=>{color:string,roughness?:number,metalness?:number}}} opts
   */
  constructor(container, opts) {
    this.container = container;
    this.styleOf = opts.styleOf;
    this.parts = new Map(); // id -> record
    this.listeners = { pick: [], hover: [], change: [], dblpick: [] };
    this.pickFilter = null;
    this.selection = new Set();
    this.primary = null;
    this.hoverId = null;
    this.xray = false;
    this.clip = { axis: null, value: 0, flip: false };
    this.needsRender = true;
    this.bodyBox = new THREE.Box3(new THREE.Vector3(-0.34, 0, -0.16), new THREE.Vector3(0.34, 1.74, 0.16));

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.localClippingEnabled = true;
    renderer.setClearColor(0x000000, 0);
    container.appendChild(renderer.domElement);
    renderer.domElement.classList.add('viewer-canvas');
    this.renderer = renderer;

    this.scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.55;

    this.camera = new THREE.PerspectiveCamera(32, 1, 0.01, 30);
    this.camera.position.set(0, 1.0, 4.6);
    this.scene.add(this.camera);

    // ライト: カメラ追従のキーライト + 環境光
    const hemi = new THREE.HemisphereLight(0xffffff, 0x8a8076, 0.55);
    this.scene.add(hemi);
    const key = new THREE.DirectionalLight(0xffffff, 1.9);
    key.position.set(0.6, 0.9, 1.6);
    this.camera.add(key);
    this.camera.add(key.target);
    key.target.position.set(0, 0, -1);
    const fill = new THREE.DirectionalLight(0xbfd4ff, 0.5);
    fill.position.set(-1.2, 0.2, 0.8);
    this.camera.add(fill);
    this.camera.add(fill.target);
    fill.target.position.set(0, 0, -1);

    this.root = new THREE.Group();
    this.scene.add(this.root);

    const controls = new OrbitControls(this.camera, renderer.domElement);
    controls.target.set(0, 0.92, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.12;
    controls.zoomToCursor = true;
    controls.minDistance = 0.05;
    controls.maxDistance = 9;
    controls.rotateSpeed = 0.9;
    controls.zoomSpeed = 1.1;
    controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
    controls.addEventListener('change', () => { this.needsRender = true; this._emit('change'); });
    this.controls = controls;

    this.clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
    this.raycaster = new THREE.Raycaster();
    this._pointer = new THREE.Vector2();
    this._tween = null;

    this._bindEvents();
    this.resize();
    const ro = new ResizeObserver(() => this.resize());
    ro.observe(container);
    renderer.setAnimationLoop(() => this._tick());
  }

  on(type, fn) { this.listeners[type].push(fn); }
  _emit(type, ...a) { for (const fn of this.listeners[type]) fn(...a); }

  resize() {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.needsRender = true;
  }

  _tick() {
    if (this._tween) this._stepTween();
    const moved = this.controls.update();
    if (moved || this.needsRender) {
      this.needsRender = false;
      this.renderer.render(this.scene, this.camera);
    }
  }

  // ---------------------------------------------------------------- 読み込み
  /**
   * @param {object} manifest window.ANATOMY_MESH_MANIFEST
   * @param {string[]} ids 読み込む部位 ID
   * @param {string} baseUrl data ディレクトリ
   * @param {(done:number,total:number)=>void} onProgress
   */
  async load(manifest, ids, baseUrl, onProgress) {
    await MeshoptDecoder.ready;
    const want = new Set(ids);
    const byChunk = new Map();
    for (const id of ids) {
      const m = manifest.parts[id];
      if (!m) continue;
      if (!byChunk.has(m[0])) byChunk.set(m[0], []);
      byChunk.get(m[0]).push(id);
    }
    const chunkIds = [...byChunk.keys()].sort((a, b) => a - b);
    let done = 0;
    const pending = new Map();
    window.__ANATOMY_MESH_CHUNK__ = (idx, b64) => {
      const p = pending.get(idx);
      if (p) p(b64);
    };
    const loadChunk = (idx) => new Promise((resolve, reject) => {
      pending.set(idx, resolve);
      const s = document.createElement('script');
      s.src = baseUrl + manifest.chunks[idx].file;
      s.onerror = () => reject(new Error('メッシュデータを読み込めませんでした: ' + s.src));
      document.head.appendChild(s);
      s.onload = () => s.remove();
    });
    // 2 並列で読み込み → 順にデコード
    const queue = chunkIds.slice();
    const worker = async () => {
      while (queue.length) {
        const idx = queue.shift();
        const b64 = await loadChunk(idx);
        pending.delete(idx);
        const bytes = b64ToBytes(b64);
        for (const id of byChunk.get(idx)) {
          if (!want.has(id)) continue;
          this._createPart(id, manifest.parts[id], bytes);
        }
        done++;
        this.needsRender = true;
        if (onProgress) onProgress(done, chunkIds.length);
        await new Promise((r) => setTimeout(r, 0));
      }
    };
    await Promise.all([worker(), worker()]);
    delete window.__ANATOMY_MESH_CHUNK__;
    this.needsRender = true;
  }

  _createPart(id, m, bytes) {
    const [, vOff, vLen, iOff, iLen, nv, ni, mnx, mny, mnz, mxx, mxy, mxz] = m;
    const q = new Uint16Array(nv * 4);
    MeshoptDecoder.decodeVertexBuffer(new Uint8Array(q.buffer), nv, 8, bytes.subarray(vOff, vOff + vLen));
    const idx = new Uint32Array(ni);
    MeshoptDecoder.decodeIndexBuffer(new Uint8Array(idx.buffer), ni, 4, bytes.subarray(iOff, iOff + iLen));
    const pos = new Float32Array(nv * 3);
    const sx = (mxx - mnx) / 65535, sy = (mxy - mny) / 65535, sz = (mxz - mnz) / 65535;
    for (let i = 0; i < nv; i++) {
      pos[i * 3] = mnx + q[i * 4] * sx;
      pos[i * 3 + 1] = mny + q[i * 4 + 1] * sy;
      pos[i * 3 + 2] = mnz + q[i * 4 + 2] * sz;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(new THREE.BufferAttribute(nv < 65536 ? new Uint16Array(idx) : idx, 1));
    geo.computeVertexNormals();
    geo.boundingBox = new THREE.Box3(new THREE.Vector3(mnx, mny, mnz), new THREE.Vector3(mxx, mxy, mxz));
    geo.computeBoundingSphere();

    const st = this.styleOf(id);
    const mat = new THREE.MeshStandardMaterial({
      color: st.color,
      roughness: st.roughness ?? 0.62,
      metalness: st.metalness ?? 0.0,
      envMapIntensity: 1,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.matrixAutoUpdate = false;
    mesh.userData.id = id;
    mesh.visible = false;
    this.root.add(mesh);
    const rec = {
      id, mesh, mat, baseColor: new THREE.Color(st.color),
      shown: false, // レイヤー/個別表示の結果
      layerOpacity: 1,
      alpha: st.alpha ?? 1, // 部位固有の不透明度（角膜・硝子体・皮膚など）
      pickable: true,
    };
    this.parts.set(id, rec);
    if (rec.alpha < 1) this._applyMaterial(rec);
  }

  // ---------------------------------------------------------------- 表示状態
  has(id) { return this.parts.has(id); }

  /** 複数部位の表示/非表示をまとめて設定 */
  setShown(ids, shown) {
    for (const id of ids) {
      const p = this.parts.get(id);
      if (!p) continue;
      p.shown = shown;
      p.mesh.visible = shown;
    }
    this.needsRender = true;
  }

  setLayerOpacity(ids, opacity) {
    for (const id of ids) {
      const p = this.parts.get(id);
      if (!p) continue;
      p.layerOpacity = opacity;
      this._applyMaterial(p);
    }
    this.needsRender = true;
  }

  setSelection(ids, primary = null) {
    const prev = this.selection;
    this.selection = new Set(ids);
    this.primary = primary; // null のときは選択全体を同じ強さで強調する
    if (this.xray) {
      for (const p of this.parts.values()) this._applyMaterial(p);
    } else {
      for (const id of prev) { const p = this.parts.get(id); if (p) this._applyMaterial(p); }
      for (const id of this.selection) { const p = this.parts.get(id); if (p) this._applyMaterial(p); }
    }
    this.needsRender = true;
  }

  setHover(id) {
    if (id === this.hoverId) return;
    const prev = this.parts.get(this.hoverId);
    this.hoverId = id;
    if (prev) this._applyMaterial(prev);
    const cur = this.parts.get(id);
    if (cur) this._applyMaterial(cur);
    this.needsRender = true;
  }

  setXray(on) {
    this.xray = on;
    for (const p of this.parts.values()) this._applyMaterial(p);
    this.needsRender = true;
  }

  /** axis: 'x'|'y'|'z'|null, t: 0..1 (体の範囲に対する割合), flip: 反対側を残す */
  setClip(axis, t = 0.5, flip = false) {
    this.clip = { axis, value: t, flip };
    const b = this.bodyBox;
    if (axis) {
      const n = new THREE.Vector3(axis === 'x' ? 1 : 0, axis === 'y' ? 1 : 0, axis === 'z' ? 1 : 0);
      const lo = axis === 'x' ? b.min.x : axis === 'y' ? b.min.y : b.min.z;
      const hi = axis === 'x' ? b.max.x : axis === 'y' ? b.max.y : b.max.z;
      const c = lo + (hi - lo) * t;
      // 平面より「負側」を残す（flip で反転）
      if (flip) this.clipPlane.set(n, -c);
      else this.clipPlane.set(n.negate(), c);
    }
    for (const p of this.parts.values()) this._applyMaterial(p);
    this.needsRender = true;
  }

  _applyMaterial(p) {
    const mat = p.mat;
    const selected = this.selection.has(p.id);
    const isPrimary = selected && (this.primary === null || p.id === this.primary);
    const hover = p.id === this.hoverId;
    let opacity = p.layerOpacity * p.alpha;
    if (selected) {
      mat.color.copy(p.baseColor).lerp(HILITE, isPrimary ? 0.72 : 0.5);
      mat.emissive.copy(isPrimary ? HILITE_EMISSIVE : GROUP_EMISSIVE);
      mat.emissiveIntensity = hover ? 0.5 : 0.36;
      opacity = p.alpha < 1 ? 0.8 : 1;
    } else {
      mat.color.copy(p.baseColor);
      if (hover) { mat.emissive.copy(HOVER_EMISSIVE); mat.emissiveIntensity = 0.28; }
      else { mat.emissive.copy(BLACK); mat.emissiveIntensity = 0; }
      if (this.xray && this.selection.size) opacity = Math.min(opacity, 0.1);
    }
    // 透視中の選択部位は、薄くした周囲（半透明・深度を書かない）のあとに描く。
    // 先に描くと手前の半透明が何層も重なって、深部の小さな構造ほど強調色がかすんでしまうため。
    const onTop = selected && this.xray;
    const transparent = opacity < 0.999 || onTop;
    if (mat.transparent !== transparent) { mat.transparent = transparent; mat.needsUpdate = true; }
    mat.opacity = opacity;
    mat.depthWrite = !transparent || opacity > 0.6;
    p.mesh.renderOrder = onTop ? 3 : transparent ? 2 : 0;
    p.pickable = !transparent || selected;
    const clipOn = !!this.clip.axis;
    const side = clipOn ? THREE.DoubleSide : THREE.FrontSide;
    if (mat.side !== side) { mat.side = side; mat.needsUpdate = true; }
    const planes = clipOn ? [this.clipPlane] : null;
    if ((mat.clippingPlanes || null) !== planes && !(mat.clippingPlanes && planes && mat.clippingPlanes[0] === planes[0])) {
      mat.clippingPlanes = planes;
      mat.needsUpdate = true;
    }
  }

  // ---------------------------------------------------------------- ピッキング
  _bindEvents() {
    const el = this.renderer.domElement;
    let down = null;
    let lastMove = 0;
    el.addEventListener('pointerdown', (e) => {
      down = { x: e.clientX, y: e.clientY, t: performance.now(), button: e.button };
      this._cancelTween();
    });
    el.addEventListener('pointermove', (e) => {
      if (e.buttons) { if (this.hoverId) { this.setHover(null); this._emit('hover', null, e); } return; }
      const now = performance.now();
      if (now - lastMove < 40) return;
      lastMove = now;
      const hit = this.pick(e.clientX, e.clientY);
      this.setHover(hit ? hit.id : null);
      this._emit('hover', hit, e);
    });
    el.addEventListener('pointerleave', () => { this.setHover(null); this._emit('hover', null, null); });
    el.addEventListener('pointerup', (e) => {
      if (!down) return;
      const d = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      const quick = performance.now() - down.t < 600;
      const btn = down.button;
      down = null;
      if (d > 5 || !quick || btn !== 0) return;
      const all = this.pickAll(e.clientX, e.clientY);
      const hit = all.find((h) => h.opaque) || all[0] || null;
      this._emit('pick', hit, e, all);
    });
    el.addEventListener('dblclick', (e) => {
      const hit = this.pick(e.clientX, e.clientY);
      if (hit) this._emit('dblpick', hit, e);
    });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('wheel', () => this._cancelTween(), { passive: true });
  }

  /**
   * 画面座標の光線が貫く部位を手前から順に返す。
   * 不透明な部位を優先し、半透明（透視中・レイヤー不透明度を下げた部位）は opaque=false として含める。
   */
  pickAll(clientX, clientY) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this._pointer.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this._pointer, this.camera);
    const clipOn = !!this.clip.axis;
    this.raycaster.firstHitOnly = !clipOn;
    const out = [];
    const hits = [];
    for (const p of this.parts.values()) {
      if (!p.shown) continue;
      if (this.pickFilter && !this.pickFilter(p.id)) continue;
      const mesh = p.mesh;
      const geo = mesh.geometry;
      if (!geo.boundsTree) {
        // 光線がバウンディング球に当たったメッシュだけ BVH を作る（遅延構築）
        if (!this.raycaster.ray.intersectsSphere(geo.boundingSphere)) continue;
        geo.computeBoundsTree({ maxLeafTris: 8 });
      }
      hits.length = 0;
      mesh.raycast(this.raycaster, hits);
      let best = null;
      for (const h of hits) {
        if (clipOn && this.clipPlane.distanceToPoint(h.point) < 0) continue;
        if (!best || h.distance < best.distance) best = h;
      }
      if (best) out.push({ id: p.id, point: best.point.clone(), distance: best.distance, opaque: p.pickable !== false });
    }
    out.sort((a, b) => a.distance - b.distance);
    return out;
  }

  /** 画面座標からいちばん手前の部位を求める（不透明な部位を優先） */
  pick(clientX, clientY) {
    const all = this.pickAll(clientX, clientY);
    return all.find((h) => h.opaque) || all[0] || null;
  }

  /** 現在の表示を PNG の data URL にする（背景色つき） */
  snapshot(background = '#12161c') {
    this.renderer.render(this.scene, this.camera);
    const src = this.renderer.domElement;
    const c = document.createElement('canvas');
    c.width = src.width;
    c.height = src.height;
    const g = c.getContext('2d');
    g.fillStyle = background;
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(src, 0, 0);
    return c.toDataURL('image/png');
  }

  // ---------------------------------------------------------------- カメラ
  _boxOf(ids) {
    const box = new THREE.Box3();
    for (const id of ids) {
      const p = this.parts.get(id);
      if (p) box.union(p.mesh.geometry.boundingBox);
    }
    return box;
  }

  /** 部位群の中心（three.js 座標, m）。[x(体の左が+), y(上が+), z(前が+)] */
  centerOf(ids) {
    const box = this._boxOf(ids);
    return box.isEmpty() ? null : box.getCenter(new THREE.Vector3()).toArray();
  }

  /** 指定部位が画面に収まるようにカメラを寄せる */
  focus(ids, { keepDirection = true, margin = 1.5, dir: dirOpt = null, minRadius = 0.02 } = {}) {
    const box = this._boxOf(ids);
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, minRadius);
    const dir = dirOpt
      ? new THREE.Vector3(...dirOpt).normalize()
      : keepDirection
        ? this.camera.position.clone().sub(this.controls.target).normalize()
        : new THREE.Vector3(0, 0, 1);
    const fov = (this.camera.fov * Math.PI) / 180;
    const fovH = 2 * Math.atan(Math.tan(fov / 2) * this.camera.aspect);
    const dist = (radius * margin) / Math.sin(Math.min(fov, fovH) / 2);
    this._startTween(center.clone().add(dir.multiplyScalar(dist)), center);
  }

  /** 視点プリセット: front/back/left/right/top/bottom。対象は現在の注視点のまま全身を収める */
  setView(name, ids = null) {
    const dirs = {
      front: [0, 0, 1], back: [0, 0, -1], left: [1, 0, 0], right: [-1, 0, 0], top: [0, 1, 0.001], bottom: [0, -1, 0.001],
    };
    const d = new THREE.Vector3(...(dirs[name] || dirs.front)).normalize();
    let box = ids && ids.length ? this._boxOf(ids) : new THREE.Box3();
    if (box.isEmpty()) box = this.bodyBox.clone();
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const fov = (this.camera.fov * Math.PI) / 180;
    // 見る方向に応じた縦横の必要サイズ
    const up = Math.abs(d.y) > 0.9 ? size.z : size.y;
    const wide = Math.abs(d.x) > 0.9 ? size.z : size.x;
    const distV = (up / 2) / Math.tan(fov / 2);
    const distH = (wide / 2) / (Math.tan(fov / 2) * this.camera.aspect);
    const dist = Math.max(distV, distH) * 1.12 + 0.2;
    this._startTween(center.clone().add(d.multiplyScalar(dist)), center);
  }

  _startTween(toPos, toTarget, ms = 520) {
    this._tween = {
      t0: performance.now(), ms,
      fromPos: this.camera.position.clone(), toPos,
      fromTarget: this.controls.target.clone(), toTarget,
    };
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) this._tween.ms = 1;
  }
  _cancelTween() { this._tween = null; }
  _stepTween() {
    const tw = this._tween;
    let k = Math.min(1, (performance.now() - tw.t0) / tw.ms);
    k = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
    this.camera.position.lerpVectors(tw.fromPos, tw.toPos, k);
    this.controls.target.lerpVectors(tw.fromTarget, tw.toTarget, k);
    this.needsRender = true;
    if (k >= 1) this._tween = null;
  }

  /** テスト・検証用: 即時にカメラを設定 */
  jumpTo(pos, target) {
    this._tween = null;
    this.camera.position.set(...pos);
    this.controls.target.set(...target);
    this.controls.update();
    this.needsRender = true;
  }

  stats() {
    let tris = 0, shown = 0;
    for (const p of this.parts.values()) {
      if (p.shown) { shown++; tris += p.mesh.geometry.index.count / 3; }
    }
    return { parts: this.parts.size, shown, tris, calls: this.renderer.info.render.calls };
  }
}
