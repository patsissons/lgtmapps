/**
 * Markdown to HTML, safe by construction: every character of the source is
 * escaped as it is written and every link is vetted, so the result can be
 * assigned to innerHTML without a sanitizer. Raw HTML in the source shows
 * as text. Unstyled: the LGTM site that uses it owns how it looks.
 *
 *   import { render } from "https://apps.lgtm.page/lib/markdown.js";
 *   element.innerHTML = render(source, { linkTarget: "_blank" });
 */
import { renderInline } from "./markdown/inline.js";
import { render } from "./markdown/render.js";

export { render, renderInline };
export default { render, renderInline };
