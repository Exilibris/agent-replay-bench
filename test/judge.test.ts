import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.ts";
import { judge, type Tests } from "../src/judge.ts";

const tests = (green: string[], red: string[] = []): Tests =>
  new Map([...green.map((name) => [name, true] as const), ...red.map((name) => [name, false] as const)]);

describe("A1: judge", () => {
  const before = tests(["a > keeps"], ["a > target", "a > old"]);

  it("passes when the target turns green, and shows an old red test without counting it", () => {
    const after = tests(["a > keeps", "a > target"], ["a > old"]);
    expect(judge(before, after, ["a > target"])).toEqual({ pass: true, missed: [], broke: [], oldRed: ["a > old"], extra: [] });
  });

  it("fails when a target is red, or missing", () => {
    for (const after of [tests(["a > keeps"], ["a > target"]), tests(["a > keeps"])]) {
      expect(judge(before, after, ["a > target"])).toMatchObject({ pass: false, missed: ["a > target"], broke: [] });
    }
  });

  it("fails when a test that was green is now red, or missing", () => {
    for (const after of [tests(["a > target"], ["a > keeps"]), tests(["a > target"])]) {
      expect(judge(before, after, ["a > target"])).toMatchObject({ pass: false, missed: [], broke: ["a > keeps"] });
    }
  });

  it("reports a test that turned green but is not a target, whether it was red or missing", () => {
    const after = tests(["a > keeps", "a > target", "a > old", "b > new"]);
    expect(judge(before, after, ["a > target"])).toMatchObject({ pass: true, extra: ["a > old", "b > new"] });
  });

  it("does not list a file as old red when it loaded in one of the two runs", () => {
    const loadsNow = judge(tests([], ["b"]), tests(["b > new"]), ["b > new"]);
    expect(loadsNow).toMatchObject({ pass: true, oldRed: [] });
    expect(judge(tests([], ["b"]), tests([], ["b"]), ["b > new"])).toMatchObject({ pass: false, oldRed: ["b"] });
  });
});

describe("A8: config", () => {
  const agent = { name: "one", command: "true", maxUsdPerRun: 0 };
  const task = { id: "t", prompt: "Fix it.", fix: "abc1234", targets: ["a > target"] };
  const good = { source: "repo", protected: ["test"], setup: null, minutes: { agent: 0.5, tests: 1 }, tasks: [task], agents: [agent] };

  it("accepts a complete config and resolves the source next to the config file", () => {
    expect(parseConfig(good, "/some/folder")).toEqual({ ...good, source: "/some/folder/repo" });
  });

  it.each([
    ["no maxUsdPerRun", { ...good, agents: [{ name: "one", command: "true" }] }, "maxUsdPerRun"],
    ["a negative cost", { ...good, agents: [{ ...agent, maxUsdPerRun: -1 }] }, "maxUsdPerRun"],
    ["an unknown key", { ...good, retries: 3 }, "retries"],
    ["an unknown key in a task", { ...good, tasks: [{ ...task, target: "x" }] }, "target"],
    ["a repeated task id", { ...good, tasks: [task, task] }, "task ids must be unique"],
    ["a repeated agent name", { ...good, agents: [agent, agent] }, "agent names must be unique"],
    ["no targets", { ...good, tasks: [{ ...task, targets: [] }] }, "targets"],
  ])("refuses %s", (_, config, message) => {
    expect(() => parseConfig(config, "/")).toThrow(message);
  });
});
