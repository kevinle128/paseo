// Ported from t3code (MIT), apps/web/src/components/files/binaryPreview.worker.ts @ 5769aab5. See ../LICENSE.t3code
import { BINARY_PREVIEW_MAX_BYTES } from "../limits";
import { isPreviewError, PreviewError } from "../preview-failure";
import { ARCHIVE_MAX_RATIO } from "../zip/bounded-zip";

/** Compressed bytes fed to the decoder per step, so one step expands to at most ~1032 times this. */
export const GZIP_INPUT_CHUNK_BYTES = 16 * 1024;

/**
 * A stream over the view, not a Blob, so each attempt does not copy the rest of the file. The
 * input is pulled in small chunks: a decoder inflates a whole chunk before a limit check runs.
 */
export function inputInPieces(bytes: Uint8Array<ArrayBuffer>) {
  let offset = 0;
  return new ReadableStream<Uint8Array<ArrayBuffer>>(
    {
      pull(controller) {
        if (offset >= bytes.length) {
          controller.close();
          return;
        }
        const end = Math.min(offset + GZIP_INPUT_CHUNK_BYTES, bytes.length);
        controller.enqueue(bytes.subarray(offset, end));
        offset = end;
      },
    },
    { highWaterMark: 0 },
  );
}

async function gunzipMember(bytes: Uint8Array<ArrayBuffer>, limit: number) {
  const reader = inputInPieces(bytes).pipeThrough(new DecompressionStream("gzip")).getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) throw new PreviewError("archiveExpandedTooLarge");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

// DecompressionStream rejects a second member (`cat a.gz b.gz`) as junk, so a rest that does not
// decode whole is cut at each gzip header. A header-like run in the data fails as truncated and
// costs a re-decode; a single member (a .tar.gz of .gz files stores many) is tried whole first,
// and a crafted file gets a few false cuts before it fails.
export const GZIP_MAX_FALSE_CUTS = 16;

type Decoded = { bytes: Uint8Array<ArrayBuffer>; cause: null } | { bytes: null; cause: unknown };

// Block-padded output (bsdtar pipes a whole record) ends in NUL bytes after the last member. The
// footer can end in zeros, and so can the DEFLATE data before it (an empty member ends in nine), so
// up to PADDING_TRIES_BACK of them are tried back as part of the member. The caller
// reaches this only when no later member could be cut off, so it runs at most once per member.
const PADDING_TRIES_BACK = 12;

async function decodeBeforePadding(
  data: Uint8Array<ArrayBuffer>,
  start: number,
  decode: (end: number) => Promise<Decoded>,
): Promise<Extract<Decoded, { bytes: Uint8Array }> | null> {
  let used = data.length;
  while (used > start && data[used - 1] === 0) used--;
  if (used === data.length) return null;
  for (
    let keep = Math.max(used, start + 1);
    keep <= Math.min(used + PADDING_TRIES_BACK, data.length - 1);
    keep++
  ) {
    const member = await decode(keep);
    if (member.bytes !== null) return member;
  }
  return null;
}

export async function gunzip(bytes: ArrayBuffer): Promise<Uint8Array<ArrayBuffer>> {
  const data = new Uint8Array(bytes);
  const limit = Math.min(
    Math.max(BINARY_PREVIEW_MAX_BYTES, data.length),
    data.length * ARCHIVE_MAX_RATIO,
  );
  const isHeader = (at: number) => data[at] === 0x1f && data[at + 1] === 0x8b && data[at + 2] === 8;
  const members: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  let falseCuts = 0;
  let start = 0;
  do {
    const decode = (end: number) =>
      gunzipMember(data.subarray(start, end), limit - length).then(
        (member) => ({ bytes: member, cause: null }),
        (cause: unknown) => ({ bytes: null, cause }),
      );
    const whole = await decode(data.length);
    let member = whole;
    let end = data.length;
    const giveUp = async () => {
      const unpadded = await decodeBeforePadding(data, start, decode);
      if (unpadded === null) throw whole.cause;
      end = data.length;
      return unpadded;
    };
    for (let cut = start; member.bytes === null; ) {
      if (isPreviewError(member.cause)) throw member.cause;
      if (cut > start && ++falseCuts > GZIP_MAX_FALSE_CUTS) {
        member = await giveUp();
        break;
      }
      do cut++;
      while (cut < data.length && !isHeader(cut));
      if (cut >= data.length) {
        member = await giveUp();
        break;
      }
      end = cut;
      member = await decode(end);
    }
    members.push(member.bytes);
    length += member.bytes.length;
    start = end;
  } while (start < data.length);
  return new Uint8Array(await new Blob(members).arrayBuffer());
}
