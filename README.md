# PR Proof Gate

Tests passed on commit `a1b2c3d`. Then an agent amended one line to commit `f9e8d7c` and merged on stale green checks.

PR Proof Gate compares each required check and review receipt with the commit you intend to merge. The report shows the SHA that ran, the SHA you asked for, and which producer supplied the evidence.

```text
Before rerun                                          After rerun on f9e8d7c
FAIL · HEAD f9e8d7c · 0/1 required checks passed        PASS · HEAD f9e8d7c · 1/1 required checks passed
- [stale-sha] test · expected HEAD f9e8d7c, receipt a1b2c3d · receipts/test.json
```

The rerun produces a new `test` receipt for `f9e8d7c`. The HTML and Markdown reports show both full SHAs when they differ.

## Run it

With Node.js 22 or later, run this from the checkout containing your policy and receipts.

```sh
npx --yes @jordnlvr/pr-proof-gate@0.1.0 verify --head HEAD --policy ./proof-policy.json --receipts ./receipts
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

      - uses: jordnlvr/pr-proof-gate@v0.1.0
        if: ${{ !cancelled() }}
        with:
          policy: ./proof-policy.json
          receipts: ./receipts
```

The action defaults to the PR head SHA (or `github.sha` on other events) and Node 22. Override them with `head` and `node-version`. It appends the Markdown to the job summary and uploads `pr-proof-report.html` as the `pr-proof-report` artifact when generated, including on a verification failure. Set `html-report` to choose another output path and `builder-provider` to supply the builder's provider.

## Agent skill

Copy [the skill](skills/pr-proof-gate/SKILL.md) into your Claude, Codex, or Gemini agent's skill directory for a pre-PR verification workflow.
