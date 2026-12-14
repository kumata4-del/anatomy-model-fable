# 開発用: 4.0 の要素ファイル (FJ####) 単位で、形状が重複しているものを探す
import sys, os, json, numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bp3d
from scipy.spatial import cKDTree
M = bp3d.load_v4_meshes()
info, elems, groups, parents = bp3d.load_v4_tables()
ps = json.load(open('build/raw/parts.json', encoding='utf8'))
e2p = {}
for p in ps:
    for e in p.get('elements', []): e2p[e] = p['en']
ids = sorted(e for e in e2p if e in M)
V = [M[i][0].astype(np.float64) for i in ids]
bmin = np.array([v.min(0) for v in V]); bmax = np.array([v.max(0) for v in V])
vol = np.prod(np.maximum(bmax - bmin, 1), axis=1)
trees = {}
def tree(j):
    if j not in trees: trees[j] = cKDTree(V[j])
    return trees[j]
rng = np.random.default_rng(1)
def samp(i): return V[i] if len(V[i]) <= 300 else V[i][rng.choice(len(V[i]), 300, replace=False)]
TH = float(sys.argv[1]) if len(sys.argv) > 1 else 1.5
for i in range(len(ids)):
    imin = np.maximum(bmin, bmin[i]); imax = np.minimum(bmax, bmax[i])
    inter = np.prod(np.maximum(imax - imin, 0), axis=1)
    for j in np.nonzero(inter > 0.5 * vol[i])[0]:
        if j <= i: continue
        d, _ = tree(j).query(samp(i)); f = np.mean(d < TH)
        if f < 0.85: continue
        d2, _ = tree(i).query(samp(j)); g = np.mean(d2 < TH)
        if g < 0.85: continue
        print(f'{f:.2f}/{g:.2f} med {np.median(d):.2f}  {ids[i]} {e2p[ids[i]]} ({len(M[ids[i]][1])})  ==  {ids[j]} {e2p[ids[j]]} ({len(M[ids[j]][1])})')
