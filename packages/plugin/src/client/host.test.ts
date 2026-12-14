import { describe, expect, expectTypeOf, it } from "vitest";
import type { ComponentProps } from "react";
import type {
  StreamedText,
  StreamedTextProps,
  Modal,
  ModalProps,
  SettingsSection,
  SettingsSectionProps,
} from "./ui.js";
import { z } from "zod";
import {
  defineAttachmentSource,
  defineRpc,
  PluginAttachmentItemSchema,
  PluginAttachmentPaneSearchInputSchema,
  type RpcInput,
  type RpcOutput,
} from "../index.js";
import type { PluginClientSlashCommandContribution } from "./contracts.js";
import { callPluginRpc, searchPluginAttachments } from "./host.js";

const contract = defineRpc({
  name: "increment",
  input: z.unknown().pipe(z.object({ value: z.number() })),
  output: z.object({ value: z.number() }),
});

describe("plugin RPC contracts", () => {
  it("derives handler input and output types from a contract", () => {
    expectTypeOf<RpcInput<typeof contract>>().toEqualTypeOf<{ value: number }>();
    expectTypeOf<RpcOutput<typeof contract>>().toEqualTypeOf<{ value: number }>();
  });

  it("sends input unchanged for the plugin to parse", async () => {
    let parses = 0;
    const transformed = defineRpc({
      name: "transformed",
      input: z.string().transform((text) => {
        parses += 1;
        return Number(text);
      }),
      output: z.number(),
    });
    const invoke = async (_method: string, input: unknown) => {
      expect(input).toBe("2");
      expect(parses).toBe(0);
      return transformed.input.parseAsync(input);
    };
    await expect(callPluginRpc(transformed, invoke, "2")).resolves.toBe(2);
    expect(parses).toBe(1);
  });

  it("validates output before resolving", async () => {
    const invoke = async () => ({ value: "wrong" });

    await expect(callPluginRpc(contract, invoke, { value: 1 })).rejects.toBeInstanceOf(z.ZodError);
  });

  it("returns parsed output for a valid invocation", async () => {
    const invoke = async (method: string, input: unknown) => ({
      value: method === "increment" && typeof input === "object" ? 2 : 0,
    });

    await expect(callPluginRpc(contract, invoke, { value: 1 })).resolves.toEqual({ value: 2 });
  });
});

describe("plugin attachment sources", () => {
  const search = defineRpc({
    name: "issues.search",
    input: z.object({ query: z.string() }),
    output: z.object({
      items: z.array(
        z.object({
          id: z.string(),
          identifier: z.string(),
          title: z.string(),
          subtitle: z.string().optional(),
          url: z.string(),
          text: z.string(),
          resourceType: z.string(),
        }),
      ),
    }),
  });

  it("searches through the declared RPC and validates the standard result", async () => {
    const source = defineAttachmentSource({
      id: "issues",
      title: "Issue",
      icon: "CircleDot",
      pickerTitle: "Attach issue",
      searchPlaceholder: "Search",
      search,
    });

    const payload = await searchPluginAttachments(
      source,
      async (method, input) => ({
        items: [
          {
            id: "issue-1",
            identifier: `${method}:${String(Reflect.get(input as object, "query"))}`,
            title: "Plugin attachments",
            url: "https://example.com/issues/1",
            text: "Issue snapshot",
            resourceType: "issue",
          },
        ],
      }),
      "ENG-123",
    );

    expect(payload.items[0]?.identifier).toBe("issues.search:ENG-123");
  });

  it("rejects a malformed standard search result", async () => {
    const source = defineAttachmentSource({
      id: "issues",
      title: "Issue",
      icon: "CircleDot",
      pickerTitle: "Attach issue",
      searchPlaceholder: "Search",
      search,
    });

    await expect(
      searchPluginAttachments(source, async () => ({ items: [{ id: "issue-1" }] }), "issue"),
    ).rejects.toBeInstanceOf(z.ZodError);
  });
});

