// The password retry loop of a worker that opens encrypted files. Ported from t3code (MIT). See LICENSE.t3code.
import { previewFailure, type PreviewFailure, type PreviewFailureCode } from "./preview-failure";

export interface PreviewUnlock {
  readonly type: "unlock";
  readonly password: string;
}
export interface PreviewPassword {
  readonly type: "password";
  readonly incorrect: boolean;
}

/**
 * Keeps the encrypted input in the worker while the password form is open, so a retry sends only
 * the password. An `open` request that arrives while another is still working is dropped.
 */
export function previewUnlock<Request extends { type: string }>(
  open: (request: Request, password?: string) => Promise<void>,
  reply: (result: PreviewPassword | ({ type: "error" } & PreviewFailure)) => void,
  fallback: PreviewFailureCode,
) {
  let locked: Request | undefined;
  let working = false;
  return async (request: Request | PreviewUnlock) => {
    const input = request.type === "unlock" ? locked : (request as Request);
    if (!input || (input.type === "open" && working)) return;
    if (input.type === "open") working = true;
    try {
      await open(input, "password" in request ? request.password : undefined);
      if (input.type === "open") locked = undefined;
    } catch (cause) {
      const failure = previewFailure(cause, fallback);
      if (failure.code === "passwordRequired" || failure.code === "passwordIncorrect") {
        locked = input;
        reply({
          type: "password",
          incorrect: failure.code === "passwordIncorrect",
        });
      } else {
        if (input.type === "open") locked = undefined;
        reply({ type: "error", ...failure });
      }
    } finally {
      if (input.type === "open") working = false;
    }
  };
}
