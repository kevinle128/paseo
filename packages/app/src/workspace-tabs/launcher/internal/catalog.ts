/** A Main panel launcher creates agents; every other tool starts from the Side panel. */
export const PRIMARY_LAUNCH_ORDER = ["agent"] as const;

export const SUPPORTING_LAUNCH_ORDER = [
  "terminal",
  "changes",
  "sideChat",
  "files",
  "browser",
  "pullRequest",
] as const;

export type BuiltInLaunchItemId =
  | (typeof PRIMARY_LAUNCH_ORDER)[number]
  | (typeof SUPPORTING_LAUNCH_ORDER)[number];

export function getBuiltInLaunchOrder(
  purpose: "primary" | "supporting",
): readonly BuiltInLaunchItemId[] {
  return purpose === "supporting" ? SUPPORTING_LAUNCH_ORDER : PRIMARY_LAUNCH_ORDER;
}
