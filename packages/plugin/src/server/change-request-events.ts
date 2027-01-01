import type { PaseoApi } from "@getpaseo/client";

/** The projects of one forge that send events. */
export interface ChangeRequestProjects {
  /** Forge ID, such as "github" or "gitlab". */
  readonly forge: string;
  /**
   * Globs over the repository path, such as "acme/*" or "group/**". `*` stops at `/`, `**` does
   * not, every other character stands for itself, and case is ignored.
   */
  readonly repos: readonly string[];
}

/** One repository that has a change request event. */
export interface ChangeRequestProject {
  readonly forge: string;
  /** Repository path without a host, such as "acme/app" or "group/sub/app". */
  readonly repo: string;
}

export interface ChangeRequestEventSourceContext {
  readonly paseo: PaseoApi;
  /** Aborts when the source ends. Calls made after that are ignored. */
  readonly signal: AbortSignal;
  /** Replaces the connected list. Paseo stops its timed status reads for these projects. */
  setProjects(projects: readonly ChangeRequestProjects[]): void;
  /** Reads the change request status once for each open workspace of this repository. */
  changed(project: ChangeRequestProject): void;
}

export interface ChangeRequestEventSourceRegistration {
  /** The source lives while this promise is pending. */
  run(context: ChangeRequestEventSourceContext): Promise<void>;
}
