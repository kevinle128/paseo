import { createHash, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Copies the file preview engines (Office, PDF and SQLite WASM, their workers and fonts) from
// node_modules into `public/preview-engines/<version>/`. Expo serves `public/` in dev and copies
// it into the web export, so the daemon web UI and the desktop app ship the same files.
//
// Metro has no worker or WASM asset graph, and it rejects `import(<variable>)`. The engines stay
// outside the bundle and load through the static `public/preview-engines/loader.js`.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_APP_DIR = path.resolve(__dirname, "..");

const COMPLETE_MARKER = ".complete";
const OUTPUT_FOLDER = "preview-engines";
const SOURCE_FILE_EXTENSIONS = new Set([".js", ".mjs"]);

const ENGINE_PACKAGES = ["@betteroffice/xlsx", "@betteroffice/docx", "@betteroffice/pptx"];
const FONT_PACKAGES = [
  "@betteroffice/fonts",
  "@betteroffice/fonts-latin",
  "@betteroffice/fonts-cjk",
];
const OTHER_PACKAGES = ["pdfjs-dist", "sql.js", "heic-to", "tiff"];

// Resolved from this script's folder, not from `appDir`: a test runs the copy with a temporary one.
const SOURCE_DIR = path.resolve(__dirname, "../src");

// Packages that ship no licence file. The text is kept next to the other preview licences.
const LICENSE_TEXTS = new Map([
  ["saxes", "LICENSE.saxes"],
  ["@nodable/entities", "LICENSE.nodable-entities"],
]);

// Paseo's own preview workers. esbuild bundles each into `<version>/workers/<name>.js`.
// `licensePackages` lists every package the bundle contains; the build fails when it holds one that
// is not listed, so a new dependency never ships without its licence.
const PREVIEW_WORKERS = [
  {
    name: "rtf",
    entry: path.join(SOURCE_DIR, "file-panels/preview/rtf/rtf.worker.ts"),
    licensePackages: [],
  },
  {
    name: "notebook",
    entry: path.join(SOURCE_DIR, "file-panels/preview/notebook/notebook.worker.ts"),
    licensePackages: ["get-east-asian-width", "entities"],
  },
  {
    name: "large-text",
    entry: path.join(SOURCE_DIR, "file-panels/preview/large-text/large-text.worker.ts"),
    licensePackages: [],
  },
  {
    name: "office-prepare",
    entry: path.join(SOURCE_DIR, "file-panels/preview/office/office-prepare.worker.ts"),
    licensePackages: [
      "jszip",
      // The jszip browser build (dist/jszip.min.js) inlines these.
      "lie",
      "immediate",
      "setimmediate",
      "readable-stream",
      "pako",
      "saxes",
      "xmlchars",
      "@noble/ciphers",
      "@noble/hashes",
      "@zip.js/zip.js",
    ],
  },
  {
    name: "archive",
    entry: path.join(SOURCE_DIR, "file-panels/preview/archive/archive.worker.ts"),
    licensePackages: [
      "jszip",
      // The jszip browser build (dist/jszip.min.js) inlines these.
      "lie",
      "immediate",
      "setimmediate",
      "readable-stream",
      "pako",
      "@zip.js/zip.js",
    ],
  },
  {
    name: "word-document",
    entry: path.join(SOURCE_DIR, "file-panels/preview/office/word-document.worker.ts"),
    licensePackages: [],
  },
  {
    name: "presentation",
    entry: path.join(SOURCE_DIR, "file-panels/preview/office/presentation.worker.ts"),
    licensePackages: ["zod"],
  },
  {
    name: "spreadsheet",
    entry: path.join(SOURCE_DIR, "file-panels/preview/office/spreadsheet.worker.ts"),
    licensePackages: [],
  },
  {
    name: "open-document",
    entry: path.join(SOURCE_DIR, "file-panels/preview/open-document/open-document.worker.ts"),
    licensePackages: [
      "jszip",
      "lie",
      "immediate",
      "setimmediate",
      "readable-stream",
      "pako",
      "saxes",
      "xmlchars",
      "@noble/ciphers",
      "@noble/hashes",
      "@zip.js/zip.js",
      "fast-xml-parser",
      "xml-naming",
      "fast-xml-builder",
      "strnum",
      "anynum",
      "path-expression-matcher",
      "@nodable/entities",
      "entities",
    ],
  },
  {
    name: "image-decode",
    entry: path.join(SOURCE_DIR, "file-panels/preview/image/image-decode.worker.ts"),
    // tiff and the two packages it imports. heic-to is not bundled: the worker imports the copied file.
    licensePackages: ["tiff", "fflate", "iobuffer"],
  },
  {
    // sql.js is a UMD file that defines its global only in a classic scope, so this worker is a
    // classic script that imports the shipped sqljs/sql-wasm.js instead of bundling it.
    name: "sqlite",
    entry: path.join(SOURCE_DIR, "file-panels/preview/sqlite/sqlite.worker.ts"),
    format: "iife",
    licensePackages: [],
  },
  {
    name: "epub",
    entry: path.join(SOURCE_DIR, "file-panels/preview/epub/epub.worker.ts"),
    licensePackages: [
      "jszip",
      // The jszip browser build (dist/jszip.min.js) inlines these.
      "lie",
      "immediate",
      "setimmediate",
      "readable-stream",
      "pako",
      "saxes",
      "xmlchars",
      "@noble/hashes",
      "@zip.js/zip.js",
      "fast-xml-parser",
      "xml-naming",
      "fast-xml-builder",
      "strnum",
      "anynum",
      "path-expression-matcher",
      "@nodable/entities",
      "entities",
      "parse5",
    ],
  },
];

// A worker imports the copied engine files, never a bundled copy: the docx chunks find their WASM
// next to themselves (`new URL(..., import.meta.url)`), and the fonts module must be the one
// instance the engine chunks import. Keys are the only `@betteroffice/*` specifiers a worker may
// import; values are paths relative to `<version>/`.
function workerEngineImports(packages) {
  const fonts = `npm/@betteroffice/fonts@${packages.get("@betteroffice/fonts").version}/dist/index.js`;
  return {
    "@betteroffice/xlsx": "xlsx/index.js",
    "@betteroffice/xlsx/headless": "xlsx/headless.js",
    "@betteroffice/docx/editor": "docx/editor/index.mjs",
    "@betteroffice/docx/layout": "docx/layout/index.mjs",
    "@betteroffice/docx/layout/render": "docx/layout/render/index.mjs",
    "@betteroffice/docx/yrs": "docx/yrs/index.mjs",
    "@betteroffice/pptx": "pptx/index.js",
    "@betteroffice/fonts": fonts,
  };
}

// The package of every `node_modules` input in an esbuild metafile.
function bundledPackages(metafile) {
  const names = new Set();
  for (const input of Object.keys(metafile.inputs)) {
    const matches = [...input.matchAll(/node_modules\/((?:@[^/]+\/)?[^/]+)/g)];
    const last = matches.at(-1);
    if (last) names.add(last[1]);
  }
  return names;
}

async function buildPreviewWorkers(workers, packages) {
  if (workers.length === 0) return [];
  // Dynamic, so the EAS skip path never loads esbuild.
  const { build } = await import("esbuild");
  const engineImports = workerEngineImports(packages);
  const engineImportPlugin = {
    name: "preview-engine-imports",
    setup(esbuild) {
      esbuild.onResolve({ filter: /^@betteroffice\// }, (args) => {
        const target = engineImports[args.path];
        if (!target) {
          return { errors: [{ text: `Unmapped engine import ${args.path}` }] };
        }
        // Workers live in `<version>/workers/`. A relative URL keeps the version name out of the
        // worker text, so the folder hash does not depend on itself.
        return { path: `../${target}`, external: true };
      });
    },
  };
  const bundles = [];
  for (const { name, entry, format = "esm", licensePackages } of workers) {
    const result = await build({
      entryPoints: [entry],
      bundle: true,
      format,
      platform: "browser",
      target: ["chrome110", "safari16.4", "firefox115"],
      minify: true,
      legalComments: "eof",
      write: false,
      metafile: true,
      logLevel: "warning",
      plugins: [engineImportPlugin],
    });
    const file = result.outputFiles?.[0];
    if (!file) throw new Error(`Worker ${name} produced no output.`);
    for (const pkg of bundledPackages(result.metafile)) {
      if (!licensePackages.includes(pkg)) {
        throw new Error(`Worker ${name} bundles ${pkg} without a licence entry`);
      }
    }
    bundles.push({ name, text: file.text, licensePackages });
  }
  return bundles;
}

// Files in a package `dist/` that no browser loads.
function isSkippedFile(sourcePath) {
  const name = path.basename(sourcePath);
  return /\.d\.m?ts$/.test(name) || name.endsWith(".map") || /\.node\.(m?js|d\.m?ts)$/.test(name);
}

function copyFilter(sourcePath) {
  return !isSkippedFile(sourcePath);
}

// Parts of the engines that a read-only preview never loads. A document render goes through the
// docx edit module (`createYrsSession` + `renderPng`); the parse, opc, query and preflight modules
// serve `parseDocx` and the editor. The lean xlsx and pptx modules are the variants without PNG
// export, which the preview always uses.
const DOCX_UNUSED_WASM_FOLDERS = new Set(["parse", "opc", "query", "preflight"]);

function enginePackageFilter(distDir, engineName) {
  return (sourcePath) => {
    if (isSkippedFile(sourcePath)) return false;
    const relative = path.relative(distDir, sourcePath).split(path.sep);
    if ((relative.at(-1) ?? "").endsWith("_lean_bg.wasm")) return false;
    return !(
      engineName === "@betteroffice/docx" &&
      relative[0] === "generated" &&
      DOCX_UNUSED_WASM_FOLDERS.has(relative[1])
    );
  };
}

// `@betteroffice/fonts-cjk` ships each face whole (`<face>.otf.zst`) and again as many small
// slices in a folder named after the face. The slices serve progressive loading of very large CJK
// documents; whole faces cover ordinary text, so only they are copied.
function fontAssetsFilter(assetsDir, fontName) {
  return (sourcePath) => {
    if (fontName !== "@betteroffice/fonts-cjk") return true;
    return sourcePath === assetsDir || !statSync(sourcePath).isDirectory();
  };
}

function findPackageDir(name, fromDir) {
  let dir = fromDir;
  for (;;) {
    const candidate = path.join(dir, "node_modules", name);
    if (existsSync(path.join(candidate, "package.json"))) {
      return candidate;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      throw new Error(`Cannot find package ${name} from ${fromDir}. Run npm ci first.`);
    }
    dir = parent;
  }
}

function resolvePackages(appDir) {
  const packages = new Map();
  for (const name of [...ENGINE_PACKAGES, ...FONT_PACKAGES, ...OTHER_PACKAGES]) {
    const dir = findPackageDir(name, appDir);
    const version = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")).version;
    packages.set(name, { name, dir, version });
  }
  return packages;
}

function computeVersion(packages, workerBundles) {
  const hash = createHash("sha256");
  // The copy layout and the rewrites live in this file, so editing it changes the folder name. A
  // folder served as immutable then never holds different bytes under the same path.
  hash.update(readFileSync(fileURLToPath(import.meta.url)));
  for (const { name, version } of [...packages.values()].sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    hash.update(`${name}@${version}\n`);
  }
  // A changed worker source gives a new folder name, which the daemon serves as immutable.
  for (const { name, text } of workerBundles) {
    hash.update(`worker:${name}\n${text}\n`);
  }
  return `v${hash.digest("hex").slice(0, 12)}`;
}

async function walkSourceFiles(dir) {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkSourceFiles(entryPath)));
    } else if (entry.isFile() && SOURCE_FILE_EXTENSIONS.has(path.extname(entry.name))) {
      files.push(entryPath);
    }
  }
  return files;
}

