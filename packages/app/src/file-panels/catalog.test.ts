import { describe, expect, it } from "vitest";
import { filePanelCatalog } from "./catalog";
import { pptxPreviewPanel } from "./preview/pptx/definition";
import {
  asksForFilePanel,
  resolveFilePanel,
  type FilePanelCandidate,
  type FilePanelFile,
} from "./resolve";

const builtins = filePanelCatalog([]);

const richMarkdown: FilePanelCandidate = {
  id: "plugin:notes/rich",
  builtin: false,
  files: { extensions: ["md"] },
};

function textFile(path: string): FilePanelFile {
  return { path, kind: "text" };
}

function binaryFile(path: string): FilePanelFile {
  return { path, kind: "binary" };
}

function candidateIds(file: FilePanelFile, candidates: readonly FilePanelCandidate[] = builtins) {
  return resolveFilePanel({ file, candidates, associations: {} }).candidates.map(
    (candidate) => candidate.id,
  );
}

function panelId(file: FilePanelFile, candidates: readonly FilePanelCandidate[] = builtins) {
  return resolveFilePanel({ file, candidates, associations: {} }).panel?.id ?? null;
}

describe("built-in file panels", () => {
  it("opens each rendered extension with its panel alone, never with Source beside it", () => {
    expect(candidateIds(textFile("README.md"))).toEqual(["builtin:markdown"]);
    expect(candidateIds(textFile("plan.html"))).toEqual(["builtin:html"]);
    expect(panelId(textFile("notes.markdown"))).toBe("builtin:markdown");
    expect(panelId(textFile("plan.html"))).toBe("builtin:html");
    expect(panelId(textFile("docs/PLAN.HTML"))).toBe("builtin:html");
    expect(panelId(textFile("plan.htm"))).toBe("builtin:html");
  });

  it("opens .mmd and .mermaid files with the Mermaid panel alone, in any case", () => {
    expect(candidateIds(textFile("diagram.mmd"))).toEqual(["builtin:mermaid"]);
    expect(candidateIds(textFile("docs/FLOW.MERMAID"))).toEqual(["builtin:mermaid"]);
  });

  it("ignores a remembered Source for a Mermaid file", () => {
    const resolution = resolveFilePanel({
      file: textFile("diagram.mmd"),
      candidates: builtins,
      associations: { "ext:mmd": "builtin:source" },
    });
    expect(resolution.panel?.id).toBe("builtin:mermaid");
  });

  it("gives a binary .mmd no built-in panel", () => {
    expect(candidateIds(binaryFile("diagram.mmd"))).toEqual([]);
  });

  it("opens every other text file with Source, whatever its name", () => {
    for (const path of ["src/index.ts", "page.mdx", "index.html.erb", "Dockerfile", "LICENSE"]) {
      expect(candidateIds(textFile(path))).toEqual(["builtin:source"]);
    }
  });

  it("puts plugin panels after the built-in that claims the file, and before Source", () => {
    expect(candidateIds(textFile("README.md"), filePanelCatalog([richMarkdown]))).toEqual([
      "builtin:markdown",
      richMarkdown.id,
    ]);
    const onlyPlugin = filePanelCatalog([{ ...richMarkdown, files: { extensions: ["txt"] } }]);
    expect(candidateIds(textFile("notes.txt"), onlyPlugin)).toEqual([
      richMarkdown.id,
      "builtin:source",
    ]);
    expect(panelId(textFile("notes.txt"), onlyPlugin)).toBe(richMarkdown.id);
  });

  it("ignores a remembered Source for a file another built-in claims", () => {
    const resolution = resolveFilePanel({
      file: textFile("README.md"),
      candidates: builtins,
      associations: { "ext:md": "builtin:source" },
    });
    expect(resolution.panel?.id).toBe("builtin:markdown");
    expect(resolution.associatedPanelId).toBeNull();
  });

  it("opens .csv and .tsv with the Table panel alone, and ignores a remembered Source", () => {
    expect(candidateIds(textFile("data.csv"))).toEqual(["builtin:table"]);
    expect(candidateIds(textFile("export/REPORT.TSV"))).toEqual(["builtin:table"]);
    const resolution = resolveFilePanel({
      file: textFile("data.csv"),
      candidates: builtins,
      associations: { "ext:csv": "builtin:source" },
    });
    expect(resolution.panel?.id).toBe("builtin:table");
    expect(candidateIds({ path: "data.csv", kind: "binary" })).toEqual([]);
  });

  it("still offers a plugin panel that claims csv, but opens Table by default", () => {
    const csvPlugin: FilePanelCandidate = {
      id: "plugin:sheets/grid",
      builtin: false,
      files: { extensions: ["csv"] },
    };
    const resolution = resolveFilePanel({
      file: textFile("data.csv"),
      candidates: filePanelCatalog([csvPlugin]),
      associations: {},
    });

    expect(resolution.panel?.id).toBe("builtin:table");
    expect(resolution.candidates.map((candidate) => candidate.id)).toEqual([
      "builtin:table",
      csvPlugin.id,
    ]);
    expect(asksForFilePanel(resolution.candidates)).toBe(true);
  });

  it("has no Source for files that are not text", () => {
    expect(candidateIds({ path: "data.bin", kind: "binary" })).toEqual([]);
  });

  it.each(["zip", "JAR", "tar", "gz", "tgz", "dmg"])(
    "opens the archive extension %s in Archive when the daemon reports binary",
    (extension) => {
      expect(candidateIds({ path: `bundle.${extension}`, kind: "binary" })).toEqual([
        "builtin:archive",
      ]);
      expect(candidateIds({ path: `bundle.${extension}`, kind: "text" })).toEqual([
        "builtin:source",
      ]);
    },
  );

  it.each(["png", "jpg", "jpeg", "gif", "webp", "svg"])(
    "registers the image extension %s",
    (extension) => {
      const resolution = resolveFilePanel({
        file: { path: `/capture.${extension.toUpperCase()}`, kind: "image" },
        candidates: builtins,
        associations: { [`ext:${extension}`]: "builtin:markdown" },
      });
      expect(resolution.panel?.id).toBe("builtin:image");
      expect(
        resolveFilePanel({
          file: { path: "capture.png", kind: "binary" },
          candidates: builtins,
          associations: {},
        }).panel,
      ).toBeNull();
    },
  );

  describe.each(["image", "binary", "text"] as const)(
    "an image the daemon reports as %s",
    (kind) => {
      it.each(["bmp", "heic", "heif", "avif", "tif", "tiff", "ico", "jfif"])(
        "opens .%s with the by-extension image panel alone, in any case",
        (extension) => {
          for (const path of [`pics/photo.${extension}`, `PHOTO.${extension.toUpperCase()}`]) {
            expect(candidateIds({ path, kind })).toEqual(["builtin:image-by-extension"]);
          }
        },
      );
    },
  );

  it.each(["binary", "text"] as const)(
    "opens a PDF the daemon reports as %s with the PDF panel alone",
    (kind) => {
      for (const path of ["report.pdf", "docs/REPORT.PDF"]) {
        expect(candidateIds({ path, kind })).toEqual(["builtin:pdf"]);
      }
    },
  );

  it("offers a plugin PDF panel beside the built-in one, with the built-in as the default", () => {
    const pluginPdf: FilePanelCandidate = {
      id: "plugin:pdf-panel/pdf",
      builtin: false,
      files: { extensions: ["pdf"] },
    };
    const candidates = filePanelCatalog([pluginPdf]);
    const file: FilePanelFile = { path: "report.pdf", kind: "binary" };
    expect(candidateIds(file, candidates)).toEqual(["builtin:pdf", pluginPdf.id]);
    expect(panelId(file, candidates)).toBe("builtin:pdf");
    expect(
      resolveFilePanel({ file, candidates, associations: { "ext:pdf": pluginPdf.id } }).panel?.id,
    ).toBe(pluginPdf.id);
  });
});

