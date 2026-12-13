import type { LargeTextFileComponent } from "./large-text-file.types";

/** iOS, Android and GPUI have no windowed viewer; the panel shows the first MiB instead. */
export const LargeTextFile: LargeTextFileComponent | null = null;
