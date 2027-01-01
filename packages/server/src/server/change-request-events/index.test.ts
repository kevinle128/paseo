import { describe, expect, test, vi } from "vitest";
import { createChangeRequestEvents } from "./index.js";

function connect(pattern: string) {
  const events = createChangeRequestEvents();
  events.open()!.setProjects([{ forge: "github", repos: [pattern] }]);
  return events;
}

describe("connected projects", () => {
  // The same cases as the event hub's own glob tests, so both sides pick the same projects.
  test.each([
    ["kevinle128/*", "kevinle128/git-event-hub", true],
    ["kevinle128/*", "Kevinle128/OMB-Gateway", true],
    ["kevinle128/*", "other/git-event-hub", false],
    ["kevinle128/*", "kevinle128/a/b", false],
    ["vtc/**", "vtc/commons/game-db-mcp", true],
    ["vtc/**", "vtc", false],
    ["*[bot]", "kevinle128-ocr[bot]", true],
    ["*[bot]", "kevinle128-ocr", false],
    ["a.b", "axb", false],
    ["*", "anything", true],
    ["*", "a/b", false],
    ["**", "a/b", true],
    ["café/*", "Café/menu", true],
    ["đội/*", "đội/x", true],
  ])("%s matches %s: %s", (pattern, repo, expected) => {
    const remoteUrl = `https://github.com/${encodeURI(repo)}.git`;

    expect(connect(pattern).isConnected("github", remoteUrl)).toBe(expected);
  });

  test("matches by forge and path, whatever the host and transport", () => {
    const events = connect("acme/repo");

    expect(events.isConnected("github", "git@ghe.example.com:acme/repo.git")).toBe(true);
    expect(events.isConnected("gitlab", "https://gitlab.com/acme/repo.git")).toBe(false);
    expect(events.isConnected("github", "not a remote")).toBe(false);
  });

  test("a changed project picks the remotes of that forge and repository only", () => {
    const events = createChangeRequestEvents();
    const changed = vi.fn();
    events.subscribe({ changed });

    events.open()!.changed({ forge: "github", repo: "Acme/Repo" });

    const matches = changed.mock.calls[0]![0];
    expect(matches("github", "git@github.com:acme/repo.git")).toBe(true);
    expect(matches("github", "https://github.com/acme/repo-two.git")).toBe(false);
    expect(matches("gitlab", "https://gitlab.com/acme/repo.git")).toBe(false);
  });
});

describe("the event source slot", () => {
  test("is active from the open to the end of a source, also with an empty list", () => {
    const events = createChangeRequestEvents();
    const activeChanged = vi.fn();
    events.subscribe({ activeChanged });
    expect(events.isActive()).toBe(false);

    const source = events.open()!;
    expect(events.isActive()).toBe(true);
    source.end();
    expect(events.isActive()).toBe(false);

    expect(activeChanged.mock.calls).toEqual([[true], [false]]);
  });

  test("belongs to the first source until it ends", () => {
    const events = createChangeRequestEvents();
    const first = events.open()!;

    expect(events.open()).toBeNull();
    first.end();
    expect(events.open()).not.toBeNull();
  });

  test("ignores an ended source", () => {
    const events = createChangeRequestEvents();
    const ended = events.open()!;
    ended.end();
    const current = events.open()!;
    current.setProjects([{ forge: "github", repos: ["acme/repo"] }]);
    const projectsChanged = vi.fn();
    const changed = vi.fn();
    events.subscribe({ projectsChanged, changed });

    ended.setProjects([]);
    ended.changed({ forge: "github", repo: "acme/repo" });
    ended.end();

    expect(events.isActive()).toBe(true);
    expect(events.isConnected("github", GITHUB_ACME)).toBe(true);
    expect(projectsChanged).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
  });

  test("drops the connected list when its source ends", () => {
    const events = createChangeRequestEvents();
    const source = events.open()!;
    source.setProjects([{ forge: "github", repos: ["acme/repo"] }]);
    const projectsChanged = vi.fn();
    events.subscribe({ projectsChanged });

    source.end();

    expect(events.isConnected("github", GITHUB_ACME)).toBe(false);
    expect(projectsChanged).toHaveBeenCalledTimes(1);
  });
});

const GITHUB_ACME = "https://github.com/acme/repo.git";
