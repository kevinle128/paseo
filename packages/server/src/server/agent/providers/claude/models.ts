import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { Logger } from "pino";

import type { AgentModelDefinition } from "../../agent-sdk-types.js";
import {
  buildClaudeModeDependentAliasModel,
  getClaudeCustomModelThinkingOptions,
  getClaudeFamilyContextWindowMaxTokens,
  getClaudeHarnessModels,
  getClaudeManifestModels,
  normalizeClaudeManifestModelId,
  normalizeClaudeRuntimeModelId as normalizeClaudeManifestRuntimeModelId,
  type ClaudeHarnessModelRow,
} from "./model-manifest.js";

const CLAUDE_SETTINGS_MODEL_ENV_KEYS = [
  "ANTHROPIC_MODEL",
  "ANTHROPIC_SMALL_FAST_MODEL",
  "ANTHROPIC_DEFAULT_FABLE_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
] as const;

export function getClaudeModels(claudeCodeVersion?: string): AgentModelDefinition[] {
  return getClaudeManifestModels(claudeCodeVersion);
}

export function resolveConfiguredClaudeModel(model: AgentModelDefinition): AgentModelDefinition {
  if (model.thinkingOptions !== undefined) return model;

  const manifestModelId = normalizeClaudeManifestModelId(model.id);
  const manifestModel = manifestModelId
    ? getClaudeModels().find((candidate) => candidate.id === manifestModelId)
    : undefined;
  if (manifestModel) {
    return manifestModel.thinkingOptions
      ? { ...model, thinkingOptions: manifestModel.thinkingOptions }
      : model;
  }
  return { ...model, thinkingOptions: getClaudeCustomModelThinkingOptions() };
}

export function findClaudeModel(
  modelId: string | null | undefined,
): AgentModelDefinition | undefined {
  const normalizedModelId = normalizeClaudeRuntimeModelId(modelId);
  if (!normalizedModelId) {
    return undefined;
  }
  return getClaudeModels().find((model) => model.id === normalizedModelId);
}

export function getClaudeContextWindowMaxTokens(
  modelId: string | null | undefined,
): number | undefined {
  if (modelId?.trim().toLowerCase().endsWith("[1m]")) {
    return 1_000_000;
  }
  return (
    findClaudeModel(modelId)?.contextWindowMaxTokens ??
    getClaudeFamilyContextWindowMaxTokens(modelId)
  );
}

export async function getClaudeModelsWithSettings(
  logger: Logger,
  configDir: string,
  claudeCodeVersion?: string,
  harnessRows: readonly ClaudeHarnessModelRow[] = [],
): Promise<AgentModelDefinition[]> {
  const discoveredModelIds = new Set(
    harnessRows
      .map((row) => normalizeClaudeRuntimeModelId(row.resolvedModel ?? row.value))
      .filter((id): id is string => id !== null),
  );
  const harness = getClaudeHarnessModels(harnessRows, claudeCodeVersion);
  const baseModels = [
    ...harness.added,
    ...getClaudeManifestModels(claudeCodeVersion, discoveredModelIds),
  ];
  const harnessDefaultId = baseModels.some((model) => model.id === harness.defaultModelId)
    ? harness.defaultModelId
    : null;
  const { models: settingsModels, defaultModelId: settingsDefaultId } = await readClaudeSettings(
    logger,
    configDir,
  );

  const models = [...baseModels];

  for (const model of settingsModels) {
    const existingIndex = models.findIndex((candidate) => candidate.id === model.id);
    if (existingIndex !== -1) {
      const existing = models[existingIndex];
      if (existing?.isSelectable === false) {
        models[existingIndex] = { ...existing, ...model, isSelectable: true };
      }
      continue;
    }
    const manifestModel = getClaudeModels(claudeCodeVersion).find(
      (candidate) => candidate.id === model.id,
    );
    models.push(resolveConfiguredClaudeModel({ ...manifestModel, ...model }));
  }

  // Claude Code starts model-less sessions on the settings.json `model`, then on the model its
  // own default row resolves to; the catalog marks that one as the default instead of the
  // manifest's newest model.
  const defaultModelId = settingsDefaultId ?? harnessDefaultId;
  return defaultModelId === null
    ? models
    : models.map((model) => withDefaultFlag(model, defaultModelId));
}

