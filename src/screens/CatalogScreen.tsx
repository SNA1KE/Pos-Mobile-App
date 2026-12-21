import type { Database } from '@nozbe/watermelondb';
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { DeviceConfig } from '../db/settings';
import { readLastSyncedAt, resetLocalState } from '../db/settings';
import { SyncUnauthorizedError } from '../sync/api';
import { syncCatalog } from '../sync/engine';
import {
  formatPrice,
  loadCatalog,
  searchCatalog,
  type CatalogEntry,
} from '../sync/search';

type SyncState = 'syncing' | 'idle' | 'error' | 'unauthorized';

interface Props {
  db: Database;
  config: DeviceConfig;
  onSignedOut: () => void;
}

function messageFor(error: unknown): string {
  return error instanceof Error ? error.message : 'Sync failed.';
}

/**
 * Offline-first catalog. Reads only from the local database; syncing is a background
 * pull that starts on mount, when the app returns to the foreground, on the manual
 * button, and with exponential backoff after a transient network failure. The device
 * never sends a tenant or store id — the server derives both from the credential.
 */
export function CatalogScreen({ db, config, onSignedOut }: Props) {
  const [entries, setEntries] = useState<CatalogEntry[]>([]);
  const [query, setQuery] = useState('');
  const [syncState, setSyncState] = useState<SyncState>('syncing');
  const [error, setError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);

  const mounted = useRef(true);
  const appActive = useRef(AppState.currentState === 'active');
  const syncing = useRef(false);
  const retryAttempt = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [items, last] = await Promise.all([
        loadCatalog(db),
        readLastSyncedAt(db),
      ]);
      if (mounted.current) {
        setEntries(items);
        setLastSyncedAt(last);
      }
    } catch (caught) {
      if (mounted.current) {
        setError(messageFor(caught));
      }
    }
  }, [db]);

  const runSync = useCallback(async () => {
    if (syncing.current || !mounted.current || !appActive.current) {
      return;
    }

    syncing.current = true;
    if (retryTimer.current) {
      clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
    setSyncState('syncing');
    setError(null);

    try {
      await syncCatalog({
        db,
        baseUrl: config.baseUrl,
        token: config.token,
      });
      retryAttempt.current = 0;
      if (mounted.current) {
        setSyncState('idle');
        setLastSyncedAt(Date.now());
      }
      await refresh();
    } catch (caught) {
      if (!mounted.current) {
        return;
      }

      if (caught instanceof SyncUnauthorizedError) {
        setSyncState('unauthorized');
        setError(caught.message);
      } else {
        setSyncState('error');
        setError(messageFor(caught));

        const delay = Math.min(
          60000,
          5000 * Math.pow(2, Math.min(retryAttempt.current, 4)),
        );
        retryAttempt.current += 1;
        retryTimer.current = setTimeout(() => {
          if (mounted.current && appActive.current) {
            runSync();
          }
        }, delay);
      }
    } finally {
      syncing.current = false;
    }
  }, [config.baseUrl, config.token, db, refresh]);

  useEffect(() => {
    mounted.current = true;
    refresh();
    const subscription = db
      .withChangesForTables(['products', 'variants'])
      .subscribe(() => {
        refresh();
      });

    return () => {
      mounted.current = false;
      subscription.unsubscribe();
    };
  }, [db, refresh]);

  useEffect(() => {
    runSync();
  }, [runSync]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', next => {
      const wasActive = appActive.current;
      appActive.current = next === 'active';

      if (!appActive.current) {
        if (retryTimer.current) {
          clearTimeout(retryTimer.current);
          retryTimer.current = null;
        }
        return;
      }

      if (!wasActive) {
        retryAttempt.current = 0;
        runSync();
      }
    });

    return () => {
      subscription.remove();
      if (retryTimer.current) {
        clearTimeout(retryTimer.current);
        retryTimer.current = null;
      }
    };
  }, [runSync]);

  const visibleEntries = useMemo(
    () => searchCatalog(entries, query),
    [entries, query],
  );

  function manualSync() {
    retryAttempt.current = 0;
    runSync();
  }

  function confirmSignOut() {
    Alert.alert(
      'Disconnect this terminal?',
      'The device token and the entire cached catalog will be removed from this device.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Disconnect',
          style: 'destructive',
          onPress: () => {
            (async () => {
              try {
                await resetLocalState(db);
                onSignedOut();
              } catch (caught) {
                setError(messageFor(caught));
              }
            })();
          },
        },
      ],
    );
  }

  const statusLine = (() => {
    if (syncState === 'syncing') {
      return 'Syncing catalog…';
    }
    if (syncState === 'unauthorized') {
      return 'Device credential rejected';
    }
    if (syncState === 'error') {
      return 'Offline — showing the cached catalog';
    }
    if (lastSyncedAt) {
      return `Synced ${new Date(lastSyncedAt).toLocaleString()}`;
    }
    return 'Catalog is up to date';
  })();

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <View style={styles.titleBlock}>
            <Text style={styles.eyebrow}>Offline catalog</Text>
            <Text style={styles.title}>Products</Text>
            <Text style={styles.store}>Store {config.storeId.slice(0, 8)}</Text>
          </View>
          <Pressable
            accessibilityRole="button"
            onPress={confirmSignOut}
            style={styles.linkButton}
          >
            <Text style={styles.linkText}>Disconnect</Text>
          </Pressable>
        </View>

        <View style={styles.statusRow}>
          <View style={styles.statusTextBlock}>
            <Text
              style={[
                styles.status,
                syncState === 'error' && styles.statusWarn,
                syncState === 'unauthorized' && styles.statusError,
              ]}
              testID="sync-status"
            >
              {statusLine}
            </Text>
            {error ? (
              <Text
                numberOfLines={2}
                style={styles.errorDetail}
                testID="sync-error"
              >
                {error}
              </Text>
            ) : null}
          </View>

          {syncState === 'syncing' ? (
            <ActivityIndicator color="#18181b" />
          ) : syncState === 'unauthorized' ? (
            <Pressable
              accessibilityRole="button"
              onPress={confirmSignOut}
              style={styles.smallButton}
            >
              <Text style={styles.smallButtonText}>Re-enroll</Text>
            </Pressable>
          ) : (
            <Pressable
              accessibilityRole="button"
              onPress={manualSync}
              style={({ pressed }) => [
                styles.smallButton,
                pressed && styles.pressed,
              ]}
              testID="sync-button"
            >
              <Text style={styles.smallButtonText}>Sync now</Text>
            </Pressable>
          )}
        </View>

        <TextInput
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={setQuery}
          placeholder="Search name, SKU or barcode"
          style={styles.search}
          testID="catalog-search-input"
          value={query}
        />
        <Text style={styles.resultCount}>
          {visibleEntries.length} of {entries.length} products
        </Text>
      </View>

      <FlatList
        contentContainerStyle={styles.listContent}
        data={visibleEntries}
        keyboardShouldPersistTaps="handled"
        keyExtractor={entry => entry.product.id}
        ListEmptyComponent={
          <View style={styles.empty}>
            {syncState === 'syncing' && entries.length === 0 ? (
              <>
                <ActivityIndicator />
                <Text style={styles.emptyText}>
                  Downloading the catalog for offline use…
                </Text>
              </>
            ) : entries.length === 0 ? (
              <Text style={styles.emptyText}>
                No catalog is cached yet. Connect to the server and tap Sync
                now.
              </Text>
            ) : (
              <Text style={styles.emptyText}>
                Nothing matches “{query.trim()}”.
              </Text>
            )}
          </View>
        }
        renderItem={({ item }) => <ProductCard entry={item} />}
      />
    </SafeAreaView>
  );
}

