import { execFileSync } from "node:child_process";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ForgeResolution, ForgeResolver } from "../services/forge-resolver.js";
import { isPlatform } from "../test-utils/platform.js";
import {
  MAX_GITMODULES_BYTES,
  MAX_SUBMODULES,
  describeSubmodules,
  parseGitmodulesOutput,
  readGitmodules,
  resolveSubmoduleRemoteUrl,
  resolveSubmodulesWithProbes,
  stripRemoteCredentials,
} from "./workspace-submodules.js";

const temporaryFolders: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryFolders.splice(0).map((folder) => rm(folder, { recursive: true })));
});

async function writeGitmodules(
  entries: Array<{ name: string; path: string; url: string }>,
): Promise<string> {
  const folder = await mkdtemp(path.join(os.tmpdir(), "paseo-gitmodules-"));
  temporaryFolders.push(folder);
  const file = path.join(folder, ".gitmodules");
  await writeFile(file, "");
  for (const entry of entries) {
    execFileSync("git", ["config", "-f", file, `submodule.${entry.name}.path`, entry.path]);
    execFileSync("git", ["config", "-f", file, `submodule.${entry.name}.url`, entry.url]);
  }
  return file;
}

function gitConfigOutput(file: string): string {
  return execFileSync(
    "git",
    ["config", "-f", file, "--null", "--get-regexp", String.raw`^submodule\..*\.(path|url)$`],
    { encoding: "utf8" },
  );
}

type ResolverPort = Pick<ForgeResolver, "resolveFromRemoteUrl" | "resolveFromRemoteUrlAsync">;

function resolution(forge: string, host: string): ForgeResolution {
  return { forge, host, service: {} as ForgeResolution["service"] };
}

// A typed fake at the injected resolver port: cloud hosts match synchronously, like the real one.
function createResolverPort(options?: { probed?: Record<string, string> }) {
  const probes: string[] = [];
  const port: ResolverPort = {
    resolveFromRemoteUrl: (remoteUrl) => {
      const host = remoteUrl?.match(/^(?:[a-z+]+:\/\/)?(?:[^@/]*@)?([^/:]+)/)?.[1];
      if (host === "github.com") return resolution("github", host);
      return null;
    },
    resolveFromRemoteUrlAsync: async (remoteUrl) => {
      const host = remoteUrl?.match(/^(?:[a-z+]+:\/\/)?(?:[^@/]*@)?([^/:]+)/)?.[1] ?? "";
      probes.push(host);
      const forge = options?.probed?.[host];
      return forge ? resolution(forge, host) : null;
    },
  };
  return { port, probes };
}

function probeContext(port: ResolverPort, parentRemoteUrl: string) {
  return { resolver: port, parentRemoteUrl, resolveSshHostname: async () => null };
}

describe("parseGitmodulesOutput", () => {
  it("reads names, paths and urls, including names that contain dots", async () => {
    const file = await writeGitmodules([
      { name: "plane", path: "plane", url: "https://github.com/kevinle128/plane.git" },
      { name: "libs/my.lib", path: "libs/my.lib", url: "../my.lib.git" },
    ]);

    expect(parseGitmodulesOutput(gitConfigOutput(file))).toEqual([
      { name: "plane", path: "plane", url: "https://github.com/kevinle128/plane.git" },
      { name: "libs/my.lib", path: "libs/my.lib", url: "../my.lib.git" },
    ]);
  });

  it("skips an entry without a url and keeps at most the cap", () => {
    const lines = [`submodule.nourl.path\nnourl\0`];
    for (let index = 0; index < MAX_SUBMODULES + 5; index += 1) {
      lines.push(
        `submodule.s${index}.path\ns${index}\0submodule.s${index}.url\nhttps://h/s${index}\0`,
      );
    }

    const parsed = parseGitmodulesOutput(lines.join(""));

    expect(parsed).toHaveLength(MAX_SUBMODULES);
    expect(parsed.some((entry) => entry.name === "nourl")).toBe(false);
  });
});

