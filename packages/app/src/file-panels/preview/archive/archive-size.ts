// Ported from t3code (MIT), packages/client-runtime/src/state/attachments.ts @ 5769aab5. See ../LICENSE.t3code
const megabyteFormats = new Map<string, Intl.NumberFormat>();

function megabyteFormat(locale: string | undefined): Intl.NumberFormat {
  const key = locale ?? "";
  let format = megabyteFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
      useGrouping: false,
    });
    megabyteFormats.set(key, format);
  }
  return format;
}

export interface ArchiveSize {
  /** The key under `panels.file.preview.archive`. */
  key: "sizeZero" | "sizeKilobytes" | "sizeMegabytes";
  size: string;
}

/** A size in the viewer's decimal separator: whole kilobytes under 1 MB, one decimal megabyte after. */
export function formatArchiveSize(sizeBytes: number, locale: string | undefined): ArchiveSize {
  if (sizeBytes === 0) return { key: "sizeZero", size: "0" };
  const kilobytes = Math.max(1, Math.ceil(sizeBytes / 1024));
  if (kilobytes < 1024) return { key: "sizeKilobytes", size: String(kilobytes) };
  return { key: "sizeMegabytes", size: megabyteFormat(locale).format(sizeBytes / (1024 * 1024)) };
}
