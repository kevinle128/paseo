import { describe, expect, it } from "vitest";
import { ensurePreviewEngines } from "@/file-preview/engines/preview-engines";
import { PreviewError } from "../preview-failure";
import { createWorkerClient } from "../worker-rpc";
import type { RtfWorkerMethods } from "./rtf-protocol";

async function withClient<T>(
  run: (client: ReturnType<typeof createWorkerClient<RtfWorkerMethods>>) => Promise<T>,
) {
  const engines = await ensurePreviewEngines();
  const worker = new Worker(engines.urls.rtfWorker, { type: "module" });
  const client = createWorkerClient<RtfWorkerMethods>(worker);
  try {
    return await run(client);
  } finally {
    client.close();
  }
}

const toBuffer = (text: string) => new TextEncoder().encode(text).buffer;

describe("the RTF worker", () => {
  it("parses an RTF in the shipped worker", async () => {
    const bytes = toBuffer(
      "{\\rtf1\\ansi\\pard\\pagebb Chapter one\\par\nChapter two\\par\nChapter three\\par\n\\pard Closing note\\par}",
    );
    const result = await withClient((client) =>
      client.call("open", { bytes }, { transfer: [bytes] }),
    );
    expect(result.type).toBe("document");
    expect(result.navigation).toBe("page");
    expect(result.pages.map((page) => page.html)).toEqual([
      "<p data-rtf-whitespace>Chapter one<br></p>",
      "<p data-rtf-whitespace>Chapter two<br></p>",
      "<p data-rtf-whitespace>Chapter three<br>Closing note<br></p>",
    ]);
  });

  it("reports a coded failure", async () => {
    const bytes = toBuffer("hello");
    await withClient(async (client) => {
      const call = client.call("open", { bytes }, { transfer: [bytes] });
      await expect(call).rejects.toBeInstanceOf(PreviewError);
      await expect(call).rejects.toMatchObject({ code: "rtfInvalid" });
    });
  });
});
