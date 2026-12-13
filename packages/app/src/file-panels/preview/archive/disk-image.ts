// Ported from t3code (MIT), apps/web/src/components/files/diskImage.ts @ 5769aab5. See ../LICENSE.t3code
import { isPreviewError, PreviewError } from "../preview-failure";
import type { ArchiveEntry } from "./archive-protocol";
import { inputInPieces } from "./gunzip";

/**
 * Lists an Apple disk image (UDIF .dmg) holding an HFS+ volume by reading only the trailer, the
 * block map and the volume's catalog. Every caller holds the whole file; the reader still copies
 * only the ranges it needs.
 *
 * The image is untrusted, so every size, range and record that it names is checked before it is
 * used: compressed ranges must lie inside the file and may not overlap, the work one listing or one
 * file read may do is capped, and each B-tree record is read only inside its own span.
 */

export interface ByteSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array<ArrayBuffer>>;
}

const SECTOR = 512;
const MAX_CHUNK_BYTES = 64 * 1024 * 1024;
const MAX_CATALOG_BYTES = 128 * 1024 * 1024;
const MAX_PLIST_BYTES = 16 * 1024 * 1024;
const MAX_REQUEST_BYTES = 16 * 1024 * 1024;
const CACHE_BYTES = 96 * 1024 * 1024;
const MAX_OVERFLOW_EXTENTS = 100_000;
const MAX_PATH_LENGTH = 4096;
const MAX_DEPTH = 512;
const DISK_IMAGE_MAX_ENTRIES = 100_000;
/** HFS+ names are at most 255 UTF-16 units. */
const MAX_NAME_LENGTH = 255;

/** The caps on what one image may make the reader do. A test can pass smaller ones. */
export interface DiskImageLimits {
  /** Chunk bytes that one listing, or one file read, may copy or inflate. */
  readonly workBytes: number;
  /** UTF-16 units of all catalog names. */
  readonly nameUnits: number;
  /** Characters of all listed paths. */
  readonly pathUnits: number;
}

const DEFAULT_LIMITS: DiskImageLimits = {
  workBytes: 512 * 1024 * 1024,
  nameUnits: 16 * 1024 * 1024,
  pathUnits: 32 * 1024 * 1024,
};

const damaged = () => new PreviewError("diskImageDamaged");
const tooMuchWork = () => new PreviewError("diskImageTooMuchWork");

/** The chunk bytes that may still be copied or inflated. */
interface WorkBudget {
  remaining: number;
}

const isTooMuchWork = (error: unknown) =>
  isPreviewError(error) && error.code === "diskImageTooMuchWork";

function spend(budget: WorkBudget, bytes: number) {
  if (bytes > budget.remaining) throw tooMuchWork();
  budget.remaining -= bytes;
}

export function bytesSource(bytes: Uint8Array<ArrayBuffer>): ByteSource {
  return {
    size: bytes.length,
    read: async (offset, length) => {
      if (offset < 0 || length < 0 || offset + length > bytes.length) throw damaged();
      return bytes.slice(offset, offset + length);
    },
  };
}

const u64 = (view: DataView, at: number) => {
  const value = view.getBigUint64(at);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw damaged();
  return Number(value);
};
const sectors = (view: DataView, at: number) => {
  const value = u64(view, at) * SECTOR;
  if (!Number.isSafeInteger(value)) throw damaged();
  return value;
};
const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
const ascii = (bytes: Uint8Array, at: number, length: number) =>
  String.fromCharCode(...bytes.subarray(at, at + length));

// UDIF block chunk types.
const CHUNK_ZERO = 0x00000000;
const CHUNK_RAW = 0x00000001;
const CHUNK_IGNORE = 0x00000002;
const CHUNK_ADC = 0x80000004;
const CHUNK_ZLIB = 0x80000005;
const CHUNK_COMMENT = 0x7ffffffe;
const CHUNK_END = 0xffffffff;

interface Chunk {
  readonly type: number;
  readonly start: number;
  readonly length: number;
  readonly compressedOffset: number;
  readonly compressedLength: number;
}

interface Partition {
  readonly name: string;
  readonly chunks: readonly Chunk[];
}

const isStored = (chunk: Chunk) =>
  chunk.type === CHUNK_RAW || chunk.type === CHUNK_ZLIB || chunk.type === CHUNK_ADC;

