import { appendFileSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { NoResult, runBench, type Bench, type Row } from "./bench.ts";
import { parseConfig, type Config } from "./config.ts";
import { cleanUpOnSignal } from "./replay.ts";

const dollars = (usd: number) => `$${Math.ceil(usd)}`;
const round = (usd: number) => Number(usd.toFixed(6)); // for a computer, 3 × 0.1 is a little more than 0.3

/** Prints the most this can cost. Returns false when the caller has not agreed to that much. */
function costIsAccepted({ tasks, agents }: Config, maxUsd: number): boolean {
  const caps = agents.map((agent) => round(tasks.length * agent.maxUsdPerRun));
  const total = round(caps.reduce((sum, cap) => sum + cap, 0));
  console.log(`${tasks.length} tasks × ${agents.length} agents, at most ${dollars(total)}`);
  agents.forEach((agent, i) => console.log(`  ${agent.name}: at most ${dollars(caps[i]!)}`));
  console.log("These caps are the word of the config's author. This program cannot see spending: the agent's command must enforce its cap.");
  if (total === 0 || maxUsd >= total) return true;
  console.error(`Nothing was started. To agree to this cost, add --max-usd ${Math.ceil(total)}`);
  return false;
}

const explain = ({ verdict, reason, lists }: Row) =>
  verdict === null || !lists
    ? [`${verdict ?? "no verdict"}: ${reason}`]
    : [...lists.missed.map((test) => `still red: ${test}`), ...lists.broke.map((test) => `broke: ${test}`)];

/** The table, the reason for every fail and gap, and the old red tests. */
export function show({ tasks, agents }: Config, { controls, rows }: Bench): string {
  const cell = ({ verdict, timeLimit }: Row) => (verdict ?? "—") + (verdict && timeLimit ? " (time limit)" : "");
  const graded = rows.filter((row) => row.verdict !== null);
  const score = (name: string) => {
    const own = graded.filter((row) => row.agent === name);
    return own.length === 0 ? "—" : `${own.filter((row) => row.verdict === "pass").length} of ${own.length}`;
  };
  const table = [
    ["", ...agents.map((agent) => agent.name)],
    ...tasks.map((task) => [task.id, ...rows.filter((row) => row.task === task.id).map(cell)]),
    ["score", ...agents.map((agent) => score(agent.name))],
  ];
  const widths = table[0]!.map((_, column) => Math.max(...table.map((line) => line[column]!.length)));
  const oldRed = new Set(rows.flatMap((row) => row.lists?.oldRed ?? []));
  return [
    `Controls: right answer ${controls.right} of ${tasks.length}, empty answer ${controls.empty} of ${tasks.length}`,
    `${graded.length < rows.length ? "PARTIAL: " : ""}${graded.length} of ${rows.length} runs gave a verdict\n`,
    ...table.map((line) => line.map((text, column) => text.padEnd(widths[column]!)).join("  ").trimEnd()),
    "",
    ...rows.flatMap((row) => explain(row).map((line) => `${row.agent}, ${row.task}: ${line}`)),
    ...[...oldRed].map((test) => `red before and after, not counted: ${test}`),
  ].join("\n");
}

async function main(): Promise<number> {
  let config: Config, maxUsd: number;
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { "max-usd": { type: "string" } } });
    if (positionals.length !== 1) throw new Error("Usage: npm run bench -- <config.json> [--max-usd <n>]");
    maxUsd = Number(values["max-usd"]); // not given or not a number: NaN, which covers no cost above 0
    const path = resolve(positionals[0]!);
    config = parseConfig(JSON.parse(readFileSync(path, "utf8")), dirname(path));
  } catch (error) {
    console.error((error as Error).message);
    return 2;
  }
  if (!costIsAccepted(config, maxUsd)) return 2;

  cleanUpOnSignal();
  mkdirSync(".state", { recursive: true });
  const log = join(".state", `${new Date().toISOString().replaceAll(":", "-")}.jsonl`);
  try {
    const bench = await runBench(config, (row) => appendFileSync(log, `${JSON.stringify(row)}\n`));
    console.log(`\n${show(config, bench)}\n\nLog: ${log}`);
    return bench.rows.every((row) => row.verdict !== null) ? 0 : 1;
  } catch (error) {
    if (!(error instanceof NoResult)) throw error;
    console.error(`No result. ${error.message}`);
    return 1;
  }
}

if (realpathSync(process.argv[1]!) === import.meta.filename) process.exitCode = await main();
