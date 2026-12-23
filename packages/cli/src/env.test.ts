import { expect, test } from "vitest";
import { mergeEnv, parseEnv } from "./env.ts";

test("parses keys, quotes and comments", () => {
  expect(
    parseEnv(`# c\nA=1\nexport B="two words"\n\nC='x=y'\nbad line\nD=\n`),
  ).toEqual({
    A: "1",
    B: "two words",
    C: "x=y",
    D: "",
  });
});

test("later layers win, but never with an empty value", () => {
  expect(
    mergeEnv({ A: "home", B: "home" }, { A: "site", B: "" }, { C: undefined }),
  ).toEqual({
    A: "site",
    B: "home",
  });
});
