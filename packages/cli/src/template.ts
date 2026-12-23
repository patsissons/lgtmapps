/** The files `lgtm new` writes: the smallest LGTM site that shows the parts. */
export function templateFiles(
  name: string,
  platformUrl: string,
): Record<string, string> {
  return {
    "lgtm.json": `${JSON.stringify({ name, access: "public" }, null, 2)}\n`,
    ".gitignore":
      ".lgtm/\n.env\n.env.*\n.wrangler/\nnode_modules/\n.DS_Store\n",
    "site/index.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${name}</title>
    <link rel="stylesheet" href="/style.css" />
  </head>
  <body>
    <main>
      <h1>${name}</h1>
      <p id="who">Loading…</p>
      <button id="auth" hidden></button>
      <pre id="hello"></pre>
    </main>
    <script type="module" src="/app.js"></script>
  </body>
</html>
`,
    "site/style.css": `body {
  font: 16px/1.5 system-ui, sans-serif;
  max-width: 40rem;
  margin: 10vh auto;
  padding: 0 1.25rem;
}
`,
    "site/app.js": `import lgtm from "${platformUrl}/lgtm.js";

await lgtm.ready;

const who = document.querySelector("#who");
const auth = document.querySelector("#auth");
who.textContent = lgtm.user ? \`Signed in as \${lgtm.user.name ?? lgtm.user.email}\` : "Not signed in";
auth.textContent = lgtm.user ? "Sign out" : "Sign in";
auth.hidden = false;
auth.addEventListener("click", () => (lgtm.user ? lgtm.auth.logout() : lgtm.auth.login()));

const res = await fetch("/api/hello");
document.querySelector("#hello").textContent = JSON.stringify(await res.json(), null, 2);
`,
    "site/404.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Not found</title>
    <link rel="stylesheet" href="/style.css" />
  </head>
  <body>
    <main>
      <h1>Not found</h1>
      <p><a href="/">Home</a></p>
    </main>
  </body>
</html>
`,
    "api/hello.js": `// Served at /api/hello. Export a function per HTTP method.
export function GET(ctx) {
  return { hello: ctx.user?.name ?? "world", at: new Date().toISOString() };
}
`,
  };
}
