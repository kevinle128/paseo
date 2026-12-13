import { describe, expect, it } from "vitest";
import { epubRuntimeHtml } from "./html.gen";

describe("the EPUB runtime page", () => {
  it("ships a closed network policy", () => {
    // Read the policy element only: the bundle holds `https://` text elsewhere.
    const head = epubRuntimeHtml.slice(0, epubRuntimeHtml.indexOf("<script"));
    const policies = [
      ...head.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/g),
    ];
    expect(policies).toHaveLength(1);
    const policy = policies[0]![1]!;
    expect(new Set(policy.split(";").map((directive) => directive.trim()))).toEqual(
      new Set([
        "default-src 'none'",
        "frame-src about:",
        "script-src 'unsafe-inline'",
        "style-src 'unsafe-inline'",
        "img-src blob: data:",
        "media-src blob:",
        "font-src data:",
        "connect-src 'none'",
        "object-src 'none'",
        "worker-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
      ]),
    );
    expect(policy).not.toContain("https:");
    expect(policy).not.toContain("http:");
  });

  it("keeps no closing script tag inside the inline script", () => {
    const body = epubRuntimeHtml.slice(epubRuntimeHtml.indexOf("<script>") + "<script>".length);
    expect(body.slice(0, body.length - "</script></body></html>".length)).not.toMatch(/<\/script/i);
  });
});