/** Apple Data Compression, the LZ77 variant of old UDCO images. */
function decompressAdc(input: Uint8Array, outputLength: number) {
  const output = new Uint8Array(outputLength);
  let read = 0;
  let written = 0;
  while (read < input.length && written < outputLength) {
    const byte = input[read]!;
    let length: number;
    let distance: number;
    if (byte & 0x80) {
      length = (byte & 0x7f) + 1;
      if (read + 1 + length > input.length || written + length > outputLength) throw damaged();
      output.set(input.subarray(read + 1, read + 1 + length), written);
      read += length + 1;
      written += length;
      continue;
    }
    if (byte & 0x40) {
      if (read + 2 >= input.length) throw damaged();
      length = (byte & 0x3f) + 4;
      distance = ((input[read + 1]! << 8) | input[read + 2]!) + 1;
      read += 3;
    } else {
      if (read + 1 >= input.length) throw damaged();
      length = ((byte & 0x3c) >> 2) + 3;
      distance = (((byte & 0x03) << 8) | input[read + 1]!) + 1;
      read += 2;
    }
    if (distance > written || written + length > outputLength) throw damaged();
    // Matches may overlap their own output, so copy byte by byte.
    for (let index = 0; index < length; index++)
      output[written + index] = output[written - distance + index]!;
    written += length;
  }
  if (written !== outputLength) throw damaged();
  return output;
}

/**
 * Inflates one zlib chunk to exactly `outputLength` bytes. The input is fed in small pieces, so
 * a decoder cannot inflate the whole chunk before the first output check. The output is checked
 * after every piece, and the stream is cancelled at the first piece that passes the length.
 */
async function inflate(input: Uint8Array<ArrayBuffer>, outputLength: number) {
  const reader = inputInPieces(input).pipeThrough(new DecompressionStream("deflate")).getReader();
  const output = new Uint8Array(outputLength);
  let written = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (written + value.length > outputLength) throw damaged();
      output.set(value, written);
      written += value.length;
    }
  } catch (cause) {
    throw isPreviewError(cause) ? cause : damaged();
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  if (written !== outputLength) throw damaged();
  return output;
}

async function decodeChunk(chunk: Chunk, input: Uint8Array<ArrayBuffer>) {
  if (chunk.type === CHUNK_RAW) return input.slice();
  if (chunk.type === CHUNK_ADC) return decompressAdc(input, chunk.length);
  return inflate(input.slice(), chunk.length);
}

function parseBlockTable(
  name: string,
  table: Uint8Array,
  dataForkOffset: number,
  fileSize: number,
): Partition {
  const view = viewOf(table);
  if (table.length < 204 || ascii(table, 0, 4) !== "mish") throw damaged();
  const dataOffset = u64(view, 24);
  const count = view.getUint32(200);
  if (204 + count * 40 > table.length) throw damaged();
  const chunks: Chunk[] = [];
  for (let index = 0; index < count; index++) {
    const at = 204 + index * 40;
    const type = view.getUint32(at);
    if (type === CHUNK_COMMENT) continue;
    if (type === CHUNK_END) break;
    const length = sectors(view, at + 16);
    if (length === 0) continue;
    // Zero and free runs are never materialized, so only stored chunks need a size bound.
    if (length > MAX_CHUNK_BYTES && type !== CHUNK_ZERO && type !== CHUNK_IGNORE) throw damaged();
    const chunk: Chunk = {
      type,
      start: sectors(view, at + 8),
      length,
      compressedOffset: dataForkOffset + dataOffset + u64(view, at + 24),
      compressedLength: u64(view, at + 32),
    };
    if (!Number.isSafeInteger(chunk.start + chunk.length)) throw damaged();
    if (isStored(chunk)) {
      // The compressed bytes must lie in the file, and a chunk cannot ask for far more input than
      // its output can need, so one chunk cannot make the reader pass over most of the image.
      const end = chunk.compressedOffset + chunk.compressedLength;
      if (chunk.compressedLength === 0 || !Number.isSafeInteger(end) || end > fileSize)
        throw damaged();
      if (
        type === CHUNK_RAW
          ? chunk.compressedLength !== length
          : chunk.compressedLength > length + (length >> 3) + 1024
      )
        throw damaged();
    }
    chunks.push(chunk);
  }
  chunks.sort((a, b) => a.start - b.start);
  // Overlapping chunks would let one small read decompress the same range many times over.
  for (let index = 1; index < chunks.length; index++)
    if (chunks[index]!.start < chunks[index - 1]!.start + chunks[index - 1]!.length)
      throw damaged();
  return { name, chunks };
}

