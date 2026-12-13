// Builders for small UDIF disk images with an HFS+ volume, so the tests can make damaged ones.
// Nothing here ships in the app bundle.

export const CHUNK_ZERO = 0x00000000;
export const CHUNK_RAW = 0x00000001;
export const CHUNK_ZLIB = 0x80000005;
export const CHUNK_END = 0xffffffff;

const SECTOR = 512;
const BLOCK = 4096;
const NODE = 4096;
const encoder = new TextEncoder();

export interface HfsRecord {
  readonly parentId: number;
  readonly name: string;
  /** A folder has `folderId`; a file has `fileId` and may have `content`. */
  readonly folderId?: number;
  readonly fileId?: number;
  readonly content?: Uint8Array;
  /** Blocks of `content` named by the file's own extent; the rest need overflow records. */
  readonly inlineBlocks?: number;
  /** The file's Finder type and creator, four characters each, such as "slnk" and "rhap". */
  readonly finderInfo?: { readonly type: string; readonly creator: string };
}

/** One record of the extents overflow file, for the data fork of `fileId`. */
export interface OverflowRecord {
  readonly fileId: number;
  readonly startBlock: number;
  readonly extents: readonly { start: number; count: number }[];
}

export interface HfsOptions {
  /** Changes the leaf node after it is written. `offsets` are the record offsets, free space last. */
  readonly editLeaf?: (leaf: Uint8Array, offsets: number[]) => void;
  /** Records for the extents overflow file. The content of the first file starts at block 5. */
  readonly overflow?: readonly OverflowRecord[];
  /** Changes the overflow leaf node after it is written. */
  readonly editOverflowLeaf?: (leaf: Uint8Array, offsets: number[]) => void;
}

function writeName(view: DataView, at: number, name: string) {
  for (let index = 0; index < name.length; index++)
    view.setUint16(at + index * 2, name.charCodeAt(index));
}

/** The record offsets of a leaf node, with the start of the free space last. */
function leafOffsets(leaf: Uint8Array, records: number): number[] {
  const view = new DataView(leaf.buffer, leaf.byteOffset, leaf.length);
  return Array.from({ length: records + 1 }, (_, index) => view.getUint16(NODE - 2 * (index + 1)));
}

/** Writes a header node and one leaf node holding `records` into two nodes of `tree`. */
function writeTree(tree: Uint8Array, records: readonly Uint8Array[]): Uint8Array {
  const treeView = new DataView(tree.buffer, tree.byteOffset, tree.length);
  // Header node: kind 1, then the tree header record.
  tree[8] = 1;
  treeView.setUint16(10, 1);
  treeView.setUint32(24, 1);
  treeView.setUint32(28, 1);
  treeView.setUint16(32, NODE);
  treeView.setUint32(36, 2);
  const leaf = tree.subarray(NODE, 2 * NODE);
  const leafView = new DataView(leaf.buffer, leaf.byteOffset, leaf.length);
  leaf[8] = 0xff;
  leaf[9] = 1;
  leafView.setUint16(10, records.length);
  const offsets: number[] = [];
  let at = 14;
  for (const record of records) {
    offsets.push(at);
    leaf.set(record, at);
    at += record.length;
  }
  offsets.push(at);
  offsets.forEach((offset, index) => leafView.setUint16(NODE - 2 * (index + 1), offset));
  return leaf;
}

function catalogRecord(record: HfsRecord, content: { start: number; blocks: number } | null) {
  const keyLength = 6 + 2 * record.name.length;
  const isFolder = record.folderId !== undefined;
  const bytes = new Uint8Array(2 + keyLength + (isFolder ? 88 : 248));
  const view = new DataView(bytes.buffer);
  view.setUint16(0, keyLength);
  view.setUint32(2, record.parentId);
  view.setUint16(6, record.name.length);
  writeName(view, 8, record.name);
  const data = 2 + keyLength;
  if (isFolder) {
    view.setInt16(data, 1);
    view.setUint32(data + 8, record.folderId!);
    return bytes;
  }
  view.setInt16(data, 2);
  view.setUint32(data + 8, record.fileId ?? 0);
  if (record.finderInfo) {
    bytes.set(encoder.encode(record.finderInfo.type), data + 48);
    bytes.set(encoder.encode(record.finderInfo.creator), data + 52);
  }
  if (record.content && content) {
    const inline = record.inlineBlocks ?? content.blocks;
    view.setBigUint64(data + 88, BigInt(record.content.length));
    view.setUint32(data + 88 + 12, content.blocks);
    view.setUint32(data + 88 + 16, content.start);
    view.setUint32(data + 88 + 20, inline);
  }
  return bytes;
}

function overflowRecord(record: OverflowRecord) {
  const bytes = new Uint8Array(2 + 10 + 64);
  const view = new DataView(bytes.buffer);
  view.setUint16(0, 10);
  view.setUint32(4, record.fileId);
  view.setUint32(8, record.startBlock);
  record.extents.forEach((extent, index) => {
    view.setUint32(12 + index * 8, extent.start);
    view.setUint32(12 + index * 8 + 4, extent.count);
  });
  return bytes;
}

