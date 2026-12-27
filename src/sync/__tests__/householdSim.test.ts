/**
 * Old and new phones together, a random household at a time (householdSim.ts).
 *
 * SIM_RUNS sets how many households each kind gets; SIM_SEED where to start.
 */

import { fakeExpoSqlite as mockExpoSqlite, installSimTime, runHousehold, type Options, type Outcome } from '../householdSim';

// The simulator's own: a phone's code, loaded anew, still asks this one.
jest.mock('expo-sqlite', () => ({ openDatabaseAsync: () => mockExpoSqlite.openDatabaseAsync() }));
// The simulator is the drop box. Nothing here may reach a real one.
jest.mock('../transport', () => ({ DropBoxTransport: class {} }));
jest.mock('../../../qa/compat/phone-1.0.15/sync/transport', () => ({ DropBoxTransport: class {} }));

const RUNS = Number(process.env.SIM_RUNS ?? 40);
const FIRST = Number(process.env.SIM_SEED ?? 1);

let restore: () => void;
beforeAll(() => {
  restore = installSimTime();
});
afterAll(() => restore());

async function households(mix: Options['mix']): Promise<Outcome & { runs: number }> {
  const all: Outcome & { runs: number } = {
    runs: 0, lost: [], crossed: [], justYou: [], cameBack: [], disagree: [], passedOn: 0, goneAlong: 0, kitsChecked: 0, deletionsChecked: 0, compared: 0, updates: 0, messages: 0, restless: false,
  };
  for (let seed = FIRST; seed < FIRST + RUNS; seed++) {
    const one = await runHousehold({ seed, mix });
    all.runs++;
    for (const k of ['lost', 'crossed', 'justYou', 'cameBack', 'disagree'] as const) all[k].push(...one[k].map((s) => `[${seed}] ${s}`));
    for (const k of ['passedOn', 'goneAlong', 'kitsChecked', 'deletionsChecked', 'compared', 'updates', 'messages'] as const) all[k] += one[k];
    all.restless ||= one.restless;
  }
  if (process.env.SIM_RUNS) {
    process.stderr.write(
      `\n${mix}: ${all.runs} households, ${all.updates} updates, ${all.messages} messages, ${all.kitsChecked} kit places checked, ${all.compared} lists compared, ` +
        `lost ${all.lost.length}, crossed ${all.crossed.length}, just-you sent ${all.justYou.length}, came back ${all.cameBack.length} of ${all.deletionsChecked}, ` +
        `disagree ${all.disagree.length}, old phones passed on ${all.passedOn} and took along ${all.goneAlong}\n`
    );
  }
  return all;
}

test.each<Options['mix']>(['new', 'mixed', 'updating'])(
  'households: %s',
  async (mix) => {
    const all = await households(mix);
    expect(all.kitsChecked).toBeGreaterThan(RUNS);
    expect(all.compared).toBeGreaterThan(RUNS / 3);
    expect(all.messages).toBeGreaterThan(RUNS * 10);
    expect(all.lost.slice(0, 5)).toEqual([]);
    expect(all.crossed.slice(0, 5)).toEqual([]);
    expect(all.justYou.slice(0, 5)).toEqual([]);
    expect(all.cameBack.slice(0, 5)).toEqual([]);
    expect(all.disagree.slice(0, 3)).toEqual([]);
    expect(all.restless).toBe(false);
  },
  60 * 60 * 1000
);
