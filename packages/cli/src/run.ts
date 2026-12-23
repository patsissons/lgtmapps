import { spawn } from "node:child_process";
import { WRANGLER_VERSION } from "./generate.ts";

export interface RunOptions {
  cwd: string;
  env?: Record<string, string>;
  /** Collect stdout instead of showing it. */
  capture?: boolean;
}

/** Runs a program and resolves with its exit code (and stdout, if captured). */
export function run(
  command: string,
  args: string[],
  options: RunOptions,
): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: ["inherit", options.capture ? "pipe" : "inherit", "inherit"],
    });
    let stdout = "";
    child.stdout?.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout }));
  });
}

/** Runs the pinned wrangler; throws when it fails. */
export async function wrangler(
  args: string[],
  options: RunOptions,
): Promise<string> {
  const { code, stdout } = await run(
    "npx",
    ["--yes", `wrangler@${WRANGLER_VERSION}`, ...args],
    options,
  );
  if (code !== 0) throw new Error(`wrangler ${args[0]} failed (exit ${code}).`);
  return stdout;
}
