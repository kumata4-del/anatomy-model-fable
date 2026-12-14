# -*- coding: utf-8 -*-
"""BodyParts3D → build/raw/{parts.json, meshes.bin}

- 土台: release 4.0 (IS-A ツリー, 2234 要素) を「最も具体的な概念」ごとにまとめた部位
- 補完: 4.0 に存在しない部位（肺葉・咀嚼筋・表情筋・腹壁の筋・広背筋 など）を
        release 3.0 から取り出し、4.0 の座標系へワープして追加
- 追加（任意）: tools/synth.py を置けば、データに無い構造の模式形状を追加できる（現在は未使用）

実行: python tools/extract_meshes.py
"""
import json
import os
import pickle
import re
import sys
import time

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bp3d  # noqa: E402
import warp  # noqa: E402

OUT = os.path.join(bp3d.BUILD, "raw")

# release 3.0 から移植する部位（英語名。left/right は自動展開）
TRANSPLANT_BILATERAL = [
    # 咀嚼筋
    "temporalis", "medial pterygoid",
    # 表情筋
    "buccinator", "corrugator supercilii", "depressor anguli oris", "depressor labii inferioris",
    "depressor septi nasi", "frontalis", "levator anguli oris", "levator labii superioris",
    "levator labii superioris alaeque nasi", "mentalis", "nasalis", "occipitalis", "procerus",
    "risorius", "temporoparietalis", "zygomaticus major", "zygomaticus minor",
    # 体幹
    "rectus abdominis", "internal oblique", "transversus abdominis", "pyramidalis",
    "quadratus lumborum", "latissimus dorsi", "multifidus", "inguinal ligament", "costal cartilage",
    # 四肢
    "extensor digitorum brevis",
]
TRANSPLANT_PATTERNS = [
    "superficial part of {s} masseter", "deep part of {s} masseter",
    "upper head of {s} lateral pterygoid", "lower head of {s} lateral pterygoid",
    "orbital part of {s} orbicularis oculi", "palpebral part of {s} orbicularis oculi",
    "set of dorsal interossei of {s} foot",
    "upper lobe of {s} lung", "lower lobe of {s} lung",
]
TRANSPLANT_SINGLE = [
    "orbicularis oris", "aponeurosis of epicranius", "middle lobe of lung",
    # 4.0 では片側しか収録されていないもの
    "inferior oblique part of right longus colli", "superior oblique part of right longus colli",
    "vertical intermediate part of right longus colli", "left intermediate tendon",
]

# release 4.0 の要素ファイルのうち、同じ形状が旧版・別名・鏡像として重複収録されているもの（tools/find_duplicate_elements.py で検出）。
DROP_ELEMENTS = {
    # 骨盤底（左側に鏡像版と専用版が二重にある）
    "FJ1449M", "FJ1450", "FJ1450M", "FJ1453M", "FJ1457M", "FJ1458M", "FJ1465", "FJ1465M",
    "FJ1844",            # 脳底動脈（重複）
    "FJ1846", "FJ3421",  # 腹腔動脈（重複・celiac trunk）
    "FJ3082",            # 門脈（pre-hepatic portal vein = hepatic portal vein）
    "FJ1858", "FJ2409",  # 肝区域の旧版（IX = 後上区域の重複、VII = VI の重複）
    "FJ1883",            # 尾状葉の胆管（重複）
    "FJ2629", "FJ1896",  # 膵実質・膵管（重複）
    "FJ1916", "FJ2386", "FJ1924", "FJ2394",  # 右肝動脈の枝（区域枝と重複）
    "FJ2011", "FJ3644",  # 上腸間膜動脈（重複）
    "FJ2025",            # 結腸辺縁動脈（重複）
    "FJ3437",            # 回腸動脈（回結腸動脈回腸枝と重複）
    "FJ3576", "FJ3476",  # 腎動脈本幹（重複）
    "FJ3530", "FJ3615",  # 「上腹壁静脈」とされているが形状は浅腹壁静脈の重複
    "FJ2440", "FJ3201",  # 輪状軟骨・舌骨（重複）
    "FJ3427",            # 下行大動脈（胸大動脈＋腹大動脈と重複）
}
# 別の概念へ付け替える要素: 「肝区域 VIII」の 2 要素のうち後上部の FJ2823 は Couinaud の S7 に相当する
MOVE_ELEMENTS = {"FJ2823": "hepatovenous segment vii"}
# 4.0 の表記の誤り（左右が逆で、形状は深頭のもの）を直す
RELABEL = {
    "right flexor pollicis brevis": "deep head of left flexor pollicis brevis",
    "left flexor pollicis brevis": "deep head of right flexor pollicis brevis",
    # 左右の表記が実際の位置と逆になっているもの
    "right middle pharyngeal constrictor": "left middle pharyngeal constrictor",
    "left middle pharyngeal constrictor": "right middle pharyngeal constrictor",
    "right ascending lumbar vein": "left ascending lumbar vein",
    "left ascending lumbar vein": "right ascending lumbar vein",
    "brachium of right superior colliculus": "brachium of left superior colliculus",
    "brachium of left superior colliculus": "brachium of right superior colliculus",
}

