import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PreviewError } from "../preview-failure";
import { gunzip, GZIP_INPUT_CHUNK_BYTES, GZIP_MAX_FALSE_CUTS } from "./gunzip";
import { exactBuffer } from "./testing";

async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (cause) {
    return cause;
  }
  return null;
}

/** Counts how many decompression streams the code builds: one per decode attempt. */
function countDecodeAttempts(): () => number {
  const Original = globalThis.DecompressionStream;
  let count = 0;
  class Counting extends Original {
    constructor(format: CompressionFormat) {
      super(format);
      count += 1;
    }
  }
  vi.stubGlobal("DecompressionStream", Counting);
  return () => count;
}

/** Records the size of each compressed chunk written to a decompression stream. */
function recordDecoderWrites(): number[] {
  const Original = globalThis.DecompressionStream;
  const writes: number[] = [];
  class Recording {
    readonly readable: ReadableStream<Uint8Array>;
    readonly writable: WritableStream<BufferSource>;
    constructor(format: CompressionFormat) {
      const decoder = new Original(format);
      const writer = decoder.writable.getWriter();
      this.readable = decoder.readable;
      this.writable = new WritableStream<BufferSource>(
        {
          write(chunk) {
            writes.push(chunk.byteLength);
            return writer.write(chunk);
          },
          close: () => writer.close(),
          abort: (reason) => writer.abort(reason),
        },
        { highWaterMark: 1 },
      );
    }
  }
  vi.stubGlobal("DecompressionStream", Recording);
  return writes;
}

describe("gunzip", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("rejects an expansion past the ratio limit", async () => {
    const bomb = gzipSync(new Uint8Array(10 * 1024 * 1024));
    const failure = await failureOf(gunzip(exactBuffer(bomb)));
    expect(failure).toBeInstanceOf(PreviewError);
    expect(failure).toMatchObject({ code: "archiveExpandedTooLarge" });
  });

  it("feeds a large bomb to the decoder in small chunks and stops once the limit is passed", async () => {
    // About 130 KiB compressed: several input chunks, but the first one already passes the limit.
    const bomb = gzipSync(new Uint8Array(128 * 1024 * 1024));
    const writes = recordDecoderWrites();
    const failure = await failureOf(gunzip(exactBuffer(bomb)));
    expect(failure).toMatchObject({ code: "archiveExpandedTooLarge" });
    expect(writes.length).toBeGreaterThan(0);
    expect(Math.max(...writes)).toBeLessThanOrEqual(GZIP_INPUT_CHUNK_BYTES);
    // The streams buffer a few chunks ahead, but the rest of the input is never fed.
    const written = writes.reduce((sum, size) => sum + size, 0);
    expect(written).toBeLessThan(bomb.length);
  });

  it("joins two gzip members", async () => {
    const both = Buffer.concat([gzipSync(Buffer.from("abc")), gzipSync(Buffer.from("def"))]);
    const bytes = await gunzip(exactBuffer(both));
    expect(new TextDecoder().decode(bytes)).toBe("abcdef");
  });

  it("ignores zero padding after the last member", async () => {
    const padded = Buffer.concat([gzipSync(Buffer.from("abc")), Buffer.alloc(10240)]);
    const bytes = await gunzip(exactBuffer(padded));
    expect(new TextDecoder().decode(bytes)).toBe("abc");
  });

  it("keeps a footer that ends in zero bytes when padding follows", async () => {
    // 256 bytes of input give an ISIZE footer of 00 01 00 00.
    const padded = Buffer.concat([gzipSync(Buffer.alloc(256, 97)), Buffer.alloc(512)]);
    expect(await gunzip(exactBuffer(padded))).toHaveLength(256);
  });

  it("ignores zero padding after an empty member", async () => {
    // An empty member ends in nine zero bytes: the last DEFLATE byte, then the CRC and size.
    const padded = Buffer.concat([gzipSync(Buffer.alloc(0)), Buffer.alloc(512)]);
    expect(await gunzip(exactBuffer(padded))).toHaveLength(0);
    const joined = Buffer.concat([
      gzipSync(Buffer.from("abc")),
      gzipSync(Buffer.alloc(0)),
      Buffer.alloc(512),
    ]);
    expect(new TextDecoder().decode(await gunzip(exactBuffer(joined)))).toBe("abc");
  });

  it("tries the padding retry only on the last member", async () => {
    const texts = Array.from({ length: 20 }, (_, index) => `member ${index}\n`);
    const members = texts.map((text) => gzipSync(Buffer.from(text)));
    const padded = Buffer.concat([...members, Buffer.alloc(10240)]);
    const attempts = countDecodeAttempts();
    const bytes = await gunzip(exactBuffer(padded));
    expect(new TextDecoder().decode(bytes)).toBe(texts.join(""));
    // Per member: a whole-rest decode and the decode of the cut. The last member adds at most
    // thirteen padding retries; a retry on every member would cost about ten times as much.
    expect(attempts()).toBeLessThanOrEqual(members.length * 2 + 14);
  });

  it("ignores zero padding after a member whose data holds a gzip header run", async () => {
    // A stored block keeps the input bytes, so the compressed data holds 1f 8b 08.
    const input = Buffer.concat([
      Buffer.from("x"),
      Buffer.from([0x1f, 0x8b, 0x08]),
      Buffer.from("y"),
    ]);
    const padded = Buffer.concat([gzipSync(input, { level: 0 }), Buffer.alloc(1024)]);
    expect(Buffer.from(await gunzip(exactBuffer(padded)))).toEqual(input);
  });

  it("gives up after the false cut limit", async () => {
    // A member whose data holds many gzip-header-like runs, then damage: every cut fails.
    const header = Buffer.from([0x1f, 0x8b, 0x08]);
    const noise = Buffer.concat(
      Array.from({ length: GZIP_MAX_FALSE_CUTS * 3 }, () =>
        Buffer.concat([header, Buffer.from("zz")]),
      ),
    );
    const damaged = Buffer.concat([gzipSync(Buffer.from("ok")), noise]);
    const attempts = countDecodeAttempts();
    const failure = await failureOf(gunzip(exactBuffer(damaged)));
    expect(failure).not.toBeNull();
    expect(failure).not.toBeInstanceOf(PreviewError);
    // The first member costs two decodes; the damaged rest costs one whole decode and at most
    // GZIP_MAX_FALSE_CUTS + 1 cut decodes. Without the cap it would try every header-like run.
    expect(attempts()).toBeLessThanOrEqual(2 + 1 + GZIP_MAX_FALSE_CUTS + 1);
    expect(attempts()).toBeGreaterThan(GZIP_MAX_FALSE_CUTS);
  });
});
