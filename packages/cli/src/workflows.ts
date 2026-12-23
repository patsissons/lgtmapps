/** The GitHub Actions workflows `lgtm ci setup` writes into an LGTM site's repo. */

const SETUP = `      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with:
          node-version: 24
      - name: Get the lgtm CLI
        run: curl -fsSL "\${LGTM_PLATFORM_URL}/cli.mjs" -o "\${RUNNER_TEMP}/lgtm.mjs"`;

function envBlock(names: readonly string[], indent: string): string {
  const lines = [
    "CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}",
    "CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}",
    "OPENROUTER_MANAGEMENT_KEY: ${{ secrets.OPENROUTER_MANAGEMENT_KEY }}",
    ...names.map((name) => `${name}: \${{ secrets.${name} }}`),
    "LGTM_DOMAIN: ${{ vars.LGTM_DOMAIN }}",
    "LGTM_AUTH_ISSUER: ${{ vars.LGTM_AUTH_ISSUER }}",
    "LGTM_PLATFORM_URL: ${{ vars.LGTM_PLATFORM_URL }}",
    "LGTM_AI_MODELS: ${{ vars.LGTM_AI_MODELS }}",
    "LGTM_AI_MONTHLY_LIMIT_USD: ${{ vars.LGTM_AI_MONTHLY_LIMIT_USD }}",
    "LGTM_AI_PREVIEW_LIMIT_USD: ${{ vars.LGTM_AI_PREVIEW_LIMIT_USD }}",
  ];
  return lines.map((line) => `${indent}${line}`).join("\n");
}

/** Deploys the LGTM site on every push to main. `secrets` are the site's own. */
export function deployWorkflow(secrets: readonly string[]): string {
  return `name: Deploy

# Written by "lgtm ci setup". Deploys this LGTM site on every push to main.
on:
  push:
    branches: [main]
  workflow_dispatch:

concurrency:
  group: lgtm-deploy
  cancel-in-progress: false

permissions:
  contents: read

env:
${envBlock(secrets, "  ")}

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
${SETUP}
      - run: node "\${RUNNER_TEMP}/lgtm.mjs" deploy
`;
}

/** A full, isolated copy of the LGTM site per pull request, removed when it closes. */
export function previewWorkflow(secrets: readonly string[]): string {
  return `name: Preview

# Written by "lgtm ci setup". Each pull request gets its own copy of this
# LGTM site at <name>-pr-<N>.<domain>, with its own database, files and AI
# key. Closing the pull request (merged or not) removes all of it.
on:
  pull_request:
    types: [opened, synchronize, reopened, closed]

concurrency:
  group: lgtm-preview-\${{ github.event.pull_request.number }}
  cancel-in-progress: false

permissions:
  contents: read
  pull-requests: write

env:
  PREVIEW: pr-\${{ github.event.pull_request.number }}
${envBlock(secrets, "  ")}

jobs:
  up:
    # Pull requests from forks get no secrets.
    if: >-
      github.event.action != 'closed' &&
      github.event.pull_request.head.repo.full_name == github.repository
    runs-on: ubuntu-latest
    steps:
${SETUP}
      - name: Deploy the preview
        id: preview
        # The CLI writes the site's address to the step's "url" output.
        run: node "\${RUNNER_TEMP}/lgtm.mjs" preview up "$PREVIEW"
      # One comment per pull request, edited on each push.
      - name: Comment the preview URL
        run: |
          gh pr comment "$PR" --repo "$GITHUB_REPOSITORY" --edit-last --create-if-none \\
            --body "Preview: $URL (commit $SHA)"
        env:
          GH_TOKEN: \${{ github.token }}
          PR: \${{ github.event.pull_request.number }}
          URL: \${{ steps.preview.outputs.url }}
          SHA: \${{ github.event.pull_request.head.sha }}

  down:
    if: >-
      github.event.action == 'closed' &&
      github.event.pull_request.head.repo.full_name == github.repository
    runs-on: ubuntu-latest
    steps:
${SETUP}
      - run: node "\${RUNNER_TEMP}/lgtm.mjs" preview down "$PREVIEW"
`;
}
