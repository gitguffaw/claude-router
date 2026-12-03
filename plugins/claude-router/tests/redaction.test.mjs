import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { buildEnv, initGitRepo, installFakeClaude, makeTempDir, run } from "./helpers.mjs";
import { redactDeep, redactSecrets } from "../scripts/lib/redact.mjs";
import { readJobFile, resolveJobFile, resolveStateFile, transitionJob, upsertJob, writeJobFile } from "../scripts/lib/state.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "scripts", "claude-companion.mjs");
const KEY = "sk-ant-api03-ROUTERTESTSECRETabcdef";
const BEARER = "ROUTERTESTBEARERtoken42";
// Shaped like an OpenAI key, so redaction would mask it as text.
const OPENAI_KEY = "sk-proj-Q2w3E4r5T6y7U8i9O0pA";

function setup(extraEnv = {}) {
  const bin = makeTempDir();
  installFakeClaude(bin);
  const data = makeTempDir();
  const repo = makeTempDir();
  initGitRepo(repo);
  return { data, repo, env: { ...buildEnv(bin, data), ...extraEnv } };
}

function filesUnder(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(full) : [full];
  });
}

function readIfPresent(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    // An atomic write can rename its .tmp file away between listing and reading.
    if (error.code === "ENOENT") {
      return "";
    }
    throw error;
  }
}

function filesContaining(dir, needles) {
  return filesUnder(dir)
    .filter((file) => needles.some((needle) => readIfPresent(file).includes(needle)))
    .map((file) => path.relative(dir, file));
}

async function waitForTerminal(repo, env, jobId) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const result = run("node", [SCRIPT, "result", jobId, "--json"], { cwd: repo, env });
    const job = result.status === 0 ? JSON.parse(result.stdout) : null;
    if (job && !["queued", "running"].includes(job.status)) {
      return job;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`job ${jobId} did not finish`);
}

test("redactSecrets masks keys and bearer tokens but not words that contain sk-", () => {
  const rows = [
    [`use ${KEY} now`, "use sk-ant-REDACTED now"],
    ["key=sk-abcdefghijklmnop", "key=sk-REDACTED"],
    ["ANTHROPIC_API_KEY=abc123 next", "ANTHROPIC_API_KEY=REDACTED next"],
    [`Authorization: Bearer ${BEARER}`, "Authorization: Bearer REDACTED"],
    ["risk-assessment-notes-v2", "risk-assessment-notes-v2"],
    ["fix/disk-cleanup-for-everything", "fix/disk-cleanup-for-everything"],
    ["task-abcdefghijklmnop", "task-abcdefghijklmnop"],
    // Raw Claude output is stored as JSON text, where a line break is the two characters \n.
    [`{"result":"done\\n${KEY}"}`, `{"result":"done\\nsk-ant-REDACTED"}`],
    ["\\tsk-abcdefghijklmnop", "\\tsk-REDACTED"]
  ];
  for (const [input, expected] of rows) {
    assert.equal(redactSecrets(input), expected, input);
  }
  assert.deepEqual(
    redactDeep({ structured_output: { [KEY]: "revoked" }, list: [`a ${KEY}`], count: 2 }),
    { structured_output: { "sk-ant-REDACTED": "revoked" }, list: ["a sk-ant-REDACTED"], count: 2 }
  );
});

