// Ported from t3code (MIT), apps/web/src/components/files/AttachmentFilePreview.browser.test.tsx @ 5769aab5. See ../LICENSE.t3code
/* oxlint-disable complexity, no-nested-ternary -- Ported fixture builder for six notebook shapes. */
import { describe, expect, it } from "vitest";
import { ensurePreviewEngines } from "@/file-preview/engines/preview-engines";
import { sanitizeDocumentHtml } from "../document/sanitize-document-html";
import { PreviewError } from "../preview-failure";
import { createWorkerClient } from "../worker-rpc";
import type { NotebookWorkerMethods } from "./notebook-protocol";

async function withClient<T>(
  run: (client: ReturnType<typeof createWorkerClient<NotebookWorkerMethods>>) => Promise<T>,
) {
  const engines = await ensurePreviewEngines();
  const worker = new Worker(engines.urls.notebookWorker, { type: "module" });
  const client = createWorkerClient<NotebookWorkerMethods>(worker);
  try {
    return await run(client);
  } finally {
    client.close();
  }
}

describe("the notebook worker", () => {
  it.each([
    "ipynb",
    "html",
    "encoded-html",
    "wrapped-jpeg-html",
    "wrapped-jpg-html",
    "unquoted",
  ] as const)("bounds %s image pixels before returning browser markup", async (kind) => {
    const isJpeg = kind.startsWith("wrapped-jp");
    const bare = kind === "unquoted";
    const isHtml = kind.endsWith("html") || bare;
    const canvas = new OffscreenCanvas(2, 3);
    canvas.getContext("2d");
    const blob = await canvas.convertToBlob({ type: isJpeg ? "image/jpeg" : "image/png" });
    for (const width of [2, 12000]) {
      const image = await blob.arrayBuffer();
      const view = new DataView(image);
      if (isJpeg) {
        let i = 2;
        while (view.getUint8(i + 1) !== 0xc0) i += 2 + view.getUint16(i + 2);
        view.setUint32(i + 5, ((width === 2 ? 3 : 12000) << 16) | width);
      } else {
        view.setUint32(16, width);
        view.setUint32(20, width === 2 ? 3 : 12000);
      }
      let base64 = btoa(String.fromCharCode(...new Uint8Array(image, 0, bare ? 24 : undefined)));
      if (isJpeg) base64 = `${base64.replace(/.{76}/g, "$&\n")}\n`;
      const bytes = new TextEncoder().encode(
        JSON.stringify({
          nbformat: 4,
          cells: [
            {
              cell_type: "code",
              source: "plot()",
              outputs: [
                {
                  data: {
                    ...(isHtml
                      ? {
                          "text/html": `<table><tr><td>retained caption</td></tr></table>${bare ? `<p>"data:image/png;base64,${base64} chart</p>` : ""}<img src=${bare ? "" : '"'}${kind === "encoded-html" ? "&#100ata" : "data"}:image/${isJpeg ? (kind === "wrapped-jpg-html" ? "jpg" : "jpeg") : "png"};base64,${base64}${bare ? ` width=300 srcset="data:image/png;base64,${base64} 1.5x"` : '"'}>`,
                        }
                      : { "image/png": base64 }),
                    "text/plain": "retained caption",
                  },
                },
              ],
            },
          ],
        }),
      ).buffer;
      const result = await withClient((client) =>
        client.call("open", { bytes }, { transfer: [bytes] }),
      );
      const output = result.cells[0]!.outputs[0]!;
      expect(output.kind).toBe(width === 2 ? (isHtml ? "html" : "image") : "text");
      if (output.kind === "html") {
        const rendered = new DOMParser().parseFromString(
          sanitizeDocumentHtml(output.text),
          "text/html",
        );
        expect(rendered.images).toHaveLength(1);
        expect(rendered.querySelector("td")!.textContent).toBe("retained caption");
      }
      if (width !== 2) expect(output.text).toBe("retained caption");
    }
  });

  it("reports a notebook it cannot read by code", async () => {
    const bytes = new TextEncoder().encode('{"nbformat":3,"cells":[]}').buffer;
    await withClient(async (client) => {
      const call = client.call("open", { bytes }, { transfer: [bytes] });
      await expect(call).rejects.toBeInstanceOf(PreviewError);
      await expect(call).rejects.toMatchObject({ code: "notebookUnsupported" });
    });
  });

  it("reports bad JSON by its message", async () => {
    const bytes = new TextEncoder().encode('{"nbformat":4,').buffer;
    await withClient(async (client) => {
      await expect(client.call("open", { bytes }, { transfer: [bytes] })).rejects.toThrow(
        /JSON|Unexpected|end/i,
      );
    });
  });
});

describe("saved HTML output sanitizing", () => {
  it("keeps text and drops scripts, links, remote images and SVG", () => {
    expect(
      sanitizeDocumentHtml(
        '<p>ok</p><script>x()</script><a href="https://x.dev">l</a><img src="https://x.dev/i.png"><svg></svg>',
      ),
    ).toBe("<p>ok</p>l");
  });

  it("keeps no event attribute on a data image", () => {
    const html = sanitizeDocumentHtml(
      '<img src="data:image/png;base64,iVBORw0KGgo=" onerror="alert(1)" onload="alert(2)">',
    );
    expect(html).toContain("<img");
    expect(html).not.toMatch(/\son\w+=/);
  });
});
