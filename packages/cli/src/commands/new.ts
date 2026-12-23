import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { SITE_NAME } from "../../../runtime/src/config.ts";
import { loadSettings } from "../settings.ts";
import { templateFiles } from "../template.ts";

export function newSite(cwd: string, name: string | undefined): void {
  if (!name || !SITE_NAME.test(name)) {
    throw new Error(
      "Usage: lgtm new <name>   (1-40 lowercase letters, digits or hyphens)",
    );
  }
  const dir = resolve(cwd, name);
  if (existsSync(dir) && readdirSync(dir).length > 0)
    throw new Error(`${dir} already exists and is not empty.`);
  const settings = loadSettings(dir);
  for (const [file, content] of Object.entries(
    templateFiles(name, settings.all.LGTM_PLATFORM_URL),
  )) {
    const path = join(dir, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  console.log(
    `Made the LGTM site "${name}" in ${dir}\n\n  cd ${name}\n  lgtm dev      # run it locally\n  lgtm deploy   # put it at https://${name}.${settings.all.LGTM_DOMAIN}`,
  );
}
