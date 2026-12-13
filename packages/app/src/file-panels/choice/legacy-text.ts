import { filePanelBasename, type FilePanelFileKind } from "../resolve";
import { filePreviewKind } from "../preview/kind";

/**
 * The kind the panel resolver uses. The daemon marks a file whose first 8 KiB are not UTF-8 as
 * binary with `application/octet-stream`, and such a file may be GBK or CP949 text. A text-named
 * file with that label resolves as text, so a text panel decodes it. Sniffed binary types carry
 * their own MIME type and keep their kind.
 */
export function panelFileKind(
  stat: { kind: FilePanelFileKind; mimeType: string },
  path: string,
): FilePanelFileKind {
  if (stat.kind !== "binary" || stat.mimeType !== "application/octet-stream") return stat.kind;
  // The RTF parser reads the file's own bytes by its code page; decoded text would be decoded twice.
  if (/\.rtf$/i.test(path)) return stat.kind;
  const preview = filePreviewKind({ name: filePanelBasename(path), mimeType: stat.mimeType });
  return preview === "text" || preview === "markdown" || preview === "html" ? "text" : stat.kind;
}