describe("video panel", () => {
  const extensions = ["mp4", "webm", "mov", "m4v", "mkv", "avi", "ogv"];

  it("opens each video extension, in any case, with the video panel when the file is binary", () => {
    for (const path of [...extensions.map((extension) => `clips/clip.${extension}`), "clip.MP4"]) {
      expect(candidateIds(binaryFile(path))).toEqual(["builtin:video"]);
      expect(panelId(binaryFile(path))).toBe("builtin:video");
    }
  });

  it("opens an empty or text-like .webm from an old daemon with Source", () => {
    expect(candidateIds(textFile("empty.webm"))).toEqual(["builtin:source"]);
  });

  it("gives a binary file with a TypeScript name no panel", () => {
    expect(candidateIds(binaryFile("clamp.ts"))).toEqual([]);
  });

  it("offers a plugin video panel after the built-in one and asks which to open", () => {
    const pluginVideo: FilePanelCandidate = {
      id: "plugin:video-panel/video",
      builtin: false,
      files: { extensions: ["mp4"] },
    };
    const candidates = filePanelCatalog([pluginVideo]);
    const file = binaryFile("clip.mp4");
    const resolved = resolveFilePanel({ file, candidates, associations: {} });
    expect(resolved.candidates.map((candidate) => candidate.id)).toEqual([
      "builtin:video",
      pluginVideo.id,
    ]);
    expect(asksForFilePanel(resolved.candidates)).toBe(true);
  });
});

