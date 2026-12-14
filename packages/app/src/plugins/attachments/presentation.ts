import type { TFunction } from "i18next";
import { DaemonRpcError } from "@getpaseo/client";

/** "Attach Linear issue": the attachment menu row that opens a plugin source's picker. */
export function attachmentSourceMenuLabel(t: TFunction, sourceTitle: string): string {
  return t("composer.attachments.attachPluginSource", { source: sourceTitle });
}

const PLUGIN_RPC_REQUEST_TYPE = "plugin.rpc.invoke.request";
const REQUEST_FAILED_PREFIX = "Request failed: ";

/**
 * The daemon wraps every handler error as "Request failed: <message>". For a plugin's own search
 * handler the message is the plugin's text, so the picker shows it as the plugin wrote it.
 */
function stripRequestFailedPrefix(message: string): string {
  return message.startsWith(REQUEST_FAILED_PREFIX)
    ? message.slice(REQUEST_FAILED_PREFIX.length)
    : message;
}

/** What a plugin source's picker shows while it has no rows to list. */
export function attachmentSearchEmptyText(
  t: TFunction,
  search: { error: unknown; isFetching: boolean },
): string {
  if (
    search.error instanceof DaemonRpcError &&
    search.error.requestType === PLUGIN_RPC_REQUEST_TYPE
  ) {
    return stripRequestFailedPrefix(search.error.userMessage);
  }
  if (search.error instanceof Error) return search.error.message;
  if (search.error) return String(search.error);
  return search.isFetching ? t("pluginCombobox.searching") : t("pluginCombobox.empty");
}
