import { describe, expect, it } from "vitest";
import { createForgeShorthand } from "./shorthand";

function matches(shorthand: { pattern: string | null }, text: string): string[] {
  if (!shorthand.pattern) return [];
  return [...text.matchAll(new RegExp(shorthand.pattern, "g"))].map((match) => match[0]);
}

describe("createForgeShorthand", () => {
  const github = createForgeShorthand({
    forge: "github",
    remoteUrl: "git@github.com:getpaseo/paseo.git",
  })!;
  const gitlab = createForgeShorthand({
    forge: "gitlab",
    remoteUrl: "https://gitlab.com/g/p.git",
  })!;

  it("resolves same-repo and cross-repo references on the remote's host", () => {
    expect(github.resolve("#8613")).toBe("https://github.com/getpaseo/paseo/issues/8613");
    expect(github.resolve("acme/tools#4")).toBe("https://github.com/acme/tools/issues/4");
    expect(gitlab.resolve("!7")).toBe("https://gitlab.com/g/p/-/merge_requests/7");
    expect(gitlab.resolve("g/sub/q#3")).toBe("https://gitlab.com/g/sub/q/-/issues/3");
  });

  it("links numbers to the repository the daemon says owns them, but keeps explicit references", () => {
    const fork = createForgeShorthand({
      forge: "github",
      remoteUrl: "git@github.com-work:fork-owner/repo.git",
      forgeWeb: { host: "github.com", referenceRepository: "main-owner/repo" },
    })!;

    expect(fork.resolve("#123")).toBe("https://github.com/main-owner/repo/issues/123");
    expect(fork.resolve("acme/tools#4")).toBe("https://github.com/acme/tools/issues/4");
  });

  it("only recognizes the sigils the forge declares", () => {
    expect(matches(github, "see #1 and !2")).toEqual(["#1"]);
    expect(github.resolve("!2")).toBeNull();
    expect(matches(gitlab, "see #1 and !2")).toEqual(["#1", "!2"]);
  });

  it("recognizes references only at word boundaries", () => {
    expect(
      matches(
        github,
        "(#1), #2. acme/tools#3, foo#4 #5abc &#6; https://x/#7 #0 #08 wow!9 user@host#10",
      ),
    ).toEqual(["#1", "#2", "acme/tools#3"]);
  });

  it("falls back to the cloud host forge when the daemon reports none", () => {
    expect(
      createForgeShorthand({ forge: undefined, remoteUrl: "git@github.com:a/b.git" })?.resolve(
        "#1",
      ),
    ).toBe("https://github.com/a/b/issues/1");
  });

  it("recognizes nothing without a usable workspace remote", () => {
    expect(createForgeShorthand({ forge: "github", remoteUrl: null }).pattern).toBeNull();
    expect(
      createForgeShorthand({ forge: undefined, remoteUrl: "git@git.corp:a/b.git" }).pattern,
    ).toBeNull();
  });

  it("recognizes references of a repository whose name is not a plain word", () => {
    const odd = createForgeShorthand({
      forge: "github",
      remoteUrl: "https://github.com/acme/c++.git",
    });

    expect(matches(odd, "see #1 and acme/tools#3")).toEqual(["#1", "acme/tools#3"]);
    expect(() => new RegExp(odd.pattern!)).not.toThrow();
  });

  it("links the workspace repository's own name, to the repository itself and not its upstream", () => {
    const fork = createForgeShorthand({
      forge: "github",
      remoteUrl: "git@github.com-work:fork-owner/repo.git",
      forgeWeb: { host: "github.com", referenceRepository: "main-owner/repo" },
    });

    expect(matches(fork, "see repo#9 and #9")).toEqual(["repo#9", "#9"]);
    expect(fork.resolve("repo#9")).toBe("https://github.com/fork-owner/repo/issues/9");
    expect(fork.resolve("fork-owner/repo#9")).toBe("https://github.com/fork-owner/repo/issues/9");
    expect(fork.resolve("#9")).toBe("https://github.com/main-owner/repo/issues/9");
    expect(matches(fork, "other#9")).toEqual([]);
  });
});

const PLANE = {
  name: "plane",
  path: "plane",
  remoteUrl: "https://github.com/kevinle128/plane.git",
  forge: "github",
  forgeWeb: { host: "github.com" },
} as const;

