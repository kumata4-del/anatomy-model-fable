# -*- coding: utf-8 -*-
"""BodyParts3D 3.0 座標系 → 4.0 座標系への位置合わせ（ワープ）。

4.0 では骨格が再調整され座標が変わったため、3.0 にしか無い部位（肺・一部の筋など）を
そのまま重ねるとずれる。両リリースに共通して存在する部位（アンカー）ごとに
3.0→4.0 のアフィン変換を ICP で推定し、移植したいメッシュの各頂点には
近傍アンカーの変換を距離重みでブレンドして適用する。
"""
import numpy as np
from scipy.spatial import cKDTree


def _subsample(P, n, seed=0):
    if len(P) <= n:
        return P
    rng = np.random.default_rng(seed)
    return P[rng.choice(len(P), n, replace=False)]


def _solve_affine(src, dst):
    """最小二乗で dst ≈ src @ M.T + t となる 3x4 行列を返す。"""
    A = np.hstack([src, np.ones((len(src), 1))])
    X, *_ = np.linalg.lstsq(A, dst, rcond=None)
    return X.T  # 3x4


def _solve_similarity(src, dst):
    """回転 + 一様スケール + 平行移動（Umeyama）。"""
    mu_s = src.mean(0)
    mu_d = dst.mean(0)
    S = src - mu_s
    D = dst - mu_d
    H = S.T @ D / len(src)
    U, sig, Vt = np.linalg.svd(H)
    d = np.sign(np.linalg.det(Vt.T @ U.T))
    E = np.diag([1, 1, d])
    R = Vt.T @ E @ U.T
    var = (S ** 2).sum() / len(src)
    scale = (sig * np.diag(E)).sum() / var
    M = scale * R
    t = mu_d - M @ mu_s
    return np.hstack([M, t[:, None]])


def apply(T, P):
    return P @ T[:, :3].T + T[:, 3]


def fit_transform(P3, P4, n=1500, iters=25):
    """P3 (3.0 の頂点) を P4 (4.0 の頂点) に重ねる変換 (3x4) と残差 [mm] を返す。"""
    a = _subsample(P3.astype(np.float64), n, 1)
    b = _subsample(P4.astype(np.float64), n, 2)
    # 初期値: バウンディングボックスの中心合わせ（スケールは 1 に近い範囲に制限）
    c3 = (P3.min(0) + P3.max(0)) / 2
    c4 = (P4.min(0) + P4.max(0)) / 2
    T = np.hstack([np.eye(3), (c4 - c3)[:, None]])
    tree_b = cKDTree(b)
    for it in range(iters):
        ta = apply(T, a)
        _d1, i1 = tree_b.query(ta)
        tree_a = cKDTree(ta)
        _d2, i2 = tree_a.query(b)
        src = np.vstack([a, a[i2]])
        dst = np.vstack([b[i1], b])
        if it < iters // 2 or len(a) < 60:
            T = _solve_similarity(src, dst)
        else:
            T = _solve_affine(src, dst)
    ta = apply(T, a)
    d1, _ = tree_b.query(ta)
    d2, _ = cKDTree(ta).query(b)
    resid = float((d1.mean() + d2.mean()) / 2)
    return T, resid


class Warp:
    def __init__(self, anchors, samples_per_anchor=250, k=24):
        """anchors: list of (name, P3 vertices, T 3x4)"""
        pts = []
        idx = []
        self.T = np.stack([a[2] for a in anchors])
        self.names = [a[0] for a in anchors]
        for i, (_name, P3, _T) in enumerate(anchors):
            s = _subsample(P3.astype(np.float64), samples_per_anchor, 3 + i)
            pts.append(s)
            idx.append(np.full(len(s), i))
        self.pts = np.vstack(pts)
        self.idx = np.concatenate(idx)
        self.tree = cKDTree(self.pts)
        self.k = k

    def __call__(self, P, exclude=None):
        P = P.astype(np.float64)
        k = self.k
        kk = k * 3 if exclude is not None else k
        d, j = self.tree.query(P, k=kk)
        ai = self.idx[j]  # (N,kk) anchor index
        if exclude is not None:
            bad = np.isin(ai, list(exclude))
            d = np.where(bad, np.inf, d)
            order = np.argsort(d, axis=1)[:, :k]
            d = np.take_along_axis(d, order, 1)
            ai = np.take_along_axis(ai, order, 1)
        # 適応的なガウス重み（k 番目の近傍までの距離を尺度に）
        finite = np.where(np.isfinite(d), d, 0)
        h = np.maximum(finite.max(1, keepdims=True) * 0.6, 4.0)
        w = np.exp(-(d / h) ** 2)
        w = np.where(np.isfinite(d), w, 0) + 1e-12
        w /= w.sum(1, keepdims=True)
        out = np.zeros_like(P)
        # ブレンド: Σ w_i * T_{a_i}(p)
        Tn = self.T[ai]  # (N,k,3,4)
        tp = np.einsum("nkij,nj->nki", Tn[:, :, :, :3], P) + Tn[:, :, :, 3]
        out = (w[:, :, None] * tp).sum(1)
        return out