const PLIST_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};
const unescapeXml = (text: string) =>
  text.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, (_, entity: string) =>
    entity[0] === "#"
      ? String.fromCodePoint(
          entity[1]?.toLowerCase() === "x"
            ? Number.parseInt(entity.slice(2), 16)
            : Number(entity.slice(1)),
        )
      : (PLIST_ENTITIES[entity.toLowerCase()] ?? ""),
  );

/** Reads the `blkx` partitions from the UDIF property list; workers have no DOMParser. */
function parsePartitions(plist: string, dataForkOffset: number, fileSize: number): Partition[] {
  const key = plist.indexOf("<key>blkx</key>");
  if (key < 0) throw damaged();
  const start = plist.indexOf("<array>", key);
  const end = plist.indexOf("</array>", start);
  if (start < 0 || end < 0) throw damaged();
  const partitions: Partition[] = [];
  // One forward scan; a regex over unclosed <dict> tags would rescan the rest each time.
  for (let cursor = plist.indexOf("<dict>", start); cursor >= 0 && cursor < end; ) {
    const close = plist.indexOf("</dict>", cursor);
    if (close < 0 || close > end) throw damaged();
    const dict = plist.slice(cursor + 6, close);
    cursor = plist.indexOf("<dict>", close);
    const data = /<key>Data<\/key>\s*<data>([^<]*)<\/data>/.exec(dict)?.[1];
    if (data === undefined) continue;
    const name = /<key>(?:CFName|Name)<\/key>\s*<string>([^<]*)<\/string>/.exec(dict)?.[1] ?? "";
    let table: Uint8Array;
    try {
      table = Uint8Array.from(atob(data.replace(/\s+/g, "")), (char) => char.charCodeAt(0));
    } catch {
      throw damaged();
    }
    partitions.push(parseBlockTable(unescapeXml(name), table, dataForkOffset, fileSize));
  }
  if (partitions.length === 0) throw damaged();
  // Two stored chunks that name the same compressed bytes would repeat one inflate for each of
  // them, so no byte of the data fork may belong to two chunks, in any partition.
  const ranges = partitions
    .flatMap((partition) => partition.chunks.filter(isStored))
    .toSorted((a, b) => a.compressedOffset - b.compressedOffset);
  for (let index = 1; index < ranges.length; index++)
    if (
      ranges[index]!.compressedOffset <
      ranges[index - 1]!.compressedOffset + ranges[index - 1]!.compressedLength
    )
      throw damaged();
  return partitions;
}

/** A partition's decompressed bytes, read chunk by chunk with batched range requests. */
class PartitionReader {
  private readonly cache = new Map<Chunk, Uint8Array<ArrayBuffer>>();
  private cached = 0;
  readonly size: number;

  constructor(
    private readonly source: ByteSource,
    private readonly partition: Partition,
    private readonly work: WorkBudget,
  ) {
    const last = partition.chunks.at(-1);
    this.size = last ? last.start + last.length : 0;
  }

  /** Counts bytes that the caller is about to allocate and fill, zero fill included. */
  charge(bytes: number) {
    spend(this.work, bytes);
  }

