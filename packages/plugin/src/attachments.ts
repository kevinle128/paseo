import type { PluginText } from "./text.js";
import { z } from "zod";
import type { PluginAttachmentSourceContribution } from "./contracts.js";

export function defineAttachmentSource<
  Definition extends PluginAttachmentSourceContribution<PluginText>,
>(definition: Definition): Definition {
  return definition;
}

export const PluginAttachmentItemSchema = z.object({
  id: z.string(),
  identifier: z.string(),
  title: z.string(),
  subtitle: z.string().optional(),
  url: z.url(),
  text: z.string(),
  resourceType: z.string(),
  /** Header text; shown above the first row of each run of equal groups. */
  group: z.string().optional(),
  /** Trailing badge. No `tone` means `neutral`. */
  status: z
    .object({
      label: z.string(),
      tone: z.enum(["neutral", "running", "success", "warning", "error"]).optional(),
    })
    .optional(),
  /** Lucide icon name for the leading slot. */
  icon: z.string().optional(),
});

/** Search input a source with `wantsPaneContext` receives. Every key is always present. */
export const PluginAttachmentPaneSearchInputSchema = z.object({
  query: z.string(),
  /** `null` outside a workspace. */
  workspaceId: z.string().nullable(),
  /** `null` in a draft pane. */
  agentId: z.string().nullable(),
  /** `null` when the composer has no working directory. */
  cwd: z.string().nullable(),
});

export const PluginAttachmentSearchPayloadSchema = z.object({
  items: z.array(PluginAttachmentItemSchema),
});

export type PluginAttachmentPaneSearchInput = z.infer<typeof PluginAttachmentPaneSearchInputSchema>;
export type PluginAttachmentItem = z.infer<typeof PluginAttachmentItemSchema>;
export type PluginAttachmentSearchPayload = z.infer<typeof PluginAttachmentSearchPayloadSchema>;