describe("createForgeShorthand in a workspace with submodules", () => {
  const workspace = {
    forge: "gitlab",
    remoteUrl: "https://git.oceanlabs.dev/system/operator-master.git",
    forgeWeb: { host: "git.oceanlabs.dev" },
  } as const;
  const shorthand = createForgeShorthand({ ...workspace, submodules: [PLANE] });

  it("keeps a bare reference on the workspace repository", () => {
    expect(shorthand.resolve("#24")).toBe(
      "https://git.oceanlabs.dev/system/operator-master/-/issues/24",
    );
    expect(shorthand.resolve("!11")).toBe(
      "https://git.oceanlabs.dev/system/operator-master/-/merge_requests/11",
    );
  });

  it("links a qualified reference on the host of the submodule's own remote", () => {
    expect(shorthand.resolve("plane#24")).toBe("https://github.com/kevinle128/plane/issues/24");
    expect(shorthand.resolve("kevinle128/plane#24")).toBe(
      "https://github.com/kevinle128/plane/issues/24",
    );
  });

  it("links the workspace repository by name and by full path", () => {
    expect(shorthand.resolve("operator-master!11")).toBe(
      "https://git.oceanlabs.dev/system/operator-master/-/merge_requests/11",
    );
    expect(shorthand.resolve("system/operator-master#3")).toBe(
      "https://git.oceanlabs.dev/system/operator-master/-/issues/3",
    );
  });

  it("recognizes only qualifiers that exist and sigils their forge declares", () => {
    expect(
      matches(shorthand, "plane#1 plane!2 foo#3 foo/bar#4 a/b/c#5 operator-master!6 #7 !8"),
    ).toEqual(["plane#1", "operator-master!6", "#7", "!8"]);
  });

  it("resolves a submodule on another self-hosted host and keeps its scheme and port", () => {
    const withLib = createForgeShorthand({
      ...workspace,
      submodules: [
        {
          name: "lib",
          path: "vendor/lib",
          remoteUrl: "http://git.other.example:60443/g/lib.git",
          forge: "gitlab",
          forgeWeb: { host: "git.other.example" },
        },
      ],
    });

    expect(withLib.resolve("lib!5")).toBe(
      "http://git.other.example:60443/g/lib/-/merge_requests/5",
    );
    expect(withLib.resolve("vendor/lib#5")).toBe("http://git.other.example:60443/g/lib/-/issues/5");
  });

  it("reads a submodule that uses an scp-form remote", () => {
    const scp = createForgeShorthand({
      ...workspace,
      submodules: [{ ...PLANE, remoteUrl: "git@github.com:kevinle128/plane.git" }],
    });

    expect(scp.resolve("plane#2")).toBe("https://github.com/kevinle128/plane/issues/2");
  });

  it("does not recognize a submodule that has no forge, but still links bare references", () => {
    const unresolved = createForgeShorthand({
      ...workspace,
      submodules: [
        { name: "plane", path: "plane", remoteUrl: "https://nowhere.invalid/g/plane.git" },
      ],
    });

    expect(matches(unresolved, "plane#1 #2")).toEqual(["#2"]);
  });

  it("never sends the name of a submodule without a forge to a workspace repository of that name", () => {
    const sameName = createForgeShorthand({
      forge: "github",
      remoteUrl: "https://github.com/acme/plane.git",
      submodules: [
        { name: "plane", path: "plane", remoteUrl: "https://nowhere.invalid/g/plane.git" },
      ],
    });

    expect(matches(sameName, "plane#24 and #24")).toEqual(["#24"]);
    expect(sameName.resolve("plane#24")).toBeNull();
    expect(sameName.resolve("acme/plane#24")).toBe("https://github.com/acme/plane/issues/24");
  });

  it("drops a short name that two repositories share and keeps their full paths", () => {
    const twins = createForgeShorthand({
      ...workspace,
      submodules: [
        PLANE,
        {
          ...PLANE,
          name: "plane-fork",
          path: "fork",
          remoteUrl: "https://github.com/acme/plane.git",
        },
      ],
    });

    expect(matches(twins, "plane#1")).toEqual([]);
    expect(twins.resolve("acme/plane#1")).toBe("https://github.com/acme/plane/issues/1");
    expect(twins.resolve("kevinle128/plane#1")).toBe(
      "https://github.com/kevinle128/plane/issues/1",
    );
    expect(twins.resolve("plane-fork#1")).toBe("https://github.com/acme/plane/issues/1");
  });

  it("guards prose paths against unknown qualifiers", () => {
    expect(shorthand.guardsQualifiedPaths).toBe(true);
    expect(createForgeShorthand(workspace).guardsQualifiedPaths).toBe(false);
  });

  it("still resolves submodules when the workspace has no usable remote", () => {
    const orphan = createForgeShorthand({ forge: null, remoteUrl: null, submodules: [PLANE] });

    expect(matches(orphan, "plane#24 #24")).toEqual(["plane#24"]);
    expect(orphan.resolve("plane#24")).toBe("https://github.com/kevinle128/plane/issues/24");
  });

  it("treats an empty list like no submodules", () => {
    expect(createForgeShorthand({ ...workspace, submodules: [] }).pattern).toBe(
      createForgeShorthand(workspace).pattern,
    );
    expect(matches(createForgeShorthand({ ...workspace, submodules: [] }), "foo/bar#3")).toEqual([
      "foo/bar#3",
    ]);
  });
});

