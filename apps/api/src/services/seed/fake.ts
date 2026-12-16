import { EMPTY_SEED, type SeedFound, type SeedInput, type SeedReader, type SeedReaderContext } from "./reader";

/** A scripted seed reader for tests (`startHarness({ seedReader })`): answers with `answer(input)` and keeps every input. */
export interface FakeSeedReader extends SeedReader {
  calls: SeedInput[];
}

export function createFakeSeedReader(answer: (input: SeedInput, ctx: SeedReaderContext) => Partial<SeedFound> | Promise<Partial<SeedFound>>): FakeSeedReader {
  const calls: SeedInput[] = [];
  return {
    name: "fake",
    calls,
    async read(input, ctx) {
      calls.push(input);
      return { ...EMPTY_SEED, ...(await answer(input, ctx)) };
    },
  };
}
