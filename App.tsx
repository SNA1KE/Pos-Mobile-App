import type { Database } from '@nozbe/watermelondb';
import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, StatusBar, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { createAppDatabase } from './src/db/database';
import { loadDeviceConfig, type DeviceConfig } from './src/db/settings';
import { TerminalScreen } from './src/screens/TerminalScreen';
import { EnrollmentScreen } from './src/screens/EnrollmentScreen';

/**
 * Offline terminal app:
 *   1. no credential -> enrollment (server URL + one-time device token);
 *   2. credential -> offline catalog, exact checkout, local receipts and background
 *      catalog/checkout-settings/sale sync.
 *
 * The database is injectable for tests; production constructs the on-device SQLite
 * database once. The token/config are read before deciding which screen to show, so a
 * device with an expired/revoked credential still opens the cached catalog and reports
 * the sync failure instead of discarding offline data.
 */
export default function App({ db }: { db?: Database } = {}) {
  const database = useMemo(() => db ?? createAppDatabase(), [db]);
  const [config, setConfig] = useState<DeviceConfig | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;

    loadDeviceConfig(database)
      .then((loaded) => {
        if (!cancelled) {
          setConfig(loaded);
        }
      })
      .catch(() => {
        if (!cancelled) {
          // A settings read failure is treated as "not enrolled"; the enrollment
          // screen surfaces any persistent database problem when the user submits.
          setConfig(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [database]);

  return (
    <SafeAreaProvider>
      <StatusBar barStyle="dark-content" />
      {config === undefined ? (
        <View style={styles.loading}>
          <ActivityIndicator />
          <Text style={styles.loadingText}>Opening the offline catalog…</Text>
        </View>
      ) : config ? (
        <TerminalScreen
          config={config}
          db={database}
          onSignedOut={() => setConfig(null)}
        />
      ) : (
        <EnrollmentScreen db={database} onEnrolled={setConfig} />
      )}
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    backgroundColor: '#f7f7f5',
  },
  loadingText: {
    fontSize: 14,
    color: '#71717a',
  },
});
