import type { BuiltinFilePanelProps } from "../../panels";
import { OpenDocumentFilePanel } from "./open-document-preview.web";

/** OpenDocument presentation: the deck's slides, rendered in a worker. */
export function OdpFilePanel(props: BuiltinFilePanelProps) {
  return <OpenDocumentFilePanel {...props} kind="odp" />;
}