async function copyLicenseFiles(packageDir, targetDir) {
  for (const entry of await readdir(packageDir, { withFileTypes: true })) {
    if (/^LICEN[CS]E/i.test(entry.name)) {
      await cp(path.join(packageDir, entry.name), path.join(targetDir, entry.name), {
        recursive: true,
      });
    }
  }
}

async function copyEnginePackage(pkg, targetDir) {
  const distDir = path.join(pkg.dir, "dist");
  await cp(distDir, targetDir, {
    recursive: true,
    filter: enginePackageFilter(distDir, pkg.name),
  });
  await copyLicenseFiles(pkg.dir, targetDir);
}

// The fonts keep the npm layout (`dist/` next to `assets/`): the font packs find their faces with
// `new URL("../assets/<face>", import.meta.url)`. The folder name matches the jsDelivr path the
// engines fall back to, so even that fallback resolves to these files.
async function copyFontPackage(pkg, versionDir) {
  const targetDir = path.join(versionDir, "npm", `${pkg.name}@${pkg.version}`);
  await cp(path.join(pkg.dir, "dist"), path.join(targetDir, "dist"), {
    recursive: true,
    filter: copyFilter,
  });
  const assetsDir = path.join(pkg.dir, "assets");
  await cp(assetsDir, path.join(targetDir, "assets"), {
    recursive: true,
    filter: fontAssetsFilter(assetsDir, pkg.name),
  });
  await cp(path.join(pkg.dir, "package.json"), path.join(targetDir, "package.json"));
  await copyLicenseFiles(pkg.dir, targetDir);
  return targetDir;
}

