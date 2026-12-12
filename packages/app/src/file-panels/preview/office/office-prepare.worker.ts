// Ported from t3code (MIT), apps/web/src/components/files/officePreview.worker.ts @ 5769aab5. See ../LICENSE.t3code
/*! Contains code ported from t3code (MIT). See ../LICENSE.t3code */
import { previewUnlock } from "../preview-unlock";
import { isCompoundOfficeFile } from "./encrypted-streams";
import { decryptOffice } from "./office-encryption";
import { prepareOffice } from "./office-archive";
import type { OfficePrepareRequest, OfficePrepareResult } from "./office-prepare-protocol";

const reply = (result: OfficePrepareResult) =>
  self.postMessage(result, { transfer: result.type === "prepared" ? [result.bytes] : [] });

async function open(input: Extract<OfficePrepareRequest, { type: "open" }>, password?: string) {
  const bytes = isCompoundOfficeFile(input.bytes)
    ? decryptOffice(input.bytes, password)
    : input.bytes;
  reply({
    type: "prepared",
    kind: input.kind,
    ...(await prepareOffice(bytes, input.kind, password)),
  });
}

const receive = previewUnlock(open, reply, "previewFailed");
self.addEventListener("message", (event) => void receive(event.data));
