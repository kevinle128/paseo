// Ported from t3code (MIT), apps/web/src/components/files/extendedDocumentPreview.ts @ 5769aab5. See ../LICENSE.t3code
/* oxlint-disable no-nested-ternary, no-control-regex -- Ported notebook reader. Its output fallbacks and OSC pattern follow the source line for line. */
import { PreviewError } from "../preview-failure";
import { base64ImageFits, htmlImagesFit } from "./image-fit";
import type { Notebook, NotebookCell } from "./notebook-protocol";
import { notebookOutputGroups, notebookStreamText, terminalOutputPlainText } from "./terminal-text";

// Window-title (OSC) controls, ended by BEL or 7- or 8-bit ST; terminalOutputPlainText leaves OSC.
const NOTEBOOK_OSC_PATTERN =
  /(?:\u001b\]|\u009d)[^\u0007\u001b\u009c\u009d]*(?:\u0007|\u001b\\|\u009c)/gu;
const notebookPlainText = (text: string) =>
  terminalOutputPlainText(text.replaceAll(NOTEBOOK_OSC_PATTERN, ""));

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function notebookText(value: unknown, limit = 256_000): string {
  const result =
    typeof value === "string"
      ? value
      : Array.isArray(value)
        ? value.filter((part) => typeof part === "string").join("")
        : "";
  if (result.length > limit) throw new PreviewError("notebookCellTooLarge");
  return result;
}

// IPython traceback frames carry ANSI SGR colors and may omit a final newline.
function tracebackLines(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  const frames = value
    .filter((frame): frame is string => typeof frame === "string")
    .map(notebookPlainText);
  return frames.map((frame, index) =>
    index && !frames[index - 1]!.endsWith("\n") ? `\n${frame}` : frame,
  );
}

/**
 * Reads the saved cells and outputs of a version 4 notebook. Bad JSON throws a `SyntaxError` and
 * bad UTF-8 a `TypeError`; the window shows their message.
 */
export function openNotebook(bytes: ArrayBuffer): Notebook {
  const notebook = record(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  if (notebook.nbformat !== 4 || !Array.isArray(notebook.cells) || notebook.cells.length > 500)
    throw new PreviewError("notebookUnsupported");
  const metadata = record(notebook.metadata);
  const kernelspec = record(metadata.kernelspec);
  const explicitLanguage = [record(metadata.language_info).name, kernelspec.language].find(
    (value): value is string => typeof value === "string" && value !== "",
  );
  const kernelName = typeof kernelspec.name === "string" ? kernelspec.name.toLowerCase() : "";
  // ipykernel names its kernel "python3"; IJulia writes "julia-<spec>-<debug>-<major>.<minor>".
  const language =
    (
      explicitLanguage ??
      (kernelName === "python3" ? "python" : /^julia(?:-|$)/.test(kernelName) ? "julia" : "")
    )
      .replaceAll(/[^a-z\d+#-]/gi, "")
      .slice(0, 40) || "text";
  const cells: NotebookCell[] = notebook.cells.map((value) => {
    const cell = record(value);
    // Count outputs as shown: consecutive stream records of one name join into one block.
    const groups = Array.from(
      notebookOutputGroups(Array.isArray(cell.outputs) ? cell.outputs : [], notebookText),
    );
    if (groups.length > 100) throw new PreviewError("notebookTooManyOutputs");
    return {
      kind: cell.cell_type === "markdown" ? "markdown" : cell.cell_type === "code" ? "code" : "raw",
      source: notebookText(cell.source),
      outputs: Array.from(groups, (group) => {
        if (group.kind === "stream") {
          // The joined block is shown as one text, so it gets the same limit as one record.
          if (group.text.length > 256_000) throw new PreviewError("notebookCellTooLarge");
          return {
            kind: "text" as const,
            text: notebookStreamText(group.text, notebookPlainText),
          };
        }
        const output = record(group.output);
        const data = record(output.data);
        for (const mime of ["image/png", "image/jpeg", "image/gif", "image/webp"]) {
          if (data[mime]) {
            const base64 = notebookText(data[mime], 4 * 1024 * 1024).replaceAll(/\s/g, "");
            if (base64ImageFits(base64))
              return { kind: "image" as const, text: `data:${mime};base64,${base64}` };
          }
        }
        const html = notebookText(data["text/html"]);
        if (html.trim() && htmlImagesFit(html)) return { kind: "html" as const, text: html };
        // Jupyter writes an empty or control-only text/plain beside the Markdown it renders.
        const plainIsBlank = !notebookPlainText(notebookText(data["text/plain"])).trim();
        const raw = notebookText(
          output.text ??
            (plainIsBlank ? undefined : data["text/plain"]) ??
            data["text/markdown"] ??
            tracebackLines(output.traceback),
        );
        const text =
          output.output_type === "stream"
            ? notebookStreamText(raw, notebookPlainText)
            : notebookPlainText(raw);
        if (text.trim() || output.output_type !== "error") return { kind: "text" as const, text };
        const summary = [output.ename, output.evalue]
          .filter((part) => typeof part === "string")
          .map((part) => notebookPlainText(notebookText(part)))
          .filter((part) => part.trim().length > 0)
          .join(": ");
        return { kind: "text" as const, text: summary };
      }).filter((output) => output.text.trim().length > 0),
    };
  });
  return { type: "notebook", language, cells };
}