async function copyPdfjs(pkg, targetDir) {
  await mkdir(targetDir, { recursive: true });
  // The legacy build ships the polyfills the modern one leaves out (`Math.sumPrecise`, which the
  // worker calls to write a TrueType font). A browser or an Electron older than that API would
  // fail to open a PDF with such a font otherwise.
  for (const file of ["pdf.min.mjs", "pdf.worker.min.mjs"]) {
    await cp(path.join(pkg.dir, "legacy", "build", file), path.join(targetDir, file));
  }
  for (const folder of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
    await cp(path.join(pkg.dir, folder), path.join(targetDir, folder), { recursive: true });
  }
  await cp(path.join(pkg.dir, "LICENSE"), path.join(targetDir, "LICENSE"));
  // The legacy build bundles core-js (MIT) and embeds only its copyright line, not the licence.
  await cp(
    path.join(SOURCE_DIR, "file-panels/preview/LICENSE.core-js"),
    path.join(targetDir, "LICENSE.core-js"),
  );
}

async function copySqlJs(pkg, targetDir) {
  await mkdir(targetDir, { recursive: true });
  for (const file of ["sql-wasm.js", "sql-wasm.wasm"]) {
    await cp(path.join(pkg.dir, "dist", file), path.join(targetDir, file));
  }
  await cp(path.join(pkg.dir, "LICENSE"), path.join(targetDir, "LICENSE"));
}

