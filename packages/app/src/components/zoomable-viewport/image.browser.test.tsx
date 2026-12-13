// Ported from t3code (MIT), apps/web/src/components/files/PreviewImageContent.browser.test.tsx @ 5769aab5. See ../../file-panels/preview/LICENSE.t3code
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZoomableImage } from "./image";

const FILL = { flex: 1 } as const;

// A 4x4 red BMP and AVIF: the browser sniffs the bytes, whatever type the blob carries.
const PIXEL_BMP_BASE64 =
  "Qk2iAAAAAAAAAJIAAAB8AAAABAAAAAQAAAABAAEAAAAAABAAAAAAAAAAAAAAAAIAAAACAAAAAAD/AAD/AAD/AAAAAAAA/0JHUnOPwvUoUbgeFR6F6wEzMzMTZmZmJmZmZgaZmZkJPQrXAyhcjzIAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAD/AP///wAAAAAAAAAAAAAAAAAAAAAA";
const PIXEL_AVIF_BASE64 =
  "AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUEAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAETAAAAKAAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAABAAAAAQAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBIAAAAAAAE2NvbHJuY2x4AAEAAgAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAAMG1kYXQSAAoIOAR9pAQIGkAyGheCYwTCSSSTKAAAAEhUNmGsYoAKNr/ysfdA";

function png(width: number, height: number): string {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas.toDataURL("image/png");
}

function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

describe("ZoomableImage", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    host.style.cssText =
      "position:fixed;left:0;top:0;width:800px;height:600px;display:flex;flex-direction:column";
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  async function mount(uri: string) {
    await act(async () => root.render(<ZoomableImage uri={uri} style={FILL} />));
  }

  function image(): HTMLImageElement {
    const found = host.querySelector("img");
    if (!found) throw new Error("no image is rendered");
    return found;
  }

  it("draws a PNG data URL in the zoomable image", async () => {
    await mount(png(40, 20));

    await vi.waitFor(() => expect(image().naturalWidth).toBe(40));
    expect(host.querySelector('[data-testid="zoomable-image-canvas"]')).not.toBeNull();
  });

  it.each([
    { format: "BMP", base64: PIXEL_BMP_BASE64 },
    { format: "AVIF", base64: PIXEL_AVIF_BASE64 },
  ])("draws $format bytes from a blob with a generic type", async ({ base64 }) => {
    const url = URL.createObjectURL(
      new Blob([bytesOf(base64)], { type: "application/octet-stream" }),
    );
    try {
      await mount(url);

      await vi.waitFor(() => expect(image().naturalWidth).toBe(4));
    } finally {
      URL.revokeObjectURL(url);
    }
  });

  it("fits the image inside a pane with a fractional width", async () => {
    host.style.width = "500.5px";
    host.style.height = "600px";

    await mount(png(1600, 900));

    await vi.waitFor(() => {
      const width = image().getBoundingClientRect().width;
      expect(width).toBeGreaterThan(499.5);
      expect(width).toBeLessThanOrEqual(500.5);
    });
    expect(image().getBoundingClientRect().right).toBeLessThanOrEqual(
      host.getBoundingClientRect().right + 0.01,
    );
  });
});
