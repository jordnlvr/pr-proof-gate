---
name: pr-proof-gate
description: Verify commit-bound check and review receipts before opening or merging a pull request, including after an amend, rebase, or force-push.
---

# Verify the PR commit

1. Identify the exact SHA you intend to open or merge. Use `git rev-parse HEAD` for your local tip, or the PR head SHA when verifying a remote PR. Check that the local tip and remote PR head agree when both matter.
2. Read `proof-policy.json` for required checks, accepted producers, receipt age limits, and blocking review rules. Run each required check on the target commit and collect its version 1 JSON receipt in `./receipts`. A receipt's `headSha` must identify the commit the producer actually checked.
3. If the policy requires independent review, get a review receipt on the same SHA from an allowed producer. When a distinct provider is required, use a reviewer from a different provider. Pass your builder provider with `--builder-provider <provider>` if it is supplied by the workflow.
4. Run the gate from the repository root using Node.js 22 or newer.

   ```sh
   npx --yes @jordnlvr/pr-proof-gate@0.1.0 verify --head HEAD --policy ./proof-policy.json --receipts ./receipts
   ```

   Replace `HEAD` with the exact PR head SHA for a remote PR.
5. On exit `1`, read the failure codes. For `[stale-sha]`, rerun the affected check or review on the reported target HEAD and replace the old receipt with the producer's new one. Preserve the producer's recorded SHA, outcome, and time. On exit `2`, correct the command, policy, or input path. Rerun verification after the correction.
6. Proceed on exit `0` for that same SHA. An amend or rebase changes the target and requires fresh receipts. Use `--md pr-proof-report.md` to attach the evidence to a PR or `--step-summary` to append it in GitHub Actions.