// Writes each worker bundle and the licence files of the packages it carries.
async function writePreviewWorkers(bundles, versionDir, appDir) {
  for (const { name, text, licensePackages } of bundles) {
    await mkdir(path.join(versionDir, "workers"), { recursive: true });
    await writeFile(path.join(versionDir, "workers", `${name}.js`), text);
    for (const pkg of licensePackages) {
      const target = path.join(versionDir, "workers", "licenses", pkg);
      await mkdir(target, { recursive: true });
      const packageDir = findPackageDir(pkg, appDir);
      await copyLicenseFiles(packageDir, target);
      const provided = LICENSE_TEXTS.get(pkg);
      if (provided && (await readdir(target)).length === 0) {
        await cp(
          path.join(SOURCE_DIR, "file-panels/preview", provided),
          path.join(target, "LICENSE"),
        );
      }
      if ((await readdir(target)).length === 0) {
        throw new Error(`Package ${pkg} ships no licence file and has no licence text in the repo`);
      }
    }
  }
}

// heic-to is LGPL-3.0. The file is copied byte for byte and stays a separate module the image worker
// imports at run time, so a user can replace it with another build. The licence texts and the
// notice that explain this sit next to it.
async function copyHeicTo(pkg, targetDir) {
  await mkdir(targetDir, { recursive: true });
  await cp(path.join(pkg.dir, "dist", "csp", "heic-to.js"), path.join(targetDir, "heic-to.js"));
  await copyLicenseFiles(pkg.dir, targetDir);
  const previewDir = path.join(SOURCE_DIR, "file-panels/preview");
  await cp(path.join(previewDir, "NOTICE.heic-to"), path.join(targetDir, "NOTICE"));
  await cp(path.join(previewDir, "LICENSE.gpl-3.0"), path.join(targetDir, "COPYING.GPL-3.0"));
}

