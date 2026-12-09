import type { AgentRunOptions } from "./agent-sdk-types.js";

/** Context to append to a typed turn's user message, or undefined when the turn has none. */
export async function resolveTurnUserContext(
  options: AgentRunOptions | undefined,
): Promise<string | undefined> {
  const text = await options?.resolveUserContext?.();
  return text !== undefined && text.trim() !== "" ? text : undefined;
}
