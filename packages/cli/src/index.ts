#!/usr/bin/env node
const COMMANDS = [
  "setup",
  "new",
  "dev",
  "deploy",
  "destroy",
  "preview",
  "ci",
  "skills",
];

const [command] = process.argv.slice(2);
if (!command || command === "help" || command === "--help") {
  console.log(
    `lgtm: build and deploy LGTM sites\n\nCommands: ${COMMANDS.join(", ")}`,
  );
} else {
  console.error(
    COMMANDS.includes(command)
      ? `lgtm ${command}: not built yet`
      : `lgtm: unknown command "${command}"`,
  );
  process.exitCode = 1;
}