describe("rich text panel", () => {
  it("opens a text .rtf, in any case, with the rich text panel alone", () => {
    expect(candidateIds(textFile("letter.rtf"))).toEqual(["builtin:rtf"]);
    expect(candidateIds(textFile("DOCS/MEMO.RTF"))).toEqual(["builtin:rtf"]);
  });

  it("ignores a remembered Source for .rtf, since the panel keeps Source one click away", () => {
    const resolved = resolveFilePanel({
      file: textFile("letter.rtf"),
      candidates: builtins,
      associations: { "ext:rtf": "builtin:source" },
    });
    expect(resolved.panel?.id).toBe("builtin:rtf");
  });

  it("gives a binary .rtf no panel", () => {
    expect(candidateIds(binaryFile("letter.rtf"))).toEqual([]);
  });
});

describe("notebook panel", () => {
  it("opens a text .ipynb, in any case, with the notebook panel alone", () => {
    expect(candidateIds(textFile("analysis.ipynb"))).toEqual(["builtin:notebook"]);
    expect(candidateIds(textFile("NB/RUN.IPYNB"))).toEqual(["builtin:notebook"]);
  });

  it("ignores a remembered Source for .ipynb, since the panel keeps Source one click away", () => {
    const resolved = resolveFilePanel({
      file: textFile("analysis.ipynb"),
      candidates: builtins,
      associations: { "ext:ipynb": "builtin:source" },
    });
    expect(resolved.panel?.id).toBe("builtin:notebook");
  });

  it("gives a binary .ipynb no panel", () => {
    expect(candidateIds(binaryFile("analysis.ipynb"))).toEqual([]);
  });
});

describe("font panel", () => {
  it("opens font files with the Font panel alone", () => {
    for (const path of ["face.ttf", "face.otf", "face.woff", "face.woff2", "FONTS/FACE.TTF"]) {
      expect(candidateIds({ path, kind: "binary" })).toEqual(["builtin:font"]);
      expect(candidateIds({ path, kind: "text" })).toEqual(["builtin:source"]);
      expect(candidateIds({ path, kind: "image" })).toEqual([]);
    }
  });
});

