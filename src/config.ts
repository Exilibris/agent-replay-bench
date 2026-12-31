import { resolve } from "node:path";
import { z } from "zod";

const text = z.string().min(1);
// setTimeout cannot wait longer than about 24 days; a larger number would fire at once.
const minutes = z.number().positive().max(35_000);

const Task = z.strictObject({ id: text, prompt: text, fix: text, targets: z.array(text).min(1) });
const Agent = z.strictObject({ name: text, command: text, maxUsdPerRun: z.number().min(0) });
const isUnique = (values: string[]) => new Set(values).size === values.length;

const Config = z.strictObject({
  source: text,
  protected: z.array(text).min(1),
  setup: text.nullable(),
  minutes: z.strictObject({ agent: minutes, tests: minutes }),
  tasks: z.array(Task).min(1).refine((tasks) => isUnique(tasks.map((task) => task.id)), "task ids must be unique"),
  agents: z.array(Agent).min(1).refine((agents) => isUnique(agents.map((agent) => agent.name)), "agent names must be unique"),
});

export type Config = z.infer<typeof Config>;
export type Task = z.infer<typeof Task>;

/** Checks a config. A relative `source` is resolved from `folder`, the place of the config file. */
export function parseConfig(value: unknown, folder: string): Config {
  const parsed = Config.safeParse(value);
  if (!parsed.success) throw new Error(z.prettifyError(parsed.error));
  return { ...parsed.data, source: resolve(folder, parsed.data.source) };
}