function ProductCard({ entry }: { entry: CatalogEntry }) {
  const archived = entry.product.archivedAt !== null;

  return (
    <View style={[styles.card, archived && styles.cardArchived]}>
      <View style={styles.cardHeader}>
        <Text style={styles.productName}>{entry.product.name}</Text>
        {archived ? <Text style={styles.badge}>Archived</Text> : null}
      </View>

      {entry.product.description ? (
        <Text style={styles.description}>{entry.product.description}</Text>
      ) : null}

      {entry.variants.length === 0 ? (
        <Text style={styles.noVariants}>No variants</Text>
      ) : (
        entry.variants.map(variant => (
          <View key={variant.id} style={styles.variantRow}>
            <View style={styles.variantText}>
              <Text style={styles.variantName}>
                {variant.name}
                {variant.archivedAt !== null ? ' · archived' : ''}
              </Text>
              <Text style={styles.variantMeta}>
                {variant.sku}
                {variant.barcode ? ` · ${variant.barcode}` : ''}
              </Text>
            </View>
            <Text style={styles.price}>
              {formatPrice(variant.sellingPrice)}
            </Text>
          </View>
        ))
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: '#f4f7f9',
  },
  header: {
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 8,
    gap: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#e6edf1',
    backgroundColor: '#f4f7f9',
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },
  titleBlock: {
    gap: 2,
  },
  eyebrow: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.4,
    textTransform: 'uppercase',
    color: '#6b8191',
  },
  title: {
    fontSize: 28,
    fontWeight: '700',
    color: '#0b2a3c',
    letterSpacing: -0.5,
  },
  store: {
    fontSize: 12,
    color: '#6b8191',
    fontFamily: 'monospace',
  },
  linkButton: {
    paddingVertical: 4,
  },
  linkText: {
    fontSize: 13,
    color: '#4a6273',
    textDecorationLine: 'underline',
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  statusTextBlock: {
    flex: 1,
    gap: 2,
  },
  status: {
    fontSize: 13,
    color: '#2d4a5c',
  },
  statusWarn: {
    color: '#a16207',
  },
  statusError: {
    color: '#b91c1c',
  },
  errorDetail: {
    fontSize: 12,
    color: '#6b8191',
  },
  smallButton: {
    borderWidth: 1,
    borderColor: '#d7e1e7',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 7,
    backgroundColor: '#ffffff',
  },
  smallButtonText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#123548',
  },
  pressed: {
    opacity: 0.6,
  },
  search: {
    borderWidth: 1,
    borderColor: '#d7e1e7',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    color: '#0b2a3c',
    backgroundColor: '#ffffff',
  },
  resultCount: {
    fontSize: 12,
    color: '#6b8191',
  },
  listContent: {
    padding: 16,
    gap: 12,
    flexGrow: 1,
  },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#e6edf1',
    padding: 16,
    gap: 8,
  },
  cardArchived: {
    opacity: 0.65,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  productName: {
    flex: 1,
    fontSize: 17,
    fontWeight: '600',
    color: '#0b2a3c',
  },
  badge: {
    fontSize: 11,
    fontWeight: '600',
    color: '#6b8191',
    borderWidth: 1,
    borderColor: '#d7e1e7',
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  description: {
    fontSize: 13,
    lineHeight: 19,
    color: '#4a6273',
  },
  noVariants: {
    fontSize: 13,
    color: '#9fb0bc',
  },
  variantRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#e6edf1',
  },
  variantText: {
    flex: 1,
    gap: 2,
  },
  variantName: {
    fontSize: 14,
    fontWeight: '500',
    color: '#123548',
  },
  variantMeta: {
    fontSize: 12,
    color: '#6b8191',
    fontFamily: 'monospace',
  },
  price: {
    fontSize: 15,
    fontWeight: '600',
    color: '#0b2a3c',
  },
  empty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    paddingHorizontal: 24,
    paddingVertical: 64,
  },
  emptyText: {
    textAlign: 'center',
    fontSize: 14,
    lineHeight: 20,
    color: '#6b8191',
  },
});
