# PR Proof Gate

Tests passed on commit `a1b2c3d`. Then an agent amended one line to commit `f9e8d7c` and merged on stale green checks.

PR Proof Gate compares each required check and review receipt with the commit you intend to merge. The report shows the SHA that ran, the SHA you asked for, and which producer supplied the evidence.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="assets/proof-report-light.png">
  <img src="assets/proof-report-dark.png" alt="Two PR Proof Gate HTML reports for the same HEAD 96a524a. Left: after git commit --amend, the test receipt still points at 81aa54a, so the gate fails with a stale-sha reason and exit code 1. Right: after the tests rerun on 96a524a, the new receipt matches HEAD and the gate passes with exit code 0. Below: the matching terminal output.">
</picture>

A real run on a scratch repository with v0.1.1. The rerun produces a new `test` receipt for the amended commit. The HTML and Markdown reports show both full SHAs when they differ.

## Try it in 60 seconds

No account, token, or install. You need Node.js 22+ and Git. Paste this into a POSIX shell (macOS, Linux, Git Bash, or WSL):

```sh
mkdir proof-demo && cd proof-demo && git init -q
g() { git -c user.name=demo -c user.email=demo@example.com "$@"; }
g commit -q --allow-empty -m "add feature"
echo '{"schemaVersion":1,"requiredChecks":[{"name":"test"}]}' > proof-policy.json
mkdir receipts && printf '{"schemaVersion":1,"kind":"check","id":"test-1","name":"test","headSha":"%s","producer":"local","status":"pass","observedAt":"%s"}\n' \
  "$(git rev-parse HEAD)" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > receipts/test.json
npx --yes @jordnlvr/pr-proof-gate@0.1.1 verify --head HEAD --policy proof-policy.json --receipts receipts   # PASS, exit 0
g commit -q --amend --allow-empty -m "add feature (amended)"
npx --yes @jordnlvr/pr-proof-gate@0.1.1 verify --head HEAD --policy proof-policy.json --receipts receipts   # FAIL, exit 1: stale-sha
```

The receipt names the first commit. After the amend, HEAD has a new SHA, so the same green receipt no longer counts.

## Run it

With Node.js 22 or later, run this from the checkout containing your policy and receipts.

```sh
npx --yes @jordnlvr/pr-proof-gate@0.1.1 verify --head HEAD --policy ./proof-policy.json --receipts ./receipts
```

`--head` also accepts an explicit SHA or Git ref. Use `--json` for machine output, `--md report.md` for a PR comment, `--html report.html` for a self-contained offline report, or `--step-summary` to append Markdown in GitHub Actions.

- `0` means the target passed the policy.
- `1` means the evidence failed the policy. See the report for the failed rules and invalid files.
- `2` means the CLI could not run verification with the supplied command, policy, or inputs.

## Policy and receipts

Save `proof-policy.json` in your repository. This policy expects a `test` receipt from the `github-actions` producer within 60 minutes of verification.

```json
{
  "schemaVersion": 1,
  "requiredChecks": [{ "name": "test" }],
  "trustedProducers": ["github-actions"],
  "maxAgeMinutes": 60
}
```

Each producer writes one JSON file per receipt under `receipts/`. Here is a version 1 check receipt. Set `headSha` from the exact checkout tested and `observedAt` from the actual run.

```json
{
  "schemaVersion": 1,
  "kind": "check",
  "id": "test-f9e8d7c",
  "name": "test",
  "headSha": "f9e8d7c0123456789abcdef0123456789abcdef0",
  "producer": "github-actions",
  "status": "pass",
  "command": "npm test",
  "exitCode": 0,
  "durationMs": 1840,
  "observedAt": "2026-12-08T12:30:00Z"
}
```

Check receipt fields `schemaVersion`, `kind`, `id`, `name`, `headSha`, `producer`, `status`, and `observedAt` are required. `status` accepts `pass`, `fail`, `error`, or `skipped`. The optional fields are `command`, `exitCode`, `durationMs`, `artifactUrl`, `logExcerpt`, and `metadata` (an object with string, number, or boolean values).

A review receipt keeps the same version, ID, SHA, producer, and time fields. It uses `kind: "review"` and requires `reviewer`, `verdict`, and `summary`. `verdict` accepts `approve`, `request-changes`, `comment`, or `inconclusive`. Optional fields include `provider`, `model`, `advisory`, and `findings` (objects with `severity`, `message`, and optional `location`). Add `requireReview: { "enabled": true }` to require approval. Use `advisoryOnly: true` to report reviews without blocking and `requireDistinctProviderFrom` or `--builder-provider` to enforce a different provider on blocking reviews.

`@jordnlvr/agent-crew` or any CI system can supply receipts by mapping its completed runs to these fields. The gate reads JSON and applies the policy locally. A producer allowlist matches names in the receipts, so collect the policy and evidence through workflow steps you trust.

## GitHub Actions

Check out the PR head so the producers test the commit the gate will verify. Run your receipt-writing steps before the gate. If they return a failed check status, `if: ${{ !cancelled() }}` lets the gate report that evidence.

```yaml
on: pull_request
jobs:
  proof:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          ref: ${{ github.event.pull_request.head.sha }}

      # Run your check and review producers here and write their JSON to ./receipts.

      - uses: jordnlvr/pr-proof-gate@v0.1.1
        if: ${{ !cancelled() }}
        with:
          policy: ./proof-policy.json
          receipts: ./receipts
```

The action defaults to the PR head SHA (or `github.sha` on other events) and Node 22. Override them with `head` and `node-version`. It appends the Markdown to the job summary and uploads `pr-proof-report.html` as the `pr-proof-report` artifact when generated, including on a verification failure. Set `html-report` to choose another output path and `builder-provider` to supply the builder's provider.

### Trust boundary

PR Proof Gate checks that receipts are bound to the exact commit. It does not prove who wrote them. Receipts are plain JSON and are not signed. The gate accepts a receipt when its `headSha` matches HEAD, its `producer` string is on the policy's allowlist, it is recent enough, and it reports `pass`. Anything that can write to the receipts directory or edit the policy can satisfy the gate.

So the gate is only as strong as the workflow around it:

- **Protect `proof-policy.json`.** Read it from the base branch or a path covered by CODEOWNERS and branch protection. A PR must not be able to loosen its own policy.
- **Write receipts only from steps you trust.** Have CI or workflow steps create receipts from the real result of each run. Do not accept receipt files committed in the PR.
- **Keep privileged receipt generation away from untrusted code.** Fork PR code, including its tests, can write any file in the job it runs in. Run it without secrets. Build receipts in a separate job that never checks out or runs PR code (for example, a `workflow_run` job), and base them on the job's real result, such as its check run conclusion from the GitHub API, not on files the PR job left behind.
- **Treat `producer` as a label, not an identity.** `trustedProducers` matches names. It cannot tell a real `github-actions` receipt from a forged one.

## Agent skill

Copy [the skill](skills/pr-proof-gate/SKILL.md) into your Claude, Codex, or Gemini agent's skill directory for a pre-PR verification workflow.
