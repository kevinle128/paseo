// Ported from t3code (MIT), apps/web/src/components/files/previewPosition.ts @ 5769aab5. See ../LICENSE.t3code
import { createContext } from "react";

/** Names the open workspace file per host and workspace, so viewers outlive remounts. */
export const PreviewPositionKey = createContext<string | null>(null);

export function previewPositionKey(
  ...parts: readonly [hostId: string, workspaceId: string, path: string]
): string {
  return JSON.stringify(parts);
}

/** Reading positions outlive the preview, which unmounts when the file or workspace changes. */
export function createPositionMemory<T>(limit = 100) {
  const positions = new Map<string, T>();
  return {
    get: (key: string | null) => (key === null ? undefined : positions.get(key)),
    set(key: string | null, position: T) {
      if (key === null) return;
      positions.delete(key);
      positions.set(key, position);
      const oldest = positions.keys().next();
      if (positions.size > limit && !oldest.done) positions.delete(oldest.value);
    },
  };
}
