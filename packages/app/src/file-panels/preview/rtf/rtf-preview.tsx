import type { ComponentType } from "react";
import type { TextFilePreviewProps } from "../../source/panel";

/** Native and GPUI show RTF as Source only, as t3code mobile does; the document frame needs a DOM. */
export const RtfPreview: ComponentType<TextFilePreviewProps> | undefined = undefined;
