import { tableSchema } from '@nozbe/watermelondb';
import { stepsForMigration } from '@nozbe/watermelondb/Schema/migrations/stepsForMigration';
// @ts-expect-error WatermelonDB ships no types for this module
import * as encoder from '@nozbe/watermelondb/adapters/sqlite/encodeSchema';

import { catalogMigrations, catalogSchema } from '../src/db/schema';

/**
 * Runs the upgrade steps on real SQLite (built into Node 22+). The other suites use
 * LokiJS, which ignores SQL steps and so cannot catch a broken upgrade.
 */
interface Sqlite {
  exec(sql: string): void;
  prepare(sql: string): { all(): Array<Record<string, unknown>> };
}
declare const process: {
  getBuiltinModule(id: string): { DatabaseSync: new (path: string) => Sqlite };
};
const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
const { encodeMigrationSteps, encodeSchema } = encoder as {
  encodeMigrationSteps(steps: unknown): string;
  encodeSchema(schema: unknown): string;
};

const columns = (db: Sqlite, table: string) =>
  db
    .prepare(`PRAGMA table_info("${table}")`)
    .all()
    .map((column) => String(column.name))
    .sort();

/** The tables a version-1 terminal had: the catalog, its cursor ledger and settings. */
function versionOne(): Sqlite {
  const db = new DatabaseSync(':memory:');
  const original = ['products', 'variants', 'sync_events', 'app_settings'];
  const tables = Object.fromEntries(
    original.map((name) => {
      const table = catalogSchema.tables[name as keyof typeof catalogSchema.tables]!;
      return [name, tableSchema({ name, columns: table.columnArray })];
    }),
  );
  db.exec(encodeSchema({ ...catalogSchema, tables }));
  db.exec(
    `INSERT INTO sync_events (id, _changed, _status, position, event_type, applied_at)
     VALUES ('e1', '', 'created', 42, 'product.created', 1)`,
  );
  return db;
}

function upgrade(db: Sqlite, fromVersion: number, toVersion: number): void {
  const steps = stepsForMigration({ migrations: catalogMigrations, fromVersion, toVersion });
  db.exec(encodeMigrationSteps(steps));
}

describe('database upgrades on real SQLite', () => {
  it('turns a version-1 database into exactly the current one and keeps its data', () => {
    const fresh = new DatabaseSync(':memory:');
    fresh.exec(encodeSchema(catalogSchema));

    const upgraded = versionOne();
    for (let version = 1; version < catalogSchema.version; version += 1) {
      upgrade(upgraded, version, version + 1);
    }

    for (const table of Object.keys(catalogSchema.tables)) {
      expect([table, columns(upgraded, table)]).toEqual([table, columns(fresh, table)]);
    }
    expect(upgraded.prepare('SELECT * FROM sync_events').all()[0]).toMatchObject({
      id: 'e1',
      _status: 'created',
      position: '42',
    });
  });
});
