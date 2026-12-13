import { describe, expect, it } from "vitest";
import { sourceFilePanel } from "./catalog";
import { panelFileKind } from "./choice/legacy-text";
import { tablePreviewPanel } from "./preview/delimited/definition";
import { docxPreviewPanel } from "./preview/docx/definition";
import { odpPreviewPanel } from "./preview/odp/definition";
import { epubPreviewPanel } from "./preview/epub/definition";
import { odsPreviewPanel } from "./preview/ods/definition";
import { odtPreviewPanel } from "./preview/odt/definition";
import { pptxPreviewPanel } from "./preview/pptx/definition";
import { resolveFilePanel, type FilePanelCandidate, type FilePanelFile } from "./resolve";

const markdown: FilePanelCandidate = {
  id: "builtin:markdown",
  builtin: true,
  files: { extensions: ["md", "markdown"] },
  fileKind: "text",
};
const alternative: FilePanelCandidate = {
  id: "plugin:notes/markdown",
  builtin: false,
  files: { extensions: ["md", "markdown"] },
};
const file: FilePanelFile = { path: "/docs/README.MD", kind: "text" };

function resolve(
  overrides: Partial<Parameters<typeof resolveFilePanel<FilePanelCandidate>>[0]> = {},
) {
  return resolveFilePanel({
    file,
    candidates: [markdown, alternative],
    associations: {},
    ...overrides,
  });
}

describe("resolveFilePanel", () => {
  it("uses the associated candidate before catalog order", () => {
    expect(resolve({ associations: { "ext:md": alternative.id } })).toEqual({
      panel: alternative,
      candidates: [markdown, alternative],
      selectorKey: "ext:md",
      associatedPanelId: alternative.id,
    });
  });
  it("ignores an absent association without deleting it", () => {
    const associations = { "ext:md": "plugin:absent/markdown" };
    expect(resolve({ associations }).panel).toBe(markdown);
    expect(associations).toEqual({ "ext:md": "plugin:absent/markdown" });
  });
  it("uses a single candidate and preserves catalog order for multiple candidates", () => {
    expect(resolve({ candidates: [alternative] }).panel).toBe(alternative);
    expect(resolve().panel).toBe(markdown);
    expect(resolve({ candidates: [alternative, markdown] }).panel).toBe(alternative);
  });
  it("uses a tab choice before the association and ignores a choice that is not a candidate", () => {
    const associations = { "ext:md": alternative.id };
    expect(resolve({ associations, choice: markdown.id })).toMatchObject({
      panel: markdown,
      associatedPanelId: alternative.id,
    });
    expect(resolve({ associations, choice: "plugin:absent/markdown" }).panel).toBe(alternative);
  });
  it("returns the floor when no selector matches", () => {
    expect(resolve({ file: { ...file, path: "index.ts" } })).toEqual({
      panel: null,
      candidates: [],
      selectorKey: "ext:ts",
      associatedPanelId: null,
    });
  });
  it("offers a panel claiming every file of its kind for files of that kind", () => {
    const every: FilePanelCandidate = { ...markdown, id: "builtin:source", files: "all" };
    expect(resolve({ file: { ...file, path: "index.ts" }, candidates: [every] })).toEqual({
      panel: every,
      candidates: [every],
      selectorKey: "ext:ts",
      associatedPanelId: null,
    });
    expect(resolve({ file: { ...file, kind: "binary" }, candidates: [every] }).panel).toBeNull();
  });
  it("offers a built-in panel claiming every file only when no other built-in claims the file", () => {
    const every: FilePanelCandidate = { ...markdown, id: "builtin:source", files: "all" };
    expect(resolve({ candidates: [markdown, alternative, every] }).candidates).toEqual([
      markdown,
      alternative,
    ]);
    expect(resolve({ candidates: [alternative, every] }).candidates).toEqual([alternative, every]);
    expect(
      resolve({ file: { ...file, kind: "binary" }, candidates: [markdown, every] }).candidates,
    ).toEqual([]);
  });
  it("passes over a built-in panel for another kind of file, even with an association", () => {
    expect(
      resolve({ file: { ...file, kind: "binary" }, associations: { "ext:md": markdown.id } }).panel,
    ).toBe(alternative);
  });
  it("offers plugin panels for every kind of file their selector matches", () => {
    for (const kind of ["text", "image", "binary"] as const) {
      expect(resolve({ file: { ...file, kind }, candidates: [alternative] }).panel).toBe(
        alternative,
      );
    }
  });
  it("uses exact basename keys when an eligible candidate matches by filename", () => {
    const named = { ...alternative, files: { extensions: [], filenames: ["README.MD"] } };
    expect(
      resolve({ candidates: [markdown, named], associations: { "name:README.MD": named.id } }),
    ).toEqual({
      panel: named,
      candidates: [markdown, named],
      selectorKey: "name:README.MD",
      associatedPanelId: named.id,
    });
    expect(resolve({ file: { ...file, path: "README.md" }, candidates: [named] }).panel).toBeNull();
  });
  it("uses extension keys when filename candidates were filtered out", () => {
    const named = {
      ...markdown,
      id: "builtin:named",
      files: { extensions: [], filenames: ["README.MD"] },
    };
    expect(
      resolve({ file: { ...file, kind: "binary" }, candidates: [named, alternative] }).selectorKey,
    ).toBe("ext:md");
  });
  it.each(["/src/Dockerfile", "C:\\src\\Dockerfile"])(
    "matches an extensionless exact filename: %s",
    (path) => {
      const named = { ...alternative, files: { extensions: [], filenames: ["Dockerfile"] } };
      expect(resolve({ file: { ...file, path }, candidates: [named] })).toEqual({
        panel: named,
        candidates: [named],
        selectorKey: "name:Dockerfile",
        associatedPanelId: null,
      });
    },
  );
  it("drops a built-in candidate whose accepts check fails", () => {
    const typed: FilePanelCandidate = {
      id: "builtin:typed",
      builtin: true,
      files: { extensions: ["db"] },
      fileKind: "binary",
      accepts: (candidateFile) => candidateFile.mimeType === "application/x-typed",
    };
    const pluginDb: FilePanelCandidate = {
      id: "plugin:db/viewer",
      builtin: false,
      files: { extensions: ["db"] },
    };
    const accepted: FilePanelFile = {
      path: "a.db",
      kind: "binary",
      mimeType: "application/x-typed",
    };
    const generic: FilePanelFile = {
      path: "a.db",
      kind: "binary",
      mimeType: "application/octet-stream",
    };

    expect(resolve({ file: accepted, candidates: [typed] }).panel).toBe(typed);
    expect(resolve({ file: generic, candidates: [typed] })).toMatchObject({
      panel: null,
      candidates: [],
    });
    expect(
      resolve({ file: { path: "a.db", kind: "binary" }, candidates: [typed] }).panel,
    ).toBeNull();
    expect(resolve({ file: generic, candidates: [typed, pluginDb] }).candidates).toEqual([
      pluginDb,
    ]);
  });
  it("normalizes extension selectors and keeps extensionless files distinct", () => {
    const upper = { ...alternative, files: { extensions: ["MD"] } };
    expect(resolve({ candidates: [upper] }).panel).toBe(upper);
    expect(resolve({ file: { ...file, path: "README" } }).selectorKey).toBe("ext:");
  });
});