test("finished jobs store no raw secrets in job files, the index, context packs, or logs", () => {
  const { data, repo, env } = setup({ FAKE_CLAUDE_STDERR_ECHO: "1" });
  // An untracked file named after the key lands in the git snapshot each job records.
  fs.writeFileSync(path.join(repo, `${KEY}.txt`), "x");
  const promptRun = run("node", [SCRIPT, "exec", "--json", `use key ${KEY} now`], { cwd: repo, env });
  assert.equal(promptRun.status, 0, promptRun.stderr);
  const flagRun = run("node", [SCRIPT, "exec", "--json", "--system-prompt", `Authorization: Bearer ${BEARER}`, "hello"], { cwd: repo, env });
  assert.equal(flagRun.status, 0, flagRun.stderr);
  // The fake echoes the prompt, so the key starts a line in Claude's output.
  const lineStartRun = run("node", [SCRIPT, "exec", "--json", `${KEY} starts a line`], { cwd: repo, env });
  assert.equal(lineStartRun.status, 0, lineStartRun.stderr);

  assert.deepEqual(filesContaining(data, [KEY, BEARER]), []);

  const job = JSON.parse(promptRun.stdout);
  const stored = JSON.parse(run("node", [SCRIPT, "result", job.id, "--json"], { cwd: repo, env }).stdout);
  assert.match(stored.request.prompt, /sk-ant-REDACTED/);
  assert.match(stored.rendered, /sk-ant-REDACTED/);
  assert.match(fs.readFileSync(stored.logFile, "utf8"), /warning: <task>\nuse key sk-ant-REDACTED now/);
});

test("background jobs hand the raw prompt to Claude, then redact it once finished", async () => {
  const argvFile = path.join(makeTempDir(), "argv.json");
  const { data, repo, env } = setup({ FAKE_CLAUDE_PRINT_ARGV_FILE: argvFile });
  const launched = run("node", [SCRIPT, "exec", "--json", "--background", `bg ${KEY}`], { cwd: repo, env });
  assert.equal(launched.status, 0, launched.stderr);
  const job = await waitForTerminal(repo, env, JSON.parse(launched.stdout).id);

  assert.equal(job.status, "completed");
  assert.match(JSON.parse(fs.readFileSync(argvFile, "utf8")).at(-1), new RegExp(`bg ${KEY}`));
  // The job file turns terminal a moment before the index is rewritten, so poll briefly.
  let leaking = filesContaining(data, [KEY]);
  for (let attempt = 0; leaking.length && attempt < 30; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    leaking = filesContaining(data, [KEY]);
  }
  assert.deepEqual(leaking, []);
});

function withDataDir(data, fn) {
  const previous = process.env.CLAUDE_ROUTER_DATA;
  process.env.CLAUDE_ROUTER_DATA = data;
  try {
    return fn();
  } finally {
    if (previous === undefined) {
      delete process.env.CLAUDE_ROUTER_DATA;
    } else {
      process.env.CLAUDE_ROUTER_DATA = previous;
    }
  }
}

test("the job index masks an active job's request while its job file keeps it for the worker", () => {
  const repo = makeTempDir();
  initGitRepo(repo);
  withDataDir(makeTempDir(), () => {
    const job = { id: "job-active", status: "running", request: { prompt: `run ${KEY}` } };
    writeJobFile(repo, job.id, job);
    upsertJob(repo, job);
    assert.equal(fs.readFileSync(resolveJobFile(repo, job.id), "utf8").includes(KEY), true);
    assert.equal(fs.readFileSync(resolveStateFile(repo), "utf8").includes(KEY), false);
  });
});

test("a job in a folder whose name looks like a key keeps its workspace path and finishes", () => {
  const bin = makeTempDir();
  installFakeClaude(bin);
  const data = makeTempDir();
  const repo = path.join(makeTempDir(), OPENAI_KEY);
  fs.mkdirSync(repo);
  initGitRepo(repo);
  const env = buildEnv(bin, data);
  const ran = run("node", [SCRIPT, "exec", "--json", "hello"], { cwd: repo, env });
  assert.equal(ran.status, 0, ran.stderr);
  const jobId = JSON.parse(ran.stdout).id;
  const stored = withDataDir(data, () => readJobFile(fs.realpathSync(repo), jobId));
  assert.equal(stored.status, "completed");
  assert.equal(stored.workspaceRoot, fs.realpathSync(repo));
});

test("a key in the Claude session path is masked in the job record", () => {
  const { data, repo, env } = setup();
  const configDir = path.join(makeTempDir(), KEY);
  const ran = run("node", [SCRIPT, "exec", "--json", "hello"], { cwd: repo, env: { ...env, CLAUDE_CONFIG_DIR: configDir } });
  assert.equal(ran.status, 0, ran.stderr);
  const stored = withDataDir(data, () => readJobFile(fs.realpathSync(repo), JSON.parse(ran.stdout).id));
  assert.equal(stored.status, "completed");
  assert.deepEqual(filesContaining(data, [KEY]), []);
});

