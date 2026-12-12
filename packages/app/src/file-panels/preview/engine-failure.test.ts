import { describe, expect, it } from "vitest";
import { EngineLoadError } from "@/file-preview/engines/engine-load-error";
import { engineFailure } from "./engine-failure";
import { PreviewError } from "./preview-failure";
import { WorkerClosedError } from "./worker-rpc";

const UNREADABLE = { code: "engineUnreadable", message: "engineUnreadable" };

describe("engineFailure", () => {
  it("maps a worker that closed to engineUnreadable", () => {
    expect(engineFailure(new WorkerClosedError("Script error"))).toMatchObject(UNREADABLE);
  });

  it("maps a worker that stopped to engineUnreadable", () => {
    expect(engineFailure(new PreviewError("engineStopped"))).toMatchObject(UNREADABLE);
  });

  it("maps an engine host that did not load to engineUnreadable", () => {
    const rejection = new EngineLoadError("Could not load /preview-engines/loader.js");
    expect(engineFailure(rejection)).toMatchObject(UNREADABLE);
  });

  it("keeps a coded failure and a timeout as they are", () => {
    expect(engineFailure(new PreviewError("rtfDamaged"))).toMatchObject({ code: "rtfDamaged" });
    expect(engineFailure(new PreviewError("timeout"))).toMatchObject({ code: "timeout" });
  });

  it("keeps the message of a plain error and falls back for anything else", () => {
    expect(engineFailure(new Error("boom"))).toEqual({ message: "boom" });
    expect(engineFailure("odd")).toMatchObject({ code: "previewFailed" });
  });
});