function replaceQuoted(source, specifier, replacement) {
  let result = source;
  let count = 0;
  for (const quote of ['"', "'", "`"]) {
    const needle = `${quote}${specifier}${quote}`;
    const pieces = result.split(needle);
    count += pieces.length - 1;
    result = pieces.join(`${quote}${replacement}${quote}`);
  }
  return { result, count };
}

function replaceLiteral(source, needle, replacement) {
  const pieces = source.split(needle);
  return { result: pieces.join(replacement), count: pieces.length - 1 };
}

// Import maps do not apply inside workers, so the engine chunks cannot keep bare
// `@betteroffice/fonts*` specifiers. Only the package entry points are rewritten; other strings
// that start with the package name (`Symbol.for("@betteroffice/fonts/missing-addon")`) are
// identifiers, not imports.
function buildFontSpecifierMap(packages, base) {
  const packageDist = (name) => `${base}/npm/${name}@${packages.get(name).version}/dist`;
  const fontsDist = packageDist("@betteroffice/fonts");
  return [
    ["@betteroffice/fonts/progressive", `${fontsDist}/progressive.js`],
    ["@betteroffice/fonts/remote", `${fontsDist}/remote.js`],
    ["@betteroffice/fonts/cdn", `${fontsDist}/cdn.js`],
    ["@betteroffice/fonts-latin", `${packageDist("@betteroffice/fonts-latin")}/index.js`],
    ["@betteroffice/fonts-cjk", `${packageDist("@betteroffice/fonts-cjk")}/index.js`],
    // fonts-intl is an optional peer that is not installed. The path 404s on our origin and the
    // engines treat a failed import as a missing add-on.
    [
      "@betteroffice/fonts-intl",
      `${base}/npm/@betteroffice/fonts-intl@${packages.get("@betteroffice/fonts").version}/dist/index.js`,
    ],
    ["@betteroffice/fonts", `${fontsDist}/index.js`],
  ];
}

// Hosts the engines contact for fonts. Everything is self-hosted, so none may survive the copy.
const FORBIDDEN_HOSTS = [
  "cdn.jsdelivr.net",
  "fonts.bunny.net",
  "fonts.googleapis.com",
  "fonts.gstatic.com",
];

