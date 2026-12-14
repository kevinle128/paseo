import type { PluginAttachmentItem } from "@getpaseo/plugin";
import type { ComboboxOption } from "@/components/ui/combobox";
import type { StatusBadgeVariant } from "@/components/ui/status-badge";

type AttachmentStatusTone = NonNullable<NonNullable<PluginAttachmentItem["status"]>["tone"]>;

const TONE_VARIANT: Record<AttachmentStatusTone, StatusBadgeVariant> = {
  neutral: "muted",
  running: "running",
  success: "success",
  warning: "warning",
  error: "error",
};

/** A plugin status tone as a badge variant; no tone means `neutral`. */
export function statusBadgeVariant(tone: AttachmentStatusTone | undefined): StatusBadgeVariant {
  return TONE_VARIANT[tone ?? "neutral"];
}

export function attachmentOptions(items: readonly PluginAttachmentItem[]): ComboboxOption[] {
  return items.map((item) => ({
    id: item.id,
    label: `${item.identifier} ${item.title}`,
    description: item.subtitle,
  }));
}

/**
 * The ids of the shown rows that begin a run of equal groups, so a header never depends on a row
 * that is not on screen. Only a source that answers its own search groups its rows; for any other
 * source the host filters locally and `group` is ignored.
 */
export function resolveGroupHeaders(input: {
  shownItems: readonly PluginAttachmentItem[];
  wantsPaneContext: boolean;
}): ReadonlyMap<string, string> {
  const headers = new Map<string, string>();
  if (!input.wantsPaneContext) return headers;
  let previous: string | undefined;
  for (const item of input.shownItems) {
    if (item.group !== undefined && item.group !== previous) headers.set(item.id, item.group);
    previous = item.group;
  }
  return headers;
}
