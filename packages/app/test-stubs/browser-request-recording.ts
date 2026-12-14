import type { BrowserContext, Request, Response, Route } from "playwright";

// Browser commands that record every request a browser test makes, workers included, and abort
// the ones that leave the test origin. A page-level `performance` entry list cannot see requests
// made inside a worker; the browser context sees them all.

interface Recording {
  origin: string;
  sameOrigin: string[];
  external: string[];
  failed: string[];
  isExternal: (url: URL) => boolean;
  onRequest: (request: Request) => void;
  onRequestFailed: (request: Request) => void;
  onResponse: (response: Response) => void;
  onRoute: (route: Route) => Promise<void>;
}

export interface RecordedRequests {
  sameOrigin: string[];
  external: string[];
  /** Same-origin requests that failed, answered with an error status, or fell back to an HTML page. */
  failed: string[];
}

const recordings = new WeakMap<BrowserContext, Recording>();

function isWebRequest(url: string): boolean {
  return url.startsWith("http://") || url.startsWith("https://");
}

export const requestRecordingCommands = {
  async startRequestRecording(
    { context }: { context: BrowserContext },
    origin: string,
  ): Promise<void> {
    if (recordings.has(context)) {
      throw new Error("A request recording is already running.");
    }
    const recording: Recording = {
      origin,
      sameOrigin: [],
      external: [],
      failed: [],
      // Playwright removes a route by matcher identity, so start and stop share this function.
      isExternal: (url) => isWebRequest(url.href) && url.origin !== origin,
      onRequest: (request) => {
        const url = request.url();
        if (isWebRequest(url) && new URL(url).origin === origin) recording.sameOrigin.push(url);
      },
      onRequestFailed: (request) => {
        const url = request.url();
        if (isWebRequest(url) && new URL(url).origin === origin) recording.failed.push(url);
      },
      onResponse: (response) => {
        const url = response.url();
        if (!isWebRequest(url) || new URL(url).origin !== origin) return;
        const { pathname } = new URL(url);
        // A dev server answers a missing script or WASM file with its HTML page and status 200.
        const htmlFallback =
          /\.(?:wasm|mjs|js)$/.test(pathname) &&
          (response.headers()["content-type"] ?? "").includes("text/html");
        if (response.status() >= 400 || htmlFallback) recording.failed.push(url);
      },
      onRoute: async (route) => {
        recording.external.push(route.request().url());
        await route.abort("blockedbyclient");
      },
    };
    context.on("request", recording.onRequest);
    context.on("requestfailed", recording.onRequestFailed);
    context.on("response", recording.onResponse);
    await context.route(recording.isExternal, recording.onRoute);
    recordings.set(context, recording);
  },

  async stopRequestRecording({ context }: { context: BrowserContext }): Promise<RecordedRequests> {
    const recording = recordings.get(context);
    if (!recording) {
      throw new Error("No request recording is running.");
    }
    recordings.delete(context);
    context.off("request", recording.onRequest);
    context.off("requestfailed", recording.onRequestFailed);
    context.off("response", recording.onResponse);
    await context.unroute(recording.isExternal, recording.onRoute);
    return {
      sameOrigin: recording.sameOrigin,
      external: recording.external,
      failed: recording.failed,
    };
  },
};

interface Blocking {
  matches: (url: URL) => boolean;
  onRoute: (route: Route) => Promise<void>;
}

const blockings = new WeakMap<BrowserContext, Blocking>();
const stallings = new WeakMap<BrowserContext, Blocking>();

/** Fails every request whose URL contains `fragment`, as a network error would. */
export const requestBlockingCommands = {
  async blockRequests({ context }: { context: BrowserContext }, fragment: string): Promise<void> {
    if (blockings.has(context)) {
      throw new Error("Requests are already blocked.");
    }
    const blocking: Blocking = {
      matches: (url) => url.href.includes(fragment),
      onRoute: (route) => route.abort("failed"),
    };
    await context.route(blocking.matches, blocking.onRoute);
    blockings.set(context, blocking);
  },

  async unblockRequests({ context }: { context: BrowserContext }): Promise<void> {
    const blocking = blockings.get(context);
    if (!blocking) return;
    blockings.delete(context);
    await context.unroute(blocking.matches, blocking.onRoute);
  },
};

/** Holds every request whose URL contains `fragment` without answering, as a stalled network does. */
export const requestStallingCommands = {
  async stallRequests({ context }: { context: BrowserContext }, fragment: string): Promise<void> {
    if (stallings.has(context)) {
      throw new Error("Requests are already stalled.");
    }
    const stalling: Blocking = {
      matches: (url) => url.href.includes(fragment),
      // The route is never resolved, so the request stays pending until the context closes.
      onRoute: () => new Promise<void>(() => {}),
    };
    await context.route(stalling.matches, stalling.onRoute);
    stallings.set(context, stalling);
  },

  async unstallRequests({ context }: { context: BrowserContext }): Promise<void> {
    const stalling = stallings.get(context);
    if (!stalling) return;
    stallings.delete(context);
    await context.unroute(stalling.matches, stalling.onRoute);
  },
};

/** Answers the next request for `pathname` (without a query) with `body` as JavaScript. */
export const requestFulfillingCommands = {
  async fulfillNextRequest(
    { context }: { context: BrowserContext },
    pathname: string,
    body: string,
  ): Promise<void> {
    await context.route(
      (url) => url.pathname === pathname && url.search === "",
      (route) => route.fulfill({ status: 200, contentType: "text/javascript", body }),
      { times: 1 },
    );
  },
};
