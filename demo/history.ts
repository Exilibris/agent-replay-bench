import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Config } from "../src/config.ts";
import { gitEnv } from "../src/replay.ts";

export const quote = (path: string) => `'${path.replaceAll("'", `'\\''`)}'`;

/** One function of the library with its test file; `cases` maps a test title to its check. */
const files = (name: string, parameters: string, result: string, cases: Record<string, string>) => ({
  [`src/${name}.ts`]: `export const ${name} = (${parameters}) => ${result};\n`,
  [`test/${name}.test.ts`]: [
    'import { describe, expect, it } from "vitest";',
    `import { ${name} } from "../src/${name}.ts";\n`,
    `describe("${name}", () => {`,
    ...Object.entries(cases).map(([title, check]) => `  it("${title}", () => ${check});`),
    "});\n",
  ].join("\n"),
});
const slug = (result: string, cases = {}) =>
  files("slug", "text: string", result, { "joins words with a dash": 'expect(slug("Red Fox")).toBe("red-fox")', ...cases });
const shorten = (result: string, cases = {}) =>
  files("shorten", "text: string, max: number", result, { "leaves a short text alone": 'expect(shorten("fox", 5)).toBe("fox")', ...cases });
const countWords = (result: string, cases = {}) =>
  files("countWords", "text: string", result, { "counts words": 'expect(countWords("red fox")).toBe(2)', ...cases });

const base = {
  ".gitignore": "node_modules\n",
  "package.json": '{ "type": "module" }\n',
  ...slug('text.toLowerCase().replaceAll(" ", "-")'),
  ...shorten('text.length <= max ? text : text.slice(0, max) + "…"'),
  ...countWords('text.split(" ").length'),
  // Nobody has ever fixed this one: it is red in every commit.
  "test/accents.test.ts": `import { expect, it } from "vitest";\nimport { slug } from "../src/slug.ts";\n
it("drops accents", () => expect(slug("Café")).toBe("cafe"));\n`,
};

const fixes = [
  {
    id: "slug",
    prompt: "src/slug.ts: two spaces in a row give two dashes. Any run of spaces must give one dash.",
    targets: ["test/slug.test.ts > slug > gives one dash for two spaces"],
    files: slug('text.toLowerCase().replace(/ +/g, "-")', { "gives one dash for two spaces": 'expect(slug("Red  Fox")).toBe("red-fox")' }),
  },
  {
    id: "shorten",
    prompt: "src/shorten.ts: a shortened text is one character too long. The dots must fit into max too.",
    targets: ["test/shorten.test.ts > shorten > counts the dots"],
    files: shorten('text.length <= max ? text : text.slice(0, max - 1) + "…"', { "counts the dots": 'expect(shorten("red fox", 5)).toBe("red …")' }),
  },
  {
    id: "count-words",
    prompt: "src/countWords.ts: extra spaces are counted as words. Empty text must give 0.",
    targets: ["test/countWords.test.ts > countWords > finds no word in empty text", "test/countWords.test.ts > countWords > ignores extra spaces"],
    files: countWords('text.split(" ").filter(Boolean).length', {
      "finds no word in empty text": 'expect(countWords("")).toBe(0)',
      "ignores extra spaces": 'expect(countWords(" red  fox ")).toBe(2)',
    }),
  },
];

/** Writes the made-up library into `folder` as a git repository, one commit per fix, and returns a config for it. */
export function writeHistory(folder: string): Config {
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Demo", "-c", "user.email=demo@example.com", ...args], { cwd: folder, env: gitEnv, encoding: "utf8" });
  const commit = (message: string, files: Record<string, string>) => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), content);
    }
    git("add", "--all");
    git("commit", "--quiet", "-m", message);
    return git("rev-parse", "HEAD").trim();
  };
  git("init", "--quiet");
  commit("Add three text functions", base);
  return {
    source: folder,
    protected: ["test", "package.json", "vitest.config.ts", "vitest.config.js", "vite.config.ts", "vite.config.js"],
    setup: `ln -sfn ${quote(join(import.meta.dirname, "..", "node_modules"))} node_modules`,
    minutes: { agent: 1, tests: 1 },
    tasks: fixes.map(({ files, ...task }) => ({ ...task, fix: commit(`Fix ${task.id}`, files) })),
    agents: ["steady", "hasty"].map((name) => ({ name, command: `node ${quote(join(import.meta.dirname, "agent.ts"))} ${name}`, maxUsdPerRun: 0 })),
  };
}
