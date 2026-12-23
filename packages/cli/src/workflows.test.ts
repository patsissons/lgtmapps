import { expect, test } from "vitest";
import { deployWorkflow, previewWorkflow } from "./workflows.ts";

test("the deploy workflow runs on main with the account's and the site's secrets", () => {
  const yaml = deployWorkflow(["STRIPE_KEY"]);
  expect(yaml).toContain("branches: [main]");
  expect(yaml).toContain(
    "CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}",
  );
  expect(yaml).toContain("STRIPE_KEY: ${{ secrets.STRIPE_KEY }}");
  expect(yaml).toContain("LGTM_DOMAIN: ${{ vars.LGTM_DOMAIN }}");
  expect(yaml).toContain('node "${RUNNER_TEMP}/lgtm.mjs" deploy');
  // Nothing from a pull request can reach this workflow.
  expect(yaml).not.toContain("pull_request");
  expect(yaml).not.toContain("\t");
});

test("the preview workflow makes a copy per pull request and removes it on close", () => {
  const yaml = previewWorkflow([]);
  expect(yaml).toContain("types: [opened, synchronize, reopened, closed]");
  expect(yaml).toContain("PREVIEW: pr-${{ github.event.pull_request.number }}");
  expect(yaml).toContain('preview up "$PREVIEW"');
  expect(yaml).toContain('preview down "$PREVIEW"');
  // Fork pull requests never run with secrets.
  expect(
    yaml.match(/head\.repo\.full_name == github\.repository/g),
  ).toHaveLength(2);
  // Untrusted pull request text never lands in a shell command.
  expect(yaml).not.toMatch(
    /run:.*\$\{\{\s*github\.event\.pull_request\.(title|body|head\.ref)/,
  );
});
