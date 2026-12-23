import { expect, test } from "vitest";
import { render } from "./markdown.js";

test("renders the common blocks and inline marks", () => {
  expect(render("# Title")).toContain("<h1>Title</h1>");
  expect(render("some **bold** and *em* and `code`")).toContain(
    "some <strong>bold</strong> and <em>em</em> and <code>code</code>",
  );
  expect(render("- a\n- b")).toContain("<li>a</li>");
  expect(render("```\nx < y\n```")).toContain("x &lt; y");
  expect(render("")).toBe("");
});

test("raw HTML in the source is shown as text, never run", () => {
  const html = render(
    '<script>alert(1)</script> <img src=x onerror="alert(1)">',
  );
  expect(html).not.toContain("<script");
  expect(html).not.toContain("<img");
  expect(html).toContain("&lt;script&gt;");
});

test("links may not carry script, however they are disguised", () => {
  for (const url of [
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "java\tscript:alert(1)",
    "data:text/html,<script>",
    "vbscript:x",
  ]) {
    const html = render(`[click](${url})`);
    expect(html, url).not.toMatch(/href="[^"]*script/i);
    expect(html, url).not.toContain("data:text/html");
  }
  expect(render("[ok](https://example.com/a?b=1)")).toContain(
    'href="https://example.com/a?b=1"',
  );
  expect(render('[x](https://a.example/"onmouseover="alert(1))')).not.toContain(
    '"onmouseover="',
  );
});

test("linkTarget opens links elsewhere without handing over the opener", () => {
  expect(
    render("[a](https://example.com)", { linkTarget: "_blank" }),
  ).toContain('target="_blank" rel="noopener noreferrer"');
});