describe("plugin attachment pane context", () => {
  const search = defineRpc({
    name: "tasks.search",
    input: z.unknown().pipe(z.object({ query: z.string() }).strict()),
    output: z.object({ items: z.array(PluginAttachmentItemSchema) }),
  });
  const base = {
    id: "tasks",
    title: "Task",
    icon: "CircleDot",
    pickerTitle: "Link task",
    searchPlaceholder: "Search",
    search,
  } as const;

  it("sends exactly { query } to a source without wantsPaneContext, with or without a context", async () => {
    const seen: unknown[] = [];
    const invoke = async (_method: string, input: unknown) => {
      seen.push(input);
      return { items: [] };
    };
    const source = defineAttachmentSource(base);

    await searchPluginAttachments(source, invoke, "a");
    await searchPluginAttachments(source, invoke, "b", {
      workspaceId: "w",
      agentId: "a",
      cwd: "/repo",
    });

    expect(seen).toEqual([{ query: "a" }, { query: "b" }]);
  });

  it("sends the whole pane context to a source with wantsPaneContext, keeping null cwd", async () => {
    const seen: unknown[] = [];
    const invoke = async (_method: string, input: unknown) => {
      seen.push(input);
      return { items: [] };
    };
    const source = defineAttachmentSource({ ...base, wantsPaneContext: true });

    await searchPluginAttachments(source, invoke, "x", {
      workspaceId: "w1",
      agentId: null,
      cwd: null,
    });

    expect(seen).toEqual([{ query: "x", workspaceId: "w1", agentId: null, cwd: null }]);
    expect(PluginAttachmentPaneSearchInputSchema.safeParse(seen[0]).success).toBe(true);
  });

  const item = {
    id: "1",
    identifier: "T-1",
    title: "Title",
    url: "https://example.com/1",
    text: "body",
    resourceType: "task",
  };

  it("parses items with and without group, status and icon", () => {
    expect(PluginAttachmentItemSchema.safeParse(item).success).toBe(true);
    expect(
      PluginAttachmentItemSchema.safeParse({
        ...item,
        group: "Cycle 4",
        icon: "Circle",
        status: { label: "Todo" },
      }).success,
    ).toBe(true);
    expect(
      PluginAttachmentItemSchema.safeParse({ ...item, status: { label: "Doing", tone: "neutral" } })
        .success,
    ).toBe(true);
  });

  it("rejects an unknown status tone", () => {
    expect(
      PluginAttachmentItemSchema.safeParse({ ...item, status: { label: "x", tone: "purple" } })
        .success,
    ).toBe(false);
  });
});

describe("plugin draft slash commands", () => {
  it("accepts draft.onSubmit on an agent command only", () => {
    const agentCommand: PluginClientSlashCommandContribution = {
      name: "new-task",
      description: "d",
      argumentHint: "h",
      context: "agent",
      onSubmit: () => {},
      draft: {
        onSubmit: ({ args }) => ({
          text: args,
          attachments: [{ title: "note", text: "body" }],
        }),
      },
    };
    const workspaceCommand: PluginClientSlashCommandContribution = {
      name: "new-task",
      description: "d",
      argumentHint: "h",
      context: "workspace",
      onSubmit: () => {},
      // @ts-expect-error draft commands exist on agent commands only
      draft: { onSubmit: () => undefined },
    };
    expect(agentCommand.context).toBe("agent");
    expect(workspaceCommand.context).toBe("workspace");
  });
});

describe("plugin UI contracts", () => {
  it("exposes presentation capabilities from the UI entry", () => {
    expectTypeOf<ComponentProps<typeof StreamedText>>().toEqualTypeOf<StreamedTextProps>();
    expectTypeOf<ComponentProps<typeof Modal>>().toEqualTypeOf<ModalProps>();
    expectTypeOf<ComponentProps<typeof SettingsSection>>().toEqualTypeOf<SettingsSectionProps>();
    expectTypeOf<StreamedTextProps["phase"]>().toEqualTypeOf<"streaming" | "complete">();
  });
});
