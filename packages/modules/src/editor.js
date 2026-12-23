/**
 * A markdown editor: a textarea and a live preview, side by side in the
 * DOM and otherwise unstyled. The LGTM site that uses it owns the layout
 * and the look; the parts carry `data-lgtm-editor` attributes to hook onto.
 *
 *   import { createEditor } from "https://apps.lgtm.page/lib/editor.js";
 *   const editor = createEditor(document.querySelector("#editor"), {
 *     value: "# Hello",
 *     onChange: (markdown) => save(markdown),
 *   });
 */
import { render } from "./markdown/render.js";

/**
 * @param {HTMLElement} root an empty element to build the editor in
 * @param {{ value?: string, placeholder?: string, linkTarget?: string,
 *   onChange?: (value: string) => void }} [options]
 */
export function createEditor(root, options = {}) {
  const input = document.createElement("textarea");
  input.setAttribute("data-lgtm-editor", "input");
  input.setAttribute("aria-label", "Markdown");
  input.spellcheck = true;
  if (options.placeholder) input.placeholder = options.placeholder;

  const preview = document.createElement("div");
  preview.setAttribute("data-lgtm-editor", "preview");
  preview.setAttribute("aria-live", "polite");

  const show = () => {
    // render() escapes everything it emits; this is its sanctioned use.
    preview.innerHTML = render(input.value, { linkTarget: options.linkTarget });
  };
  const onInput = () => {
    show();
    options.onChange?.(input.value);
  };
  input.addEventListener("input", onInput);
  input.value = options.value ?? "";
  show();
  root.setAttribute("data-lgtm-editor", "root");
  root.replaceChildren(input, preview);

  return {
    input,
    preview,
    get value() {
      return input.value;
    },
    /** Replaces the text without calling onChange. */
    set value(text) {
      input.value = text;
      show();
    },
    focus: () => input.focus(),
    destroy() {
      input.removeEventListener("input", onInput);
      root.removeAttribute("data-lgtm-editor");
      root.replaceChildren();
    },
  };
}

export { render };
export default { createEditor, render };