# アンカーとして使わない部位（形が作り直されており変換推定が無意味）
ANCHOR_EXCLUDE = {"skin"}
ANCHOR_MAX_RESID = 6.0
ANCHOR_FORCE = {"diaphragm"}


# 移植した深層の筋群が、4.0 側の浅層（被覆する構造）の表面から突き出さないようにする規則。
# 同じ規則に属する筋には空間的に共通の「内向きシフト量」を与え、層の順序を保つ。
COVER_RULES = [
    (r"rectus abdominis|pyramidalis|internal oblique|transversus abdominis",
     ["left external oblique", "right external oblique", "linea alba"]),
]


def vertex_normals(V, F):
    n = np.zeros_like(V, dtype=np.float64)
    fn = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
    for k in range(3):
        np.add.at(n, F[:, k], fn)
    ln = np.linalg.norm(n, axis=1, keepdims=True)
    return n / np.maximum(ln, 1e-12)


def push_group_under(members, covers, margin=2.0, n_theta=360, dz=2.5):
    """members (移植部位) を covers (4.0 の被覆構造) の外側面より内側へ寄せる。

    体幹の軸まわりの円柱座標 (θ, z) で被覆面の外側半径 R(θ,z) の深度マップを作り、
    members のうち R - margin より外にある分をシフト量 S(θ,z) とする。S は (θ,z) だけの
    なめらかな関数にして全 member に共通に適用するので、層の重なり順は保たれる。
    """
    from scipy import ndimage
    CV = np.concatenate([np.vstack([c["V"], c["V"][c["F"]].mean(1)]).astype(np.float64) for c in covers])
    cx, cy = CV[:, 0].mean(), CV[:, 1].mean()
    z0 = CV[:, 2].min() - 10
    nz = int((CV[:, 2].max() + 10 - z0) / dz) + 1

    def cells(P):
        dx, dy = P[:, 0] - cx, P[:, 1] - cy
        r = np.hypot(dx, dy)
        ti = np.floor((np.arctan2(dy, dx) + np.pi) / (2 * np.pi) * n_theta).astype(int) % n_theta
        zi = np.floor((P[:, 2] - z0) / dz).astype(int)
        return r, ti, zi, dx, dy

    r, ti, zi, _dx, _dy = cells(CV)
    R = np.full((n_theta, nz), -np.inf)
    np.maximum.at(R, (ti, np.clip(zi, 0, nz - 1)), r)
    # 小さな穴を近傍の値で埋める（被覆の縁は広げない程度）
    filled = ndimage.maximum_filter(R, size=3, mode=("wrap", "nearest"))
    R = np.where(np.isfinite(R), R, filled)
    # 被覆の縁（面が内側へ回り込む所）は信頼できないので 3 セル分けずる
    valid = ndimage.binary_erosion(np.isfinite(R), iterations=3)
    R = np.where(valid, R, -np.inf)
    S = np.zeros((n_theta, nz))
    for m in members:
        r, ti, zi, _dx, _dy = cells(m["V"].astype(np.float64))
        ok = (zi >= 0) & (zi < nz)
        need = np.zeros(len(r))
        Rv = R[ti[ok], zi[ok]]
        nd = r[ok] - (Rv - margin)
        # 9mm を超える「突き出し」は被覆の縁の影響による誤検出とみなして無視する
        need[ok] = np.where(np.isfinite(Rv) & (nd > 0) & (nd < 9.0), nd, 0.0)
        np.maximum.at(S, (ti[ok], zi[ok]), need[ok])
    raw = ndimage.maximum_filter(S, size=5, mode=("wrap", "nearest"))
    S = raw
    for _ in range(3):
        S = np.maximum(raw, ndimage.gaussian_filter(S, sigma=3.0, mode=("wrap", "nearest")))
    S = ndimage.gaussian_filter(S, sigma=1.2, mode=("wrap", "nearest")) * 1.08
    for m in members:
        V = m["V"].astype(np.float64)
        r, ti, zi, dx, dy = cells(V)
        amt = S[ti, np.clip(zi, 0, nz - 1)]
        amt = np.minimum(amt, np.maximum(r - 20.0, 0))
        k = (r - amt) / np.maximum(r, 1e-9)
        V[:, 0] = cx + dx * k
        V[:, 1] = cy + dy * k
        m["V"] = V.astype(np.float32)
        print("    push %-36s moved %5d verts, mean %.1f max %.1f mm" % (m["en"], int((amt > 0.2).sum()), amt.mean(), amt.max()))