describe("docx panel", () => {
  it("is listed once, after the PDF panel and before the audio panel", () => {
    const ids = builtins.map((candidate) => candidate.id);
    expect(ids.filter((id) => id === "builtin:docx")).toHaveLength(1);
    expect(ids.indexOf("builtin:docx")).toBe(ids.indexOf("builtin:pdf") + 1);
    expect(ids.indexOf("builtin:docx")).toBeLessThan(ids.indexOf("builtin:audio"));
  });

  it("opens a binary .docx, in any case, with the Word panel alone", () => {
    for (const path of ["report.docx", "docs/REPORT.DOCX"]) {
      expect(candidateIds(binaryFile(path))).toEqual(["builtin:docx"]);
      expect(panelId(binaryFile(path))).toBe("builtin:docx");
    }
  });

  it("keeps an empty .docx that an old daemon reports as text on Source", () => {
    expect(candidateIds(textFile("empty.docx"))).toEqual(["builtin:source"]);
  });

  it("offers a plugin Word panel after the built-in one and asks which to open", () => {
    const pluginDocx: FilePanelCandidate = {
      id: "plugin:word-panel/word",
      builtin: false,
      files: { extensions: ["docx"] },
    };
    const resolved = resolveFilePanel({
      file: binaryFile("report.docx"),
      candidates: filePanelCatalog([pluginDocx]),
      associations: {},
    });
    expect(resolved.candidates.map((candidate) => candidate.id)).toEqual([
      "builtin:docx",
      pluginDocx.id,
    ]);
    expect(asksForFilePanel(resolved.candidates)).toBe(true);
  });
});

describe("OpenDocument text panel", () => {
  it("is listed once, among the rendering panels, before the plugin panels", () => {
    const ids = builtins.map((candidate) => candidate.id);
    expect(ids.filter((id) => id === "builtin:odt")).toHaveLength(1);
    expect(ids.indexOf("builtin:odt")).toBeLessThan(ids.indexOf("builtin:source"));
    const pluginOdt: FilePanelCandidate = {
      id: "plugin:odf-panel/odt",
      builtin: false,
      files: { extensions: ["odt"] },
    };
    const withPlugin = filePanelCatalog([pluginOdt]).map((candidate) => candidate.id);
    expect(withPlugin.indexOf("builtin:odt")).toBeLessThan(withPlugin.indexOf(pluginOdt.id));
  });

  it("opens a binary .odt, in any case, with the OpenDocument text panel alone", () => {
    for (const path of ["notes.odt", "docs/NOTES.ODT"]) {
      expect(candidateIds(binaryFile(path))).toEqual(["builtin:odt"]);
      expect(panelId(binaryFile(path))).toBe("builtin:odt");
    }
  });

  it("keeps an empty .odt that an old daemon reports as text on Source", () => {
    expect(candidateIds(textFile("empty.odt"))).toEqual(["builtin:source"]);
  });
});

describe("OpenDocument spreadsheet panel", () => {
  it("is listed once, among the rendering panels, before the plugin panels", () => {
    const ids = builtins.map((candidate) => candidate.id);
    expect(ids.filter((id) => id === "builtin:ods")).toHaveLength(1);
    expect(ids.indexOf("builtin:ods")).toBeLessThan(ids.indexOf("builtin:source"));
    // The OpenDocument panels list in the order text, spreadsheet, presentation.
    expect(ids.indexOf("builtin:odt")).toBeLessThan(ids.indexOf("builtin:ods"));
    expect(ids.indexOf("builtin:ods")).toBeLessThan(ids.indexOf("builtin:odp"));
    const pluginOds: FilePanelCandidate = {
      id: "plugin:odf-panel/ods",
      builtin: false,
      files: { extensions: ["ods"] },
    };
    const withPlugin = filePanelCatalog([pluginOds]).map((candidate) => candidate.id);
    expect(withPlugin.indexOf("builtin:ods")).toBeLessThan(withPlugin.indexOf(pluginOds.id));
  });

  it("opens a binary .ods, in any case, with the OpenDocument spreadsheet panel alone", () => {
    for (const path of ["budget.ods", "docs/BUDGET.ODS"]) {
      expect(candidateIds(binaryFile(path))).toEqual(["builtin:ods"]);
      expect(panelId(binaryFile(path))).toBe("builtin:ods");
    }
  });

  it("keeps an empty .ods that an old daemon reports as text on Source", () => {
    expect(candidateIds(textFile("empty.ods"))).toEqual(["builtin:source"]);
  });
});

