import { useCallback } from "react";
import type { CheckoutCommit } from "@getpaseo/protocol/messages";
import { useTranslation } from "react-i18next";
import { DropdownMenuHint, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useCheckoutCommitsQuery } from "@/git/use-commits-query";
import type { WorkingDiffCommit } from "@/git/working-diff-comparison/state";

interface DiffScopeCommitsPageProps {
  serverId: string;
  cwd: string;
  selectedSha: string | null;
  testIDPrefix: string;
  onSelectCommit: (commit: WorkingDiffCommit) => void;
}

// The Committed submenu lists the commits the Commits section lists, from the same query.
export function DiffScopeCommitsPage({
  serverId,
  cwd,
  selectedSha,
  testIDPrefix,
  onSelectCommit,
}: DiffScopeCommitsPageProps) {
  const { t } = useTranslation();
  const result = useCheckoutCommitsQuery({ serverId, cwd });
  if (result.status !== "loaded") {
    return (
      <DropdownMenuHint>
        {result.status === "error" || result.status === "unsupported"
          ? t("workspace.git.diff.noCommits")
          : t("common.loading")}
      </DropdownMenuHint>
    );
  }
  if (result.data.commits.length === 0) {
    return <DropdownMenuHint>{t("workspace.git.diff.noCommits")}</DropdownMenuHint>;
  }
  return (
    <>
      {result.data.commits.map((commit) => (
        <DiffScopeCommitRow
          key={commit.sha}
          commit={commit}
          selected={commit.sha === selectedSha}
          testID={`${testIDPrefix}-commit-${commit.shortSha}`}
          onSelectCommit={onSelectCommit}
        />
      ))}
    </>
  );
}

interface DiffScopeCommitRowProps {
  commit: CheckoutCommit;
  selected: boolean;
  testID: string;
  onSelectCommit: (commit: WorkingDiffCommit) => void;
}

function DiffScopeCommitRow({ commit, selected, testID, onSelectCommit }: DiffScopeCommitRowProps) {
  // A host that fills `parents` reports an empty list for a root commit.
  const root = commit.parents?.length === 0;
  const handleSelect = useCallback(
    () => onSelectCommit({ sha: commit.sha, root }),
    [commit.sha, onSelectCommit, root],
  );
  return (
    <DropdownMenuItem
      testID={testID}
      selected={selected}
      description={commit.shortSha}
      onSelect={handleSelect}
    >
      {commit.subject}
    </DropdownMenuItem>
  );
}
