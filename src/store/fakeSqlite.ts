/**
 * TEST-ONLY: the app's database calls, answered by a real SQLite in memory.
 * `jest.mock('expo-sqlite', ...)` with this in place of the phone's, for tests
 * about what is really on disk. Every call takes a turn of the timer queue, as
 * on a phone, so calls that aren't awaited overlap.
 */

type Row = { [column: string]: unknown };

export interface FakeSqlite {
  /** What `openDatabaseAsync` returns. */
  db: {
    execAsync(sql: string): Promise<void>;
    getAllAsync(sql: string, params?: unknown[]): Promise<Row[]>;
    getFirstAsync(sql: string, params?: unknown[]): Promise<Row | null>;
    runAsync(sql: string, params?: unknown[]): Promise<void>;
  };
  /** Straight at the data, for setting up and checking. */
  exec(sql: string): void;
  rows(sql: string, ...params: unknown[]): Row[];
  /** Fail any call whose SQL matches, until set back to null. */
  failOn: RegExp | null;
}

/** `immediate`: answer without waiting for a timer, for tests with their own clock. */
export function makeFakeSqlite({ immediate = false } = {}): FakeSqlite {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { DatabaseSync } = require('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  const fake: FakeSqlite = {
    failOn: null,
    exec: (sql) => raw.exec(sql),
    rows: (sql, ...params) => raw.prepare(sql).all(...params).map((r: Row) => ({ ...r })),
    db: {
      execAsync: (sql) => turn(sql, () => raw.exec(sql)),
      getAllAsync: (sql, params = []) => turn(sql, () => fake.rows(sql, ...params)),
      getFirstAsync: (sql, params = []) => turn(sql, () => fake.rows(sql, ...params)[0] ?? null),
      runAsync: (sql, params = []) => turn(sql, () => void raw.prepare(sql).run(...params)),
    },
  };
  async function turn<T>(sql: string, work: () => T): Promise<T> {
    if (!immediate) await new Promise((r) => setTimeout(r, 0));
    if (fake.failOn?.test(sql)) throw new Error('disk I/O error');
    return work();
  }
  return fake;
}
