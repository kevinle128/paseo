import { useCallback, useEffect, useMemo } from "react";
import {
  buildWorkspaceAttachmentScopeKey,
  useWorkspaceAttachmentsStore,
} from "@/attachments/workspace-attachments-store";
import {
  buildReviewDraftKey,
  useInlineReviewController,
  useReviewAttachmentSnapshot,
  useReviewFeedback,
} from "@/review";
import { useSessionStore } from "@/stores/session-store";
import { resolveFocusedChatTarget } from "@/composer/focused-chat-target";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { diffEntryHeaders } from "./diff-snapshot";
import { useCheckoutDiffQuery } from "@/git/use-diff-query";
import { useExpandedDiffFiles } from "@/git/use-expanded-diff-files";
import { useCheckoutStatusQuery } from "@/git/use-status-query";
import { useWorkingDiffComparison } from "@/git/working-diff-comparison";
import {
  resolveWorkingDiffBaseRef,
  resolveWorkingDiffCompare,
} from "@/git/working-diff-comparison/state";

interface UseWorkingDiffOptions {
  serverId: string;
  workspaceId?: string;
  cwd: string;
  ignoreWhitespace: boolean;
  enabled: boolean;
  queryScope?: string;
  presentation?: string;
}

function resolveCheckoutBaseRef(
  gitStatus: { comparisonBaseRef?: string | null; baseRef?: string | null } | null,
  modernDiff: boolean,
): string | undefined {
  return (modernDiff ? gitStatus?.comparisonBaseRef : gitStatus?.baseRef) ?? undefined;
}

/** Last Turn follows the agent selected in the focused Main pane. */
function useLastTurnTarget(input: { serverId: string; workspaceId?: string }) {
  const { serverId, workspaceId } = input;
  const workspaceKey = workspaceId
    ? buildWorkspaceTabPersistenceKey({ serverId, workspaceId })
    : null;
  const layout = useWorkspaceLayoutStore((state) =>
    workspaceKey ? state.layoutByWorkspace[workspaceKey] : undefined,
  );
  const agentId = useMemo(
    () => resolveFocusedChatTarget({ serverId, layout })?.agentId,
    [layout, serverId],
  );
  const agent = useSessionStore((state) =>
    agentId ? state.sessions[serverId]?.agents?.get(agentId) : undefined,
  );
  return {
    target: agentId ? { agentId, running: agent?.status === "running" } : undefined,
    agentTitle: agent?.title ?? null,
  };
}