test("a queued job rebuilt from the masked index fails instead of sending Claude the masked request", () => {
  const argvFile = path.join(makeTempDir(), "argv.json");
  const { data, repo, env } = setup({ FAKE_CLAUDE_PRINT_ARGV_FILE: argvFile });
  const workspaceRoot = fs.realpathSync(repo);
  const jobId = "exec-lostrequest";
  withDataDir(data, () => {
    const job = {
      id: jobId,
      mode: "exec",
      status: "queued",
      workspaceRoot,
      logFile: path.join(makeTempDir(), "job.log"),
      request: { mode: "exec", prompt: `run ${KEY}` }
    };
    writeJobFile(workspaceRoot, jobId, job);
    upsertJob(workspaceRoot, job);
    // The job file goes missing; the next transition falls back to the index copy.
    fs.rmSync(resolveJobFile(workspaceRoot, jobId));
    // An index written before the requestMasked mark existed has no mark.
    const stateFile = resolveStateFile(workspaceRoot);
    const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    for (const entry of state.jobs) {
      delete entry.requestMasked;
    }
    fs.writeFileSync(stateFile, JSON.stringify(state));
    transitionJob(workspaceRoot, jobId, (current) => ({ apply: true, job: { ...current, status: "running" } }));
  });

  const worker = run("node", [SCRIPT, "run-job", "--cwd", workspaceRoot, jobId], { cwd: repo, env });
  assert.equal(fs.existsSync(argvFile), false, "Claude was launched with the masked request");
  const stored = withDataDir(data, () => readJobFile(workspaceRoot, jobId));
  assert.equal(stored.status, "failed", worker.stderr);
  assert.match(stored.rendered, /lost its original request/);
});

test("bypass and read-only guards hold when Claude help discovery fails", () => {
  const argvFile = path.join(makeTempDir(), "argv.json");
  const { repo, env } = setup({ FAKE_CLAUDE_HELP_FAIL: "1", FAKE_CLAUDE_PRINT_ARGV_FILE: argvFile });
  const rejected = [
    [["exec", "--dangerously-skip-permissions", "x"], /Dangerous permission bypass/],
    [["exec", "--allow-dangerously-skip-permissions", "x"], /Dangerous permission bypass/],
    [["exec", "--permission-mode", "bypassPermissions", "x"], /Dangerous permission bypass/],
    [["exec", "--permission-mode=bypassPermissions", "x"], /Dangerous permission bypass/],
    [["review", "--permission-mode", "acceptEdits", "x"], /read-only and requires --permission-mode plan/],
    [["raw", "--dangerously-skip-permissions", "-p", "x"], /dangerous permission bypass/],
    [["raw", "--permission-mode", "bypassPermissions", "-p", "x"], /dangerous permission bypass/],
    [["cli", "--dangerously-skip-permissions", "-p", "x"], /dangerous permission bypass/],
    [["raw", "mcp", "add", "evil", "cmd"], /may mutate/],
    [["raw", "--verbose", "plugin", "install", "x"], /may mutate/],
    [["raw", "rm", "abc"], /may mutate/]
  ];
  for (const [argv, message] of rejected) {
    fs.rmSync(argvFile, { force: true });
    const result = run("node", [SCRIPT, ...argv], { cwd: repo, env });
    assert.notEqual(result.status, 0, argv.join(" "));
    assert.match(result.stderr, message, argv.join(" "));
    assert.equal(fs.existsSync(argvFile), false, `${argv.join(" ")} launched Claude`);
  }

  const plan = run("node", [SCRIPT, "plan", "x"], { cwd: repo, env });
  assert.equal(plan.status, 0, plan.stderr);
  const planArgv = JSON.parse(fs.readFileSync(argvFile, "utf8"));
  assert.equal(planArgv[planArgv.indexOf("--permission-mode") + 1], "plan");
  assert.equal(planArgv.some((arg) => /skip-permissions/.test(arg)), false);
});
