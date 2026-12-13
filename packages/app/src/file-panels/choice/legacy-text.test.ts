import { describe, expect, it } from "vitest";
import { panelFileKind } from "./legacy-text";

describe("panelFileKind", () => {
  it("resolves a text-named binary file with octet-stream as text", () => {
    const stat = { kind: "binary", mimeType: "application/octet-stream" } as const;

    expect(
      ["report.csv", "notes.txt", "README.md", "page.html"].map((n) => panelFileKind(stat, n)),
    ).toEqual(["text", "text", "text", "text"]);
  });

  it("keeps the kind of every other file", () => {
    const binary = { kind: "binary", mimeType: "application/octet-stream" } as const;

    expect(panelFileKind(binary, "image.bin")).toBe("binary");
    expect(panelFileKind(binary, "letter.rtf")).toBe("binary");
    expect(panelFileKind(binary, "DOCS/MEMO.RTF")).toBe("binary");
    expect(panelFileKind({ kind: "binary", mimeType: "application/zip" }, "archive.zip")).toBe(
      "binary",
    );
    expect(panelFileKind({ kind: "binary", mimeType: "application/vnd.sqlite3" }, "cache.db")).toBe(
      "binary",
    );
    expect(panelFileKind({ kind: "text", mimeType: "text/plain" }, "notes.txt")).toBe("text");
    expect(panelFileKind({ kind: "image", mimeType: "image/png" }, "a.png")).toBe("image");
  });
});