  /** The chunks that touch `[offset, end)`. The chunks are sorted and do not overlap. */
  private chunksIn(offset: number, end: number): Chunk[] {
    const all = this.partition.chunks;
    let low = 0;
    let high = all.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (all[middle]!.start + all[middle]!.length > offset) high = middle;
      else low = middle + 1;
    }
    const found: Chunk[] = [];
    for (let index = low; index < all.length && all[index]!.start < end; index++)
      found.push(all[index]!);
    return found;
  }

  async read(offset: number, length: number): Promise<Uint8Array<ArrayBuffer>> {
    if (offset < 0 || length < 0 || offset + length > this.size) throw damaged();
    this.charge(length);
    const output = new Uint8Array(length);
    const end = offset + length;
    const chunks = this.chunksIn(offset, end);
    // Hold this read's chunks: loading the rest may evict cached ones before the copy.
    const held = new Map<Chunk, Uint8Array<ArrayBuffer>>();
    for (const chunk of chunks) {
      const bytes = this.cache.get(chunk);
      if (bytes) held.set(chunk, bytes);
    }
    await this.load(
      chunks.filter((chunk) => !held.has(chunk)),
      held,
    );
    for (const chunk of chunks) {
      const from = Math.max(offset, chunk.start);
      const to = Math.min(end, chunk.start + chunk.length);
      const bytes = held.get(chunk);
      // Zero and free chunks stay as the zeroed output.
      if (bytes) output.set(bytes.subarray(from - chunk.start, to - chunk.start), from - offset);
    }
    return output;
  }

  private async load(chunks: readonly Chunk[], into: Map<Chunk, Uint8Array<ArrayBuffer>>) {
    const stored = chunks.filter(
      (chunk) => chunk.type !== CHUNK_ZERO && chunk.type !== CHUNK_IGNORE,
    );
    for (const chunk of stored)
      if (!isStored(chunk)) throw new PreviewError("diskImageCompressionUnsupported");
    // Adjacent compressed chunks share one request.
    const sorted = stored.toSorted((a, b) => a.compressedOffset - b.compressedOffset);
    const groups: Chunk[][] = [];
    for (const chunk of sorted) {
      const group = groups.at(-1);
      const last = group?.at(-1);
      if (
        group &&
        last &&
        last.compressedOffset + last.compressedLength === chunk.compressedOffset &&
        chunk.compressedOffset + chunk.compressedLength - group[0]!.compressedOffset <=
          MAX_REQUEST_BYTES
      )
        group.push(chunk);
      else groups.push([chunk]);
    }
    for (const group of groups) {
      const first = group[0]!;
      const last = group.at(-1)!;
      const base = first.compressedOffset;
      const bytes = await this.source.read(
        base,
        last.compressedOffset + last.compressedLength - base,
      );
      // One chunk at a time, so only one decompressed buffer is allocated at once.
      for (const chunk of group) {
        spend(this.work, chunk.length);
        const input = bytes.subarray(
          chunk.compressedOffset - base,
          chunk.compressedOffset - base + chunk.compressedLength,
        );
        if (chunk.type === CHUNK_RAW && input.length !== chunk.length) throw damaged();
        const output = await decodeChunk(chunk, input);
        into.set(chunk, output);
        this.remember(chunk, output);
      }
    }
  }

  private remember(chunk: Chunk, bytes: Uint8Array<ArrayBuffer>) {
    this.cache.set(chunk, bytes);
    this.cached += bytes.length;
    for (const [key, value] of this.cache) {
      if (this.cached <= CACHE_BYTES) break;
      if (key === chunk) continue;
      this.cache.delete(key);
      this.cached -= value.length;
    }
  }
}

interface Extent {
  readonly start: number;
  readonly count: number;
}

/** One record of the extents overflow file: extents that start at `startBlock` of a fork. */
interface OverflowRecord {
  readonly startBlock: number;
  readonly extents: readonly Extent[];
}

interface Fork {
  readonly size: number;
  readonly blocks: number;
  readonly extents: readonly Extent[];
}

function parseFork(view: DataView, at: number): Fork {
  const extents: Extent[] = [];
  for (let index = 0; index < 8; index++) {
    const count = view.getUint32(at + 20 + index * 8);
    if (count === 0) break;
    extents.push({ start: view.getUint32(at + 16 + index * 8), count });
  }
  return { size: u64(view, at), blocks: view.getUint32(at + 12), extents };
}

const HFS_EPOCH_OFFSET = 2_082_844_800;
const hfsDate = (seconds: number) =>
  seconds === 0 ? null : new Date((seconds - HFS_EPOCH_OFFSET) * 1000).toISOString();

const utf16 = (bytes: Uint8Array, at: number, length: number) => {
  let text = "";
  const view = viewOf(bytes);
  for (let index = 0; index < length; index++)
    text += String.fromCharCode(view.getUint16(at + index * 2));
  return text;
};

const PRIVATE_FILES = "\0\0\0\0HFS+ Private Data";
const PRIVATE_DIRECTORIES = ".HFS+ Private Directory Data\r";
const HIDDEN_ROOT_NAMES = new Set([
  PRIVATE_FILES,
  PRIVATE_DIRECTORIES,
  ".journal",
  ".journal_info_block",
]);
const ROOT_FOLDER_ID = 2;
const UF_COMPRESSED = 0x20;

interface CatalogFile {
  readonly parentId: number;
  readonly name: string;
  /** The name as stored, before it is normalized for display. */
  readonly rawName: string;
  readonly fileId: number;
  readonly fork: Fork;
  readonly modified: string | null;
  readonly type: string;
  readonly creator: string;
  readonly linkId: number;
  readonly compressed: boolean;
}