async function rewriteEngineFiles({ versionDir, packages, base }) {
  const specifierMap = buildFontSpecifierMap(packages, base);
  const roots = [
    ["xlsx", "xlsx"],
    ["docx", "docx"],
    ["pptx", "pptx"],
    ...FONT_PACKAGES.map((name) => [
      name,
      path.join("npm", `${name}@${packages.get(name).version}`, "dist"),
    ]),
  ];

  const stats = { specifiers: new Map(), cdnBases: 0, remoteProviders: 0 };
  for (const [label, relativeRoot] of roots) {
    let specifiers = 0;
    for (const file of await walkSourceFiles(path.join(versionDir, relativeRoot))) {
      const original = await readFile(file, "utf8");
      let source = original;
      for (const [specifier, target] of specifierMap) {
        const replaced = replaceQuoted(source, specifier, target);
        source = replaced.result;
        specifiers += replaced.count;
      }
      // The jsDelivr layout is `/npm/<package>@<version>/...`, the layout copied above.
      const cdn = replaceLiteral(source, "https://cdn.jsdelivr.net/npm/", `${base}/npm/`);
      source = cdn.result;
      stats.cdnBases += cdn.count;
      // Remote font CSS (fonts.bunny.net by default) is the one path with no self-hosted copy.
      // The provider "off" is the documented way to disable it; the CSS URLs point at a reserved
      // name that never resolves, in case a caller picks a provider anyway.
      const provider = replaceLiteral(
        source,
        'DEFAULT_REMOTE_FONT_PROVIDER = "bunny"',
        'DEFAULT_REMOTE_FONT_PROVIDER = "off"',
      );
      source = provider.result;
      stats.remoteProviders += provider.count;
      // The docx engine keeps the default provider name as a bare constant in a chunk.
      source = provider.result.replace(/var (\w+)="bunny";export/g, (_match, name) => {
        stats.remoteProviders += 1;
        return `var ${name}="off";export`;
      });
      source = replaceLiteral(
        source,
        "https://fonts.bunny.net/css",
        "https://fonts.invalid/css",
      ).result;
      source = replaceLiteral(
        source,
        "https://fonts.googleapis.com/css",
        "https://fonts.invalid/css",
      ).result;
      if (source !== original) {
        await writeFile(file, source);
      }
    }
    stats.specifiers.set(label, specifiers);
  }

  for (const folder of ["xlsx", "docx", "pptx"]) {
    if (!stats.specifiers.get(folder)) {
      throw new Error(`No font specifier was rewritten in ${folder}; the engine layout changed.`);
    }
  }
  if (stats.cdnBases === 0) {
    throw new Error("No jsDelivr font base was rewritten; the font packages changed.");
  }
  if (stats.remoteProviders !== 2) {
    throw new Error(
      `Expected two default remote font provider settings, found ${stats.remoteProviders}; the font packages changed.`,
    );
  }
  return stats;
}

async function assertNoThirdPartyFontHosts(versionDir) {
  for (const file of await walkSourceFiles(versionDir)) {
    const source = await readFile(file, "utf8");
    for (const host of FORBIDDEN_HOSTS) {
      // Error messages may name a host; only a URL can send a request.
      if (source.includes(`//${host}`)) {
        throw new Error(
          `${path.relative(versionDir, file)} still references ${host}; add a rewrite for it.`,
        );
      }
    }
  }
}

const LOADER_ENTRIES = {
  xlsx: "xlsx/index.js",
  docx: "docx/yrs/index.mjs",
  pptx: "pptx/index.js",
  "pptx-worker": "pptx/worker.js",
  pdfjs: "pdfjs/pdf.min.mjs",
};

const LOADER_URLS = {
  xlsxWorker: "xlsx/xlsxSessionWorker.mjs",
  xlsxWasm: "xlsx/generated/xlsx_wasm_bg.wasm",
  pptxWorker: "pptx/pptxSessionWorker.mjs",
  pptxWasm: "pptx/generated/pptx_wasm_bg.wasm",
  pdfjsWorker: "pdfjs/pdf.worker.min.mjs",
  pdfjsCMaps: "pdfjs/cmaps/",
  pdfjsStandardFonts: "pdfjs/standard_fonts/",
  pdfjsWasm: "pdfjs/wasm/",
  sqljsScript: "sql-wasm.js",
  rtfWorker: "workers/rtf.js",
  notebookWorker: "workers/notebook.js",
  largeTextWorker: "workers/large-text.js",
  officePrepareWorker: "workers/office-prepare.js",
  wordDocumentWorker: "workers/word-document.js",
  spreadsheetWorker: "workers/spreadsheet.js",
  openDocumentWorker: "workers/open-document.js",
  imageDecodeWorker: "workers/image-decode.js",
  heicDecoder: "heic-to/heic-to.js",
  sqliteWorker: "workers/sqlite.js",
  presentationWorker: "workers/presentation.js",
  archiveWorker: "workers/archive.js",
  epubWorker: "workers/epub.js",
};

