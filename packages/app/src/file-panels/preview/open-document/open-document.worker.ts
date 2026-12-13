/*! Ported from t3code (MIT), apps/web/src/components/files/officePreview.worker.ts (OpenDocument branch) @ 5769aab5. See ../LICENSE.t3code */
/*! Contains code adapted from opencode (MIT). Copyright (c) 2025 opencode. See ../LICENSE.opencode */
import { toTsv } from "@betteroffice/xlsx/headless";
import { PREVIEW_PAGE_ROWS } from "../large-text/protocol";
import { boundedArchive } from "../office/office-archive";
import { PreviewError } from "../preview-failure";
import { previewUnlock } from "../preview-unlock";
import { openDocument, type ParsedOdsWorkbook } from "./open-document";
import { unlockOpenDocument } from "./open-document-encryption";
import type {
  OpenDocumentRequest,
  OpenDocumentResult,
  OpenDocumentWork,
} from "./open-document-protocol";

// The parsed sheets stay here, so a later page or copy request needs no second parse.
let workbook: ParsedOdsWorkbook["sheets"] = [];
const reply = (result: OpenDocumentResult) => self.postMessage(result, { transfer: [] });

async function handle(input: OpenDocumentWork, password?: string) {
  if (input.type === "sheet-page" || input.type === "sheet-copy") {
    const sheet = workbook[input.sheet];
    if (!sheet) throw new PreviewError("sheetUnavailable");
    if (input.type === "sheet-copy") {
      const cells = sheet.rows.map((row, index) => {
        const signedColumns = sheet.signedNumberColumns[index];
        return row.map((value, column) => ({
          input: value,
          isFormula: signedColumns?.includes(column) ?? false,
        }));
      });
      reply({ type: "sheet-copy", sheet: input.sheet, text: toTsv(cells) });
      return;
    }
    reply({
      type: "sheet-page",
      sheet: input.sheet,
      index: input.index,
      rows: sheet.rows.slice(
        input.index * PREVIEW_PAGE_ROWS,
        (input.index + 1) * PREVIEW_PAGE_ROWS,
      ),
    });
    return;
  }
  const { archive } = await boundedArchive(input, password);
  await unlockOpenDocument(archive, password);
  const result = await openDocument(archive, input.kind);
  if (result.type === "ods") {
    workbook = result.sheets;
    reply({
      ...result,
      sheets: result.sheets.map(({ signedNumberColumns: _signedNumberColumns, ...sheet }) => ({
        ...sheet,
        rows: sheet.rows.slice(0, PREVIEW_PAGE_ROWS),
      })),
    });
  } else reply(result);
}

const receive = previewUnlock(handle, reply, "previewFailed");
self.addEventListener(
  "message",
  (event: MessageEvent<OpenDocumentRequest>) => void receive(event.data),
);