export function useWorkingDiff({
  serverId,
  workspaceId,
  cwd,
  ignoreWhitespace,
  enabled,
  queryScope,
  presentation,
}: UseWorkingDiffOptions) {
  const {
    status,
    isLoading: isStatusLoading,
    isError: isStatusError,
    error: statusError,
  } = useCheckoutStatusQuery({ serverId, cwd });
  const gitStatus = status && status.isGit ? status : null;
  const isGit = Boolean(gitStatus);
  const notGit = status !== null && !status.isGit && !status.error;
  const statusErrorMessage =
    status?.error?.message ??
    (isStatusError && statusError instanceof Error ? statusError.message : null);
  const modernDiff = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.diffSubscription === true,
  );
  // COMPAT(diffSubscription): added in v0.15.0, remove after 2027-05-06.
  const checkoutBaseRef = resolveCheckoutBaseRef(gitStatus, modernDiff);
  const defaultBaseRef = gitStatus?.defaultBaseRef;
  const currentBranchName =
    gitStatus?.currentBranch && gitStatus.currentBranch !== "HEAD" ? gitStatus.currentBranch : null;

  const { scope, pickedBaseRef, commit, selectScope, selectBase, selectCommit } =
    useWorkingDiffComparison({ serverId, workspaceId, cwd });
  // COMPAT(diffLastTurn): added in v0.21.0, remove after 2027-06-18.
  const diffLastTurnSupported = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.diffLastTurn === true,
  );
  // COMPAT(diffScopes): added in v0.21.0, remove after 2027-06-18 once host floor includes diff scopes.
  const diffScopesSupported = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.diffScopes === true,
  );
  const lastTurn = useLastTurnTarget({ serverId, workspaceId });
  const { mode: diffMode, baseRef: compareRef } = resolveWorkingDiffCompare({
    scope,
    pickedBaseRef,
    defaultBaseRef,
    checkoutBaseRef,
    commit,
    lastTurn: lastTurn.target,
  });
  // The branch the compare picker shows. A Committed scope compares a commit instead.
  const baseRef = resolveWorkingDiffBaseRef({ pickedBaseRef, defaultBaseRef, checkoutBaseRef });
  const selectLastTurn = useCallback(() => selectScope("lastTurn"), [selectScope]);
  const selectUncommitted = useCallback(() => selectScope("uncommitted"), [selectScope]);
  const selectUnstaged = useCallback(() => selectScope("unstaged"), [selectScope]);
  const selectStaged = useCallback(() => selectScope("staged"), [selectScope]);
  const selectBranch = useCallback(() => selectScope("branch"), [selectScope]);

  const {
    files,
    entries,
    payloadError: diffPayloadError,
    diffTooLarge,
    isLoading: isDiffLoading,
  } = useCheckoutDiffQuery({
    serverId,
    cwd,
    mode: diffMode,
    baseRef: compareRef,
    ignoreWhitespace,
    enabled: enabled && isGit,
    queryScope,
  });
  const treeFiles = useMemo(() => (entries ? diffEntryHeaders(entries) : files), [entries, files]);
  const reviewDraftKey = useMemo(
    () =>
      buildReviewDraftKey({
        serverId,
        workspaceId,
        cwd,
        mode: diffMode,
        baseRef: compareRef,
        ignoreWhitespace,
      }),
    [compareRef, cwd, diffMode, ignoreWhitespace, serverId, workspaceId],
  );
  const reviewActions = useInlineReviewController({ reviewDraftKey, presentation });
  // The document renders expanded context, so review targets on revealed lines must resolve too.
  const { files: documentFiles, onExpandUnmodified } = useExpandedDiffFiles({
    serverId,
    cwd,
    mode: diffMode,
    baseRef: compareRef,
    files,
    enabled: diffScopesSupported,
  });
  const reviewAttachment = useReviewAttachmentSnapshot({
    key: reviewDraftKey,
    diffFiles: documentFiles,
    cwd,
    mode: diffMode,
    baseRef: compareRef,
  });

  const reviewFeedback = useReviewFeedback({
    serverId,
    workspaceId,
    reviewDraftKey,
    attachment: reviewAttachment,
  });

  return {
    status,
    isStatusLoading,
    isGit,
    notGit,
    statusErrorMessage,
    scope,
    baseRef,
    checkoutBaseRef,
    defaultBaseRef: defaultBaseRef ?? checkoutBaseRef,
    currentBranchName,
    diffMode,
    compareRef,
    diffScopesSupported,
    diffLastTurnSupported,
    lastTurnAgentTitle: lastTurn.agentTitle,
    selectLastTurn,
    selectUncommitted,
    selectUnstaged,
    selectStaged,
    selectCommit,
    selectBranch,
    selectBase,
    files,
    documentFiles,
    onExpandUnmodified,
    treeFiles,
    diffPayloadError,
    diffTooLarge,
    isDiffLoading,
    reviewActions,
    reviewAttachment,
    reviewFeedback,
  };
}

export function usePublishWorkingDiffAttachment({
  serverId,
  workspaceId,
  cwd,
  attachment,
  enabled,
}: {
  serverId: string;
  workspaceId?: string;
  cwd: string;
  attachment: ReturnType<typeof useWorkingDiff>["reviewAttachment"];
  enabled: boolean;
}) {
  const scopeKey = useMemo(
    () => buildWorkspaceAttachmentScopeKey({ serverId, workspaceId, cwd }),
    [cwd, serverId, workspaceId],
  );
  const setWorkspaceAttachments = useWorkspaceAttachmentsStore(
    (state) => state.setWorkspaceAttachments,
  );
  const clearWorkspaceAttachments = useWorkspaceAttachmentsStore(
    (state) => state.clearWorkspaceAttachments,
  );

  useEffect(() => {
    if (!enabled) {
      return;
    }
    const attachments = attachment ? [attachment] : [];
    setWorkspaceAttachments({ scopeKey, attachments });
    return () => {
      const current = useWorkspaceAttachmentsStore.getState().attachmentsByScope[scopeKey];
      if (current === attachments) {
        clearWorkspaceAttachments({ scopeKey });
      }
    };
  }, [attachment, clearWorkspaceAttachments, enabled, scopeKey, setWorkspaceAttachments]);
}
