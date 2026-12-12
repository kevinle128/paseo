// The read cap of a preview and the user's "Load anyway" choice.
//
// The choice lives per file, not per viewer: a viewer remounts on every disk version and on Try
// again, and a file that changes on disk must not ask the user again after they lifted the cap. It
// is keyed by the `PluginFile`, which is stable for the tab's target, so it ends with the tab and
// is collected with the handle.
//
// The desktop app's own daemon runs on the user's machine, so a large file there costs no network
// transfer and the cap is lifted from the start. Web, iOS and Android are never local. A cap that
// bounds memory rather than transfer, such as the media cap, passes `appliesLocally` to keep it.

import { useCallback, useSyncExternalStore } from "react";
import type { PluginFile } from "@getpaseo/plugin/client";
import { useIsLocalDaemon } from "@/hooks/use-is-local-daemon";

const liftedFiles = new WeakMap<PluginFile, boolean>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The read cap of a preview: `cap`, or Infinity after Load anyway or for the desktop's own daemon
 * unless the cap `appliesLocally`.
 */
export function previewReadMaxBytes(input: {
  cap: number;
  lifted: boolean;
  local: boolean;
  appliesLocally?: boolean;
}): number {
  if (input.lifted) return Infinity;
  return input.local && !input.appliesLocally ? Infinity : input.cap;
}

export function usePreviewReadCap(
  file: PluginFile,
  cap: number,
  hostId: string,
  options?: { appliesLocally?: boolean },
): { maxBytes: number; loadAnyway: () => void } {
  const local = useIsLocalDaemon(hostId);
  const lifted = useSyncExternalStore(
    subscribe,
    () => liftedFiles.get(file) === true,
    () => false,
  );
  const loadAnyway = useCallback(() => {
    liftedFiles.set(file, true);
    for (const listener of Array.from(listeners)) listener();
  }, [file]);
  const appliesLocally = options?.appliesLocally;
  return { maxBytes: previewReadMaxBytes({ cap, lifted, local, appliesLocally }), loadAnyway };
}
