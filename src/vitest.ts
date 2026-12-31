import { readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { z } from "zod";
import type { Tests } from "./judge.ts";
import type { Run } from "./replay.ts";

// Only the fields that are read here; Vitest writes more.
const Test = z.object({ ancestorTitles: z.array(z.string()), title: z.string(), status: z.string() });
const Report = z.object({ testResults: z.array(z.object({ name: z.string(), assertionResults: z.array(Test) })) });

/** Runs the whole suite of `tree`. The report is written to `file`, outside the tree. */
export async function runTests(run: Run, tree: string, file: string, minutes: number): Promise<Tests | "time limit"> {
  const vitest = join(tree, "node_modules", ".bin", "vitest");
  const end = await run([vitest, "run", "--reporter=json", `--outputFile=${file}`], { cwd: tree, minutes });
  if (end.timedOut) return "time limit";
  // The exit code says only that some test is red, so the report decides.
  const report = await readFile(file, "utf8").catch(() => {
    throw new Error(`no test report: ${end.problem ?? "Vitest wrote nothing"}`);
  });
  return readReport(report, tree);
}

export function readReport(json: string, tree: string): Tests {
  const tests = new Map<string, boolean>();
  for (const { name, assertionResults } of Report.parse(JSON.parse(json)).testResults) {
    const file = relative(tree, name).split(sep).join("/");
    // A file that cannot load lists no tests: one red entry under its own path.
    if (assertionResults.length === 0) tests.set(file, false);
    for (const { ancestorTitles, title, status } of assertionResults) {
      const test = [file, ...ancestorTitles, title].join(" > ");
      // Two tests with one name are green only if both are.
      tests.set(test, status === "passed" && tests.get(test) !== false);
    }
  }
  return tests;
}