describe("Excel panel", () => {
  it("is listed once, among the rendering panels, before the plugin panels", () => {
    const ids = builtins.map((candidate) => candidate.id);
    expect(ids.filter((id) => id === "builtin:xlsx")).toHaveLength(1);
    expect(ids.indexOf("builtin:xlsx")).toBeLessThan(ids.indexOf("builtin:source"));
    const pluginXlsx: FilePanelCandidate = {
      id: "plugin:sheet-panel/xlsx",
      builtin: false,
      files: { extensions: ["xlsx"] },
    };
    const withPlugin = filePanelCatalog([pluginXlsx]).map((candidate) => candidate.id);
    expect(withPlugin.indexOf("builtin:xlsx")).toBeLessThan(withPlugin.indexOf(pluginXlsx.id));
  });

  it("opens a binary .xlsx, in any case, with the Excel panel alone", () => {
    for (const path of ["report.xlsx", "docs/REPORT.XLSX"]) {
      expect(candidateIds(binaryFile(path))).toEqual(["builtin:xlsx"]);
      expect(panelId(binaryFile(path))).toBe("builtin:xlsx");
    }
  });

  it("keeps an empty .xlsx that an old daemon reports as text on Source", () => {
    expect(candidateIds(textFile("empty.xlsx"))).toEqual(["builtin:source"]);
  });
});

describe("EPUB panel", () => {
  it("is listed once, among the rendering panels, before the plugin panels", () => {
    const ids = builtins.map((candidate) => candidate.id);
    expect(ids.filter((id) => id === "builtin:epub")).toHaveLength(1);
    expect(ids.indexOf("builtin:epub")).toBeLessThan(ids.indexOf("builtin:source"));
    const pluginEpub: FilePanelCandidate = {
      id: "plugin:book-panel/epub",
      builtin: false,
      files: { extensions: ["epub"] },
    };
    const withPlugin = filePanelCatalog([pluginEpub]).map((candidate) => candidate.id);
    expect(withPlugin.indexOf("builtin:epub")).toBeLessThan(withPlugin.indexOf(pluginEpub.id));
  });

  it("opens a binary .epub, in any case, with the EPUB panel alone", () => {
    for (const path of ["book.epub", "library/BOOK.EPUB"]) {
      expect(candidateIds(binaryFile(path))).toEqual(["builtin:epub"]);
      expect(panelId(binaryFile(path))).toBe("builtin:epub");
    }
  });

  it("keeps an empty .epub that an old daemon reports as text on Source", () => {
    expect(candidateIds(textFile("empty.epub"))).toEqual(["builtin:source"]);
  });
});

describe("audio panel", () => {
  const extensions = ["mp3", "wav", "ogg", "oga", "flac", "aac", "m4a", "opus", "aiff", "weba"];

  it("opens each audio extension, in any case, with the audio panel when the file is binary", () => {
    for (const extension of extensions) {
      const file: FilePanelFile = { path: `clips/TONE.${extension.toUpperCase()}`, kind: "binary" };
      expect(candidateIds(file)).toEqual(["builtin:audio"]);
      expect(panelId(file)).toBe("builtin:audio");
    }
  });

  it("keeps a text file with an audio name on Source and gives an image kind no panel", () => {
    for (const extension of extensions) {
      expect(candidateIds({ path: `tone.${extension}`, kind: "text" })).toEqual(["builtin:source"]);
      expect(candidateIds({ path: `tone.${extension}`, kind: "image" })).toEqual([]);
    }
  });
});

describe("SQLite panel", () => {
  it.each(["sqlite", "SQLITE3"])(
    "opens a binary .%s with the SQLite panel alone, also from a daemon that sends a generic type",
    (extension) => {
      const file = binaryFile(`/d/a.${extension}`);
      expect(candidateIds({ ...file, mimeType: "application/octet-stream" })).toEqual([
        "builtin:sqlite",
      ]);
      expect(candidateIds(file)).toEqual(["builtin:sqlite"]);
    },
  );

  it("opens a .db file with the SQLite panel only when the host reports the SQLite type", () => {
    expect(
      candidateIds({ path: "app.db", kind: "binary", mimeType: "application/vnd.sqlite3" }),
    ).toEqual(["builtin:sqlite"]);
  });

  it("gives a binary .db file of another format no panel", () => {
    expect(
      candidateIds({ path: "cache.db", kind: "binary", mimeType: "application/octet-stream" }),
    ).toEqual([]);
    expect(candidateIds({ path: "cache.db", kind: "binary" })).toEqual([]);
  });

  it("keeps a text .db or .sqlite file on Source", () => {
    expect(candidateIds({ path: "zone.db", kind: "text", mimeType: "text/plain" })).toEqual([
      "builtin:source",
    ]);
    expect(candidateIds(textFile("a.sqlite"))).toEqual(["builtin:source"]);
  });

  it("offers a plugin database panel after the built-in one for a real SQLite file", () => {
    const pluginDb: FilePanelCandidate = {
      id: "plugin:db-panel/viewer",
      builtin: false,
      files: { extensions: ["db"] },
    };
    const resolved = resolveFilePanel({
      file: { path: "app.db", kind: "binary", mimeType: "application/vnd.sqlite3" },
      candidates: filePanelCatalog([pluginDb]),
      associations: {},
    });
    expect(resolved.candidates.map((candidate) => candidate.id)).toEqual([
      "builtin:sqlite",
      pluginDb.id,
    ]);
  });
});

