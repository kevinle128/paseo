import type { PagedDocument } from "../document/paged-document";
import type { Method } from "../worker-rpc";

/** The RTF worker's one method: parse a whole RTF file into pages. */
export interface RtfWorkerMethods {
  open: Method<{ bytes: ArrayBuffer }, PagedDocument>;
}
