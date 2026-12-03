// Secret masking for everything Claude Router writes to disk: job logs, job
// records, the job index, and context packs. Live output to the caller is not
// masked; only what persists after the call returns.

// A key must start at a token boundary, so words such as "risk-assessment-notes"
// or "task-abcdefghijklmnop" are left alone. A JSON escape such as \n, \r, or \t
// also counts as a boundary, because raw Claude output is stored as JSON text
// and a key at the start of a line follows the literal letter "n".
const BOUNDARY = "(?:(?<=\\\\[nrt])|(?<![A-Za-z0-9_-]))";
const ANTHROPIC_KEY = new RegExp(`${BOUNDARY}sk-ant-[A-Za-z0-9_-]{8,}`, "g");
// Skip keys the Anthropic pass already masked, so they stay "sk-ant-REDACTED".
const GENERIC_KEY = new RegExp(`${BOUNDARY}sk-(?!ant-REDACTED)[A-Za-z0-9_-]{12,}`, "g");

export function redactSecrets(value) {
  return String(value ?? "")
    .replace(/(ANTHROPIC_API_KEY=)[^\s]+/g, "$1REDACTED")
    .replace(/(OPENAI_API_KEY=)[^\s]+/g, "$1REDACTED")
    .replace(/(Authorization:\s*Bearer\s+)[^\s]+/gi, "$1REDACTED")
    .replace(ANTHROPIC_KEY, "sk-ant-REDACTED")
    .replace(GENERIC_KEY, "sk-REDACTED");
}

/** Mask every string, and every object key, inside plain objects and arrays; other values pass through. */
export function redactDeep(value) {
  if (typeof value === "string") {
    return redactSecrets(value);
  }
  if (Array.isArray(value)) {
    return value.map(redactDeep);
  }
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [redactSecrets(key), redactDeep(entry)]));
  }
  return value;
}

// Fields the router reads back to find and run a job. They are written as-is:
// masking a workspace path that happens to look like a key would point later
// writes at a workspace that does not exist. Everything else is masked.
const OPERATIONAL_FIELDS = new Set(["id", "workspaceRoot", "logFile"]);

function redactJobField(key, entry) {
  return OPERATIONAL_FIELDS.has(key) ? entry : redactDeep(entry);
}

/**
 * Mask a job record before it is written. The per-job file keeps `request` raw
 * while the job is active (pass its active statuses), because the background
 * worker launches Claude from that copy; once the job leaves an active status
 * the request is masked too. The index is never a launch source, so it passes no
 * statuses and always stores the masked request.
 *
 * A masked request is marked `requestMasked`. A job rebuilt from the index is
 * always marked too (see state.mjs), so the worker fails it instead of sending
 * Claude the masked prompt.
 */
export function redactJobForStorage(job, activeStatuses = new Set()) {
  if (!job || typeof job !== "object") {
    return job;
  }
  const keepRequest = activeStatuses.has(job.status);
  const stored = Object.fromEntries(
    Object.entries(job).map(([key, entry]) => [key, key === "request" && keepRequest ? entry : redactJobField(key, entry)])
  );
  if ("request" in job && !keepRequest) {
    stored.requestMasked = true;
  }
  return stored;
}