it("opens a binary PDF with its plugin by its selector alone", () => {
  const pdf: FilePanelCandidate = {
    id: "plugin:pdf/viewer",
    builtin: false,
    files: { extensions: ["pdf"] },
  };
  const pdfFile: FilePanelFile = { path: "/workspace/document.pdf", kind: "binary" };
  expect(
    resolveFilePanel({ file: pdfFile, candidates: [markdown, pdf], associations: {} }).panel,
  ).toBe(pdf);
});

describe("Word files", () => {
  it("opens a binary .docx with the Word panel", () => {
    const candidates = [docxPreviewPanel.catalog, sourceFilePanel];
    const docx: FilePanelFile = { path: "/workspace/report.DOCX", kind: "binary" };
    expect(resolveFilePanel({ file: docx, candidates, associations: {} }).panel?.id).toBe(
      "builtin:docx",
    );
  });

  it("opens a .docx that an old daemon reports as text with Source", () => {
    const candidates = [docxPreviewPanel.catalog, sourceFilePanel];
    const empty: FilePanelFile = { path: "/workspace/empty.docx", kind: "text" };
    expect(resolveFilePanel({ file: empty, candidates, associations: {} }).panel?.id).toBe(
      "builtin:source",
    );
  });
});

describe("PowerPoint files", () => {
  it("opens a binary .pptx with the PowerPoint panel", () => {
    const candidates = [pptxPreviewPanel.catalog, sourceFilePanel];
    const pptx: FilePanelFile = { path: "/workspace/deck.PPTX", kind: "binary" };
    expect(resolveFilePanel({ file: pptx, candidates, associations: {} }).panel?.id).toBe(
      "builtin:pptx",
    );
  });

  it("opens a .pptx that an old daemon reports as text with Source", () => {
    const candidates = [pptxPreviewPanel.catalog, sourceFilePanel];
    const empty: FilePanelFile = { path: "/workspace/empty.pptx", kind: "text" };
    expect(resolveFilePanel({ file: empty, candidates, associations: {} }).panel?.id).toBe(
      "builtin:source",
    );
  });
});

