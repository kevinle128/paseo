// Fixture builders for the archive tests: TAR bytes written by hand, and gzip through the
// platform stream. Nothing here ships in the app bundle.

export interface TarMember {
  readonly path: string;
  readonly bytes?: Uint8Array;
  /** The type flag: "0" file (default), "5" folder, "1" hard link, "x" PAX, "L" GNU long name. */
  readonly type?: string;
  readonly link?: string;
  /** Seconds since the epoch. */
  readonly mtime?: number;
  /** Overrides the size field, to build a member whose content runs past the end. */
  readonly declaredSize?: number;
}

const encoder = new TextEncoder();

function padded(length: number): number {
  return Math.ceil(length / 512) * 512;
}

/** A TAR with each member's header and padded content, ended by two empty blocks. */
export function tarBytes(members: readonly TarMember[]): Uint8Array<ArrayBuffer> {
  const contents = members.map((member) => member.bytes ?? new Uint8Array());
  const total = contents.reduce((sum, bytes) => sum + 512 + padded(bytes.length), 1024);
  const out = new Uint8Array(total);
  let offset = 0;
  members.forEach((member, index) => {
    const content = contents[index] ?? new Uint8Array();
    const write = (position: number, value: string) =>
      out.set(encoder.encode(value), offset + position);
    write(0, member.path);
    write(124, `${(member.declaredSize ?? content.length).toString(8).padStart(11, "0")}\0`);
    write(136, `${(member.mtime ?? 0).toString(8).padStart(11, "0")}\0`);
    out.fill(32, offset + 148, offset + 156);
    write(156, member.type ?? "0");
    if (member.link) write(157, member.link);
    const sum = out.subarray(offset, offset + 512).reduce((acc, byte) => acc + byte, 0);
    write(148, `${sum.toString(8).padStart(6, "0")}\0 `);
    out.set(content, offset + 512);
    offset += 512 + padded(content.length);
  });
  return out;
}

/** One PAX record: `<length> <key>=<value>\n`, where the length counts the whole record. */
export function paxRecord(key: string, value: string): string {
  const body = ` ${key}=${value}\n`;
  let length = body.length + 1;
  while (String(length).length + body.length !== length)
    length = String(length).length + body.length;
  return `${length}${body}`;
}

export async function gzipBytes(bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([new Uint8Array(bytes)])
    .stream()
    .pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The exact buffer of a view, which `DataView` and the zip readers need. */
export function exactBuffer(bytes: Uint8Array): ArrayBuffer {
  return new Uint8Array(bytes).buffer;
}