function sqljsUrlPath(file) {
  return `sqljs/${file}`;
}

function assertFilesExist(versionDir, packages) {
  const wanted = [
    ...Object.values(LOADER_ENTRIES),
    ...Object.values(workerEngineImports(packages)),
    ...Object.entries(LOADER_URLS).map(([key, value]) =>
      key === "sqljsScript" ? sqljsUrlPath(value) : value,
    ),
    sqljsUrlPath("sql-wasm.wasm"),
  ];
  for (const relative of wanted) {
    const target = path.join(versionDir, relative);
    if (!existsSync(target)) {
      throw new Error(`Preview engine file is missing after the copy: ${relative}`);
    }
  }
}

function buildLoaderSource({ version, base }) {
  const urls = Object.fromEntries(
    Object.entries(LOADER_URLS).map(([key, value]) => [
      key,
      `${base}/${key === "sqljsScript" ? sqljsUrlPath(value) : value}`,
    ]),
  );
  const entries = Object.fromEntries(
    Object.entries(LOADER_ENTRIES).map(([key, value]) => [key, `${base}/${value}`]),
  );
  return `// Generated by packages/app/scripts/copy-preview-engines.mjs. Do not edit.
// Metro rejects import(<variable>) in app source, so the dynamic imports live in this static file.
const entries = ${JSON.stringify(entries, null, 2)};
const urls = ${JSON.stringify(urls, null, 2)};
// A loaded module is kept, so one window never holds two instances of an engine (two pdf.js copies
// would not share their worker setup). The document's module map also keeps a failed fetch for its
// URL, so a retry of a failed entry imports it from a new URL. That fixes the entry file only: the
// Office entries import sibling chunks statically, and a failed chunk stays failed under a new
// entry URL until the window reloads.
const loaded = {};
const failures = {};
// A load that timed out can still evaluate after a retry installed its host: the first host stays.
globalThis.__previewEngines ??= {
  version: ${JSON.stringify(version)},
  base: ${JSON.stringify(`${base}/`)},
  urls,
  load(name) {
    const entry = entries[name];
    if (!entry) {
      return Promise.reject(new Error("Unknown preview engine: " + name));
    }
    const attempt = failures[name] || 0;
    loaded[name] ??= import(attempt === 0 ? entry : entry + "?retry=" + attempt).catch((error) => {
      delete loaded[name];
      failures[name] = attempt + 1;
      throw error;
    });
    return loaded[name];
  },
};
`;
}

async function readCompleteStamp(versionDir) {
  try {
    return (await readFile(path.join(versionDir, COMPLETE_MARKER), "utf8")).trim();
  } catch {
    return null;
  }
}

const STALE_WORK_DIR_MS = 60 * 60 * 1000;

async function removeStaleVersions(outputRoot, keep) {
  for (const entry of await readdir(outputRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === keep) continue;
    const entryPath = path.join(outputRoot, entry.name);
    if (entry.name.startsWith(".work-")) {
      // A running copy owns its work folder; only one left behind by a crash is removed.
      const age =
        Date.now() - (await stat(entryPath).catch(() => ({ mtimeMs: Date.now() }))).mtimeMs;
      if (age < STALE_WORK_DIR_MS) continue;
    }
    await rm(entryPath, { recursive: true, force: true });
  }
}

// Moves a finished folder into place. A folder that already exists was renamed in by another
// process and is complete, so it stays: another process may be reading it.
async function moveIntoPlace(workDir, versionDir, version) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await rename(workDir, versionDir);
      return true;
    } catch (error) {
      if (error?.code !== "ENOTEMPTY" && error?.code !== "EEXIST") throw error;
      if ((await readCompleteStamp(versionDir)) === version) return false;
      // Not complete: a folder from a crashed or older layout. Nothing serves it.
      await rm(versionDir, { recursive: true, force: true });
    }
  }
  throw new Error(`Could not move the preview engines into ${versionDir}.`);
}