describe("resolveSubmoduleRemoteUrl", () => {
  it("resolves relative urls against https and scp parents", () => {
    expect(resolveSubmoduleRemoteUrl("../plane.git", "https://git.example.com/g/parent.git")).toBe(
      "https://git.example.com/g/plane.git",
    );
    expect(
      resolveSubmoduleRemoteUrl("./vendor/x.git", "https://git.example.com/g/parent.git"),
    ).toBe("https://git.example.com/g/parent.git/vendor/x.git");
    expect(resolveSubmoduleRemoteUrl("../plane.git", "git@github.com:kevinle128/parent.git")).toBe(
      "git@github.com:kevinle128/plane.git",
    );
    expect(resolveSubmoduleRemoteUrl("../../x/y.git", "git@github.com:a/parent.git")).toBe(
      "git@github.com:x/y.git",
    );
  });

  it("drops a relative url without a parent remote and urls the daemon cannot browse", () => {
    expect(resolveSubmoduleRemoteUrl("../plane.git", null)).toBeNull();
    expect(resolveSubmoduleRemoteUrl("../../../../x.git", "https://h/a/b.git")).toBeNull();
    expect(resolveSubmoduleRemoteUrl("file:///srv/plane.git", null)).toBeNull();
    expect(resolveSubmoduleRemoteUrl("/srv/plane.git", null)).toBeNull();
  });

  it("never returns credentials in a url form that git still accepts", () => {
    for (const url of [
      "https:///user:pass@git.example.com/g/x.git",
      "https:/user:pass@git.example.com/g/x.git",
      "https://user:pass@git.example.com:8443/g/x.git?a=b#c",
      "ssh://deploy:pass@git.example.com/g/x.git",
    ]) {
      const resolved = resolveSubmoduleRemoteUrl(url, null);
      expect(resolved, url).not.toContain("pass");
      expect(resolved === null || !/@/.test(resolved.replace(/^ssh:\/\/git@/, "")), url).toBe(true);
    }
    expect(resolveSubmoduleRemoteUrl("https:///user:pass@git.example.com/g/x.git", null)).toBe(
      "https://git.example.com/g/x.git",
    );
    expect(resolveSubmoduleRemoteUrl("https://user:pass@git.example.com:8443/g/x.git", null)).toBe(
      "https://git.example.com:8443/g/x.git",
    );
  });

  it("never returns credentials, including ones inherited from the parent remote", () => {
    expect(resolveSubmoduleRemoteUrl("https://user:token@github.com/a/b.git", null)).toBe(
      "https://github.com/a/b.git",
    );
    expect(
      resolveSubmoduleRemoteUrl("../plane.git", "https://user:token@git.example.com/g/parent.git"),
    ).toBe("https://git.example.com/g/plane.git");
    expect(stripRemoteCredentials("ssh://git@host.example/x.git")).toBe("ssh://host.example/x.git");
    expect(stripRemoteCredentials("git@github.com:a/b.git")).toBe("git@github.com:a/b.git");
    expect(stripRemoteCredentials("deploy:secret-token@github.com:a/b.git")).toBe(
      "git@github.com:a/b.git",
    );
    expect(resolveSubmoduleRemoteUrl("deploy:secret-token@github.com:a/b.git", null)).toBe(
      "git@github.com:a/b.git",
    );
  });
});

