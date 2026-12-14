import type {
  EnsurePreviewEnginesOptions,
  PreviewEngineHost,
  SqlJsStatic,
} from "./preview-engine-types";

// The engines load through `<script>` tags and module workers, which native has no equivalent for.
// Native viewers are defined per format; none of them imports this module.
export function ensurePreviewEngines(
  _options?: EnsurePreviewEnginesOptions,
): Promise<PreviewEngineHost> {
  return Promise.reject(new Error("Preview engines are available on web and desktop only."));
}

export function loadSqlJs(): Promise<SqlJsStatic> {
  return Promise.reject(new Error("Preview engines are available on web and desktop only."));
}