/** The raw bytes of an HFS+ volume: one catalog leaf node and the files' contents. */
export function hfsVolume(records: readonly HfsRecord[], options: HfsOptions = {}): Uint8Array {
  const contents = records.filter((record) => record.content);
  const contentBlocks = contents.map((record) => Math.ceil(record.content!.length / BLOCK));
  const firstContentBlock = options.overflow ? 5 : 3;
  const totalBlocks = firstContentBlock + contentBlocks.reduce((sum, count) => sum + count, 0) + 1;
  const volume = new Uint8Array(totalBlocks * BLOCK);
  const volumeView = new DataView(volume.buffer);

  // The volume header sits 1,024 bytes in.
  volume.set(encoder.encode("H+"), 1024);
  volumeView.setUint32(1024 + 40, BLOCK);
  // The catalog fork: two blocks, the header node and the leaf node.
  volumeView.setBigUint64(1024 + 272, BigInt(2 * NODE));
  volumeView.setUint32(1024 + 272 + 12, 2);
  volumeView.setUint32(1024 + 272 + 16, 1);
  volumeView.setUint32(1024 + 272 + 20, 2);
  if (options.overflow) {
    volumeView.setBigUint64(1024 + 192, BigInt(2 * NODE));
    volumeView.setUint32(1024 + 192 + 12, 2);
    volumeView.setUint32(1024 + 192 + 16, 3);
    volumeView.setUint32(1024 + 192 + 20, 2);
    const overflowLeaf = writeTree(
      volume.subarray(3 * BLOCK, 5 * BLOCK),
      options.overflow.map(overflowRecord),
    );
    options.editOverflowLeaf?.(overflowLeaf, leafOffsets(overflowLeaf, options.overflow.length));
  }

  let nextContent = firstContentBlock;
  let contentIndex = 0;
  const encoded = records.map((record) => {
    if (!record.content) return catalogRecord(record, null);
    const blocks = contentBlocks[contentIndex]!;
    contentIndex += 1;
    const bytes = catalogRecord(record, { start: nextContent, blocks });
    volume.set(record.content, nextContent * BLOCK);
    nextContent += blocks;
    return bytes;
  });
  const leaf = writeTree(volume.subarray(BLOCK, 3 * BLOCK), encoded);
  options.editLeaf?.(leaf, leafOffsets(leaf, records.length));
  return volume;
}

/** Writes record offset number `index` into the leaf's offset table. */
export function setLeafOffset(leaf: Uint8Array, index: number, value: number) {
  new DataView(leaf.buffer, leaf.byteOffset, leaf.length).setUint16(NODE - 2 * (index + 1), value);
}

/** A volume that holds a root folder named "Vol" and the given records under it. */
export function volumeRecords(...records: HfsRecord[]): HfsRecord[] {
  return [{ parentId: 1, name: "Vol", folderId: 2 }, ...records];
}

export interface ChunkSpec {
  readonly type: number;
  readonly startSector: number;
  readonly sectors: number;
  /** Offset of the compressed bytes from the start of the data fork. */
  readonly offset: number;
  readonly length: number;
}

function blockTable(chunks: readonly ChunkSpec[]): Uint8Array {
  const table = new Uint8Array(204 + 40 * (chunks.length + 1));
  const view = new DataView(table.buffer);
  table.set(encoder.encode("mish"), 0);
  view.setUint32(4, 1);
  view.setUint32(200, chunks.length + 1);
  const entries = [
    ...chunks,
    { type: CHUNK_END, startSector: 0, sectors: 0, offset: 0, length: 0 },
  ];
  entries.forEach((chunk, index) => {
    const at = 204 + index * 40;
    view.setUint32(at, chunk.type);
    view.setBigUint64(at + 8, BigInt(chunk.startSector));
    view.setBigUint64(at + 16, BigInt(chunk.sectors));
    view.setBigUint64(at + 24, BigInt(chunk.offset));
    view.setBigUint64(at + 32, BigInt(chunk.length));
  });
  return table;
}

function base64(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}

/** The data fork, the property list and the "koly" trailer, in that order. */
export function udifBytes(input: {
  readonly data: Uint8Array;
  readonly partitions: readonly {
    readonly name: string;
    readonly chunks: readonly ChunkSpec[];
  }[];
}): Uint8Array<ArrayBuffer> {
  const entries = input.partitions
    .map(
      (partition) =>
        `<dict><key>Data</key><data>${base64(blockTable(partition.chunks))}</data><key>Name</key><string>${partition.name}</string></dict>`,
    )
    .join("");
  const plist = encoder.encode(
    `<plist><dict><key>resource-fork</key><dict><key>blkx</key><array>${entries}</array></dict></dict></plist>`,
  );
  const out = new Uint8Array(input.data.length + plist.length + SECTOR);
  out.set(input.data, 0);
  out.set(plist, input.data.length);
  const trailer = new DataView(out.buffer, input.data.length + plist.length, SECTOR);
  out.set(encoder.encode("koly"), input.data.length + plist.length);
  trailer.setUint32(4, 4);
  trailer.setUint32(8, SECTOR);
  trailer.setBigUint64(24, 0n);
  trailer.setBigUint64(32, BigInt(input.data.length));
  trailer.setBigUint64(216, BigInt(input.data.length));
  trailer.setBigUint64(224, BigInt(plist.length));
  return out;
}

/** An image whose one partition holds the volume as a single stored (raw) chunk. */
export function rawImage(volume: Uint8Array): Uint8Array<ArrayBuffer> {
  return udifBytes({
    data: volume,
    partitions: [
      {
        name: "disk image (Apple_HFS : 1)",
        chunks: [
          {
            type: CHUNK_RAW,
            startSector: 0,
            sectors: volume.length / SECTOR,
            offset: 0,
            length: volume.length,
          },
        ],
      },
    ],
  });
}

export async function zlibBytes(bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([new Uint8Array(bytes)])
    .stream()
    .pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
