import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBench } from "../src/bench.ts";
import { show } from "../src/cli.ts";
import { cleanUpOnSignal } from "../src/replay.ts";
import { writeHistory } from "./history.ts";

const folder = mkdtempSync(join(tmpdir(), "demo-"));
process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
cleanUpOnSignal();

const config = writeHistory(folder);
console.log("Checking the controls, then running two scripted agents on three tasks...\n");
const bench = await runBench(config);
console.log(show(config, bench));
console.log("\nThese agents are scripts. Their scores show nothing about real models.");

const passed = (name: string) => bench.rows.filter((row) => row.agent === name && row.verdict === "pass").length;
const { right, empty } = bench.controls;
if (right !== 3 || empty !== 0 || bench.rows.length !== 6 || passed("steady") !== 3 || passed("hasty") !== 1) {
  console.error("Unexpected score.");
  process.exitCode = 1;
}