export interface DiskImageListing {
  readonly volume: string;
  readonly entries: ArchiveEntry[];
  /** Reads a listed file's contents. */
  readonly readFile: (path: string, limit: number) => Promise<Uint8Array<ArrayBuffer>>;
}

class HfsVolume {
  private constructor(
    private readonly disk: PartitionReader,
    private readonly blockSize: number,
    private readonly overflow: Map<string, OverflowRecord[]>,
  ) {}

  static async open(disk: PartitionReader) {
    const header = await disk.read(1024, 512);
    const view = viewOf(header);
    const signature = ascii(header, 0, 2);
    if (signature !== "H+" && signature !== "HX") return null;
    const blockSize = view.getUint32(40);
    if (blockSize < 512 || blockSize > 1 << 20 || (blockSize & (blockSize - 1)) !== 0)
      throw damaged();
    const volume = new HfsVolume(disk, blockSize, new Map());
    const extentsFork = parseFork(view, 192);
    let overflowExtents = 0;
    let overflowRecords = 0;
    if (extentsFork.size > 0)
      await volume.walkLeaves(extentsFork, (node, offset, end) => {
        const record = viewOf(node);
        if (end - offset < 2) throw damaged();
        if (record.getUint16(offset) !== 10) return;
        // A key of 10 bytes and one 64-byte extent record.
        if (end - offset < 2 + 10 + 64) throw damaged();
        const forkType = node[offset + 2]!;
        const fileId = record.getUint32(offset + 4);
        // Every record counts, empty ones too, so the lists sorted below stay bounded.
        if (++overflowRecords > MAX_OVERFLOW_EXTENTS) throw damaged();
        const extents: Extent[] = [];
        for (let index = 0; index < 8; index++) {
          const count = record.getUint32(offset + 12 + index * 8 + 4);
          if (count === 0) break;
          if (++overflowExtents > MAX_OVERFLOW_EXTENTS) throw damaged();
          extents.push({ start: record.getUint32(offset + 12 + index * 8), count });
        }
        const key = `${fileId}:${forkType}`;
        const records = volume.overflow.get(key) ?? [];
        records.push({ startBlock: record.getUint32(offset + 8), extents });
        volume.overflow.set(key, records);
      });
    // Sorted once here, so a read never sorts a fork's records again.
    for (const records of volume.overflow.values())
      records.sort((a, b) => a.startBlock - b.startBlock);
    return { volume, catalog: parseFork(view, 272) };
  }

  /**
   * The fork's extents. The eight in the catalog come first, and the overflow records follow. Each
   * overflow record names the block of the fork where it starts, and it must start where the
   * blocks so far end: a missing record would otherwise shift every later block. Only the blocks
   * that hold the first `length` bytes are looked up, and each record adds at least one block, so
   * the walk is bounded by the bytes read rather than by the fork's record list.
   */
  private extentsOf(fileId: number, fork: Fork, length: number) {
    const extents = [...fork.extents];
    let covered = extents.reduce((sum, extent) => sum + extent.count, 0);
    const needed = Math.min(fork.blocks, Math.ceil(length / this.blockSize));
    for (const record of this.overflow.get(`${fileId}:0`) ?? []) {
      if (covered >= needed) break;
      if (record.startBlock !== covered || record.extents.length === 0) throw damaged();
      for (const extent of record.extents) {
        extents.push(extent);
        covered += extent.count;
      }
    }
    return extents;
  }

  async readFork(fileId: number, fork: Fork, length = fork.size) {
    this.disk.charge(length);
    const output = new Uint8Array(length);
    let written = 0;
    for (const extent of this.extentsOf(fileId, fork, length)) {
      if (written >= length) break;
      const take = Math.min(extent.count * this.blockSize, length - written);
      output.set(await this.disk.read(extent.start * this.blockSize, take), written);
      written += take;
    }
    if (written < length) throw damaged();
    return output;
  }