describe("ForgeShorthand.labelUrl", () => {
  const shorthand = createForgeShorthand({
    forge: "gitlab",
    remoteUrl: "https://git.oceanlabs.dev/system/operator-master.git",
    forgeWeb: { host: "git.oceanlabs.dev" },
    submodules: [PLANE],
  });

  it("shortens an issue, pull request and merge request of a known repository", () => {
    expect(shorthand.labelUrl("https://github.com/kevinle128/plane/pull/24")).toBe("plane#24");
    expect(shorthand.labelUrl("https://github.com/kevinle128/plane/issues/24")).toBe("plane#24");
    expect(
      shorthand.labelUrl("https://git.oceanlabs.dev/system/operator-master/-/merge_requests/11"),
    ).toBe("operator-master!11");
    expect(shorthand.labelUrl("https://git.oceanlabs.dev/system/operator-master/-/issues/3")).toBe(
      "operator-master#3",
    );
  });

  it("names an unknown repository by its full path", () => {
    expect(shorthand.labelUrl("https://github.com/other/lib/pull/3")).toBe("other/lib#3");
    expect(shorthand.labelUrl("https://git.oceanlabs.dev/a/b/c/-/merge_requests/3")).toBe(
      "a/b/c!3",
    );
  });

  it("does not take a same-named repository on another host for a known one", () => {
    const otherHost = createForgeShorthand({
      forge: "github",
      remoteUrl: "https://github.com/acme/tools.git",
      submodules: [
        {
          name: "plane",
          path: "plane",
          remoteUrl: "https://git.other.example/kevinle128/plane.git",
          forge: "gitlab",
          forgeWeb: { host: "git.other.example" },
        },
      ],
    });

    expect(otherHost.labelUrl("https://github.com/kevinle128/plane/pull/24")).toBe(
      "kevinle128/plane#24",
    );
    expect(otherHost.labelUrl("https://git.other.example/kevinle128/plane/-/issues/24")).toBe(
      "plane#24",
    );
  });

  it("uses full paths when two known repositories share a last segment", () => {
    const twins = createForgeShorthand({
      forge: "github",
      remoteUrl: "https://github.com/acme/plane.git",
      submodules: [PLANE],
    });

    expect(twins.labelUrl("https://github.com/acme/plane/issues/1")).toBe("acme/plane#1");
    expect(twins.labelUrl("https://github.com/kevinle128/plane/issues/1")).toBe(
      "kevinle128/plane#1",
    );
  });

  it("leaves a URL that carries more than the reference alone", () => {
    for (const url of [
      "https://github.com/kevinle128/plane/pull/24/files",
      "https://github.com/kevinle128/plane/issues/24#issuecomment-1",
      "https://github.com/kevinle128/plane/issues/24?x=1",
      "https://github.com/kevinle128/plane/issues/24/",
      "https://github.com/kevinle128/plane/blob/main/a.ts",
      "https://github.com/kevinle128/plane/issues/0",
      "https://token@github.com/kevinle128/plane/issues/24",
      "https://example.com/kevinle128/plane/issues/24",
      "https://github.com/a/../b/issues/24",
      "ftp://github.com/kevinle128/plane/issues/24",
      "https://github.com/kevinle128/plane/tree/fix/pull/24",
      "https://codeberg.org/acme/app/src/branch/main/issues/12",
      "https://github.com/orgs/issues/24",
      "https://git.oceanlabs.dev/dashboard/-/issues/24",
    ]) {
      expect(shorthand.labelUrl(url), url).toBeNull();
    }
  });

  it("labels cloud URLs without any workspace remote", () => {
    const orphan = createForgeShorthand({ forge: null, remoteUrl: null });

    expect(orphan.pattern).toBeNull();
    expect(orphan.labelUrl("https://gitlab.com/g/p/-/merge_requests/5")).toBe("g/p!5");
  });
});
