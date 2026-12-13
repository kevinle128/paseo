import type { BuiltinFilePanelProps } from "../../panels";
import { OpenDocumentFilePanel } from "./open-document-preview.web";

/** OpenDocument spreadsheet: the sheets of the workbook in the shared virtual table. */
export function OdsFilePanel(props: BuiltinFilePanelProps) {
  return <OpenDocumentFilePanel {...props} kind="ods" />;
}