  /**
   * Visits every record in a B-tree's leaf chain. `visit` gets the node, the record's offset and
   * the offset where the record ends, and must not read past that end. The record offsets of a
   * node must rise strictly, so no record is visited twice or overlaps another.
   */
  async walkLeaves(
    fork: Fork,
    visit: (node: Uint8Array<ArrayBuffer>, offset: number, end: number) => void,
    fileId = 3,
  ) {
    if (fork.size > MAX_CATALOG_BYTES) throw new PreviewError("diskImageTooLarge");
    const tree = await this.readFork(fileId, fork);
    const view = viewOf(tree);
    const nodeSize = view.getUint16(32);
    if (
      nodeSize < 512 ||
      nodeSize > 32768 ||
      (nodeSize & (nodeSize - 1)) !== 0 ||
      tree.length < nodeSize
    )
      throw damaged();
    const totalNodes = Math.min(view.getUint32(36), Math.floor(tree.length / nodeSize));
    let next = view.getUint32(24);
    const visited = new Set<number>();
    while (next !== 0) {
      // A leaf chain that loops back would visit its records again.
      if (visited.has(next) || next >= totalNodes) throw damaged();
      visited.add(next);
      const node = tree.subarray(next * nodeSize, (next + 1) * nodeSize);
      const nodeView = viewOf(node);
      if (nodeView.getInt8(8) !== -1) throw damaged();
      const records = nodeView.getUint16(10);
      // The offset table holds one entry per record and one for the start of the free space.
      const tableStart = nodeSize - 2 * (records + 1);
      if (tableStart < 14) throw damaged();
      const offsets: number[] = [];
      for (let index = 0; index <= records; index++)
        offsets.push(nodeView.getUint16(nodeSize - 2 * (index + 1)));
      if (offsets[0]! < 14 || offsets[records]! > tableStart) throw damaged();
      for (let index = 1; index <= records; index++)
        if (offsets[index]! <= offsets[index - 1]!) throw damaged();
      for (let index = 0; index < records; index++)
        visit(node, offsets[index]!, offsets[index + 1]!);
      next = nodeView.getUint32(0);
    }
  }
}

/** Reads the trailer and the property list, and returns the partitions that the image names. */
async function readPartitions(source: ByteSource): Promise<Partition[]> {
  const trailer = await source.read(source.size - SECTOR, SECTOR);
  if (ascii(trailer, 0, 4) !== "koly") {
    const head = await source.read(0, Math.min(8, source.size));
    if (["encrcdsa", "cdsaencr"].includes(ascii(head, 0, 8)))
      throw new PreviewError("diskImageEncrypted");
    throw new PreviewError("diskImageUnsupported");
  }
  const trailerView = viewOf(trailer);
  const plistOffset = u64(trailerView, 216);
  const plistLength = u64(trailerView, 224);
  if (plistLength === 0) throw new PreviewError("diskImageUnsupported");
  if (plistLength > MAX_PLIST_BYTES) throw new PreviewError("archiveMetadataTooLarge");
  if (plistOffset + plistLength > source.size) throw damaged();
  const plist = new TextDecoder().decode(await source.read(plistOffset, plistLength));
  return parsePartitions(plist, u64(trailerView, 24), source.size);
}

/**
 * What a partition can hold. UDIF names end in "(<type> : <index>)". A name without one is only a
 * volume label, so the partition is probed instead of being skipped by a word in it.
 */
function partitionKind(name: string): "apfs" | "skip" | "probe" {
  const type = /\(([^():]+):\s*-?\d+\)\s*$/.exec(name)?.[1] ?? "";
  if (/Apple_APFS/i.test(type)) return "apfs";
  // Partition maps, free space and the GPT copies cannot hold a volume.
  if (/\b(?:MBR|GPT|DDM)\b|Apple_Free|Apple_partition_map|Driver|Patches/i.test(type))
    return "skip";
  return "probe";
}

export async function listDiskImage(
  source: ByteSource,
  limitOverrides: Partial<DiskImageLimits> = {},
): Promise<DiskImageListing> {
  const limits = { ...DEFAULT_LIMITS, ...limitOverrides };
  const partitions = await readPartitions(source);
  const work: WorkBudget = { remaining: limits.workBytes };
  let apfs = false;
  let empty = false;
  let failure: unknown;
  let catalogFailure: unknown;
  for (const partition of partitions) {
    const kind = partitionKind(partition.name);
    if (kind === "apfs") apfs = true;
    if (kind !== "probe") continue;
    const disk = new PartitionReader(source, partition, work);
    if (disk.size < 1536) continue;
    let opened: Awaited<ReturnType<typeof HfsVolume.open>>;
    try {
      opened = await HfsVolume.open(disk);
      if (!opened && ascii(await disk.read(0, 64), 32, 4) === "NXSB") apfs = true;
    } catch (error) {
      // One unreadable partition must not hide a later volume. Running out of work ends the listing.
      if (isTooMuchWork(error)) throw error;
      failure ??= error;
      continue;
    }
    if (!opened) continue;
    let listing: DiskImageListing | null;
    try {
      listing = await readCatalog(opened.volume, opened.catalog, work, limits);
    } catch (error) {
      // An unreadable catalog must not hide a later volume, nor pass for an empty one.
      if (isTooMuchWork(error)) throw error;
      catalogFailure ??= error;
      continue;
    }
    // An empty volume, such as a blank scratch partition, must not hide a later one.
    if (listing) return listing;
    empty = true;
  }
  if (catalogFailure) throw catalogFailure;
  if (empty) throw new PreviewError("archiveEmpty");
  if (apfs) throw new PreviewError("diskImageApfs");
  throw failure ?? new PreviewError("diskImageUnsupported");
}

