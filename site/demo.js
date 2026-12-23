// The live demo on apps.lgtm.page. Each block below uses one feature of the
// platform; read it as a worked example. User-supplied text is only ever
// written with textContent.
import lgtm from "/lgtm.js";
import { createEditor } from "/lib/editor.js";

const $ = (selector) => document.querySelector(selector);

function say(element, text, bad = false) {
  element.textContent = text;
  element.classList.toggle("bad", bad);
}

/** A sentence for an LgtmError the visitor can act on. */
function explain(error) {
  switch (error?.code) {
    case "auth_required":
      return "Sign in first.";
    case "rate_limited":
      return `${error.message}.`;
    case "budget_exceeded":
      return "That is today's allowance used up. Try again tomorrow.";
    case "site_budget_exceeded":
      return "This demo has used its AI allowance for now. Try again tomorrow.";
    case "message_not_allowed":
      return "Letters, digits and spaces only, please.";
    case "too_large":
      return "That is too large for this demo.";
    case "type_not_allowed":
      return "Only PNG, JPEG, WebP and GIF images here.";
    default:
      return error?.message ?? "Something went wrong.";
  }
}

await lgtm.ready;
const user = lgtm.user;

// Sign-in ---------------------------------------------------------------
const authButton = $("#auth-button");
authButton.disabled = false;
authButton.textContent = user ? "Sign out" : "Sign in";
authButton.addEventListener("click", () =>
  user ? lgtm.auth.logout() : lgtm.auth.login(),
);
const authError = new URLSearchParams(location.search).get("auth_error");
say(
  $("#auth-status"),
  authError
    ? `Sign-in did not finish (${authError}).`
    : user
      ? `Signed in as ${user.name ?? user.username ?? user.email ?? user.id}.`
      : "Not signed in. Some cards below need it.",
  Boolean(authError),
);

// API route ---------------------------------------------------------------
$("#api-button").addEventListener("click", async () => {
  const out = $("#api-out");
  try {
    const res = await fetch("/api/hello");
    out.textContent = JSON.stringify(await res.json(), null, 2);
  } catch {
    out.textContent = "The route could not be reached.";
  }
});

// Database ----------------------------------------------------------------
const notes = lgtm.db.collection("notes");
const noteList = $("#db-list");
const dbStatus = $("#db-status");

function noteItem(doc) {
  const item = document.createElement("li");
  item.dataset.id = doc.id;
  const text = document.createElement("span");
  text.textContent = String(doc.data.text ?? "");
  const remove = document.createElement("button");
  remove.textContent = "Delete";
  remove.addEventListener("click", () =>
    notes.delete(doc.id).catch((error) => say(dbStatus, explain(error), true)),
  );
  item.append(text, remove);
  return item;
}

if (user) {
  try {
    const { items } = await notes.list({ limit: 20 });
    noteList.replaceChildren(...items.map(noteItem));
  } catch (error) {
    say(dbStatus, explain(error), true);
  }
  // The list is driven by change events, so a second tab stays in step.
  const changes = lgtm.realtime.channel("db:notes");
  changes.on("create", ({ data }) => {
    if (!noteList.querySelector(`[data-id="${CSS.escape(data.id)}"]`))
      noteList.prepend(noteItem(data));
  });
  changes.on("delete", ({ data }) =>
    noteList.querySelector(`[data-id="${CSS.escape(data.id)}"]`)?.remove(),
  );
} else {
  say(dbStatus, "Sign in to keep notes.");
}

$("#db-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = $("#db-input");
  const text = input.value.trim();
  if (!text) return;
  try {
    await notes.create({ text });
    input.value = "";
    say(dbStatus, "");
  } catch (error) {
    say(dbStatus, explain(error), true);
  }
});

// Files -------------------------------------------------------------------
const fileList = $("#file-list");
const fileStatus = $("#file-status");

function thumb(file) {
  const image = document.createElement("img");
  image.src = `${lgtm.files.url(file.path)}?v=${file.updated}`;
  image.alt = file.path.split("/").pop();
  image.loading = "lazy";
  return image;
}

if (user) {
  lgtm.files
    .list("demo/")
    .then(({ items }) =>
      fileList.replaceChildren(...items.slice(0, 12).map(thumb)),
    )
    .catch((error) => say(fileStatus, explain(error), true));
} else {
  say(fileStatus, "Sign in to upload.");
}

$("#file-input").addEventListener("change", async (event) => {
  const [file] = event.target.files;
  if (!file) return;
  // Only safe characters in the stored name; the rest of the path is ours.
  const name = file.name.replace(/[^A-Za-z0-9._-]/g, "_").slice(-60);
  try {
    say(fileStatus, "Uploading…");
    const stored = await lgtm.files.put(`demo/${Date.now()}-${name}`, file);
    fileList.prepend(thumb(stored));
    say(fileStatus, `Stored ${stored.size} bytes.`);
  } catch (error) {
    say(fileStatus, explain(error), true);
  }
  event.target.value = "";
});

// Realtime ------------------------------------------------------------------
const rtLog = $("#rt-log");
const rtPresence = $("#rt-presence");
const wave = $("#rt-wave");
let lobby;

function joinLobby(transport) {
  lobby?.close();
  say(rtPresence, "Connecting…");
  lobby = lgtm.realtime.channel("lobby", { transport });
  lobby.onPresence(({ members, anonymous }) => {
    const total = members.length + anonymous;
    say(
      rtPresence,
      `${total} here now over ${transport === "sse" ? "SSE" : "WebSocket"}: ${members.length} signed in, ${anonymous} not.`,
    );
  });
  lobby.on("wave", ({ sender, at }) => {
    const item = document.createElement("li");
    // The sender comes from the server's session, not from the message.
    item.textContent = `${sender?.name ?? "Someone"} waved at ${new Date(at).toLocaleTimeString()}`;
    rtLog.prepend(item);
    while (rtLog.children.length > 5) rtLog.lastChild.remove();
  });
}

joinLobby("ws");
$("#rt-sse").addEventListener("change", (event) =>
  joinLobby(event.target.checked ? "sse" : "ws"),
);
wave.disabled = !user;
wave.title = user ? "" : "Sign in to wave";
wave.addEventListener("click", () =>
  lobby.publish("wave").catch((error) => say(rtPresence, explain(error), true)),
);

// AI ------------------------------------------------------------------------
$("#ai-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const out = $("#ai-out");
  const name = $("#ai-input").value.trim();
  out.textContent = "";
  try {
    // The site's policy only accepts exactly this sentence shape.
    const stream = lgtm.ai.stream({
      messages: [
        { role: "user", content: `Write a one-line greeting for ${name}.` },
      ],
    });
    for await (const text of stream) out.textContent += text;
  } catch (error) {
    out.textContent = explain(error);
  }
});

// Shared scripts ------------------------------------------------------------
createEditor($("#editor"), {
  value:
    "**Markdown** in, safe HTML out.\n\n- loaded from `/lib/editor.js`\n- raw <b>HTML</b> stays text",
  linkTarget: "_blank",
});
