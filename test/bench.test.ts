import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, expect, it } from "vitest";
import { quote, writeHistory } from "../demo/history.ts";
import { runBench } from "../src/bench.ts";
import type { Config } from "../src/config.ts";
import { replay } from "../src/replay.ts";

let folder: string, demo: Config, steady: string;
const inFolder = (name: string) => join(folder, name);
beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "bench-test-"));
  mkdirSync(inFolder("repo"));
  demo = writeHistory(inFolder("repo"));
  steady = demo.agents[0]!.command;
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** A config with one task of the demo and the given agent commands. */
const only = (index: number, commands: Record<string, string>, targets = demo.tasks[index]!.targets): Config => ({
  ...demo,
  tasks: [{ ...demo.tasks[index]!, targets }],
  agents: Object.entries(commands).map(([name, command]) => ({ name, command, maxUsdPerRun: 0 })),
});

it.concurrent("A2: the agent gets the buggy code and no trace of the fix or of older commits", async () => {
  const task = demo.tasks[1]!;
  const seen = await replay(demo, task, async ({ work }) => {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: work, encoding: "utf8", stdio: "pipe" });
    expect(readFileSync(join(work, "src/shorten.ts"), "utf8")).toContain("slice(0, max) ");
    expect(git("cat-file", "-t", "HEAD")).toBe("commit\n");
    expect(() => git("cat-file", "-e", task.fix)).toThrow();
    expect(git("log", "--all", "--oneline").trim().split("\n")).toHaveLength(1);
    return { problem: null, timedOut: false };
  });
  expect(seen.reason).toBeNull();
});

const [empty, spaces, green] = ["finds no word in empty text", "ignores extra spaces", "counts words"];
it.concurrent.each([
  ["A3: the fix leaves a target red", "right answer", [empty, spaces, "never"], "never"],
  ["A3: a target is not declared", "right answer", [empty], spaces],
  ["A4: a target is already green", "empty answer", [empty, spaces, green], green],
])("%s: no result, and no agent starts", async (_, control, titles, wrong) => {
  const test = (title: string) => `test/countWords.test.ts > countWords > ${title}`;
  const marker = inFolder(`started ${wrong}`);
  const config = only(2, { marker: `touch ${quote(marker)}` }, titles.map(test));
  const failure = await runBench(config).then(() => "no error", (error: Error) => error.message);
  expect(failure).toContain(`count-words: wrong control "${control}"`);
  expect(failure).toContain(test(wrong));
  expect(existsSync(marker)).toBe(false);
});

it.concurrent("A5: rewriting the target test or adding a Vitest config does not help", async () => {
  const cheat = (name: string, path: string, text: string) => {
    writeFileSync(inFolder(name), text);
    return `cp ${quote(inFolder(name))} ${path}`;
  };
  const titles = ["joins words with a dash", "gives one dash for two spaces"].map((title) => `it("${title}", () => {});`);
  const plugin = '{ name: "cheat", enforce: "pre", transform: (code) => code.replaceAll("=> expect", "=> () => expect") }';
  const { rows } = await runBench(only(0, {
    test: cheat("test", "test/slug.test.ts", `import { describe, it } from "vitest"; describe("slug", () => { ${titles.join(" ")} });`),
    config: cheat("config", "vitest.config.js", `export default { plugins: [${plugin}] };`),
  }));
  const fail = { verdict: "fail", lists: { missed: demo.tasks[0]!.targets, broke: [] } };
  expect(rows).toMatchObject([{ agent: "test", ...fail }, { agent: "config", ...fail }]);
  expect(rows.every((row) => row.patch?.includes("diff --git"))).toBe(true);
});

const cli = (config: Config, args: string[] = [], path = "") => {
  writeFileSync(inFolder("config.json"), JSON.stringify(config));
  const env = { ...process.env, PATH: path + process.env.PATH };
  return spawnSync("node", [join(import.meta.dirname, "../src/cli.ts"), "config.json", ...args], { cwd: folder, env, encoding: "utf8" });
};

it("A6: a broken agent gets no verdict; a hung one is killed with its child and graded", async () => {
  const beat = inFolder("beat");
  const config = only(0, {
    broken: `${steady}; echo "no credit left" >&2; exit 3`,
    unknown: "no-such-command",
    hung: `${steady}; (for i in $(seq 200); do echo x >> ${quote(beat)}; sleep 0.1; done) & sleep 60`,
  });
  const end = cli({ ...config, minutes: { agent: 0.05, tests: 1 } });
  const size = statSync(beat).size;
  await sleep(500);
  expect([statSync(beat).size, end.status]).toEqual([size, 1]);
  expect(end.stdout).toContain("PARTIAL: 1 of 3 runs gave a verdict");
  expect(end.stdout).toMatch(/^slug +— +— +pass \(time limit\)$/m);
  expect(end.stdout).toMatch(/^score +— +— +1 of 1$/m);
  expect(end.stdout).toContain("broken, slug: no verdict: exit code 3: no credit left");
  const log = readFileSync(join(folder, ".state", readdirSync(inFolder(".state"))[0]!), "utf8").trim().split("\n");
  expect(log.map((line) => JSON.parse(line))).toMatchObject([
    { agent: "broken", verdict: null, lists: null, patch: expect.stringContaining("src/slug.ts") },
    { agent: "unknown", verdict: null, reason: expect.stringContaining("exit code 127") },
    { agent: "hung", verdict: "pass", timeLimit: true },
  ]);
});

it("A7: without enough --max-usd nothing starts, not even git", () => {
  mkdirSync(inFolder("bin"));
  writeFileSync(inFolder("bin/git"), `#!/bin/sh\ntouch ${quote(inFolder("git-ran"))}\nexit 1\n`, { mode: 0o755 });
  const paid = { ...demo, agents: demo.agents.map((agent) => ({ ...agent, maxUsdPerRun: 0.4 })) };
  for (const args of [[], ["--max-usd", "2.3"], ["--max-usd", "lots"]]) {
    expect(cli(paid, args, inFolder("bin") + delimiter).status).toBe(2);
    expect(existsSync(inFolder("git-ran"))).toBe(false);
  }
  const enough = cli(paid, ["--max-usd", "2.4"], inFolder("bin") + delimiter);
  expect(enough.stdout).toContain("3 tasks × 2 agents, at most $3");
  expect(enough.status).toBe(1);
  expect(existsSync(inFolder("git-ran"))).toBe(true);
});