describe("PowerPoint panel", () => {
  it("is listed once, after the OpenDocument text panel and before the audio panel", () => {
    const ids = builtins.map((candidate) => candidate.id);
    expect(ids.filter((id) => id === "builtin:pptx")).toHaveLength(1);
    expect(ids.indexOf("builtin:pptx")).toBe(ids.indexOf("builtin:odt") + 1);
    expect(ids.indexOf("builtin:pptx")).toBeLessThan(ids.indexOf("builtin:audio"));
    expect(builtins.find((candidate) => candidate.id === "builtin:pptx")).toEqual(
      pptxPreviewPanel.catalog,
    );
  });

  it("opens a binary .pptx, in any case, with the PowerPoint panel alone", () => {
    for (const path of ["deck.pptx", "docs/DECK.PPTX"]) {
      expect(candidateIds(binaryFile(path))).toEqual(["builtin:pptx"]);
      expect(panelId(binaryFile(path))).toBe("builtin:pptx");
    }
  });

  it("keeps an empty .pptx that an old daemon reports as text on Source", () => {
    expect(candidateIds(textFile("empty.pptx"))).toEqual(["builtin:source"]);
  });

  it("offers a plugin PowerPoint panel after the built-in one and asks which to open", () => {
    const pluginPptx: FilePanelCandidate = {
      id: "plugin:slides-panel/slides",
      builtin: false,
      files: { extensions: ["pptx"] },
    };
    const resolved = resolveFilePanel({
      file: binaryFile("deck.pptx"),
      candidates: filePanelCatalog([pluginPptx]),
      associations: {},
    });
    expect(resolved.candidates.map((candidate) => candidate.id)).toEqual([
      "builtin:pptx",
      pluginPptx.id,
    ]);
    expect(asksForFilePanel(resolved.candidates)).toBe(true);
  });
});

describe("OpenDocument presentation panel", () => {
  it("is listed once, among the rendering panels, before the plugin panels", () => {
    const ids = builtins.map((candidate) => candidate.id);
    expect(ids.filter((id) => id === "builtin:odp")).toHaveLength(1);
    expect(ids.indexOf("builtin:odp")).toBeLessThan(ids.indexOf("builtin:source"));
    const pluginOdp: FilePanelCandidate = {
      id: "plugin:odf-panel/odp",
      builtin: false,
      files: { extensions: ["odp"] },
    };
    const withPlugin = filePanelCatalog([pluginOdp]).map((candidate) => candidate.id);
    expect(withPlugin.indexOf("builtin:odp")).toBeLessThan(withPlugin.indexOf(pluginOdp.id));
  });

  it("opens a binary .odp, in any case, with the OpenDocument presentation panel alone", () => {
    for (const path of ["deck.odp", "docs/DECK.ODP"]) {
      expect(candidateIds(binaryFile(path))).toEqual(["builtin:odp"]);
      expect(panelId(binaryFile(path))).toBe("builtin:odp");
    }
  });

  it("keeps an empty .odp that an old daemon reports as text on Source", () => {
    expect(candidateIds(textFile("empty.odp"))).toEqual(["builtin:source"]);
  });
});
