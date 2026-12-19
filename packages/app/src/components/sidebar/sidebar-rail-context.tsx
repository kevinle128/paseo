import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

interface SidebarRailContextValue {
  /** An icon row calls this on mount; the returned function undoes it. */
  registerIconRow: () => () => void;
}

const SidebarRailContext = createContext<SidebarRailContextValue | null>(null);

/** Non-null while rendering inside the icon rail, where sidebar rows draw as icon buttons. */
export function useSidebarRail(): SidebarRailContextValue | null {
  return useContext(SidebarRailContext);
}

/**
 * One rail slot per sidebar item. An item that renders no icon row (a plugin that does not use
 * `SidebarRow`, or gives it no icon) has nothing to show in the rail, so its slot hides.
 */
export function SidebarRailItemSlot({ children }: { children: ReactNode }): ReactElement {
  const [iconRowCount, setIconRowCount] = useState(0);
  const registerIconRow = useCallback(() => {
    setIconRowCount((count) => count + 1);
    return () => setIconRowCount((count) => count - 1);
  }, []);
  const value = useMemo(() => ({ registerIconRow }), [registerIconRow]);
  return (
    <SidebarRailContext.Provider value={value}>
      <View style={iconRowCount > 0 ? undefined : styles.hidden}>{children}</View>
    </SidebarRailContext.Provider>
  );
}

const styles = StyleSheet.create({
  hidden: { display: "none" },
});
