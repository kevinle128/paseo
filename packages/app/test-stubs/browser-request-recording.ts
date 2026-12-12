import type { BrowserContext, Request, Route } from "playwright";

// Browser commands that record every request a browser test makes, workers included, and abort
// the ones that leave the test origin. A page-level `performance` entry list cannot see requests
// made inside a worker; the browser context sees them all.

interface Recording {
  origin: string;
  sameOrigin: string[];
  external: string[];
  isExternal: (url: URL) => boolean;
  onRequest: (request: Request) => void;
  onRoute: (route: Route) => Promise<void>;
}

export interface RecordedRequests {
  sameOrigin: string[];
  external: string[];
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
      // Playwright removes a route by matcher identity, so start and stop share this function.
      isExternal: (url) => isWebRequest(url.href) && url.origin !== origin,
      onRequest: (request) => {
        const url = request.url();
        if (isWebRequest(url) && new URL(url).origin === origin) recording.sameOrigin.push(url);
      },
      onRoute: async (route) => {
        recording.external.push(route.request().url());
        await route.abort("blockedbyclient");
      },
    };
    context.on("request", recording.onRequest);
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
    await context.unroute(recording.isExternal, recording.onRoute);
    return { sameOrigin: recording.sameOrigin, external: recording.external };
  },
};

interface Blocking {
  matches: (url: URL) => boolean;
  onRoute: (route: Route) => Promise<void>;
}

const blockings = new WeakMap<BrowserContext, Blocking>();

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
