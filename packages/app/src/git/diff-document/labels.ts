import type { TFunction } from "i18next";
import type { DiffDocumentLabels } from "./types";

export function diffDocumentLabels(t: TFunction): DiffDocumentLabels {
  return {
    binary: t("workspace.git.diff.binaryFile"),
    tooLarge: t("workspace.git.diff.tooLarge"),
    unmodifiedLines: (count) =>
      t(count === 1 ? "workspace.git.diff.unmodifiedLine" : "workspace.git.diff.unmodifiedLines", {
        count,
      }),
  };
}