interface CatalogRecords {
  readonly folders: Map<
    number,
    { parentId: number; name: string; rawName: string; modified: string | null }
  >;
  readonly files: CatalogFile[];
  readonly volumeName: string;
}

/** Walks the catalog's leaf records. Each key and data field is read inside its record's span. */
async function readRecords(
  volume: HfsVolume,
  catalog: Fork,
  limits: DiskImageLimits,
): Promise<CatalogRecords> {
  const folders: CatalogRecords["folders"] = new Map();
  const files: CatalogFile[] = [];
  let volumeName = "";
  let records = 0;
  let nameUnits = 0;
  await volume.walkLeaves(
    catalog,
    (node, offset, end) => {
      if (++records > DISK_IMAGE_MAX_ENTRIES * 2) throw new PreviewError("diskImageTooManyEntries");
      const view = viewOf(node);
      // The key header: its length, the parent folder and the name length.
      if (end - offset < 8) throw damaged();
      const keyLength = view.getUint16(offset);
      const parentId = view.getUint32(offset + 2);
      const nameLength = view.getUint16(offset + 6);
      if (nameLength > MAX_NAME_LENGTH || keyLength < 6 || 8 + nameLength * 2 > keyLength + 2)
        throw damaged();
      const data = offset + 2 + keyLength;
      if (data + 2 > end) throw damaged();
      nameUnits += nameLength;
      if (nameUnits > limits.nameUnits) throw tooMuchWork();
      const storedName = utf16(node, offset + 8, nameLength);
      // HFS+ stores the Finder name, where "/" is an ordinary character and ":" the separator.
      // POSIX shows that "/" as ":", so a listed path never splits one name into two folders.
      const rawName = storedName.replaceAll("/", ":");
      const name = rawName.normalize("NFC");
      const type = view.getInt16(data);
      if (type === 1) {
        if (data + 88 > end) throw damaged();
        const folderId = view.getUint32(data + 8);
        if (folderId === ROOT_FOLDER_ID) volumeName = storedName.normalize("NFC");
        folders.set(folderId, {
          parentId,
          name,
          rawName,
          modified: hfsDate(view.getUint32(data + 16)),
        });
      } else if (type === 2) {
        if (data + 248 > end) throw damaged();
        files.push({
          parentId,
          name,
          rawName,
          fileId: view.getUint32(data + 8),
          modified: hfsDate(view.getUint32(data + 16)),
          compressed: (node[data + 41]! & UF_COMPRESSED) !== 0,
          linkId: view.getUint32(data + 44),
          type: ascii(node, data + 48, 4),
          creator: ascii(node, data + 52, 4),
          fork: parseFork(view, data + 88),
        });
      }
    },
    4,
  );
  return { folders, files, volumeName };
}

