import type { ComponentType } from "react";
import type { TextFilePreviewProps } from "../../source/panel";

/** Native and GPUI show a notebook as Source only, as t3code mobile does; the output frame needs a DOM. */
export const NotebookPreview: ComponentType<TextFilePreviewProps> | undefined = undefined;
