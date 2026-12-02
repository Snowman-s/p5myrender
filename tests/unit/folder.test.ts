import { describe, expect, it } from 'vitest';
import type { Folder, Layer, LayerNode } from '../../src/state/layer';
import {
  allNodes, ancestors, canClip, contains, isInside, isShown, leaves, locate, restoreTree, snapshotTree, topIndex, treeBelow,
} from '../../src/state/tree';

// 木をたどる処理は画像を使わないので、画像の無いレイヤーもどきで確かめる
const layer = (id: string, patch: Partial<Layer> = {}) =>
  ({ id, name: id, kind: 'raster', visible: true, opacity: 1, blend: 'normal', clip: false, lockAlpha: false, ...patch }) as Layer;
const folder = (id: string, children: LayerNode[], patch: Partial<Folder> = {}): Folder =>
  ({ id, name: id, kind: 'folder', children, visible: true, opacity: 1, blend: 'passThrough', open: true, ...patch });

/** 下から: a, F[b, G[c, d]], e */
function sample() {
  const a = layer('a'), b = layer('b'), c = layer('c'), d = layer('d'), e = layer('e');
  const G = folder('G', [c, d]);
  const F = folder('F', [b, G]);
  return { a, b, c, d, e, F, G, top: [a, F, e] as LayerNode[] };
}

describe('レイヤーの木', () => {
  it('画像のあるレイヤーを下から順に並べる', () => {
    const { top } = sample();
    expect(leaves(top).map((l) => l.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(allNodes(top).map((l) => l.id)).toEqual(['a', 'b', 'c', 'd', 'G', 'F', 'e']);
  });

  it('項目の場所と、含むフォルダーを探す', () => {
    const { top, c, F, G } = sample();
    const at = locate(top, 'c')!;
    expect(at.node).toBe(c);
    expect(at.parent).toBe(G);
    expect(at.index).toBe(0);
    expect(ancestors(top, c)).toEqual([F, G]);
    expect(topIndex(top, c)).toBe(1);
    expect(isInside(F, c)).toBe(true);
    expect(isInside(G, F)).toBe(false);
    expect(contains(top, c)).toBe(true);
    expect(contains(top, layer('c'))).toBe(false);
    expect(locate(top, 'zz')).toBeNull();
  });

  it('外側のフォルダーが非表示なら、中のレイヤーも表示されていない扱い', () => {
    const { top, c, F } = sample();
    expect(isShown(top, c)).toBe(true);
    F.visible = false;
    expect(isShown(top, c)).toBe(false);
  });

  it('クリッピングできるのは、すぐ下に同じフォルダーのレイヤーがあるときだけ', () => {
    const { top, F } = sample();
    expect(canClip(top, 0)).toBe(false);
    expect(canClip(top, 1)).toBe(true);
    // e のすぐ下はフォルダー
    expect(canClip(top, 2)).toBe(false);
    expect(canClip(F.children, 0)).toBe(false);
    expect(canClip(F.children, 1)).toBe(true);
  });

  it('下にあるものだけの木: 含むフォルダーは、下の中身だけを持つ写しになる', () => {
    const { top, a, b, c, d, e, F, G } = sample();
    const below = treeBelow(top, d);
    expect(below.map((n) => n.id)).toEqual(['a', 'F']);
    const f2 = below[1] as Folder;
    expect(f2).not.toBe(F);
    expect(f2.children.map((n) => n.id)).toEqual(['b', 'G']);
    expect((f2.children[1] as Folder).children).toEqual([c]);
    // 元の木は変えない
    expect(G.children).toEqual([c, d]);
    expect(treeBelow(top, a)).toEqual([]);
    expect(treeBelow(top, e).map((n) => n.id)).toEqual(['a', 'F']);
    expect(treeBelow(top, b).map((n) => n.id)).toEqual(['a', 'F']);
    expect((treeBelow(top, b)[1] as Folder).children).toEqual([]);
  });

  it('写しに戻すと、フォルダーの中の並びも戻る(取り消しに使う)', () => {
    const { top, b, c, d, e, F, G } = sample();
    const before = snapshotTree(top);
    // c を G から出して一番上へ、e を F の中へ
    G.children.splice(0, 1);
    top.push(c);
    top.splice(2, 1);
    F.children.push(e);
    const after = snapshotTree(top);
    expect(leaves(top).map((l) => l.id)).toEqual(['a', 'b', 'd', 'e', 'c']);

    let restored = restoreTree(before);
    expect(leaves(restored).map((l) => l.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(F.children).toEqual([b, G]);
    expect(G.children).toEqual([c, d]);
    restored = restoreTree(after);
    expect(leaves(restored).map((l) => l.id)).toEqual(['a', 'b', 'd', 'e', 'c']);
  });
});