describe("EPUB files", () => {
  it("opens a binary .epub with the EPUB panel", () => {
    const candidates = [epubPreviewPanel.catalog, sourceFilePanel];
    const epub: FilePanelFile = { path: "/workspace/book.EPUB", kind: "binary" };
    expect(resolveFilePanel({ file: epub, candidates, associations: {} }).panel?.id).toBe(
      "builtin:epub",
    );
  });

  it("opens an .epub that an old daemon reports as text with Source", () => {
    const candidates = [epubPreviewPanel.catalog, sourceFilePanel];
    const empty: FilePanelFile = { path: "/workspace/empty.epub", kind: "text" };
    expect(resolveFilePanel({ file: empty, candidates, associations: {} }).panel?.id).toBe(
      "builtin:source",
    );
  });
});

describe("OpenDocument text files", () => {
  it("opens a binary .odt with the OpenDocument text panel", () => {
    const candidates = [odtPreviewPanel.catalog, sourceFilePanel];
    const odt: FilePanelFile = { path: "/workspace/notes.ODT", kind: "binary" };
    expect(resolveFilePanel({ file: odt, candidates, associations: {} }).panel?.id).toBe(
      "builtin:odt",
    );
  });

  it("opens an .odt that an old daemon reports as text with Source", () => {
    const candidates = [odtPreviewPanel.catalog, sourceFilePanel];
    const empty: FilePanelFile = { path: "/workspace/empty.odt", kind: "text" };
    expect(resolveFilePanel({ file: empty, candidates, associations: {} }).panel?.id).toBe(
      "builtin:source",
    );
  });
});

describe("legacy text files", () => {
  it("a plugin that claims csv stays a candidate for a remapped binary csv", () => {
    const plugin: FilePanelCandidate = {
      id: "plugin:sheets/csv",
      builtin: false,
      files: { extensions: ["csv"] },
    };
    const kind = panelFileKind({ kind: "binary", mimeType: "application/octet-stream" }, "a.csv");

    const resolution = resolveFilePanel({
      file: { path: "a.csv", kind },
      candidates: [tablePreviewPanel.catalog, sourceFilePanel, plugin],
      associations: {},
    });

    expect(resolution.candidates.map((candidate) => candidate.id)).toEqual([
      "builtin:table",
      plugin.id,
    ]);
  });
});

describe("OpenDocument presentation files", () => {
  it("opens a binary .odp with the OpenDocument presentation panel", () => {
    const candidates = [odpPreviewPanel.catalog, sourceFilePanel];
    const odp: FilePanelFile = { path: "/workspace/deck.ODP", kind: "binary" };
    expect(resolveFilePanel({ file: odp, candidates, associations: {} }).panel?.id).toBe(
      "builtin:odp",
    );
  });

  it("opens an .odp that an old daemon reports as text with Source", () => {
    const candidates = [odpPreviewPanel.catalog, sourceFilePanel];
    const empty: FilePanelFile = { path: "/workspace/empty.odp", kind: "text" };
    expect(resolveFilePanel({ file: empty, candidates, associations: {} }).panel?.id).toBe(
      "builtin:source",
    );
  });
});

describe("OpenDocument spreadsheet files", () => {
  it("opens a binary .ods with the OpenDocument spreadsheet panel", () => {
    const candidates = [odsPreviewPanel.catalog, sourceFilePanel];
    const ods: FilePanelFile = { path: "/workspace/budget.ODS", kind: "binary" };
    expect(resolveFilePanel({ file: ods, candidates, associations: {} }).panel?.id).toBe(
      "builtin:ods",
    );
  });

  it("opens an .ods that an old daemon reports as text with Source", () => {
    const candidates = [odsPreviewPanel.catalog, sourceFilePanel];
    const empty: FilePanelFile = { path: "/workspace/empty.ods", kind: "text" };
    expect(resolveFilePanel({ file: empty, candidates, associations: {} }).panel?.id).toBe(
      "builtin:source",
    );
  });
});
