import type { ForgeWeb, WorkspaceSubmodule } from "@getpaseo/protocol/messages";
import { createContext, useCallback, useContext, useMemo, type ReactNode } from "react";
import { createForgeShorthand, type ForgeShorthand } from "./shorthand";

export { createForgeShorthand, type ForgeShorthand } from "./shorthand";

const ForgeShorthandContext = createContext<ForgeShorthand | null>(null);

/** Makes `#12`-style references in descendant Markdown open on the workspace forge, and shortens forge URLs. */
export function ForgeShorthandProvider({
  forge,
  remoteUrl,
  forgeWeb,
  submodules,
  children,
}: {
  forge: string | null | undefined;
  remoteUrl: string | null | undefined;
  forgeWeb: ForgeWeb | null | undefined;
  submodules?: readonly WorkspaceSubmodule[] | null;
  children: ReactNode;
}) {
  // Keyed on the strings: the descriptor hands over a new `forgeWeb` object whenever any
  // other workspace field changes, and a new context value re-renders every Markdown message.
  const webHost = forgeWeb?.host;
  const referenceRepository = forgeWeb?.referenceRepository;
  // The same holds for the submodule list, which arrives as a new array on each descriptor.
  const submodulesKey = JSON.stringify(submodules ?? []);
  const value = useMemo(
    () =>
      createForgeShorthand({
        forge,
        remoteUrl,
        forgeWeb: webHost ? { host: webHost, referenceRepository } : null,
        submodules: JSON.parse(submodulesKey) as WorkspaceSubmodule[],
      }),
    [forge, remoteUrl, webHost, referenceRepository, submodulesKey],
  );
  return <ForgeShorthandContext.Provider value={value}>{children}</ForgeShorthandContext.Provider>;
}

export function useForgeShorthand(): ForgeShorthand | null {
  return useContext(ForgeShorthandContext);
}

/** Carries the shorthand environment across a portal. */
export function useForgeShorthandBridge() {
  const value = useContext(ForgeShorthandContext);
  return useCallback(
    (children: ReactNode) => (
      <ForgeShorthandContext.Provider value={value}>{children}</ForgeShorthandContext.Provider>
    ),
    [value],
  );
}
