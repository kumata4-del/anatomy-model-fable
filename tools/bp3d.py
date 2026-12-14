# -*- coding: utf-8 -*-
"""BodyParts3D (release 4.0 / 3.0) の読み込み共通処理。

source-data/ 以下の zip と対応表を読み、OBJ を numpy 配列に変換してキャッシュする。
"""
import collections
import functools
import os
import re
import zipfile

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC4 = os.path.join(ROOT, "source-data", "bodyparts3d")
SRC3 = os.path.join(ROOT, "source-data", "bodyparts3d_v3")
BUILD = os.path.join(ROOT, "build")
CACHE = os.path.join(BUILD, "cache")


def read_tsv(path):
    with open(path, encoding="utf-8") as f:
        rows = [line.rstrip("\n").split("\t") for line in f]
    return rows[1:]


def parse_obj(data):
    """OBJ (三角形のみ, 'f v//vn') -> (V float32 Nx3, F int32 Mx3)"""
    vs = []
    fs = []
    for line in data.split(b"\n"):
        if line.startswith(b"v "):
            vs.append(line[2:])
        elif line.startswith(b"f "):
            fs.append(line[2:])
    V = np.array(b" ".join(vs).split(), dtype=np.float64).reshape(-1, 3)
    toks = b" ".join(fs).split()
    F = np.array([t.split(b"/", 1)[0] for t in toks], dtype=np.int64).reshape(-1, 3) - 1
    return V, F


def weld(V, F):
    """同一座標の頂点を結合し、縮退三角形を除く。"""
    key = np.round(V * 1000.0).astype(np.int64)
    uniq, inv = np.unique(key, axis=0, return_inverse=True)
    inv = inv.reshape(-1)
    V2 = np.zeros((len(uniq), 3), np.float64)
    V2[inv] = V
    F2 = inv[F]
    ok = (F2[:, 0] != F2[:, 1]) & (F2[:, 1] != F2[:, 2]) & (F2[:, 0] != F2[:, 2])
    return V2, F2[ok]


def _load_zip(zip_path, cache_name):
    os.makedirs(CACHE, exist_ok=True)
    cache_path = os.path.join(CACHE, cache_name)
    if os.path.exists(cache_path):
        npz = np.load(cache_path)
        ids = sorted(set(k[:-2] for k in npz.files))
        return {i: (npz[i + "_v"], npz[i + "_f"]) for i in ids}
    out = {}
    with zipfile.ZipFile(zip_path) as z:
        names = [n for n in z.namelist() if n.endswith(".obj")]
        for k, n in enumerate(names):
            pid = re.sub(r".*/|\.obj$", "", n)
            V, F = parse_obj(z.read(n))
            V, F = weld(V, F)
            out[pid] = (V.astype(np.float32), F.astype(np.int32))
            if k % 300 == 0:
                print(f"  parse {cache_name}: {k}/{len(names)}", flush=True)
    flat = {}
    for pid, (V, F) in out.items():
        flat[pid + "_v"] = V
        flat[pid + "_f"] = F
    np.savez(cache_path, **flat)
    return out


def load_v4_meshes():
    return _load_zip(os.path.join(SRC4, "isa_BP3D_4.0_obj_99.zip"), "v4.npz")


def load_v3_meshes():
    return _load_zip(os.path.join(SRC3, "BodyParts3D_3.0_obj_99.zip"), "v3.npz")


def load_v4_tables():
    """4.0 (IS-A ツリー) の表から「部位」= 最も具体的な概念ごとの要素グループを作る。"""
    pl = read_tsv(os.path.join(SRC4, "isa_parts_list.txt"))
    ep = read_tsv(os.path.join(SRC4, "isa_element_parts.txt"))
    inc = read_tsv(os.path.join(SRC4, "isa_inclusion_relation_list.txt"))
    info = {r[0]: {"en": r[2], "kanji": r[3] if r[3] != r[2] else "", "kana": r[4] if r[4] != r[2] else ""} for r in pl}
    elems = collections.defaultdict(set)
    for c, _n, e in ep:
        elems[c].add(e)
    by_elem = collections.defaultdict(list)
    for c, es in elems.items():
        for e in es:
            by_elem[e].append(c)
    parents = collections.defaultdict(list)
    for p, _pn, c, _cn in inc:
        parents[c].append(p)

    @functools.lru_cache(None)
    def depth(c):
        return 0 if c not in parents else 1 + max(depth(p) for p in parents[c])

    groups = collections.defaultdict(list)
    for e, cs in by_elem.items():
        best = sorted(cs, key=lambda c: (len(elems[c]), -depth(c), c))[0]
        groups[best].append(e)
    for g in groups.values():
        g.sort()
    return info, elems, groups, parents


def load_v3_tables():
    pl = read_tsv(os.path.join(SRC3, "parts_list.txt"))
    info = {r[0]: {"en": r[1], "kanji": r[2], "kana": r[3]} for r in pl}
    return info


def concat_meshes(meshes):
    Vs = []
    Fs = []
    off = 0
    for V, F in meshes:
        Vs.append(V)
        Fs.append(F + off)
        off += len(V)
    return np.concatenate(Vs), np.concatenate(Fs)