describe("describeSubmodules", () => {
  it("resolves cloud hosts at once and never probes a host outside the allow-list", async () => {
    const { port, probes } = createResolverPort({ probed: { "evil.invalid": "gitlab" } });
    const declared = [
      { name: "plane", path: "plane", url: "git@github.com:kevinle128/plane.git" },
      { name: "evil", path: "evil", url: "https://evil.invalid/g/evil.git" },
      { name: "rel", path: "rel", url: "../rel.git" },
    ];

    const initial = describeSubmodules(declared, "https://git.example.com/g/parent.git", port);

    expect(initial.list).toEqual([
      {
        name: "plane",
        path: "plane",
        remoteUrl: "git@github.com:kevinle128/plane.git",
        forge: "github",
        forgeWeb: { host: "github.com" },
      },
      { name: "evil", path: "evil", remoteUrl: "https://evil.invalid/g/evil.git" },
      { name: "rel", path: "rel", remoteUrl: "https://git.example.com/g/rel.git" },
    ]);
    expect(initial.probeHosts).toEqual(["git.example.com"]);

    const settled = await resolveSubmodulesWithProbes(
      initial.list,
      initial.probeHosts,
      probeContext(port, "https://git.example.com/g/parent.git"),
    );

    expect(probes).toEqual(["git.example.com"]);
    expect(settled.list.find((entry) => entry.name === "evil")?.forge).toBeUndefined();
  });

  it("does not probe a host that an ssh alias maps away from the parent's host", async () => {
    const { port, probes } = createResolverPort({ probed: { "other.invalid": "gitlab" } });
    const parent = "https://git.example.com/g/parent.git";
    const initial = describeSubmodules(
      [{ name: "lib", path: "lib", url: "git@git.example.com:g/lib.git" }],
      parent,
      port,
    );
    expect(initial.probeHosts).toEqual(["git.example.com"]);

    const settled = await resolveSubmodulesWithProbes(initial.list, initial.probeHosts, {
      resolver: port,
      parentRemoteUrl: parent,
      resolveSshHostname: async (host) => (host === "git.example.com" ? "other.invalid" : null),
    });

    expect(probes).toEqual([]);
    expect(settled.skipped).toEqual(["lib"]);
    expect(settled.list[0]).not.toHaveProperty("forge");
  });

  it("probes the canonical host of a parent remote that uses an ssh alias", async () => {
    const { port, probes } = createResolverPort({ probed: { "git.example.com": "gitlab" } });
    const parent = "git@example-alias:g/parent.git";
    const initial = describeSubmodules(
      [
        { name: "lib", path: "lib", url: "https://git.example.com/g/lib.git" },
        { name: "evil", path: "evil", url: "https://evil.invalid/g/evil.git" },
      ],
      parent,
      port,
    );

    const settled = await resolveSubmodulesWithProbes(initial.list, initial.probeHosts, {
      resolver: port,
      parentRemoteUrl: parent,
      resolveSshHostname: async (host) => (host === "example-alias" ? "git.example.com" : null),
    });

    expect(probes).toEqual(["git.example.com"]);
    expect(settled.list.find((entry) => entry.name === "lib")?.forge).toBe("gitlab");
    expect(settled.list.find((entry) => entry.name === "evil")).not.toHaveProperty("forge");
    expect(settled.skipped).toEqual(["evil"]);
  });

  it("publishes the probed forge of the parent host", async () => {
    const { port } = createResolverPort({ probed: { "git.example.com": "gitlab" } });
    const initial = describeSubmodules(
      [{ name: "lib", path: "lib", url: "../lib.git" }],
      "https://git.example.com/g/parent.git",
      port,
    );

    const settled = await resolveSubmodulesWithProbes(
      initial.list,
      initial.probeHosts,
      probeContext(port, "https://git.example.com/g/parent.git"),
    );

    expect(settled.list).toEqual([
      {
        name: "lib",
        path: "lib",
        remoteUrl: "https://git.example.com/g/lib.git",
        forge: "gitlab",
        forgeWeb: { host: "git.example.com" },
      },
    ]);
  });
});

describe("readGitmodules", () => {
  async function folder(): Promise<string> {
    const root = await mkdtemp(path.join(os.tmpdir(), "paseo-gitmodules-read-"));
    temporaryFolders.push(root);
    return root;
  }

  it("reads a regular file", async () => {
    const root = await folder();
    await writeFile(path.join(root, ".gitmodules"), "[submodule]\n");

    expect(await readGitmodules(root)).toEqual({ kind: "content", text: "[submodule]\n" });
  });

  it("reports a missing file as absent", async () => {
    expect(await readGitmodules(await folder())).toEqual({ kind: "absent" });
  });

  it.skipIf(isPlatform("win32"))(
    "does not hang on a symlink to a pipe that never closes",
    async () => {
      const root = await folder();
      execFileSync("mkfifo", [path.join(root, "pipe")]);
      await symlink(path.join(root, "pipe"), path.join(root, ".gitmodules"));

      expect(await readGitmodules(root)).toEqual({
        kind: "rejected",
        reason: "not-a-regular-file",
      });
    },
  );

  it("does not follow a symlink to a regular file", async () => {
    const root = await folder();
    await writeFile(path.join(root, "real"), "[submodule]\n");
    await symlink(path.join(root, "real"), path.join(root, ".gitmodules"));

    expect(await readGitmodules(root)).toEqual({ kind: "rejected", reason: "not-a-regular-file" });
  });

  it("skips a file over the size cap", async () => {
    const root = await folder();
    await writeFile(path.join(root, ".gitmodules"), "x".repeat(MAX_GITMODULES_BYTES + 1));

    expect(await readGitmodules(root)).toEqual({ kind: "rejected", reason: "too-large" });
  });
});
