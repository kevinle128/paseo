export interface SlashCommandDescriptor {
  name: string;
  aliases?: readonly string[];
}

export type AvailableSlashCommand<
  BuiltIn extends SlashCommandDescriptor,
  Plugin extends SlashCommandDescriptor,
  Provider extends SlashCommandDescriptor,
> =
  | { source: "built-in"; command: BuiltIn }
  | { source: "plugin"; command: Plugin }
  | { source: "provider"; command: Provider };

export function mergeSlashCommandSources<
  BuiltIn extends SlashCommandDescriptor,
  Plugin extends SlashCommandDescriptor,
  Provider extends SlashCommandDescriptor,
>(input: {
  builtIn: readonly BuiltIn[];
  plugins: readonly Plugin[];
  provider: readonly Provider[];
  onPluginCollision(command: Plugin, winner: "built-in" | "plugin"): void;
}): Array<AvailableSlashCommand<BuiltIn, Plugin, Provider>> {
  const commands: Array<AvailableSlashCommand<BuiltIn, Plugin, Provider>> = input.builtIn.map(
    (command) => ({ source: "built-in", command }),
  );
  const claimed = new Map<string, "built-in" | "plugin">();
  for (const command of input.builtIn) {
    claimed.set(command.name, "built-in");
    for (const alias of command.aliases ?? []) claimed.set(alias, "built-in");
  }
  for (const command of input.plugins) {
    const winner = claimed.get(command.name);
    if (winner) {
      input.onPluginCollision(command, winner);
      continue;
    }
    claimed.set(command.name, "plugin");
    commands.push({ source: "plugin", command });
  }
  for (const command of input.provider) {
    if (!claimed.has(command.name)) commands.push({ source: "provider", command });
  }
  return commands;
}

export function resolvePluginClientSlashCommand<Command extends SlashCommandDescriptor>(input: {
  text: string;
  commands: readonly Command[];
}): { command: Command; args: string } | null {
  const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(input.text.trim());
  if (!match) return null;
  const command = input.commands.find((candidate) => candidate.name === match[1]);
  return command ? { command, args: (match[2] ?? "").trim() } : null;
}

export interface PluginDraftSlashCommandOutput {
  text: string;
  attachments: { title: string; text: string }[];
}

/**
 * Where the composer is. `"draft"` is a pane with no agent yet; `"agent"` is a pane with a running
 * agent. A plugin may run an agent command in a draft only when it set `draft`.
 */
export function selectPluginSlashCommands<
  Command extends { context: "workspace" | "agent"; draft?: unknown },
>(input: {
  commands: readonly Command[];
  context: "agent" | "draft";
  agentExists: boolean;
  workspaceExists: boolean;
}): Command[] {
  if (!input.workspaceExists) return [];
  return input.commands.filter((command) => {
    if (command.context === "workspace") return true;
    return input.context === "draft" ? command.draft !== undefined : input.agentExists;
  });
}

/** Checks what a plugin's draft command returned; a plugin's value is not trusted to have the shape. */
export function parseDraftSlashCommandResult(
  command: string,
  value: unknown,
): PluginDraftSlashCommandOutput | null {
  if (value === undefined || value === null) return null;
  const fail = (reason: string): never => {
    throw new Error(`Slash command ${command} returned an invalid draft result: ${reason}`);
  };
  if (typeof value !== "object") return fail("expected an object with text");
  const { text, attachments } = value as { text?: unknown; attachments?: unknown };
  if (typeof text !== "string" || text.trim().length === 0) return fail("text must be a string");
  if (attachments !== undefined && !Array.isArray(attachments)) {
    return fail("attachments must be a list");
  }
  const parsed = (attachments ?? []).map((attachment: unknown) => {
    const { title, text: body } = (attachment ?? {}) as { title?: unknown; text?: unknown };
    if (typeof title !== "string" || typeof body !== "string") {
      return fail("each attachment needs a title and text");
    }
    return { title, text: body };
  });
  return { text, attachments: parsed };
}

/**
 * Whether a draft command's result may be sent. The command runs while the user keeps working, so
 * a result for a pane that has since closed, been sent, or been edited is dropped.
 */
export function canApplyDraftCommandResult(input: {
  mounted: boolean;
  startedDraftKey: string;
  currentDraftKey: string;
  startedRevision: number;
  currentRevision: number;
  agentCreated: boolean;
}): boolean {
  return (
    input.mounted &&
    !input.agentCreated &&
    input.startedDraftKey === input.currentDraftKey &&
    input.startedRevision === input.currentRevision
  );
}

/**
 * Starts a command and returns what it produced. A failure goes to `onError` and resolves with
 * `undefined`, so a caller that must tell a failure from "nothing to send" records it in `onError`.
 */
export async function executePluginClientSlashCommand<Result>(input: {
  command: { run(args: string): Promise<Result> };
  args: string;
  onError(error: unknown): void;
}): Promise<Result | undefined> {
  try {
    return await input.command.run(input.args);
  } catch (error) {
    input.onError(error);
    return undefined;
  }
}