function withDefaultFlag(
  model: AgentModelDefinition,
  defaultModelId: string,
): AgentModelDefinition {
  const { isDefault: _isDefault, ...rest } = model;
  return model.id === defaultModelId ? { ...rest, isDefault: true } : rest;
}

interface ClaudeSettingsModels {
  models: AgentModelDefinition[];
  defaultModelId: string | null;
}

async function readClaudeSettingsJson(logger: Logger, settingsPath: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(settingsPath, "utf8"));
  } catch (error) {
    logger.debug({ err: error, settingsPath }, "Failed to read Claude settings.json");
    return null;
  }
}

/** The top-level `model` of the user's Claude settings.json, or null when unset. */
export async function readClaudeSettingsModelId(
  logger: Logger,
  configDir: string,
): Promise<string | null> {
  const parsed = await readClaudeSettingsJson(logger, path.join(configDir, "settings.json"));
  return isRecord(parsed) ? normalizeSettingsModelId(parsed.model) : null;
}

function normalizeSettingsModelId(value: unknown): string | null {
  const id = typeof value === "string" ? value.trim() : "";
  return id.length > 0 ? id : null;
}

async function readClaudeSettings(
  logger: Logger,
  configDir: string,
): Promise<ClaudeSettingsModels> {
  const settingsPath = path.join(configDir, "settings.json");

  const parsed = await readClaudeSettingsJson(logger, settingsPath);
  if (parsed === null) {
    return { models: [], defaultModelId: null };
  }

  if (!isRecord(parsed)) {
    logger.debug({ settingsPath }, "Claude settings.json is not an object");
    return { models: [], defaultModelId: null };
  }

  const models: AgentModelDefinition[] = [];
  addSettingsModel(models, parsed.model, "model");
  const defaultModelId = normalizeSettingsModelId(parsed.model);

  const env = parsed.env;
  if (env === undefined) {
    return { models, defaultModelId };
  }
  if (!isRecord(env)) {
    logger.debug({ settingsPath }, "Claude settings.json env is not an object");
    return { models, defaultModelId };
  }

  for (const envKey of CLAUDE_SETTINGS_MODEL_ENV_KEYS) {
    addSettingsModel(models, env[envKey], `env.${envKey}`);
  }

  return { models, defaultModelId };
}

function addSettingsModel(
  models: AgentModelDefinition[],
  value: unknown,
  settingsKey: string,
): void {
  if (typeof value !== "string") {
    return;
  }

  const id = value.trim();
  if (id.length === 0 || models.some((model) => model.id === id)) {
    return;
  }

  models.push(
    buildClaudeModeDependentAliasModel(id) ?? {
      provider: "claude",
      id,
      label: id,
      description: `From Claude settings.json ${settingsKey}`,
    },
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Normalize a runtime model string (from SDK init message) to a known model ID.
 * Handles the `[1m]` suffix that the SDK appends for 1M context sessions.
 */
export function normalizeClaudeRuntimeModelId(value: string | null | undefined): string | null {
  return normalizeClaudeManifestRuntimeModelId(value);
}

/**
 * Placeholder model values Claude Code writes on frames with no real inference behind them.
 * These are not models and must never be displayed.
 */
const CLAUDE_PLACEHOLDER_MODEL_IDS = new Set(["<synthetic>"]);

/**
 * Resolve a model id observed on a Claude assistant frame, for display.
 *
 * Prefers the manifest-normalized id so equivalent spellings collapse (a dated alias and a
 * gateway prefix are the same model), but falls back to the raw string when the manifest does
 * not know it. The fallback matters: Claude Code is an Anthropic-compatible client, so subagents
 * routinely report models that are not Anthropic's — Z.AI GLM ids via `ANTHROPIC_BASE_URL`
 * (docs/custom-providers.md) among them. Manifest-only resolution would blank the model for
 * exactly those users.
 *
 * A `[1m]` suffix is preserved where it names its own manifest entry. Models such as Fable 5
 * that only have a 1M entry normalize the retired suffixed spelling to the canonical ID.
 *
 * Returns null for placeholders and empty values, meaning "not observed".
 */
export function resolveObservedClaudeModelId(value: string | null | undefined): string | null {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed || CLAUDE_PLACEHOLDER_MODEL_IDS.has(trimmed)) {
    return null;
  }
  return normalizeClaudeManifestRuntimeModelId(trimmed) ?? trimmed;
}
