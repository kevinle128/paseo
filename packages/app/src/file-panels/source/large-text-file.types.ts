import type { ComponentType } from "react";
import type { TextFilePanelProps } from "./panel";
import type { TextFileView } from "./toolbar";

/** The windowed viewer of a text file past the whole-read limit, on platforms that have one. */
export type LargeTextFileComponent = ComponentType<
  TextFilePanelProps & { view: TextFileView; onViewChange(view: TextFileView): void }
>;
