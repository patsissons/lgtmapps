// Renders the images that link previews and home screens show for
// apps.lgtm.page: site/og.png (1200x630) and site/apple-touch-icon.png
// (180x180). Both are committed, so this only runs when the design changes.
//
//   pnpm og
//
// It drives a local Chrome in headless mode. Set CHROME to its path if it is
// not in the usual macOS place. Text uses the system font, as the site does.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const CHROME =
  process.env.CHROME ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

// The light palette from site/style.css.
const C = {
  bg: "#fbfaf7",
  panel: "#ffffff",
  ink: "#1c1b19",
  muted: "#66625b",
  line: "#dedad2",
  accent: "#1a7f37",
  code: "#f1eee8",
} as const;

const FILES = [
  ["site/", 0],
  ["index.html", 1],
  ["style.css", 1],
  ["app.js", 1],
  ["api/", 0],
  ["lgtm.json", 0],
] as const;

const FEATURES = ["Sign-in", "Database", "Files", "Realtime", "Routes", "AI"];

const CHECK = `<svg viewBox="0 0 24 24" fill="none" stroke="${C.accent}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>`;

const og = `<!doctype html>
<html><head><meta charset="utf-8"><style>
  * { margin: 0; box-sizing: border-box; }
  html, body { width: 1200px; height: 630px; overflow: hidden; }
  body {
    position: relative;
    background:
      radial-gradient(ellipse 640px 460px at 88% 55%, #1a7f3722, transparent 70%),
      ${C.bg};
    color: ${C.ink};
    font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
  }
  .mono { font-family: ui-monospace, "SF Mono", Menlo, monospace; }
  header { position: absolute; left: 72px; top: 64px; width: 580px; }
  .mark { font-size: 34px; font-weight: 700; letter-spacing: -0.01em; }
  .mark span { color: ${C.accent}; }
  h1 {
    margin-top: 96px; font-size: 62px; white-space: nowrap; font-weight: 800;
    line-height: 1.04; letter-spacing: -0.035em;
  }
  p { margin-top: 26px; font-size: 29px; line-height: 1.3; color: ${C.muted}; }
  .host {
    position: absolute; left: 72px; bottom: 60px;
    font-size: 26px; font-weight: 600; color: ${C.accent};
  }
  .card {
    position: absolute; background: ${C.panel};
    border: 2px solid ${C.line}; border-radius: 20px;
    box-shadow: 0 24px 48px #1c1b1924;
  }
  .files { left: 700px; top: 40px; width: 236px; padding: 18px 24px; transform: rotate(-3deg); }
  .files div { font-size: 21px; line-height: 1.5; color: ${C.ink}; }
  .files .in { padding-left: 28px; color: ${C.muted}; }
  .arrow { position: absolute; left: 956px; top: 110px; width: 130px; height: 130px; }
  .window { left: 712px; top: 300px; width: 420px; overflow: hidden; transform: rotate(2deg); }
  .bar {
    display: flex; align-items: center; gap: 14px;
    padding: 13px 20px; border-bottom: 2px solid ${C.line}; background: ${C.code};
  }
  .dots { display: flex; gap: 7px; }
  .dots i { width: 13px; height: 13px; border-radius: 50%; background: ${C.line}; }
  .url {
    flex: 1; display: flex; align-items: center; gap: 8px;
    padding: 7px 14px; border-radius: 999px; background: ${C.panel};
    font-size: 21px; color: ${C.ink};
  }
  .url svg { width: 20px; height: 20px; }
  .chips { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; padding: 20px; }
  .chip {
    display: flex; align-items: center; gap: 10px;
    padding: 9px 16px; border: 2px solid ${C.line}; border-radius: 14px;
    font-size: 23px; font-weight: 600;
  }
  .chip svg { width: 24px; height: 24px; flex: none; }
</style></head>
<body>
  <header>
    <div class="mark">LGTM <span>sites</span></div>
    <h1>Plain files in.<br>A whole web app out.</h1>
    <p>HTML, CSS and JS, deployed as its own Cloudflare Worker.</p>
  </header>
  <div class="host mono">apps.lgtm.page</div>
  <div class="card files mono">
    ${FILES.map(([name, depth]) => `<div class="${depth ? "in" : ""}">${name}</div>`).join("")}
  </div>
  <svg class="arrow" viewBox="0 0 130 130" fill="none" stroke="${C.accent}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round">
    <path d="M8 22 C 70 14, 104 48, 100 116"/><path d="m76 94 24 24 20-28"/>
  </svg>
  <div class="card window">
    <div class="bar">
      <div class="dots"><i></i><i></i><i></i></div>
      <div class="url mono">${CHECK}todo.lgtm.page</div>
    </div>
    <div class="chips">
      ${FEATURES.map((f) => `<div class="chip">${CHECK}${f}</div>`).join("")}
    </div>
  </div>
</body></html>`;

// Full bleed: iOS rounds the corners of a touch icon itself.
const icon = `<!doctype html><html><head><style>
  * { margin: 0; }
  html, body { width: 180px; height: 180px; overflow: hidden; background: ${C.accent}; }
  svg { display: block; width: 180px; height: 180px; }
</style></head><body>
  <svg viewBox="0 0 64 64"><path d="M19 33 L28 42 L46 23" fill="none" stroke="#ffffff" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/></svg>
</body></html>`;

const work = mkdtempSync(path.join(tmpdir(), "lgtm-og-"));

function render(out: string, html: string, width: number, height: number) {
  const page = path.join(work, "page.html");
  writeFileSync(page, html);
  execFileSync(
    CHROME,
    [
      "--headless=new",
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      `--window-size=${width},${height}`,
      `--screenshot=${path.resolve(out)}`,
      pathToFileURL(page).href,
    ],
    { stdio: "ignore" },
  );
  console.log(`wrote ${out}`);
}

try {
  render("site/og.png", og, 1200, 630);
  render("site/apple-touch-icon.png", icon, 180, 180);
} finally {
  rmSync(work, { recursive: true, force: true });
}