function countFiles(dir) {
  let files = 0;
  let bytes = 0;
  let largest = { file: "", bytes: 0 };
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    const size = statSync(full).size;
    files += 1;
    bytes += size;
    if (size > largest.bytes) largest = { file: path.relative(dir, full), bytes: size };
  }
  return { files, bytes, largest };
}

/**
 * Copies the engines into `<appDir>/public/preview-engines/<version>/` and writes the loader.
 * Skips the copy when the version folder is already complete. Returns the version.
 */
export async function copyPreviewEngines({
  appDir = DEFAULT_APP_DIR,
  log = console.log,
  workers = PREVIEW_WORKERS,
} = {}) {
  const packages = resolvePackages(appDir);
  const workerBundles = await buildPreviewWorkers(workers, packages);
  const version = computeVersion(packages, workerBundles);
  const outputRoot = path.join(appDir, "public", OUTPUT_FOLDER);
  const versionDir = path.join(outputRoot, version);
  const base = `/${OUTPUT_FOLDER}/${version}`;

  await mkdir(outputRoot, { recursive: true });

  let copied = false;
  if ((await readCompleteStamp(versionDir)) !== version) {
    // Build in a sibling folder and rename, so a second process never serves a half-copied folder.
    const workDir = await mkdtemp(path.join(outputRoot, `.work-${process.pid}-`));
    try {
      for (const name of ENGINE_PACKAGES) {
        await copyEnginePackage(packages.get(name), path.join(workDir, path.basename(name)));
      }
      for (const name of FONT_PACKAGES) {
        await copyFontPackage(packages.get(name), workDir);
      }
      await copyPdfjs(packages.get("pdfjs-dist"), path.join(workDir, "pdfjs"));
      await copySqlJs(packages.get("sql.js"), path.join(workDir, "sqljs"));
      await copyHeicTo(packages.get("heic-to"), path.join(workDir, "heic-to"));
      // A worker header ends with "See ../LICENSE.t3code", relative to `workers/`.
      for (const file of ["LICENSE.t3code", "LICENSE.opencode"]) {
        await cp(path.join(SOURCE_DIR, "file-panels/preview", file), path.join(workDir, file));
      }
      // Written before the font-host scan, so the scan covers the workers too.
      await writePreviewWorkers(workerBundles, workDir, appDir);

      const stats = await rewriteEngineFiles({ versionDir: workDir, packages, base });
      await assertNoThirdPartyFontHosts(workDir);
      assertFilesExist(workDir, packages);
      await writeFile(path.join(workDir, COMPLETE_MARKER), `${version}\n`);

      copied = await moveIntoPlace(workDir, versionDir, version);
      if (copied) {
        const totals = countFiles(versionDir);
        log(
          `Copied preview engines to ${path.relative(process.cwd(), versionDir)}: ` +
            `${totals.files} files, ${(totals.bytes / 1024 / 1024).toFixed(1)} MiB, ` +
            `largest ${totals.largest.file} (${(totals.largest.bytes / 1024 / 1024).toFixed(1)} MiB), ` +
            `${[...stats.specifiers.values()].reduce((a, b) => a + b, 0)} specifiers rewritten.`,
        );
      }
    } finally {
      // Nothing is left behind after a rename; this clears the folder of a lost race or a failure.
      await rm(workDir, { recursive: true, force: true });
    }
  }

  // The loader names the folder, so it is written after the folder exists.
  const loaderTemp = path.join(outputRoot, `.loader-${randomUUID()}.js`);
  await writeFile(loaderTemp, buildLoaderSource({ version, base }));
  await rename(loaderTemp, path.join(outputRoot, "loader.js"));
  await removeStaleVersions(outputRoot, version);
  return { version, copied, dir: versionDir };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.env.EAS_BUILD === "true") {
    // Native builds ignore `public/`, so the 75 MiB copy would be wasted.
    console.log("Skipping preview engines on an EAS native build.");
  } else {
    try {
      await copyPreviewEngines();
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
  }
}
