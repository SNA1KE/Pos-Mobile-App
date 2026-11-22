import { Q } from '@nozbe/watermelondb';
import type { Database } from '@nozbe/watermelondb';

import type { AppSetting } from '../db/models';
import { setSetting } from '../db/settings';

import { EMPTY_OPS_STATE, parseState, type OpsState } from './types';

const OPS_STATE_KEY = 'ops.state';

/** Loads the cached employee session and shift. Corrupt state is treated as signed out. */
export async function loadOpsState(db: Database): Promise<OpsState> {
  const rows = await db
    .get<AppSetting>('app_settings')
    .query(Q.where('setting_key', OPS_STATE_KEY))
    .fetch();
  const raw = rows[0]?.value;
  return raw ? parseState(raw) : EMPTY_OPS_STATE;
}

export async function saveOpsState(db: Database, state: OpsState): Promise<void> {
  await setSetting(db, OPS_STATE_KEY, JSON.stringify(state));
}

export async function clearOpsState(db: Database): Promise<void> {
  await saveOpsState(db, EMPTY_OPS_STATE);
}