def reject_outlier_anchors(anchors, max_linear_dev=0.4, max_disp_dev=10.0, k=10):
    """ICP が誤った対応（繰り返し構造の 1 つずれ等）に落ちたアンカーを除く。

    - 線形部分が恒等変換から大きく外れているもの
    - 重心での変位が、近傍アンカーの変位の中央値と大きく食い違うもの
    """
    from scipy.spatial import cKDTree
    cents = np.array([a[1].mean(0) for a in anchors], dtype=np.float64)
    disp = np.array([warp.apply(a[2], c[None])[0] - c for a, c in zip(anchors, cents)])
    lin = np.array([np.linalg.norm(a[2][:, :3] - np.eye(3)) for a in anchors])
    keep = lin < max_linear_dev
    for _ in range(3):
        idx = np.where(keep)[0]
        tree = cKDTree(cents[idx])
        _d, j = tree.query(cents, k=min(k + 1, len(idx)))
        med = np.median(disp[idx][j[:, 1:]], axis=1)
        dev = np.linalg.norm(disp - med, axis=1)
        new_keep = keep & (dev < max_disp_dev)
        if new_keep.sum() == keep.sum():
            break
        keep = new_keep
    dropped = [anchors[i][0] for i in range(len(anchors)) if not keep[i]]
    print("  rejected anchors (%d): %s" % (len(dropped), ", ".join(dropped)))
    return [a for a, k_ in zip(anchors, keep) if k_]


def musculoskeletal_ids():
    """release 3.0 の便宜的 part-of ツリーで骨格系・筋系に属する部位 ID の集合。"""
    rows = bp3d.read_tsv(os.path.join(bp3d.SRC3, "conventional_part_of.txt"))
    comp = bp3d.read_tsv(os.path.join(bp3d.SRC3, "composite_parts.txt"))
    children = {}
    name = {}
    for p, pn, c, cn in rows:
        children.setdefault(p, []).append(c)
        name[p] = pn
        name[c] = cn
    for c, cn, p, pn in comp:
        children.setdefault(c, []).append(p)
    roots = [i for i, n in name.items() if n in ("skeletal system", "muscular system", "diaphragm")]
    out = set()
    stack = list(roots)
    while stack:
        x = stack.pop()
        if x in out:
            continue
        out.add(x)
        stack.extend(children.get(x, []))
    return out


