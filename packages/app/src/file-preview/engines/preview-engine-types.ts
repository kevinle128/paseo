// Types for the preview engine host that `public/preview-engines/loader.js` installs. The engines
// are static files outside the Metro bundle, so these are type-only imports.

export interface PreviewEngineModules {
  xlsx: typeof import("@betteroffice/xlsx");
  docx: typeof import("@betteroffice/docx/yrs");
  pptx: typeof import("@betteroffice/pptx");
  "pptx-worker": typeof import("@betteroffice/pptx/worker");
  pdfjs: typeof import("pdfjs-dist");
}

export interface PreviewEngineUrls {
  xlsxWorker: string;
  xlsxWasm: string;
  pptxWorker: string;
  pptxWasm: string;
  pdfjsWorker: string;
  pdfjsCMaps: string;
  pdfjsStandardFonts: string;
  pdfjsWasm: string;
  sqljsScript: string;
  rtfWorker: string;
  notebookWorker: string;
  largeTextWorker: string;
  officePrepareWorker: string;
  wordDocumentWorker: string;
  spreadsheetWorker: string;
  openDocumentWorker: string;
  imageDecodeWorker: string;
  heicDecoder: string;
  sqliteWorker: string;
  presentationWorker: string;
  archiveWorker: string;
  epubWorker: string;
}

export interface PreviewEngineHost {
  /** Folder name of the engine copy this loader points at. Changes with the engine bytes. */
  version: string;
  /** Absolute path of the versioned folder, with a trailing slash. */
  base: string;
  urls: PreviewEngineUrls;
  load<Name extends keyof PreviewEngineModules>(name: Name): Promise<PreviewEngineModules[Name]>;
}

export interface SqlJsQueryResult {
  columns: string[];
  values: unknown[][];
}

export interface SqlJsDatabase {
  run(sql: string): SqlJsDatabase;
  exec(sql: string): SqlJsQueryResult[];
  export(): Uint8Array;
  close(): void;
}

export interface SqlJsStatic {
  Database: new (data?: ArrayLike<number> | null) => SqlJsDatabase;
}

export interface EnsurePreviewEnginesOptions {
  /** How long to wait for the engine host before the load is dropped; the next call retries. */
  readonly timeoutMs?: number;
}
