import { useFetchQuery } from "@/data/query";
import { isElectronRuntime } from "@/desktop/host";
import { getDesktopRuntimeInfo, pickDisplayAppVersion } from "@/desktop/updates/desktop-updates";
import { resolveAppVersion } from "@/utils/app-version";

/** The version to show users: the desktop shell's full version in Electron, else the bundle's. */
export function useDisplayAppVersion(): string | null {
  const { data } = useFetchQuery({
    queryKey: ["desktop", "runtime-info"],
    queryFn: getDesktopRuntimeInfo,
    enabled: isElectronRuntime(),
    immutableWhen: () => true,
    dataShape: "value",
    retry: false,
  });
  return pickDisplayAppVersion(data?.appVersion, resolveAppVersion());
}
