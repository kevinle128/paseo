import type { BuiltinFilePanelProps } from "../../panels";
import { OpenDocumentFilePanel } from "./open-document-preview.web";

/** OpenDocument text: the document's pages, rendered in a worker. */
export function OdtFilePanel(props: BuiltinFilePanelProps) {
  return <OpenDocumentFilePanel {...props} kind="odt" />;
}
