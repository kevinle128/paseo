// Platform-free: Playwright imports this through workspace-deck-retention in plain Node.
import { FULL_TEXT_MAX_BYTES } from "../file-panels/preview/limits";

export interface SourceFileBudgets {
  readonly highlighted: number;
  /** The largest file the text panel reads whole on a host that cannot read ranges. */
  readonly plain: number;
  /** The same limit on a host with `fileReadRange`, where a larger file opens by range. */
  readonly plainOnRangeHost: number;
}

export interface PlatformResourceBudgets {
  readonly workspaceDeckRetentionLimit: number;
  readonly sourceFileBudgets: SourceFileBudgets;
}

const MOBILE_RESOURCE_BUDGETS: PlatformResourceBudgets = {
  workspaceDeckRetentionLimit: 1,
  sourceFileBudgets: {
    highlighted: 1024 * 1024,
    plain: 10 * 1024 * 1024,
    plainOnRangeHost: 8 * 1024 * 1024,
  },
};

const WEB_RESOURCE_BUDGETS: PlatformResourceBudgets = {
  workspaceDeckRetentionLimit: 10,
  sourceFileBudgets: {
    highlighted: 10 * 1024 * 1024,
    plain: FULL_TEXT_MAX_BYTES,
    plainOnRangeHost: FULL_TEXT_MAX_BYTES,
  },
};

/** Native phones use mobile memory budgets; web and Electron use desktop budgets. */
export function resolveResourceBudgets(input: { isNative: boolean }): PlatformResourceBudgets {
  return input.isNative ? MOBILE_RESOURCE_BUDGETS : WEB_RESOURCE_BUDGETS;
}

/** The largest file the text panel reads whole. A host without range reads keeps the older limit. */
export function wholeReadLimit(budgets: SourceFileBudgets, hostReadsRanges: boolean): number {
  return hostReadsRanges ? budgets.plainOnRangeHost : budgets.plain;
}
