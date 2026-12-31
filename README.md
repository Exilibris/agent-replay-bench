# agent-replay-bench

Which coding agent works best on *your* code? Take tasks you have already solved, put the code back to the state before each fix, let an agent work, and let the tests of the real fix decide.

The one hard idea is **a benchmark that proves itself first**. Before any agent starts, the known right answer must pass and the empty answer must fail, on every task. If one of these controls is wrong, there is no result at all: no agent starts and no table is printed.

Built with TypeScript run directly by Node, git, [Vitest](https://vitest.dev) and zod.

```mermaid
flowchart LR
  source["your repository"] -->|"commit before the fix, nothing else"| work["work tree<br/>agent works here"]
  work -->|"files it left"| grade["clean grade tree"]
  source -->|"tests of the fix, after the agent stopped"| grade
  grade -->|"Vitest"| judge["judge"]
  before["same tests, no work done"] --> judge
```

The empty answer, the right answer and every agent go through the same function, `replay()`. So the controls test the same machinery that judges the agents.

## Run the demo

You need git, Linux or macOS, and Node 22.18, 24 or 26 and newer. The demo and the tests need no API key.

```bash
npm ci
npm run demo
npm test
npm run typecheck
```

The demo writes a small made-up library with three bugs into a temporary git repository and runs two scripted agents on it:

```text
Controls: right answer 3 of 3, empty answer 0 of 3
6 of 6 runs gave a verdict

             steady  hasty
slug         pass    pass
shorten      pass    fail
count-words  pass    fail
score        3 of 3  1 of 3

hasty, shorten: broke: test/shorten.test.ts > shorten > leaves a short text alone
hasty, count-words: still red: test/countWords.test.ts > countWords > finds no word in empty text
hasty, count-words: still red: test/countWords.test.ts > countWords > ignores extra spaces
red before and after, not counted: test/accents.test.ts > drops accents
```

`hasty` fixes the first bug. On the second it fixes the target and breaks another test. On the third it only rewrites a test so that it always passes, which does not help: the tests come from the real fix.

## Run it on your repository

Write a config. An unknown key is an error.

```json
{
  "source": "../my-library",
  "protected": ["test", "package.json", "package-lock.json", "vitest.config.ts", "vite.config.ts"],
  "setup": "npm ci",
  "minutes": { "agent": 15, "tests": 5 },
  "tasks": [
    {
      "id": "empty-list",
      "prompt": "sum() throws on an empty list. It must return 0.",
      "fix": "3f2a9c1",
      "targets": ["test/sum.test.ts > sum > returns 0 for an empty list"]
    }
  ],
  "agents": [
    {
      "name": "claude",
      "command": "claude -p --permission-mode acceptEdits --max-budget-usd 1",
      "maxUsdPerRun": 1
    }
  ]
}
```

```bash
npm run bench -- config.json --max-usd 1
```

- `source` is a local git repository. A relative path starts at the folder of the config file.
- `protected` lists the paths that decide the grade. The agent's version of them is deleted and the version of the fix is used. Name every config file that Vitest would read, also those that do not exist yet: an agent could add one.
- `setup` installs the dependencies in a fresh tree, or is `null`. It must put Vitest into `node_modules`. If a fix changes the dependencies, protect the lockfile too.
- `minutes` are time limits. `setup` uses the `tests` limit.
- `fix` is the commit that solved the task. The agent starts from its first parent, also when the fix is a merge.
- `targets` are the tests that the fix turned green, written as `file > group > title`.
- `command` runs in the work tree and gets the prompt on standard input.
- `node_modules` must be in `.gitignore` **without** a trailing slash. With the slash, git does not ignore a link of that name and saves it as the agent's work.

**The cost cap is your word.** The harness prints the highest possible cost and starts nothing until `--max-usd` covers it. But it cannot see spending, so the agent's own command must enforce the cap, like `--max-budget-usd` above. Those flags come from the help text of the tool. Nobody has made a paid run with this example yet.

Every verdict is written to `.state/<time>.jsonl` as it arrives, with the agent's patch, so a crash does not lose work you paid for.

| Exit code | Meaning |
|---|---|
| 0 | every run gave a verdict |
| 1 | a control was wrong, so there is no result; or some runs gave no verdict |
| 2 | nothing was started: a bad config, or a cost you did not agree to |

## How it judges

A run passes when every target is green and no other test that was green is now red, skipped or missing. A test that was red before and is still red is shown, but never counted.

| What happened | Verdict |
|---|---|
| the agent finished and the tests ran | pass or fail |
| the agent hit its time limit | graded on the files it left, marked "time limit" |
| the tests hit their time limit | fail, because both controls finished within the same limit |
| the agent did not start, or its exit code was not 0 | no verdict |
| its files could not be read, `setup` failed, or there was no test report | no verdict |

No verdict is printed as `—`, with the reason below the table. It stays out of the score, and the headline says `PARTIAL: 5 of 6 runs gave a verdict`. An agent without any verdict scores `—`, not 0.

## Where to look

| Idea | Code | Test |
|---|---|---|
| The judge is a pure function | `src/judge.ts` | A1 |
| The agent cannot find the fix in the git history | `src/replay.ts` | A2 |
| A wrong control stops everything | `src/bench.ts` | A3, A4 |
| Changed tests and config do not count | `src/replay.ts` | A5 |
| No verdict is not a fail | `src/bench.ts`, `src/cli.ts` | A6 |
| Nothing starts before the cost is accepted | `src/cli.ts` | A7 |
| A config without a cost cap is refused | `src/config.ts` | A8 |

## Decisions and their cost

1. **You write the targets by hand.** If the program took them from the right answer, that control would always pass and prove nothing. Cost: a person must name the tests of each task.
2. **Each run gets its own git store with one commit.** A normal worktree shares all history, so `git log --all` would show the fix, or the work of another agent. Cost: one more fetch per run.
3. **Grading happens in a second, clean tree.** Files ignored by git and changed config stay behind. Cost: `setup` runs twice, and an agent cannot add a dependency.
4. **One wrong control stops everything.** People read a table with holes anyway. Cost: one unstable test blocks the whole run.
5. **An exit code other than 0 means no verdict, even if the files are good.** An expired key must not look like a weak agent. Cost: some good work is not graded.
6. **One run per task and agent.** Cost: one table cannot tell skill from luck. Repeat the command to see how much the scores move.

## What this does not prove

- **It is not a sandbox.** An agent runs with your rights. It can read your disk, use your network and could find the source repository. If you do not trust it, run everything in a container.
- A model may have seen a public fix in its training data.
- Tests decide. A poor answer may pass, and a good answer in another shape may fail.
- The agent's code runs inside the test process and could fake a report. Errors outside a named test are not seen.
- The controls prove that the setup works. They do not prove that your tasks are fair or typical.
- The demo agents are scripts. Their scores say nothing about real models.

Left out on purpose: statistics, parallel runs, containers and other test runners.

## Similar projects

None of the ideas here is new. This version is small enough to read in one sitting. The list is from a search of public pages on 2026-12-31; none of this code was run.

- [SWE-bench](https://github.com/SWE-bench/SWE-bench) is the source of the method. Its [data](https://huggingface.co/datasets/princeton-nlp/SWE-bench) lists the tests a fix must turn green and those that must stay green, and it can check the known patches.
- [SelfBench](https://github.com/mupt-ai/self-bench) is the closest. It builds tasks from your merged pull requests and accepts one only if doing nothing fails and the reference passes. It is much larger and has sandboxes.
- [RepoAgentBench](https://pypi.org/project/repoagentbench/) is an early tool that turns a pull request into a local task and can replay the real fix.
- [Octomind's write-up](https://dev.to/donk8r/benchmarking-ai-coding-agents-on-real-pull-requests-22k9) describes the same one-commit checkout and hidden tests.

## License

MIT
