import type { VerificationResult } from "./types.js";

const entities: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => entities[char]);
}

function statusPill(status: "pass" | "warn" | "fail"): string {
  const tone = status === "pass" ? "pass" : status === "warn" ? "warn" : "fail";
  return `<span class="status ${tone}">${tone.toUpperCase()}</span>`;
}

function reasonList(reasons: VerificationResult["checks"][number]["reasons"]): string {
  if (!reasons.length) return "";
  const items = reasons.map(({ code, message }) => `<li><code>[${escapeHtml(code)}]</code> ${escapeHtml(message)}</li>`);
  return `<ul class="reasons">${items.join("")}</ul>`;
}

export function renderHtmlReport(result: VerificationResult): string {
  const { status, headSha, policyName, verifiedAt, summary, checks, reviews, staleReceipts, invalidFiles } = result;
  const verdict = status === "PASS" ? "pass" : "fail";
  const staleRows = staleReceipts.map(({ name, filePath, kind, expectedSha, receiptSha }) => `
    <article class="stale-row">
      <h3>${escapeHtml(name)} <span class="kind">${escapeHtml(kind)}</span></h3>
      <dl class="comparison">
        <div><dt>Expected HEAD</dt><dd><code>${escapeHtml(expectedSha)}</code></dd></div>
        <div class="mismatch"><dt>Receipt SHA</dt><dd><code>${escapeHtml(receiptSha)}</code></dd></div>
      </dl>
      <p class="path"><code>${escapeHtml(filePath)}</code></p>
    </article>`).join("");

  const checkRows = checks.map(({ ruleName, status: checkStatus, receipt, reasons }) => {
    const observed = receipt ? escapeHtml(receipt.status) : "—";
    const producer = receipt ? escapeHtml(receipt.producer) : "—";
    const duration = receipt?.durationMs === undefined ? "—" : `${receipt.durationMs} ms`;
    const exit = receipt?.exitCode ?? "—";
    return `
    <article class="entry">
      <div class="entry-heading"><h3>${escapeHtml(ruleName)}</h3>${statusPill(checkStatus)}</div>
      <dl class="facts">
        <div><dt>Producer</dt><dd>${producer}</dd></div>
        <div><dt>Receipt status</dt><dd>${observed}</dd></div>
        <div><dt>Duration</dt><dd>${duration}</dd></div>
        <div><dt>Exit code</dt><dd><code>${exit}</code></dd></div>
      </dl>
      ${reasonList(reasons)}
    </article>`;
  }).join("");

  const reviewRows = reviews.map(({ receipt, status: reviewStatus, advisory, shaMatches, trustedProducer, reasons }) => {
    const provider = [receipt.provider, receipt.model].filter(Boolean).join(" / ") || "—";
    const findings = receipt.findings?.map(({ severity, location, message }) =>
      `<li><strong>${escapeHtml(severity)}</strong>${location ? ` <code>${escapeHtml(location)}</code>` : ""} · ${escapeHtml(message)}</li>`).join("");
    return `
    <article class="entry">
      <div class="entry-heading"><h3>${escapeHtml(receipt.reviewer)} <span class="kind">${advisory ? "Advisory" : "Blocking"}</span></h3>${statusPill(reviewStatus)}</div>
      <dl class="facts">
        <div><dt>Provider / model</dt><dd>${escapeHtml(provider)}</dd></div>
        <div><dt>Verdict</dt><dd>${escapeHtml(receipt.verdict)}</dd></div>
        <div><dt>Producer</dt><dd>${escapeHtml(receipt.producer)}${trustedProducer ? "" : " (untrusted)"}</dd></div>
        <div><dt>Receipt SHA</dt><dd>${shaMatches ? "Match" : "Mismatch"}</dd></div>
      </dl>
      ${receipt.summary ? `<p>${escapeHtml(receipt.summary)}</p>` : ""}
      ${reasonList(reasons)}
      ${findings ? `<ul class="reasons">${findings}</ul>` : ""}
    </article>`;
  }).join("");

  const invalidRows = invalidFiles.map(({ filePath, message }) =>
    `<li><code>${escapeHtml(filePath)}</code><p>${escapeHtml(message)}</p></li>`).join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${verdict.toUpperCase()} · PR proof report</title>
<style>
  :root {
    color-scheme: light dark;
    --page: #eef0ec;
    --surface: #f9faf7;
    --recessed: #e8ede7;
    --ink: #17241f;
    --muted: #495953;
    --line: #c9d2c9;
    --strong-line: #6d8076;
    --pass: #185533;
    --pass-bg: #e1efdf;
    --fail: #8d2924;
    --fail-bg: #f8e5e0;
    --warn: #72440e;
    --warn-bg: #f7edda;
    --mono: ui-monospace, "Cascadia Mono", "SFMono-Regular", Consolas, monospace;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --page: #141c1a;
      --surface: #1d2723;
      --recessed: #25322c;
      --ink: #e7eee8;
      --muted: #b7c8be;
      --line: #405248;
      --strong-line: #80998b;
      --pass: #b4e7b6;
      --pass-bg: #263d2e;
      --fail: #ffc4ba;
      --fail-bg: #482d2b;
      --warn: #f4d396;
      --warn-bg: #3d3526;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--page);
    color: var(--ink);
    font: 1rem/1.5 system-ui, sans-serif;
    overflow-wrap: anywhere;
  }
  main { width: min(100% - 2rem, 64rem); margin: clamp(1.25rem, 5vw, 4rem) auto; }
  h1, h2, h3, p, dl, dd { margin: 0; }
  h1 { font-size: clamp(1.525rem, 4vw, 2.5rem); line-height: 1.12; letter-spacing: -.035em; }
  h2 { font-size: 1.25rem; letter-spacing: -.02em; }
  h3 { font-size: 1rem; }
  code, .status, dt, .kind, .metadata { font-family: var(--mono); }
  code { font-size: .875rem; }
  header { border-block: 1px solid var(--strong-line); padding: 1.25rem 0; }
  .entry-heading { display: flex; align-items: baseline; justify-content: space-between; gap: .75rem; }
  .entry-heading > :first-child { min-width: 0; }
  .status {
    flex: none;
    border: 1px solid currentColor;
    border-radius: .2rem;
    padding: .15rem .55rem;
    font-size: .875rem;
    font-weight: 700;
    letter-spacing: .06em;
  }
  .pass { color: var(--pass); background: var(--pass-bg); }
  .fail, .mismatch { color: var(--fail); background: var(--fail-bg); }
  .warn { color: var(--warn); background: var(--warn-bg); }
  .metadata { margin-top: .5rem; color: var(--muted); font-size: .875rem; }
  .target { margin-top: .875rem; }
  .target code { display: inline-block; padding: .25rem .55rem; background: var(--recessed); }
  .target strong { font-weight: 750; }
  section { margin-top: 1.75rem; }
  section > h2 { margin-bottom: .65rem; }
  section > p { color: var(--muted); margin-bottom: .65rem; }
  .stale-row, .entry, .invalid {
    padding: 1rem;
    background: var(--surface);
    border: 1px solid var(--line);
  }
  .stale-row + .stale-row, .entry + .entry { border-top: 0; }
  .kind { color: var(--muted); font-size: .75rem; font-weight: 500; }
  .comparison, .facts { display: grid; gap: .5rem; margin-top: .65rem; }
  .comparison { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .comparison > div { background: var(--recessed); padding: .55rem .65rem; }
  .comparison > .mismatch { background: var(--fail-bg); }
  .comparison .mismatch dt { color: inherit; }
  .comparison code { font-weight: 700; }
  dt { color: var(--muted); font-size: .75rem; font-weight: 600; }
  .path { color: var(--muted); margin-top: .55rem; }
  .facts { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .facts dd { font-size: .875rem; }
  .entry p { margin-top: .65rem; }
  .reasons { margin: .65rem 0 0; padding-inline-start: 1.25rem; }
  .reasons li + li, .invalid li + li { margin-top: .4rem; }
  .invalid { margin: 0; padding-inline-start: 2rem; }
  .invalid p { margin-top: .15rem; }
  @media (max-width: 40rem) {
    .facts { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .stale-row, .entry { padding: .75rem; }
  }
</style>
</head>
<body>
<main>
  <header>
    <div class="entry-heading"><h1>PR proof report</h1>${statusPill(verdict)}</div>
    <p class="metadata">${escapeHtml(policyName)} · ${summary.requiredPassed}/${summary.requiredTotal} required checks passed</p>
    <dl class="target"><dt>Target HEAD</dt><dd><code><strong>${escapeHtml(headSha.slice(0, 7))}</strong>${escapeHtml(headSha.slice(7))}</code></dd></dl>
    <p class="metadata">Verified ${escapeHtml(verifiedAt)}</p>
  </header>
  ${staleRows ? `<section aria-labelledby="stale"><h2 id="stale">Stale commit receipts</h2><p>The recorded SHA differs from the target HEAD.</p>${staleRows}</section>` : ""}
  <section aria-labelledby="checks"><h2 id="checks">Required checks</h2>${checkRows || "<p>No required checks evaluated.</p>"}</section>
  <section aria-labelledby="reviews"><h2 id="reviews">Reviews</h2>
    ${summary.reviewsBlockingFailed ? `<p>Blocking review failures · ${summary.reviewsBlockingFailed}</p>` : ""}
    ${reviewRows || "<p>No review receipts.</p>"}
  </section>
  ${invalidRows ? `<section aria-labelledby="invalid"><h2 id="invalid">Invalid receipt files</h2><ul class="invalid">${invalidRows}</ul></section>` : ""}
</main>
</body>
</html>
`;
}
