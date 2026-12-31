import type { Config, Task } from "./config.ts";
import { judge, type Judgement, type Tests } from "./judge.ts";
import { agent, emptyAnswer, replay, rightAnswer, type Solver } from "./replay.ts";

export type Row = {
  task: string;
  agent: string;
  verdict: "pass" | "fail" | null; // null: no verdict, and `reason` says why
  reason: string | null;
  timeLimit: boolean; // the agent was stopped at its time limit and graded on the files it left
  lists: Judgement | null; // null when there was no test report to compare
  patch: string | null;
};
/** How many tasks each control passed: all for the right answer and none for the empty one, or there is no result. */
export type Bench = { controls: { right: number; empty: number }; rows: Row[] };

/** The benchmark could not prove itself, so it says nothing about any agent. */
export class NoResult extends Error {}

const testsTimedOut = "the tests hit their time limit";

async function control(config: Config, task: Task, name: string, solver: Solver): Promise<Tests> {
  const { tests, reason } = await replay(config, task, solver);
  if (tests !== null && tests !== "time limit") return tests;
  throw new NoResult(`${task.id}: "${name}" could not be graded: ${reason ?? testsTimedOut}`);
}

function check(task: Task, name: string, wrong: Record<string, string[]>) {
  const lines = Object.entries(wrong).flatMap(([what, tests]) => tests.map((test) => `\n  ${what}: ${test}`));
  if (lines.length > 0) throw new NoResult(`${task.id}: wrong control "${name}"${lines.join("")}`);
}

/** Runs both controls on every task and then, only if all of them are right, every agent on every task. */
export async function runBench(config: Config, onRow: (row: Row) => void = () => {}): Promise<Bench> {
  const controls = { right: 0, empty: 0 };
  const befores = new Map<Task, Tests>();
  for (const task of config.tasks) {
    const before = await control(config, task, "before", emptyAnswer);
    const right = judge(before, await control(config, task, "right answer", rightAnswer), task.targets);
    check(task, "right answer", { "still red": right.missed, broke: right.broke, "turned green but is not a target": right.extra });
    const empty = judge(before, await control(config, task, "empty answer", emptyAnswer), task.targets);
    const alreadyGreen = task.targets.filter((name) => !empty.missed.includes(name));
    check(task, "empty answer", { "already green": alreadyGreen, "unstable, now red": empty.broke, "unstable, now green": empty.extra });
    controls.right += Number(right.pass);
    controls.empty += Number(empty.pass);
    befores.set(task, before);
  }

  const rows: Row[] = [];
  for (const [task, before] of befores) {
    for (const { name, command } of config.agents) {
      const { tests, reason, solverTimedOut, patch } = await replay(config, task, agent(command, config.minutes.agent));
      const lists = tests && tests !== "time limit" ? judge(before, tests, task.targets) : null;
      // Both controls finished within the same limit, so tests that hang are the agent's doing: a fail.
      const verdict = tests === null ? null : lists?.pass ? "pass" : "fail";
      const why = tests === "time limit" ? testsTimedOut : reason;
      const row: Row = { task: task.id, agent: name, verdict, reason: why, timeLimit: solverTimedOut, lists, patch };
      rows.push(row);
      onRow(row);
    }
  }
  return { controls, rows };
}
