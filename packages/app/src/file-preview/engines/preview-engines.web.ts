import { EngineLoadError } from "./engine-load-error";
import type {
  EnsurePreviewEnginesOptions,
  PreviewEngineHost,
  SqlJsStatic,
} from "./preview-engine-types";

// Metro rejects `import(<variable>)`, so the engines cannot be imported from app source. A static
// file in `public/` holds the dynamic imports and installs `globalThis.__previewEngines`; this
// module adds that file with a script tag. It touches `document`, so it lives in a web-only file.
const LOADER_URL = "/preview-engines/loader.js";

declare global {
  // oxlint-disable-next-line no-var -- an ambient global declaration needs `var`.
  var __previewEngines: PreviewEngineHost | undefined;
  // oxlint-disable-next-line no-var -- an ambient global declaration needs `var`.
  var initSqlJs:
    | ((config: { locateFile: (file: string) => string }) => Promise<SqlJsStatic>)
    | undefined;
}

// A request that never answers fires neither `load` nor `error`. Without a deadline the pending
// promise would stay in `hostPromise` for good, and every retry would wait on it.
const DEFAULT_LOAD_TIMEOUT_MS = 20_000;

function addScript(src: string, type?: "module", timeoutMs?: number): Promise<HTMLScriptElement> {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    if (type) script.type = type;
    script.src = src;
    const timer =
      timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            script.remove();
            reject(new Error(`Timed out loading ${src}.`));
          }, timeoutMs);
    script.addEventListener(
      "load",
      () => {
        clearTimeout(timer);
        resolve(script);
      },
      { once: true },
    );
    script.addEventListener(
      "error",
      () => {
        clearTimeout(timer);
        script.remove();
        reject(new Error(`Could not load ${src}. Run npm run build:preview-engines.`));
      },
      { once: true },
    );
    document.head.appendChild(script);
  });
}

let hostPromise: Promise<PreviewEngineHost> | null = null;
// The document's module map keeps a failed module fetch for its URL, so a retry asks for a new URL.
let loaderAttempt = 0;

export function ensurePreviewEngines(
  options?: EnsurePreviewEnginesOptions,
): Promise<PreviewEngineHost> {
  const installed = globalThis.__previewEngines;
  if (installed) return Promise.resolve(installed);
  const src = loaderAttempt === 0 ? LOADER_URL : `${LOADER_URL}?retry=${loaderAttempt}`;
  // A module script whose evaluation throws still fires `load`, so a missing host is a failure too.
  // A load that times out is dropped by the same path: the next call starts a fresh load.
  hostPromise ??= addScript(src, "module", options?.timeoutMs ?? DEFAULT_LOAD_TIMEOUT_MS)
    .then((script) => {
      const host = globalThis.__previewEngines;
      if (!host) {
        script.remove();
        throw new Error(`${LOADER_URL} did not install the preview engine host.`);
      }
      return host;
    })
    .catch((error: unknown) => {
      hostPromise = null;
      loaderAttempt += 1;
      // A viewer tells a host that did not load from its own failures by this type.
      throw new EngineLoadError(error instanceof Error ? error.message : String(error), {
        cause: error,
      });
    });
  return hostPromise;
}

let sqlJsPromise: Promise<SqlJsStatic> | null = null;

/**
 * sql.js is a UMD build: a script tag defines `initSqlJs`, which then fetches the WASM. `initSqlJs`
 * keeps its first promise for good, so after a failed load the script is dropped and the next call
 * loads it again instead of returning that rejection.
 */
export function loadSqlJs(): Promise<SqlJsStatic> {
  sqlJsPromise ??= ensurePreviewEngines()
    .then(async (host) => {
      if (!globalThis.initSqlJs) await addScript(host.urls.sqljsScript);
      const init = globalThis.initSqlJs;
      if (!init) throw new Error("sql.js did not define initSqlJs.");
      const sqljsBase = host.urls.sqljsScript.slice(0, host.urls.sqljsScript.lastIndexOf("/") + 1);
      return init({ locateFile: (file) => `${sqljsBase}${file}` });
    })
    .catch((error: unknown) => {
      sqlJsPromise = null;
      globalThis.initSqlJs = undefined;
      for (const script of document.querySelectorAll('script[src$="/sqljs/sql-wasm.js"]')) {
        script.remove();
      }
      throw error;
    });
  return sqlJsPromise;
}
