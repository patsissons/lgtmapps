export interface Args {
  positional: string[];
  flags: Record<string, string | true>;
}

/** `--name pr-1 --yes file` -> flags { name: "pr-1", yes: true }, positional [file]. */
export function parseArgs(
  argv: readonly string[],
  booleans: readonly string[] = [],
): Args {
  const positional: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const [name, inline] = arg.slice(2).split("=", 2);
    if (inline !== undefined) flags[name] = inline;
    else if (
      booleans.includes(name) ||
      argv[i + 1] === undefined ||
      argv[i + 1].startsWith("--")
    )
      flags[name] = true;
    else flags[name] = argv[++i];
  }
  return { positional, flags };
}
