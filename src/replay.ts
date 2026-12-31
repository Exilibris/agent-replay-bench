import { spawn } from "node:child_process";
import { closeSync, openSync, rmSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config, Task } from "./config.ts";
import type { Tests } from "./judge.ts";
import { runTests } from "./vitest.ts";

type Options = { cwd: string; minutes?: number; input?: string; env?: NodeJS.ProcessEnv };
/** `problem` is null only when the command ended by itself with exit code 0. */
type End = { problem: string | null; timedOut: boolean; out: string };
export type Run = (command: string[], options: Options) => Promise<End>;
type Git = (...args: string[]) => Promise<string>;

/** What a solver may use. An agent gets only the work tree and the prompt. */
export type Desk = { work: string; prompt: string; fix: string; run: Run; git: Git; fetch: (commit: string) => Promise<string> };
export type Solver = (desk: Desk) => Promise<{ problem: string | null; timedOut: boolean }>;

export type Replay = {
  tests: Tests | "time limit" | null; // "time limit": they did not finish; null: `reason` says why there is no verdict
  reason: string | null;
  solverTimedOut: boolean;
  patch: string | null; // what the solver changed, or null when its files could not be read
};

const done = { problem: null, timedOut: false };
export const emptyAnswer: Solver = async () => done;
export const rightAnswer: Solver = async ({ fix, git, fetch }) => {
  await fetch(fix);
  await git("read-tree", "-u", "--reset", fix);
  return done;
};
export const agent = (command: string, minutes: number): Solver => ({ run, work, prompt }) =>
  run(["sh", "-c", command], { cwd: work, minutes, input: prompt });

const [groups, folders] = [new Set<number>(), new Set<string>()];

function killGroup(leader: number) {
  try { process.kill(-leader, "SIGKILL"); } catch { /* every process of the group has ended */ }
}

/** Child processes have their own groups, so Ctrl-C does not reach them without this. */
export function cleanUpOnSignal() {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.once(signal, () => {
      groups.forEach(killGroup);
      for (const folder of folders) rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
      process.exit(130);
    });
  }
}

const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
/** No user config, and no `GIT_DIR` from a hook that started the benchmark. */
export const gitEnv = { ...cleanEnv, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const gitCommand = ["git", "--literal-pathspecs", ...["hooksPath", "excludesFile", "attributesFile"].flatMap((key) => ["-c", `core.${key}=/dev/null`])];

/** Output goes to files, so a forgotten background process cannot keep a pipe open and block the benchmark. */
function runner(root: string): Run {
  let count = 0;
  return async (command, { cwd, minutes, input = "", env = cleanEnv }) => {
    const log = join(root, `log-${count++}`);
    const outputs = [openSync(`${log}.out`, "w"), openSync(`${log}.err`, "w")] as const;
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    const failure = await new Promise<string | null>((resolve) => {
      const child = spawn(command[0]!, command.slice(1), { cwd, env, detached: true, stdio: ["pipe", ...outputs] });
      const leader = child.pid;
      child.on("error", (error) => resolve(`could not start: ${error.message}`));
      child.on("exit", (code, signal) => {
        killGroup(leader!); // whatever it left running must not touch the files any more
        groups.delete(leader!);
        resolve(code === 0 ? null : signal ? `killed by ${signal}` : `exit code ${code}`);
      });
      child.stdin!.on("error", () => {}); // the command may end without reading its input
      child.stdin!.end(input);
      if (leader === undefined) return;
      groups.add(leader);
      if (minutes) timer = setTimeout(() => ((timedOut = true), killGroup(leader)), minutes * 60_000);
    });
    clearTimeout(timer);
    outputs.forEach(closeSync);
    const lastLine = (await readFile(`${log}.err`, "utf8")).trim().split("\n").at(-1)!.slice(0, 200);
    const problem = timedOut ? "time limit" : failure && lastLine ? `${failure}: ${lastLine}` : failure;
    return { problem, timedOut, out: await readFile(`${log}.out`, "utf8") };
  };
}

/** Puts the code back to the state before the fix, lets `solver` work, and runs the tests of the fix on what it left. */
export async function replay(config: Config, task: Task, solver: Solver): Promise<Replay> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "replay-")));
  folders.add(root);
  const run = runner(root);
  const [store, work, grade] = [join(root, "store"), join(root, "work"), join(root, "grade")];
  const gitIn = (cwd: string, ...options: string[]): Git => async (...args) => {
    const { problem, out } = await run([...gitCommand, ...options, ...args], { cwd, env: gitEnv });
    if (problem) throw new Error(`git ${args[0]}: ${problem}`);
    return out;
  };
  // Both folders are named, so a deleted `.git` file cannot send git to some other repository.
  const inTree = (tree: string, name: string) => gitIn(tree, `--git-dir=${store}/worktrees/${name}`, `--work-tree=${tree}`);
  const [source, inStore] = [gitIn(root, "-C", config.source), gitIn(root, `--git-dir=${store}`)];
  const [inWork, inGrade] = [inTree(work, "work"), inTree(grade, "grade")];
  const fetch = (id: string) => inStore("fetch", "--quiet", "--depth=1", "--no-tags", "--no-write-fetch-head", config.source, id);
  const setUp = async (cwd: string) => {
    if (config.setup === null) return;
    const { problem } = await run(["sh", "-c", config.setup], { cwd, minutes: config.minutes.tests });
    if (problem) throw new Error(`setup failed: ${problem}`);
  };
  const result: Replay = { tests: null, reason: null, solverTimedOut: false, patch: null };

  try {
    const commit = async (name: string) => (await source("rev-parse", "--verify", "--end-of-options", name)).trim();
    const [fix, base] = [await commit(`${task.fix}^{commit}`), await commit(`${task.fix}^1`)];
    await gitIn(root)("init", "--quiet", "--bare", store);
    await fetch(base);
    await inStore("worktree", "add", "--quiet", "--detach", work, base);
    await setUp(work);

    const solved = await solver({ work, prompt: task.prompt, fix, run, git: inWork, fetch });
    result.solverTimedOut = solved.timedOut;
    if (!solved.timedOut) result.reason = solved.problem;
    await rm(join(store, "worktrees", "work", "index.lock"), { force: true }); // left by a git that was killed
    await inWork("add", "--all");
    const files = (await inWork("write-tree")).trim();
    result.patch = await inStore("diff-tree", "-p", "--binary", base, files);
    if (result.reason) return result;

    await inStore("worktree", "add", "--quiet", "--detach", grade, base);
    await inGrade("read-tree", "-u", "--reset", files);
    // The fix enters the store only now. Its tests and config replace whatever the solver did to them.
    await fetch(fix);
    await inGrade("rm", "-r", "--force", "--quiet", "--ignore-unmatch", "--", ...config.protected);
    const found = await inGrade("ls-tree", "-z", "--name-only", fix, "--", ...config.protected);
    if (found) await inGrade("checkout", "--quiet", fix, "--", ...found.split("\0").filter(Boolean));
    await setUp(grade);
    result.tests = await runTests(run, grade, join(root, "report.json"), config.minutes.tests);
  } catch (error) {
    result.reason ??= error instanceof Error ? error.message : String(error);
  } finally {
    // A folder that cannot be removed must not cost a verdict that is already paid for.
    await rm(root, { recursive: true, force: true, maxRetries: 5 }).catch(() => console.error(`Could not remove ${root}`));
    folders.delete(root);
  }
  return result;
}
