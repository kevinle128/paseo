// Ported from t3code (MIT), apps/web/src/components/files/fileSurfaceChrome.tsx @ 5769aab5. See ./LICENSE.t3code
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { isMacUserAgent } from "@/utils/mac-user-agent";

export function isScopedSelectAllEvent(event: ReactKeyboardEvent<HTMLElement>) {
  if (event.defaultPrevented || event.nativeEvent.isComposing) return false;
  const mac = isMacUserAgent();
  // React bubbles keys from portaled children through this surface.
  return (
    event.key.toLowerCase() === "a" &&
    (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
    !event.shiftKey &&
    !event.altKey &&
    event.target instanceof Node &&
    event.currentTarget.contains(event.target)
  );
}

/** Cmd/Ctrl+A inside a preview selects only that preview, not the whole app. */
export function selectRenderedContentOnSelectAll(event: ReactKeyboardEvent<HTMLElement>) {
  // composedPath()[0] sees inputs inside shadow roots, such as a code cell's Find bar.
  const origin = event.nativeEvent.composedPath()[0];
  if (
    !isScopedSelectAllEvent(event) ||
    origin instanceof HTMLInputElement ||
    origin instanceof HTMLTextAreaElement
  ) {
    return;
  }
  event.preventDefault();
  window.getSelection()?.selectAllChildren(event.currentTarget);
}
