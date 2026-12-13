import { describe, expect, it } from "vitest";
import { resolveResourceBudgets, wholeReadLimit } from "./resource-budget-tables";
import * as gpuiBudget from "./resource-budget.gpui";

const MIB = 1024 * 1024;

describe("resource budget per target", () => {
  it("resolves mobile and desktop resource budget limits for iOS, Android, web, and Electron", () => {
    expect(resolveResourceBudgets({ isNative: true })).toEqual({
      workspaceDeckRetentionLimit: 1,
      sourceFileBudgets: {
        highlighted: MIB,
        plain: 10 * MIB,
        plainOnRangeHost: 8 * MIB,
      },
    });
    expect(resolveResourceBudgets({ isNative: false })).toEqual({
      workspaceDeckRetentionLimit: 10,
      sourceFileBudgets: {
        highlighted: 10 * MIB,
        plain: 64 * MIB,
        plainOnRangeHost: 64 * MIB,
      },
    });
  });

  it("keeps its own 50 MiB plain source budget on GPUI while capping retained workspaces at 3", () => {
    expect({
      workspaceDeckRetentionLimit: gpuiBudget.workspaceDeckRetentionLimit,
      sourceFileBudgets: gpuiBudget.sourceFileBudgets,
    }).toEqual({
      workspaceDeckRetentionLimit: 3,
      sourceFileBudgets: {
        highlighted: 10 * MIB,
        plain: 50 * MIB,
        plainOnRangeHost: 50 * MIB,
      },
    });
    expect("resolveResourceBudgets" in gpuiBudget).toBe(false);
  });

  it("a host without range reads keeps the older whole-read limit", () => {
    const phones = resolveResourceBudgets({ isNative: true }).sourceFileBudgets;
    const web = resolveResourceBudgets({ isNative: false }).sourceFileBudgets;

    expect([wholeReadLimit(phones, true), wholeReadLimit(phones, false)]).toEqual([
      8 * MIB,
      10 * MIB,
    ]);
    expect([wholeReadLimit(web, true), wholeReadLimit(web, false)]).toEqual([64 * MIB, 64 * MIB]);
    expect([
      wholeReadLimit(gpuiBudget.sourceFileBudgets, true),
      wholeReadLimit(gpuiBudget.sourceFileBudgets, false),
    ]).toEqual([50 * MIB, 50 * MIB]);
  });
});
