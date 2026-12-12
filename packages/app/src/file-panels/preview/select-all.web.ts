// Ported from t3code (MIT), apps/web/src/components/files/fileSurfaceChrome.tsx @ 5769aab5. See ./LICENSE.t3code
import type { KeyboardEvent } from "react";
import { getShortcutOs } from "@/utils/shortcut-platform";

/** Command+A on macOS and Control+A elsewhere select only the rendered preview, not the whole app. */
export function selectRenderedContentOnSelectAll(event: KeyboardEvent<HTMLElement>) {
  if (event.defaultPrevented || event.nativeEvent.isComposing) return;
  const mac = getShortcutOs() === "mac";
  // React bubbles keys from portaled children through this surface.
  const scoped =
    event.key.toLowerCase() === "a" &&
    (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
    !event.shiftKey &&
    !event.altKey &&
    event.target instanceof Node &&
    event.currentTarget.contains(event.target);
  // composedPath()[0] sees inputs inside shadow roots.
  const origin = event.nativeEvent.composedPath()[0];
  if (!scoped || origin instanceof HTMLInputElement || origin instanceof HTMLTextAreaElement)
    return;
  event.preventDefault();
  window.getSelection()?.selectAllChildren(event.currentTarget);
}
