// Ported from t3code (MIT), apps/mobile/src/features/files/zipTree.ts and packages/shared/src/path.ts @ 5769aab5. See ../LICENSE.t3code

export interface ZipEntry {
  readonly path: string;
  readonly name: string;
  readonly isDirectory: boolean;
  readonly sizeBytes: number;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

export interface ZipTreeNode {
  readonly path: string;
  readonly label: string;
  readonly entry: ZipEntry | null;
  readonly children: ReadonlyArray<ZipTreeNode>;
  readonly fileCount: number;
}

export interface ZipTreeRow {
  readonly node: ZipTreeNode;
  readonly depth: number;
}

interface MutableNode {
  path: string;
  name: string;
  entry: ZipEntry | null;
  children: Map<string, MutableNode>;
}

// Latin letters NFKD leaves whole (ł, ø, ß) or splits with a spacing mark (Ŀ, ŉ).
const LATIN_FOLDS: Record<string, string> = {
  Ŀ: "L",
  ŀ: "l",
  ŉ: "n",
  Đ: "D",
  đ: "d",
  Ð: "D",
  ð: "d",
  ß: "ss",
  ẞ: "SS",
  Ł: "L",
  ł: "l",
  Ø: "O",
  ø: "o",
  Æ: "AE",
  æ: "ae",
  Œ: "OE",
  œ: "oe",
  Þ: "TH",
  þ: "th",
  Ħ: "H",
  ħ: "h",
  ı: "i",
  ĸ: "q",
  Ŋ: "N",
  ŋ: "n",
  Ŧ: "T",
  ŧ: "t",
};
const LATIN_FOLD_PATTERN = new RegExp(`[${Object.keys(LATIN_FOLDS).join("")}]`, "g");

/** Folds accented Latin letters to ASCII ("tìm" -> "tim"); other scripts pass through. */
function foldLatinDiacritics(text: string): string {
  return text
    .replace(LATIN_FOLD_PATTERN, (letter) => LATIN_FOLDS[letter] ?? letter)
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "");
}

/** Lowercases and folds accented Latin letters, leaving marks on other scripts intact. */
function foldSearchText(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFC")
    .replace(/\p{Script=Latin}\p{M}*/gu, (letter) => foldLatinDiacritics(letter));
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function compareNodes(left: MutableNode, right: MutableNode): number {
  const leftFolder = left.entry === null;
  if (leftFolder !== (right.entry === null)) return leftFolder ? -1 : 1;
  return collator.compare(left.name, right.name);
}

function freeze(node: MutableNode): ZipTreeNode {
  let current = node;
  let label = node.name;
  while (current.path !== "" && current.entry === null && current.children.size === 1) {
    const [only] = current.children.values();
    if (!only || only.entry !== null) break;
    current = only;
    label = `${label}/${only.name}`;
  }
  const children = [...current.children.values()].sort(compareNodes).map(freeze);
  return {
    path: current.path,
    label,
    entry: current.entry,
    children,
    fileCount:
      current.entry === null ? children.reduce((sum, child) => sum + child.fileCount, 0) : 1,
  };
}

/** Folders first, a chain of single-child folders as one label. Names are display text only. */
export function buildZipTree(entries: ReadonlyArray<ZipEntry>): ReadonlyArray<ZipTreeNode> {
  const root: MutableNode = { path: "", name: "", entry: null, children: new Map() };
  for (const entry of entries) {
    const parts = entry.path.split("/").filter(Boolean);
    let current = root;
    parts.forEach((part, index) => {
      const leaf = index === parts.length - 1 && !entry.isDirectory;
      // Files stay keyed by their raw path so `/a.txt` and `a.txt` remain two openable rows.
      const key = leaf ? `f:${entry.path}` : `d:${part}`;
      let child = current.children.get(key);
      if (!child) {
        child = {
          // Built from the parent, not by re-joining the segments, so deep paths stay linear.
          path: current.path ? `${current.path}/${part}` : part,
          name: part,
          entry: leaf ? entry : null,
          children: new Map(),
        };
        current.children.set(key, child);
      }
      current = child;
    });
  }
  return freeze(root).children;
}

/** The list key of a node: a file and the folder its name implies can share `path`. */
export function zipTreeNodeKey(node: ZipTreeNode): string {
  return node.entry ? `f:${node.entry.path}` : `d:${node.path}`;
}

function flatten(
  output: ZipTreeRow[],
  node: ZipTreeNode,
  depth: number,
  collapsed: ReadonlySet<string>,
  query: string,
): boolean {
  if (node.entry) {
    if (query && !foldSearchText(node.entry.path).includes(query)) return false;
    output.push({ node, depth });
    return true;
  }
  const children: ZipTreeRow[] = [];
  let visible = !query;
  if (query || !collapsed.has(node.path)) {
    for (const child of node.children) {
      if (flatten(children, child, depth + 1, collapsed, query)) visible = true;
    }
  }
  if (!visible) return false;
  output.push({ node, depth }, ...children);
  return true;
}

/** The visible rows of the tree: a filter shows every matching file under its folders. */
export function flattenZipTree(
  nodes: ReadonlyArray<ZipTreeNode>,
  collapsed: ReadonlySet<string>,
  query: string,
): ReadonlyArray<ZipTreeRow> {
  const output: ZipTreeRow[] = [];
  const normalized = foldSearchText(query.trim());
  for (const node of nodes) flatten(output, node, 0, collapsed, normalized);
  return output;
}

export interface ZipFolderLabel {
  readonly prefix: string;
  readonly name: string;
}

export function zipFolderLabel(label: string): ZipFolderLabel {
  const parts = label.split("/");
  const name = parts.at(-1) ?? label;
  if (parts.length > 3) return { prefix: `${parts[0]}/…/${parts.at(-2)}/`, name };
  return { prefix: parts.length > 1 ? `${parts.slice(0, -1).join("/")}/` : "", name };
}
