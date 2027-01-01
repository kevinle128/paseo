import { parseGitRemoteLocation } from "@getpaseo/protocol/git-remote";
import type { ChangeRequestProject, ChangeRequestProjects } from "@getpaseo/plugin/server";

/** Whether the repository behind a remote is the one that an event names. */
export type ChangedProjectMatch = (forge: string, remoteUrl: string) => boolean;

export interface ChangeRequestEventListener {
  activeChanged?(active: boolean): void;
  projectsChanged?(): void;
  changed?(matches: ChangedProjectMatch): void;
}

export interface ChangeRequestEventSource {
  setProjects(projects: readonly ChangeRequestProjects[]): void;
  changed(project: ChangeRequestProject): void;
  end(): void;
}

interface ConnectedForge {
  forge: string;
  repos: RegExp[];
}

// The event hub's glob rules: `*` stops at `/`, `**` does not, case is ignored, and every other
// character stands for itself.
function compileRepoGlob(glob: string): RegExp {
  const source = glob
    .split(/(\*\*|\*)/u)
    .map((part) => {
      if (part === "**") return ".*";
      if (part === "*") return "[^/]*";
      return part.replace(/[\\^$.+?()[\]{}|]/gu, "\\$&");
    })
    .join("");
  return new RegExp(`^${source}$`, "isu");
}

/** Holds the daemon's one change request event source and what it connected. */
export function createChangeRequestEvents() {
  const listeners = new Set<ChangeRequestEventListener>();
  let current: ChangeRequestEventSource | null = null;
  let connected: ConnectedForge[] = [];

  function replaceConnected(projects: ConnectedForge[]): void {
    connected = projects;
    for (const listener of listeners) listener.projectsChanged?.();
  }

  function setActive(active: boolean): void {
    for (const listener of listeners) listener.activeChanged?.(active);
  }

  return {
    isActive: (): boolean => current !== null,

    // The event hub sends no host, so a project matches by forge and repository path.
    isConnected(forge: string, remoteUrl: string): boolean {
      const repo = parseGitRemoteLocation(remoteUrl)?.path;
      if (!repo) return false;
      return connected.some(
        (entry) => entry.forge === forge && entry.repos.some((glob) => glob.test(repo)),
      );
    },

    /** Returns null while another source holds the slot. */
    open(): ChangeRequestEventSource | null {
      if (current) return null;
      const source: ChangeRequestEventSource = {
        setProjects(projects) {
          if (current !== source) return;
          replaceConnected(
            projects.map(({ forge, repos }) => ({ forge, repos: repos.map(compileRepoGlob) })),
          );
        },
        changed(project) {
          if (current !== source) return;
          const repo = project.repo.toLowerCase();
          const matches: ChangedProjectMatch = (forge, remoteUrl) =>
            forge === project.forge &&
            parseGitRemoteLocation(remoteUrl)?.path.toLowerCase() === repo;
          for (const listener of listeners) listener.changed?.(matches);
        },
        end() {
          if (current !== source) return;
          current = null;
          replaceConnected([]);
          setActive(false);
        },
      };
      current = source;
      setActive(true);
      return source;
    },

    subscribe(listener: ChangeRequestEventListener): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export type ChangeRequestEvents = ReturnType<typeof createChangeRequestEvents>;