def main():
    t0 = time.time()
    os.makedirs(OUT, exist_ok=True)
    m4 = bp3d.load_v4_meshes()
    m3 = bp3d.load_v3_meshes()
    info4, elems4, groups4, _parents4 = bp3d.load_v4_tables()
    info3 = bp3d.load_v3_tables()
    print("loaded", len(m4), len(m3), "%.1fs" % (time.time() - t0), flush=True)

    parts = []
    used_ids = set()

    # ---- release 4.0 の部位 -------------------------------------------------
    cid_by_en = {info4[c]["en"].lower(): c for c in groups4}
    groups4 = {c: [e for e in es if e in m4 and e not in DROP_ELEMENTS and e not in MOVE_ELEMENTS]
               for c, es in groups4.items()}
    for e, target in MOVE_ELEMENTS.items():
        groups4[cid_by_en[target]].append(e)
    for cid, es in sorted(groups4.items()):
        if not es:
            continue
        V, F = bp3d.concat_meshes([m4[e] for e in es])
        i = info4[cid]
        en = RELABEL.get(i["en"].lower(), i["en"])
        parts.append({"id": cid, "src": "4.0", "en": en, "kanji": i["kanji"], "kana": i["kana"],
                      "elements": es, "V": V, "F": F})
        used_ids.add(cid)

    # ---- 3.0 → 4.0 ワープの準備 ---------------------------------------------
    name4 = {}
    for c, i in info4.items():
        name4.setdefault(i["en"].lower(), c)
    by_name3 = {info3[p]["en"].lower(): p for p in m3}
    cache = os.path.join(bp3d.CACHE, "anchors_v2.pkl")
    if os.path.exists(cache):
        fits = pickle.load(open(cache, "rb"))
    else:
        fits = {}
        for nm, pid3 in by_name3.items():
            c4 = name4.get(nm)
            if not c4 or c4 not in elems4:
                continue
            V3 = m3[pid3][0]
            V4 = np.concatenate([m4[e][0] for e in sorted(elems4[c4]) if e in m4])
            T, r = warp.fit_transform(V3, V4)
            fits[nm] = (T, r)
        pickle.dump(fits, open(cache, "wb"))
    # 内臓は 4.0 で骨格と独立に動かされているため、アンカーは骨格系・筋系（＋横隔膜）に限る
    ms_ids = musculoskeletal_ids()
    anchors = [(nm, m3[by_name3[nm]][0], T) for nm, (T, r) in sorted(fits.items())
               if nm not in ANCHOR_EXCLUDE and by_name3[nm] in ms_ids
               and (r < ANCHOR_MAX_RESID or nm in ANCHOR_FORCE)]
    anchors = reject_outlier_anchors(anchors)
    print("anchors", len(anchors), "of", len(fits), "%.1fs" % (time.time() - t0), flush=True)
    W = warp.Warp(anchors)

    # ---- release 3.0 からの移植 ---------------------------------------------
    names = list(TRANSPLANT_SINGLE)
    for b in TRANSPLANT_BILATERAL:
        names += ["left " + b, "right " + b]
    for p in TRANSPLANT_PATTERNS:
        names += [p.format(s="left"), p.format(s="right")]
    for nm in names:
        pid3 = by_name3.get(nm)
        if pid3 is None:
            print("  !! 3.0 に見つからない:", nm)
            continue
        if nm in name4 and groups4.get(name4[nm]):
            print("  !! 4.0 に既にある:", nm)
            continue
        V3, F3 = m3[pid3]
        Vw = W(V3).astype(np.float32)
        pid = pid3 if pid3 not in used_ids else pid3 + "_v3"
        used_ids.add(pid)
        i = info3[pid3]
        parts.append({"id": pid, "src": "3.0w", "en": i["en"], "kanji": i["kanji"], "kana": i["kana"],
                      "elements": [pid3], "V": Vw, "F": F3})
        d = np.linalg.norm(Vw - V3, axis=1)
        print("  + %-45s disp mean %.1f max %.1f" % (nm, d.mean(), d.max()))

    for pattern, cover_names in COVER_RULES:
        by_en = {p["en"].lower(): p for p in parts}
        members = [p for p in parts if p["src"] == "3.0w" and re.search(pattern, p["en"].lower())]
        push_group_under(members, [by_en[n] for n in cover_names])

    # ---- 模式的に生成する部位 -------------------------------------------------
    try:
        import synth
        by_en = {p["en"].lower(): p for p in parts}
        for sp in synth.build(by_en):
            sp.setdefault("kanji", "")
            sp.setdefault("kana", "")
            sp["src"] = "synth"
            sp["elements"] = []
            parts.append(sp)
            print("  * synth", sp["id"], sp["en"], len(sp["V"]), len(sp["F"]))
    except ImportError:
        print("synth.py なし: 模式部位はスキップ")

    # ---- 書き出し -----------------------------------------------------------
    meta = []
    off = 0
    with open(os.path.join(OUT, "meshes.bin"), "wb") as f:
        for p in parts:
            V = np.ascontiguousarray(p["V"], dtype=np.float32)
            F = np.ascontiguousarray(p["F"], dtype=np.uint32)
            f.write(V.tobytes())
            f.write(F.tobytes())
            en = p["en"]
            low = en.lower()
            side = "L" if re.search(r"\bleft\b", low) else ("R" if re.search(r"\bright\b", low) else "")
            meta.append({
                "id": p["id"], "src": p["src"], "en": en, "kanji": p["kanji"], "kana": p["kana"],
                "side": side, "elements": p["elements"],
                "nv": int(len(V)), "nf": int(len(F)), "offset": off,
                "bmin": [round(float(x), 2) for x in V.min(0)], "bmax": [round(float(x), 2) for x in V.max(0)],
            })
            off += V.nbytes + F.nbytes
    with open(os.path.join(OUT, "parts.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=0)
    print("parts", len(meta), "verts", sum(m["nv"] for m in meta), "faces", sum(m["nf"] for m in meta),
          "bytes", off, "%.1fs" % (time.time() - t0))


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
