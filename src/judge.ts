/** Test name to "is it green". Only `passed` is green; skipped and failed are red. */
export type Tests = ReadonlyMap<string, boolean>;

export type Judgement = {
  pass: boolean;
  missed: string[]; // targets that are red after
  broke: string[]; // other tests: green before, red or missing after
  oldRed: string[]; // other tests: red before and still red; shown, never counted
  extra: string[]; // other tests: not green before, green after
};

/** Compares the tests before any work with the tests after it. A missing test is red. */
export function judge(before: Tests, after: Tests, targets: string[]): Judgement {
  const names = [...new Set([...before.keys(), ...after.keys()])];
  const others = names.filter((name) => !targets.includes(name));
  const wasGreen = (name: string) => before.get(name) === true;
  const isGreen = (name: string) => after.get(name) === true;
  // A file that cannot load is listed under its own path. If it loaded in the other run, its tests speak for it.
  const isLoadedFile = (name: string) => names.some((other) => other.startsWith(`${name} > `));

  const missed = targets.filter((name) => !isGreen(name));
  const broke = others.filter((name) => wasGreen(name) && !isGreen(name));
  return {
    pass: missed.length === 0 && broke.length === 0,
    missed,
    broke,
    oldRed: others.filter((name) => !wasGreen(name) && !isGreen(name) && !isLoadedFile(name)),
    extra: others.filter((name) => !wasGreen(name) && isGreen(name)),
  };
}
