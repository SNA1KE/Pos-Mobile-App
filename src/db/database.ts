import SQLiteAdapter from '@nozbe/watermelondb/adapters/sqlite';

import { createDatabase } from './create';
import { catalogMigrations, catalogSchema } from './schema';

/** Real on-device database. Data lives in app-private SQLite storage. */
export function createAppDatabase() {
  const adapter = new SQLiteAdapter({
    dbName: 'pos_catalog',
    schema: catalogSchema,
    migrations: catalogMigrations,
  });
  return createDatabase(adapter);
}
