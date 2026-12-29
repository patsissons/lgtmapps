import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, test } from "vitest";

const script = resolve("site/install.sh");
const basePath = [dirname(process.execPath), "/usr/bin", "/bin"];

let root: string;
let home: string;
let platform: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lgtm-install-"));
  home = join(root, "home");
  mkdirSync(home);
  const served = join(root, "platform");
  mkdirSync(served);
  writeFileSync(join(served, "cli.mjs"), 'console.log("0.0.0-test");\n');
  platform = pathToFileURL(served).href;
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Runs the installer in the temp home with these extra PATH entries. */
function install(path: string[], shell = "/bin/zsh"): string {
  return execFileSync("sh", [script], {
    encoding: "utf8",
    env: {
      HOME: home,
      SHELL: shell,
      PATH: [...path, ...basePath].join(":"),
      LGTM_PLATFORM_URL: platform,
    },
  });
}

function binDir(name: string): string {
  const dir = join(home, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

const target = () => join(home, ".lgtm/bin/lgtm");
const profiles = [".zshrc", ".bashrc", ".bash_profile", ".profile"];
const noProfileWritten = () =>
  profiles.every((name) => !existsSync(join(home, name)));

test("links into ~/.local/bin when it is on PATH, and leaves the profile alone", () => {
  const local = binDir(".local/bin");
  const out = install([local]);
  expect(readlinkSync(join(local, "lgtm"))).toBe(target());
  expect(noProfileWritten()).toBe(true);
  expect(out).toContain("Installed lgtm 0.0.0-test");
  expect(
    execFileSync(join(local, "lgtm"), ["--version"], {
      encoding: "utf8",
      env: { HOME: home, PATH: basePath.join(":") },
    }),
  ).toBe("0.0.0-test\n");
});

test("skips a bin directory that exists but is not on PATH", () => {
  const local = binDir(".local/bin");
  const bin = binDir("bin");
  install([`${bin}/`]);
  expect(existsSync(join(local, "lgtm"))).toBe(false);
  expect(readlinkSync(join(bin, "lgtm"))).toBe(target());
});

test("falls back to the profile when the PATH entry does not exist", () => {
  install([join(home, ".local/bin")]);
  expect(existsSync(join(home, ".local"))).toBe(false);
  expect(readFileSync(join(home, ".zshrc"), "utf8")).toContain(
    'export PATH="$HOME/.lgtm/bin:$PATH"',
  );
});

test("adds the PATH line to the profile once", () => {
  writeFileSync(join(home, ".zshrc"), "alias ll='ls -l'\n");
  install([]);
  install([]);
  const profile = readFileSync(join(home, ".zshrc"), "utf8");
  expect(profile.startsWith("alias ll='ls -l'\n")).toBe(true);
  expect(profile.match(/\.lgtm\/bin/g)).toHaveLength(1);
});

test("uses fish syntax for fish", () => {
  install([], "/opt/homebrew/bin/fish");
  expect(
    readFileSync(join(home, ".config/fish/config.fish"), "utf8"),
  ).toContain('fish_add_path "$HOME/.lgtm/bin"');
});

test("does nothing more when ~/.lgtm/bin is already on PATH", () => {
  const local = binDir(".local/bin");
  install([join(home, ".lgtm/bin"), local]);
  expect(existsSync(join(local, "lgtm"))).toBe(false);
  expect(noProfileWritten()).toBe(true);
});

test("leaves a file that is not its own link, and replaces one that is", () => {
  const local = binDir(".local/bin");
  const bin = binDir("bin");
  writeFileSync(join(local, "lgtm"), "#!/bin/sh\n");
  install([local, bin]);
  expect(lstatSync(join(local, "lgtm")).isSymbolicLink()).toBe(false);
  expect(readFileSync(join(local, "lgtm"), "utf8")).toBe("#!/bin/sh\n");
  expect(readlinkSync(join(bin, "lgtm"))).toBe(target());
  install([local, bin]);
  expect(readlinkSync(join(bin, "lgtm"))).toBe(target());
});

test("a failed download keeps the CLI that is already installed", () => {
  const local = binDir(".local/bin");
  install([local]);
  platform = pathToFileURL(join(root, "missing")).href;
  expect(() => install([local])).toThrow();
  expect(readFileSync(join(home, ".lgtm/bin/lgtm.mjs"), "utf8")).toContain(
    "0.0.0-test",
  );
  expect(existsSync(join(home, ".lgtm/bin/lgtm.mjs.download"))).toBe(false);
});
