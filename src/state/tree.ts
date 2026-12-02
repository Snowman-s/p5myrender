/** レイヤーの木(フォルダーの入れ子)をたどる補助。DOM に頼らないので単体テストできる */
import { isFolder, type Folder, type Layer, type LayerNode } from './layer';

export interface Located {
  node: LayerNode;
  /** 入っているフォルダー。一番外なら null */
  parent: Folder | null;
  /** node が入っている配列(一番外なら doc.layers) */
  siblings: LayerNode[];
  index: number;
}

/** 画像を持つレイヤーを、下から順に並べる */
export function leaves(nodes: LayerNode[]): Layer[] {
  const out: Layer[] = [];
  for (const n of nodes) {
    if (isFolder(n)) out.push(...leaves(n.children));
    else out.push(n);
  }
  return out;
}

/** フォルダーも含めたすべての項目(下から順。フォルダーは中身より後) */
export function allNodes(nodes: LayerNode[]): LayerNode[] {
  const out: LayerNode[] = [];
  for (const n of nodes) {
    if (isFolder(n)) out.push(...allNodes(n.children));
    out.push(n);
  }
  return out;
}

export function locate(nodes: LayerNode[], id: string, parent: Folder | null = null): Located | null {
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.id === id) return { node: n, parent, siblings: nodes, index: i };
    if (isFolder(n)) {
      const found = locate(n.children, id, n);
      if (found) return found;
    }
  }
  return null;
}

export function contains(nodes: LayerNode[], node: LayerNode): boolean {
  return locate(nodes, node.id)?.node === node;
}

/** 外側から順に並べた、node を含むフォルダー */
export function ancestors(nodes: LayerNode[], node: LayerNode): Folder[] {
  const path: Folder[] = [];
  const walk = (list: LayerNode[]): boolean => {
    for (const n of list) {
      if (n === node) return true;
      if (isFolder(n)) {
        path.push(n);
        if (walk(n.children)) return true;
        path.pop();
      }
    }
    return false;
  };
  return walk(nodes) ? path : [];
}

/** 自分と、入っているフォルダーがすべて表示中か */
export function isShown(nodes: LayerNode[], node: LayerNode): boolean {
  return node.visible && ancestors(nodes, node).every((f) => f.visible);
}

/** node を含む一番外の項目の、一番外の配列での位置 */
export function topIndex(nodes: LayerNode[], node: LayerNode): number {
  const outer = ancestors(nodes, node)[0] ?? node;
  return nodes.indexOf(outer);
}

/** folder の中(入れ子を含む)に node があるか */
export function isInside(folder: Folder, node: LayerNode): boolean {
  return folder.children.some((c) => c === node || (isFolder(c) && isInside(c, node)));
}

/** クリッピングできる位置か。すぐ下に、同じフォルダーの中のレイヤー(フォルダーではない)が必要 */
export function canClip(siblings: LayerNode[], index: number): boolean {
  return index > 0 && !isFolder(siblings[index - 1]);
}

/**
 * node より下にあるものだけを残した木。node を含むフォルダーは、node より下の中身だけを持つ形で残す
 * (フォルダーの合成モードや不透明度を、下の絵にも掛けるため)
 */
export function treeBelow(nodes: LayerNode[], node: LayerNode): LayerNode[] {
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n === node) return nodes.slice(0, i);
    if (isFolder(n) && isInside(n, node)) return [...nodes.slice(0, i), { ...n, children: treeBelow(n.children, node) }];
  }
  return [...nodes];
}

/** 並び(一番外とフォルダーごとの配列)の写し。取り消しで構成を戻すのに使う */
export interface TreeSnapshot {
  top: LayerNode[];
  folders: [Folder, LayerNode[]][];
}

export function snapshotTree(nodes: LayerNode[]): TreeSnapshot {
  return {
    top: [...nodes],
    folders: allNodes(nodes).filter(isFolder).map((f) => [f, [...f.children]]),
  };
}

/** 写しの状態に戻す。戻した一番外の配列を返す(doc.layers に入れる) */
export function restoreTree(s: TreeSnapshot): LayerNode[] {
  for (const [f, children] of s.folders) f.children = [...children];
  return [...s.top];
}
