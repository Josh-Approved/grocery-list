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
    runs: 0, lost: [], changed: [], crossed: [], justYou: [], cameBack: [], disagree: [], passedOn: 0, lostToOld: 0, noteBack: 0, followed: 0, leftBehind: 0, twice: 0, fieldsChecked: 0, mineChecked: 0, killed: 0, undone: 0, imported: 0, kitsChecked: 0, deletionsChecked: 0, compared: 0, updates: 0, wentBack: 0, messages: 0, restless: false,
  };
  for (let seed = FIRST; seed < FIRST + RUNS; seed++) {
    const one = await runHousehold({ seed, mix });
    all.runs++;
    for (const k of ['lost', 'changed', 'crossed', 'justYou', 'cameBack', 'disagree'] as const) all[k].push(...one[k].map((s) => `[${seed}] ${s}`));
    for (const k of ['passedOn', 'lostToOld', 'noteBack', 'followed', 'leftBehind', 'twice', 'fieldsChecked', 'mineChecked', 'killed', 'undone', 'imported', 'kitsChecked', 'deletionsChecked', 'compared', 'updates', 'wentBack', 'messages'] as const) all[k] += one[k];
    all.restless ||= one.restless;
  }
  if (process.env.SIM_RUNS) {
    process.stderr.write(
      `\n${mix}: ${all.runs} households, ${all.updates} updates, ${all.wentBack} times back to 1.0.15, ${all.killed} apps killed, ${all.undone} undone, ${all.imported} imports, ${all.messages} messages\n` +
        `  checked: ${all.kitsChecked} kit places, ${all.mineChecked} just-you kits, ${all.fieldsChecked} names, items and notes, ${all.compared} lists between phones\n` +
        `  lost ${all.lost.length}, changed ${all.changed.length}, crossed ${all.crossed.length}, just-you sent ${all.justYou.length}, came back ${all.cameBack.length} of ${all.deletionsChecked}, disagree ${all.disagree.length}\n` +
        `  because of phones on 1.0.15, and not to be prevented here: ${all.lostToOld} times a kit was lost from a list by a deletion on another, ${all.noteBack} times an older note came back, ${all.leftBehind} changes stayed behind in a deleted kit, ${all.passedOn} kits passed on\n` +
        `  known limits: ${all.twice} times a kit shows twice after two people changed it at once, ${all.followed} times a kit kept after leaving a list went with the one on another list\n` +
        (['lost', 'changed', 'crossed', 'justYou', 'cameBack', 'disagree'] as const).flatMap((k) => all[k].slice(0, 12).map((x) => `  ${k}: ${x}\n`)).join('')
    );
  }
  return all;
}

test.each<Options['mix']>(['new', 'mixed', 'updating', 'back'])(
  'households: %s',
  async (mix) => {
    const all = await households(mix);
    expect(all.kitsChecked).toBeGreaterThan(RUNS);
    expect(all.fieldsChecked).toBeGreaterThan(RUNS);
    expect(all.mineChecked).toBeGreaterThan(RUNS / 10);
    expect(all.compared).toBeGreaterThan(RUNS / 3);
    expect(all.messages).toBeGreaterThan(RUNS * 10);
    expect(all.lost.slice(0, 5)).toEqual([]);
    expect(all.changed.slice(0, 5)).toEqual([]);
    expect(all.crossed.slice(0, 5)).toEqual([]);
    expect(all.justYou.slice(0, 5)).toEqual([]);
    expect(all.cameBack.slice(0, 5)).toEqual([]);
    expect(all.disagree.slice(0, 3)).toEqual([]);
    expect(all.restless).toBe(false);
    // Without an older phone there is nothing to excuse.
    if (mix === 'new') {
      const { lostToOld, noteBack, leftBehind, twice, passedOn } = all;
      expect({ lostToOld, noteBack, leftBehind, twice, passedOn }).toEqual({ lostToOld: 0, noteBack: 0, leftBehind: 0, twice: 0, passedOn: 0 });
    }
    if (mix === 'back') expect(all.wentBack).toBeGreaterThan(RUNS / 2);
  },
  60 * 60 * 1000
);