/** Builds the listed paths of every folder and file, and the file behind each file path. */
function buildEntries(
  { folders, files }: CatalogRecords,
  limits: DiskImageLimits,
): { entries: ArchiveEntry[]; contents: Map<string, CatalogFile> } {
  const hiddenFolders = new Set<number>();
  for (const [id, folder] of folders)
    if (folder.parentId === ROOT_FOLDER_ID && HIDDEN_ROOT_NAMES.has(folder.name))
      hiddenFolders.add(id);
  // Every path string that is built counts here, before it is stored or listed.
  let pathUnits = 0;
  const countPath = (path: string) => {
    pathUnits += path.length;
    if (pathUnits > limits.pathUnits) throw tooMuchWork();
  };
  // A case-sensitive volume can hold two names that normalize to one (an A with a ring in its
  // composed and its decomposed form), so a listed path is made distinct and never names the
  // bytes of another file.
  const taken = new Set<string>();
  // The next copy number to try for each colliding path, so repeated names stay linear.
  const nextCopy = new Map<string, number>();
  const distinct = (parent: string, name: string, rawName: string) => {
    const join = (leaf: string) => (parent ? `${parent}/${leaf}` : leaf);
    const base = join(name);
    let path = base;
    if (taken.has(path)) path = join(rawName);
    if (taken.has(path)) {
      let copy = nextCopy.get(base) ?? 2;
      for (; taken.has(`${base} (${copy})`); copy++);
      path = `${base} (${copy})`;
      nextCopy.set(base, copy + 1);
    }
    taken.add(path);
    return path;
  };
  const paths = new Map<number, string | null>([[ROOT_FOLDER_ID, ""]]);
  const folderPath = (id: number, depth = 0): string | null => {
    const known = paths.get(id);
    if (known !== undefined) return known;
    const folder = folders.get(id);
    // A folder that is its own ancestor never reaches a known parent, so the depth stops it.
    if (!folder || depth > MAX_DEPTH || hiddenFolders.has(id)) {
      paths.set(id, null);
      return null;
    }
    const parent = folderPath(folder.parentId, depth + 1);
    let path: string | null = null;
    if (parent !== null) {
      const joined = distinct(parent, folder.name, folder.rawName);
      // Known parents restart the depth count, so bound the path itself.
      path = joined.length <= MAX_PATH_LENGTH ? joined : null;
    }
    if (path !== null) countPath(path);
    paths.set(id, path);
    return path;
  };

  // Hard links point at an inode file kept in the hidden private folder.
  const privateFolder = [...folders].find(
    ([, folder]) => folder.parentId === ROOT_FOLDER_ID && folder.name === PRIVATE_FILES,
  )?.[0];
  const inodes = new Map(
    files
      .filter((file) => file.parentId === privateFolder && file.name.startsWith("iNode"))
      .map((file) => [file.name, file] as const),
  );
  const resolve = (file: CatalogFile) =>
    file.type === "hlnk" && file.creator === "hfs+"
      ? (inodes.get(`iNode${file.linkId}`) ?? file)
      : file;

  const entries: ArchiveEntry[] = [];
  const contents = new Map<string, CatalogFile>();
  for (const [id, folder] of folders) {
    if (id === ROOT_FOLDER_ID) continue;
    const path = folderPath(id);
    if (path) entries.push({ path, size: 0, directory: true, modified: folder.modified });
  }
  for (const file of files) {
    const parent = folderPath(file.parentId);
    if (parent === null) continue;
    if (file.parentId === ROOT_FOLDER_ID && HIDDEN_ROOT_NAMES.has(file.name)) continue;
    const path = distinct(parent, file.name, file.rawName);
    countPath(path);
    const target = resolve(file);
    contents.set(path, target);
    entries.push({ path, size: target.fork.size, directory: false, modified: file.modified });
  }
  return { entries, contents };
}

/** Lists a volume's catalog, or null when it holds no entries. */
async function readCatalog(
  volume: HfsVolume,
  catalog: Fork,
  work: WorkBudget,
  limits: DiskImageLimits,
): Promise<DiskImageListing | null> {
  const { folders, files, volumeName } = await readRecords(volume, catalog, limits);

  const { entries, contents } = buildEntries({ folders, files, volumeName }, limits);
  if (entries.length > DISK_IMAGE_MAX_ENTRIES) throw new PreviewError("diskImageTooManyEntries");
  if (entries.length === 0) return null;

  // Show where top-level symlinks lead, such as the usual Applications shortcut.
  for (const entry of entries) {
    const file = contents.get(entry.path);
    if (!file || entry.path.includes("/") || file.type !== "slnk" || file.creator !== "rhap")
      continue;
    if (file.fork.size === 0 || file.fork.size > 1024) continue;
    try {
      entry.link = new TextDecoder().decode(await volume.readFork(file.fileId, file.fork));
    } catch (error) {
      // The target is only an annotation: a damaged link keeps its row without one.
      if (isTooMuchWork(error)) throw error;
    }
  }

  return {
    volume: volumeName,
    entries,
    readFile: async (path, limit) => {
      const file = contents.get(path);
      if (!file) throw new PreviewError("archiveEntryUnavailable");
      if (file.compressed) throw new PreviewError("diskImageEntryCompressed");
      if (file.fork.size > limit) throw new PreviewError("archiveEntryTooLarge");
      // Each read gets its own budget, so browsing many files never runs the listing's out.
      work.remaining = limits.workBytes;
      return volume.readFork(file.fileId, file.fork);
    },
  };
}
