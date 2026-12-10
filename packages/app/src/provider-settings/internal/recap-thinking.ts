import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";

const RECAP_DEFAULT_THINKING_OPTION_ID = "low";

/**
 * The thinking option to store with a recap model. A provider entry is replaced as a whole when
 * the model changes, so the option must be sent again: the stored one while the new model still
 * offers it, otherwise the low option, because a recap needs little reasoning. A model without
 * thinking options gets none.
 */
export function resolveRecapThinkingOptionId(input: {
  entries: readonly ProviderSnapshotEntry[] | undefined;
  provider: string;
  model: string;
  storedThinkingOptionId: string | undefined;
}): string | undefined {
  const entry = input.entries?.find((candidate) => candidate.provider === input.provider);
  const options = entry?.models?.find((candidate) => candidate.id === input.model)?.thinkingOptions;
  if (!options || options.length === 0) return undefined;
  const stored = input.storedThinkingOptionId;
  if (stored && options.some((option) => option.id === stored)) return stored;
  return options.find((option) => option.id === RECAP_DEFAULT_THINKING_OPTION_ID)?.id;
}
