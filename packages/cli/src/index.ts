#!/usr/bin/env node
import { RUNTIME_VERSION } from "../../runtime/src/version.ts";
import { parseArgs } from "./args.ts";
import { ciSetup } from "./commands/ci.ts";
import { deploy } from "./commands/deploy.ts";
import { destroy } from "./commands/destroy.ts";
import { dev } from "./commands/dev.ts";
import { newSite } from "./commands/new.ts";
import { setup } from "./commands/setup.ts";

const HELP = `lgtm ${RUNTIME_VERSION}: build and deploy LGTM sites

  lgtm setup                 check this machine can deploy (reads ~/.lgtm.env)
  lgtm new <name>            make a new LGTM site in ./<name>
  lgtm dev [--port 8787]     run the LGTM site in this folder locally
  lgtm deploy                deploy it to https://<name>.<LGTM_DOMAIN>
  lgtm deploy --name <id>    deploy an isolated copy at <name>-<id>.<LGTM_DOMAIN>
  lgtm destroy --yes         remove it (add --name <id> for a copy)
  lgtm preview up <id>       deploy an isolated copy, e.g. "pr-12"
  lgtm preview down <id>     remove that copy and everything in it
  lgtm ci setup              add GitHub workflows: deploy on main, a preview per pull request
`;

async function main(): Promise<number> {
  const [command, ...rest] = process.argv.slice(2);
  const { positional, flags } = parseArgs(rest, [
    "yes",
    "no-wait",
    "no-secrets",
  ]);
  const cwd = process.cwd();
  switch (command) {
    case undefined:
    case "help":
    case "--help":
      console.log(HELP);
      return 0;
    case "--version":
      console.log(RUNTIME_VERSION);
      return 0;
    case "setup":
      return setup(cwd);
    case "new":
      newSite(cwd, positional[0]);
      return 0;
    case "dev":
      return dev(cwd, flags);
    case "deploy":
      return deploy(cwd, flags);
    case "destroy":
      return destroy(cwd, flags);
    case "preview": {
      const [action, id] = positional;
      if ((action !== "up" && action !== "down") || !id) {
        throw new Error(
          "Usage: lgtm preview up <id>  |  lgtm preview down <id>",
        );
      }
      return action === "up"
        ? deploy(cwd, { ...flags, name: id })
        : destroy(cwd, { ...flags, name: id, yes: true });
    }
    case "ci":
      if (positional[0] !== "setup") throw new Error("Usage: lgtm ci setup");
      return ciSetup(cwd, flags);
    default:
      console.error(`lgtm: unknown command "${command}"\n\n${HELP}`);
      return 1;
  }
}

main().then(
  (code) => (process.exitCode = code),
  (err: unknown) => {
    console.error(`lgtm: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  },
);
