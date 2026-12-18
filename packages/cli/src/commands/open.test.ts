import { describe, expect, it } from "vitest";
import { findWindowsDesktopApp } from "./open";

const env = {
  LOCALAPPDATA: String.raw`C:\Users\me\AppData\Local`,
  ProgramFiles: String.raw`C:\Program Files`,
};
const forkUser = String.raw`C:\Users\me\AppData\Local\Programs\Paseo MF\Paseo.exe`;
const forkMachine = String.raw`C:\Program Files\Paseo MF\Paseo.exe`;
const upstreamUser = String.raw`C:\Users\me\AppData\Local\Programs\Paseo\Paseo.exe`;
const installed =
  (...paths: string[]) =>
  (candidate: string) =>
    paths.includes(candidate);

describe("findWindowsDesktopApp", () => {
  it("opens the desktop app that bundles the running CLI, even from a custom directory", () => {
    const custom = String.raw`D:\Tools\Paseo MF\Paseo.exe`;
    expect(
      findWindowsDesktopApp(
        { ...env, ELECTRON_RUN_AS_NODE: "1" },
        custom,
        installed(forkUser, upstreamUser),
      ),
    ).toBe(custom);
  });

  it("prefers the fork when both products are installed", () => {
    expect(findWindowsDesktopApp(env, "node.exe", installed(upstreamUser, forkUser))).toBe(
      forkUser,
    );
  });

  it("falls back to a machine-wide install under ProgramFiles", () => {
    expect(findWindowsDesktopApp(env, "node.exe", installed(forkMachine, upstreamUser))).toBe(
      forkMachine,
    );
    expect(
      findWindowsDesktopApp({ ProgramFiles: env.ProgramFiles }, "node.exe", installed(forkMachine)),
    ).toBe(forkMachine);
  });

  it("opens upstream when only upstream is installed", () => {
    expect(findWindowsDesktopApp(env, "node.exe", installed(upstreamUser))).toBe(upstreamUser);
  });

  it("returns null when no desktop app is installed", () => {
    expect(findWindowsDesktopApp(env, "node.exe", installed())).toBeNull();
  });
});
