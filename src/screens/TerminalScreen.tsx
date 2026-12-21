import type { Database } from '@nozbe/watermelondb';
import { Q } from '@nozbe/watermelondb';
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
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { LocalSale, RemoteSale, StoreShift } from '../db/models';
import type { DeviceConfig } from '../db/settings';
import { readLastSyncedAt, resetLocalState } from '../db/settings';
import {
  closeShift,
  fetchCurrentShift,
  loginEmployeeWithPass,
  logoutEmployee,
  openShift,
  OpsUnauthorizedError,
} from '../ops/api';
import {
  openShiftOffline,
  savePass,
  signInOffline,
  uploadPendingShifts,
} from '../ops/offline';
import { clearOpsState, loadOpsState, saveOpsState } from '../ops/storage';
import {
  EMPTY_OPS_STATE,
  isEmployeeSessionUsable,
  type OpsEmployeeSession,
  type OpsShift,
  type OpsState,
} from '../ops/types';
import {
  formatCurrency,
  formatTaxRatePercent,
  formatTimestamp,
} from '../sales/format';
import { loadCheckoutConfig, syncCheckoutConfig } from '../sales/config';
import {
  addQuantityWhole,
  countPendingLocalSales,
  createLocalSale,
  listLocalSales,
  listRemoteSales,
  localSaleStatusLabel,
  previewSale,
  type DraftLine,
  type LocalSaleDetail,
} from '../sales/local';
import {
  configIsReady,
  type CheckoutConfig,
  type Employee,
} from '../sales/types';
import { syncPendingSales, uploadLocalSale } from '../sales/upload';
import {
  fetchDeviceStatus,
  SyncNetworkError,
  SyncUnauthorizedError,
} from '../sync/api';
import { syncEvents, syncInventorySnapshot } from '../sync/engine';
import {
  formatPrice,
  loadCatalog,
  loadStock,
  searchCatalog,
  type CatalogEntry,
} from '../sync/search';
import { CheckoutModal } from './CheckoutModal';
import { EmployeeLoginScreen } from './EmployeeLoginScreen';
import { ReceiptModal } from './ReceiptModal';
import { RemoteReceiptModal } from './RemoteReceiptModal';
import { ShiftCloseModal, ShiftClosedScreen } from './ShiftCloseModal';
import { ShiftBlockedScreen, ShiftOpenScreen } from './ShiftOpenScreen';
import useScannerMobile from '../scanner/useScannerMobile';

type SyncState = 'syncing' | 'idle' | 'error' | 'unauthorized';
type Tab = 'sell' | 'receipts';

interface Props {
  db: Database;
  config: DeviceConfig;
  onSignedOut: () => void;
}

function messageFor(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong.';
}

function statusPillStyle(status: LocalSale['status']) {
  if (status === 'synced') {
    return styles.statusSynced;
  }
  if (status === 'pending') {
    return styles.statusPending;
  }
  return styles.statusProblem;
}

/**
 * Offline-first sell terminal.
 *
 * Cart math is local and exact. Completing a sale writes the receipt in a single local
 * transaction and immediately opens it, before any network request. Catalog refresh,
 * checkout-settings refresh and sale upload are independent background operations, so
 * a network failure cannot block checkout and a lost upload response cannot lose a sale.
 */
export function TerminalScreen({ db, config, onSignedOut }: Props) {
  const { width } = useWindowDimensions();
  const [tab, setTab] = useState<Tab>('sell');
  const [entries, setEntries] = useState<CatalogEntry[]>([]);
  const [stock, setStock] = useState<Map<string, string>>(new Map());
  const [query, setQuery] = useState('');
  const [syncState, setSyncState] = useState<SyncState>('syncing');
  const [syncError, setSyncError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);

  const [checkoutConfig, setCheckoutConfig] = useState<CheckoutConfig | null>(
    null,
  );

  // Barcode scanner integration
  const { onChangeText: handleBarcode } = useScannerMobile(
    {
      autoSearch: true,
      autoAddToCart: true,
    },
    async barcode => {
      // Search the catalog for this barcode
      const foundEntries = searchCatalog(entries, barcode);
      if (foundEntries.length > 0) {
        // Use the first match
        const entry = foundEntries[0];
        if (entry.variants && entry.variants.length > 0) {
          const variant = entry.variants[0];
          // Add the variant to cart
          addToCart(entry, variant);
        } else {
          Alert.alert(
            'Product found',
            'No variants available for this product.',
          );
        }
      } else {
        Alert.alert(
          'Barcode not found',
          'No product matches barcode: ' + barcode,
        );
      }
    },
  );
  const [configError, setConfigError] = useState<string | null>(null);
  const [configSyncing, setConfigSyncing] = useState(false);
  const [saleSyncError, setSaleSyncError] = useState<string | null>(null);
  // The platform paused this business: sales stay on the till and upload on resume.
  const [accountPaused, setAccountPaused] = useState(false);

  const [cart, setCart] = useState<DraftLine[]>([]);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [receiptId, setReceiptId] = useState<string | null>(null);
  const [remoteReceipt, setRemoteReceipt] = useState<RemoteSale | null>(null);
  const [sales, setSales] = useState<Array<LocalSale | RemoteSale>>([]);
  const [pendingCount, setPendingCount] = useState(0);

  const [opsState, setOpsState] = useState<OpsState>(EMPTY_OPS_STATE);
  const [opsLoading, setOpsLoading] = useState(true);
  const [opsError, setOpsError] = useState<string | null>(null);
  const [storeDrawers, setStoreDrawers] = useState<StoreShift[]>([]);
  const [shiftLoading, setShiftLoading] = useState(false);
  const [shiftError, setShiftError] = useState<string | null>(null);
  const [shiftCloseOpen, setShiftCloseOpen] = useState(false);
  const [closedShift, setClosedShift] = useState<OpsShift | null>(null);
  const [closedEmployeeName, setClosedEmployeeName] = useState('');

  const mounted = useRef(true);
  const opsRef = useRef<OpsState>(EMPTY_OPS_STATE);
  const appActive = useRef(AppState.currentState === 'active');
  const catalogSyncing = useRef(false);
  const configSyncingRef = useRef(false);
  const uploading = useRef(false);
  const retryAttempt = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const settings = checkoutConfig?.settings ?? null;
  const employeeSession = isEmployeeSessionUsable(opsState.employeeSession)
    ? opsState.employeeSession
    : null;
  const activeShift =
    opsState.shift && opsState.shift.status === 'open' ? opsState.shift : null;
  const fixedEmployee =
    checkoutConfig && employeeSession
      ? checkoutConfig.employees.find(
          employee => employee.id === employeeSession.employeeUserId,
        ) ?? null
      : null;
  const ready =
    configIsReady(checkoutConfig) &&
    employeeSession !== null &&
    fixedEmployee !== null &&
    activeShift !== null &&
    activeShift.employeeUserId === employeeSession.employeeUserId;

  const refreshCatalog = useCallback(async () => {
    try {
      const [items, levels, last] = await Promise.all([
        loadCatalog(db),
        loadStock(db, config.storeId),
        readLastSyncedAt(db),
      ]);
      if (mounted.current) {
        setEntries(items);
        setStock(levels);
        setLastSyncedAt(last);
      }
    } catch (caught) {
      if (mounted.current) {
        setSyncError(messageFor(caught));
      }
    }
  }, [config.storeId, db]);

  const refreshSales = useCallback(async () => {
    try {
      const [recent, pending, remote] = await Promise.all([
        listLocalSales(db),
        countPendingLocalSales(db),
        listRemoteSales(db),
      ]);
      // Deduplicate: skip remote sales whose clientSaleId matches a local sale.
      const localClientIds = new Set(recent.map(s => s.clientSaleId));
      const filteredRemote = remote.filter(
        r => !r.clientSaleId || !localClientIds.has(r.clientSaleId),
      );
      const merged = [...recent, ...filteredRemote].sort((a, b) => {
        const aTime =
          'clientCreatedAt' in a ? a.clientCreatedAt : a.serverCreatedAt;
        const bTime =
          'clientCreatedAt' in b ? b.clientCreatedAt : b.serverCreatedAt;
        return bTime - aTime;
      });
      if (mounted.current) {
        setSales(merged);
        setPendingCount(pending);
      }
    } catch (caught) {
      if (mounted.current) {
        setSaleSyncError(messageFor(caught));
      }
    }
  }, [db]);

  const commitOps = useCallback(
    async (next: OpsState) => {
      opsRef.current = next;
      if (mounted.current) {
        setOpsState(next);
      }
      await saveOpsState(db, next);
    },
    [db],
  );

  const refreshShiftFor = useCallback(
    async (session: OpsEmployeeSession) => {
      if (
        opsRef.current.employeeSession?.token !== session.token ||
        session.offline
      ) {
        return;
      }
      setShiftLoading(true);
      setShiftError(null);
      try {
        const next = await fetchCurrentShift({
          baseUrl: config.baseUrl,
          token: config.token,
          employeeToken: session.token,
        });
        if (opsRef.current.employeeSession?.token !== session.token) {
          return;
        }
        await commitOps({ employeeSession: session, shift: next });
      } catch (caught) {
        if (caught instanceof OpsUnauthorizedError) {
          if (opsRef.current.employeeSession?.token === session.token) {
            opsRef.current = EMPTY_OPS_STATE;
            setOpsState(EMPTY_OPS_STATE);
            setOpsError(caught.message);
            await clearOpsState(db);
          }
        } else {
          // Keep the cached shift: an already-authorized drawer can keep selling
          // offline. The next successful refresh replaces the cached totals.
          setShiftError(messageFor(caught));
        }
      } finally {
        if (mounted.current) {
          setShiftLoading(false);
        }
      }
    },
    [commitOps, config.baseUrl, config.token, db],
  );

  /** Other open drawers in this store, and whether a manager closed this till's own drawer. */
  const refreshDrawers = useCallback(async () => {
    const shifts = await db
      .get<StoreShift>('store_shifts')
      .query(Q.where('store_id', config.storeId))
      .fetch();
    const own = opsRef.current.shift;
    const session = opsRef.current.employeeSession;
    const closedHere =
      own && shifts.find(s => s.shiftId === own.id && s.status === 'closed');
    if (closedHere && session) {
      if (session.offline) {
        await commitOps({ employeeSession: session, shift: null });
      }
      await refreshShiftFor(session);
      // Shown on the open-shift screen the till falls back to (the refresh clears old messages first).
      if (closedHere.closedBy === 'manager' && mounted.current) {
        setShiftError(
          'A manager closed this drawer from the web dashboard. Count the cash and open a new shift.',
        );
      }
    }
    if (mounted.current) {
      setStoreDrawers(
        shifts.filter(s => s.status === 'open' && s.shiftId !== own?.id),
      );
    }
  }, [commitOps, config.storeId, db, refreshShiftFor]);

  const runCatalogSync = useCallback(async () => {
    if (catalogSyncing.current || !mounted.current || !appActive.current) {
      return;
    }
    catalogSyncing.current = true;
    if (retryTimer.current) {
      clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
    setSyncState('syncing');
    setSyncError(null);

    try {
      await syncEvents({ db, baseUrl: config.baseUrl, token: config.token });
      // Initial inventory snapshot (once per store).
      const { readSetting, SETTING_KEYS } = await import('../db/settings');
      const watermarkKey = `${SETTING_KEYS.inventorySnapshotWatermark}${config.storeId}`;
      const existingWatermark = await readSetting(db, watermarkKey);
      if (!existingWatermark) {
        await syncInventorySnapshot({
          db,
          baseUrl: config.baseUrl,
          token: config.token,
          storeId: config.storeId,
        });
      }
      retryAttempt.current = 0;
      if (mounted.current) {
        setSyncState('idle');
        setAccountPaused(false);
        setLastSyncedAt(Date.now());
      }
      await refreshCatalog();
      await refreshSales();
      await refreshDrawers();
    } catch (caught) {
      if (!mounted.current) {
        return;
      }
      const paused =
        caught instanceof SyncUnauthorizedError &&
        (await fetchDeviceStatus({
          baseUrl: config.baseUrl,
          token: config.token,
        })) === 'paused';
      if (!mounted.current) {
        return;
      }
      setAccountPaused(paused);
      if (caught instanceof SyncUnauthorizedError && !paused) {
        setSyncState('unauthorized');
        setSyncError(caught.message);
      } else {
        // A paused account retries like a network error and resumes on its own.
        setSyncState('error');
        setSyncError(
          paused
            ? 'This business account is paused. Sales are kept on this till and upload when it is active again.'
            : messageFor(caught),
        );
        const delay = Math.min(
          60000,
          5000 * Math.pow(2, Math.min(retryAttempt.current, 4)),
        );
        retryAttempt.current += 1;
        retryTimer.current = setTimeout(() => {
          if (mounted.current && appActive.current) {
            runCatalogSync();
          }
        }, delay);
      }
    } finally {
      catalogSyncing.current = false;
    }
  }, [
    config.baseUrl,
    config.token,
    config.storeId,
    db,
    refreshCatalog,
    refreshDrawers,
    refreshSales,
  ]);

  const runConfigSync = useCallback(async () => {
    if (configSyncingRef.current || !mounted.current || !appActive.current) {
      return;
    }
    configSyncingRef.current = true;
    setConfigSyncing(true);
    try {
      const next = await syncCheckoutConfig({
        db,
        baseUrl: config.baseUrl,
        token: config.token,
        expectedStoreId: config.storeId,
      });
      if (mounted.current) {
        setCheckoutConfig(next);
        setConfigError(null);
      }
    } catch (caught) {
      if (mounted.current) {
        setConfigError(messageFor(caught));
      }
    } finally {
      configSyncingRef.current = false;
      if (mounted.current) {
        setConfigSyncing(false);
      }
    }
  }, [config.baseUrl, config.storeId, config.token, db]);

  const runUploads = useCallback(async () => {
    if (uploading.current || !mounted.current || !appActive.current) {
      return;
    }
    uploading.current = true;
    try {
      const drawers = await uploadPendingShifts({
        db,
        baseUrl: config.baseUrl,
        token: config.token,
      });
      if (drawers.waiting > 0) {
        if (mounted.current) {
          setSaleSyncError(
            drawers.error ?? 'A drawer opened offline is waiting to upload.',
          );
        }
        return;
      }
      const result = await syncPendingSales({
        db,
        baseUrl: config.baseUrl,
        token: config.token,
      });
      if (mounted.current) {
        setSaleSyncError(
          result.failed > 0
            ? result.firstError ?? 'Some sales are waiting to upload.'
            : drawers.error,
        );
      }
    } catch (caught) {
      if (mounted.current) {
        setSaleSyncError(messageFor(caught));
      }
    } finally {
      uploading.current = false;
      await refreshSales();
    }
  }, [config.baseUrl, config.token, db, refreshSales]);

  const refreshCheckoutSnapshot = useCallback(async () => {
    try {
      const cached = await loadCheckoutConfig(db);
      if (mounted.current && cached) {
        setCheckoutConfig(cached);
      }
    } catch {
      // A corrupt/absent snapshot is handled by configIsReady and the live refresh.
    }
  }, [db]);

  async function signInEmployee(
    employee: Employee,
    pin: string,
  ): Promise<void> {
    let session: OpsEmployeeSession;
    try {
      const result = await loginEmployeeWithPass({
        baseUrl: config.baseUrl,
        token: config.token,
        employeeUserId: employee.id,
        pin,
      });
      session = result.session;
      if (result.offlinePass) {
        await savePass(db, result.offlinePass);
      }
    } catch (caught) {
      if (!(caught instanceof SyncNetworkError)) {
        throw caught;
      }
      // No internet: check the PIN against this employee's offline pass.
      session = await signInOffline(db, employee.id, pin);
    }
    setOpsError(null);
    setShiftError(null);
    setCart([]);
    setCheckoutOpen(false);
    setReceiptId(null);
    if (session.offline) {
      // Keep the drawer this till already has open (whoever owns it).
      const kept = opsRef.current.shift;
      await commitOps({
        employeeSession: session,
        shift: kept?.status === 'open' ? kept : null,
      });
      return;
    }
    await commitOps({ employeeSession: session, shift: null });
    // A drawer opened offline must reach the server before the live shift is fetched.
    await runUploads();
    await refreshShiftFor(session);
  }

  async function signOutEmployee(): Promise<void> {
    const session = opsRef.current.employeeSession;
    if (!session) {
      return;
    }
    const shift = opsRef.current.shift;
    if (session.offline) {
      setCart([]);
      setCheckoutOpen(false);
      setReceiptId(null);
      setShiftCloseOpen(false);
      setShiftError(null);
      await commitOps({
        employeeSession: null,
        shift: shift?.status === 'open' ? shift : null,
      });
      return;
    }
    if (
      shift &&
      shift.status === 'open' &&
      shift.employeeUserId === session.employeeUserId
    ) {
      Alert.alert(
        'Close the shift first',
        'Count and close this drawer before signing the employee out.',
      );
      return;
    }
    try {
      await logoutEmployee({
        baseUrl: config.baseUrl,
        token: config.token,
        employeeToken: session.token,
      });
    } catch (caught) {
      if (!(caught instanceof OpsUnauthorizedError)) {
        Alert.alert('Could not sign out', messageFor(caught));
        return;
      }
    }
    opsRef.current = EMPTY_OPS_STATE;
    setOpsState(EMPTY_OPS_STATE);
    setOpsError(null);
    setShiftError(null);
    setCart([]);
    setCheckoutOpen(false);
    setReceiptId(null);
    setShiftCloseOpen(false);
    await clearOpsState(db);
  }

  async function openDrawer(openingFloat: string): Promise<void> {
    const session = opsRef.current.employeeSession;
    if (!session) {
      throw new Error('Sign in an employee before opening a shift.');
    }
    let opened: OpsShift;
    try {
      if (session.offline) {
        throw new SyncNetworkError();
      }
      opened = await openShift({
        baseUrl: config.baseUrl,
        token: config.token,
        employeeToken: session.token,
        openingFloat,
      });
    } catch (caught) {
      if (!(caught instanceof SyncNetworkError) || !settings) {
        throw caught;
      }
      // No internet: open the drawer here; it uploads with its own id when back online.
      opened = await openShiftOffline(db, session, openingFloat, {
        code: settings.currencyCode,
        scale: settings.currencyScale,
      });
    }
    setShiftError(null);
    await commitOps({ employeeSession: session, shift: opened });
  }

  async function closeDrawer(
    countedCash: string,
    note: string | null,
  ): Promise<void> {
    const session = opsRef.current.employeeSession;
    const shift = opsRef.current.shift;
    if (!session || !shift) {
      throw new Error('There is no open shift on this terminal.');
    }
    if (session.offline) {
      throw new Error(
        'Closing a drawer needs internet. When it is back, sign out and sign in again with your PIN.',
      );
    }
    const closed = await closeShift({
      baseUrl: config.baseUrl,
      token: config.token,
      employeeToken: session.token,
      shiftId: shift.id,
      countedCash,
      note,
    });
    setClosedEmployeeName(session.displayName ?? session.email);
    setClosedShift(closed);
    setShiftCloseOpen(false);
    setCheckoutOpen(false);
    setReceiptId(null);
    setCart([]);
    setShiftError(null);
    opsRef.current = EMPTY_OPS_STATE;
    setOpsState(EMPTY_OPS_STATE);
    await clearOpsState(db);
  }

  async function refreshShift(): Promise<void> {
    const session = opsRef.current.employeeSession;
    if (!session) {
      return;
    }
    await refreshShiftFor(session);
  }

  useEffect(() => {
    mounted.current = true;
    Promise.all([refreshCatalog(), refreshSales(), refreshCheckoutSnapshot()]);

    const catalogSubscription = db
      .withChangesForTables(['products', 'variants'])
      .subscribe(() => {
        refreshCatalog();
      });
    const saleSubscription = db
      .withChangesForTables(['local_sales'])
      .subscribe(() => {
        refreshSales();
      });

    return () => {
      mounted.current = false;
      catalogSubscription.unsubscribe();
      saleSubscription.unsubscribe();
    };
  }, [db, refreshCatalog, refreshCheckoutSnapshot, refreshSales]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const stored = await loadOpsState(db);
        if (cancelled) {
          return;
        }
        const session = isEmployeeSessionUsable(stored.employeeSession)
          ? stored.employeeSession
          : null;
        if (stored.employeeSession && !session) {
          opsRef.current = EMPTY_OPS_STATE;
          setOpsState(EMPTY_OPS_STATE);
          setOpsError('The employee session expired. Sign in again.');
          await clearOpsState(db);
        } else {
          opsRef.current = stored;
          setOpsState(stored);
          if (session) {
            await refreshShiftFor(session);
          }
        }
      } catch (caught) {
        if (!cancelled) {
          setOpsError(messageFor(caught));
        }
      } finally {
        if (!cancelled) {
          setOpsLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [db, refreshShiftFor]);

  useEffect(() => {
    const session = opsState.employeeSession;
    if (!session || !isEmployeeSessionUsable(session)) {
      return;
    }
    const delay = Math.max(0, session.expiresAt - Date.now());
    const timer = setTimeout(() => {
      const kept = opsRef.current.shift;
      const next = {
        employeeSession: null,
        shift: kept?.status === 'open' ? kept : null,
      };
      opsRef.current = next;
      setOpsState(next);
      setOpsError('The employee session expired. Sign in again.');
      setCart([]);
      setCheckoutOpen(false);
      saveOpsState(db, next).catch(() => undefined);
    }, delay);
    return () => clearTimeout(timer);
  }, [db, opsState.employeeSession]);

  useEffect(() => {
    runCatalogSync();
    runConfigSync();
    runUploads();
  }, [runCatalogSync, runConfigSync, runUploads]);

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
        runCatalogSync();
        runConfigSync();
        runUploads();
        const session = opsRef.current.employeeSession;
        if (session && isEmployeeSessionUsable(session)) {
          refreshShiftFor(session);
        }
      }
    });
    return () => {
      subscription.remove();
      if (retryTimer.current) {
        clearTimeout(retryTimer.current);
        retryTimer.current = null;
      }
    };
  }, [refreshShiftFor, runCatalogSync, runConfigSync, runUploads]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (appActive.current) {
        // Pull too, so stock, prices and sales from other tills arrive without a tap.
        runUploads();
        runCatalogSync();
      }
    }, 30000);
    return () => clearInterval(timer);
  }, [runCatalogSync, runUploads]);

  const employeeName = (userId: string) => {
    const employee = checkoutConfig?.employees.find(
      candidate => candidate.id === userId,
    );
    return employee?.displayName ?? employee?.email ?? 'Former employee';
  };

  const visibleEntries = useMemo(
    () => searchCatalog(entries, query),
    [entries, query],
  );

  const cartPreview = useMemo(() => {
    if (!checkoutConfig || cart.length === 0) {
      return { preview: null, error: null as string | null };
    }
    try {
      return {
        preview: previewSale(checkoutConfig, cart),
        error: null as string | null,
      };
    } catch (caught) {
      return { preview: null, error: messageFor(caught) };
    }
  }, [cart, checkoutConfig]);

  if (closedShift) {
    return (
      <ShiftClosedScreen
        employeeName={closedEmployeeName}
        onDone={() => {
          setClosedShift(null);
          setOpsError(null);
        }}
        shift={closedShift}
      />
    );
  }

  if (opsLoading) {
    return (
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <View style={styles.empty}>
          <ActivityIndicator />
          <Text style={styles.emptyText}>Loading the employee session…</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (!employeeSession) {
    return (
      <EmployeeLoginScreen
        config={checkoutConfig}
        configError={configError}
        initialError={opsError}
        onDisconnect={confirmSignOut}
        onLogin={signInEmployee}
        onRefreshConfig={runConfigSync}
      />
    );
  }

  if (
    activeShift &&
    activeShift.employeeUserId !== employeeSession.employeeUserId
  ) {
    return (
      <ShiftBlockedScreen
        onRefreshShift={refreshShift}
        onSignOut={signOutEmployee}
        session={employeeSession}
        shift={activeShift}
        shiftError={shiftError}
      />
    );
  }

  if (!activeShift) {
    return (
      <ShiftOpenScreen
        onOpenShift={openDrawer}
        onRefreshShift={refreshShift}
        onSignOut={signOutEmployee}
        session={employeeSession}
        shiftError={shiftError}
        shiftLoading={shiftLoading}
      />
    );
  }

  function addToCart(
    entry: CatalogEntry,
    variant: CatalogEntry['variants'][number],
  ) {
    if (!ready) {
      Alert.alert(
        'Checkout unavailable',
        'Sign in an employee and open a shift before adding items.',
      );
      return;
    }
    if (entry.product.archivedAt !== null || variant.archivedAt !== null) {
      Alert.alert('Archived item', 'This product or variant cannot be sold.');
      return;
    }
    setCart(current => {
      const existing = current.find(
        line => line.variantId === variant.externalRef,
      );
      if (existing) {
        try {
          return current.map(line =>
            line.variantId === variant.externalRef
              ? { ...line, quantity: addQuantityWhole(line.quantity, 1) }
              : line,
          );
        } catch (caught) {
          Alert.alert('Quantity too large', messageFor(caught));
          return current;
        }
      }
      return [
        ...current,
        {
          productId: entry.product.externalRef,
          variantId: variant.externalRef,
          sku: variant.sku,
          productName: entry.product.name,
          variantName: variant.name,
          description: entry.product.description,
          unitPrice: variant.sellingPrice,
          quantity: '1',
        },
      ];
    });
  }

  function openCheckout() {
    if (!ready) {
      Alert.alert(
        'Checkout unavailable',
        'Configure checkout, sign in an employee and open a shift first.',
      );
      return;
    }
    if (cart.length === 0) {
      return;
    }
    setCheckoutOpen(true);
  }

  async function completeSale(
    tenders: Parameters<typeof createLocalSale>[1]['tenders'],
  ) {
    if (!checkoutConfig || !fixedEmployee || !employeeSession || !activeShift) {
      throw new Error(
        'The employee session or open shift is no longer available.',
      );
    }
    if (activeShift.employeeUserId !== employeeSession.employeeUserId) {
      throw new Error('This shift belongs to another employee.');
    }
    const detail: LocalSaleDetail = await createLocalSale(db, {
      config: checkoutConfig,
      employee: fixedEmployee,
      shiftId: activeShift.id,
      employeeSessionId: employeeSession.employeeSessionId,
      employeeSessionToken: employeeSession.token,
      lines: cart,
      tenders,
    });
    setCheckoutOpen(false);
    setCart([]);
    setReceiptId(detail.sale.clientSaleId);
    await refreshSales();
    syncPendingSales({ db, baseUrl: config.baseUrl, token: config.token })
      .then(result => {
        setSaleSyncError(null);
        if (result.failed > 0) {
          setSaleSyncError(
            result.firstError ?? 'Some sales are waiting to upload.',
          );
        }
        refreshShiftFor(employeeSession);
      })
      .catch(caught => {
        setSaleSyncError(messageFor(caught));
      })
      .finally(() => {
        refreshSales();
      });
  }

  async function retrySale(clientSaleId: string) {
    await uploadLocalSale(
      { db, baseUrl: config.baseUrl, token: config.token },
      clientSaleId,
    );
    await refreshSales();
  }

  function confirmSignOut() {
    Alert.alert(
      'Disconnect this terminal?',
      'The device token and cached catalog will be removed. Local receipts are removed only after every sale is confirmed; pending or rejected sales block disconnect.',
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
                Alert.alert('Cannot disconnect', messageFor(caught));
              }
            })();
          },
        },
      ],
    );
  }

  function manualSync() {
    retryAttempt.current = 0;
    runCatalogSync();
    runConfigSync();
    runUploads();
    refreshShift();
  }

  const statusLine = (() => {
    if (syncState === 'syncing') {
      return 'Syncing catalog…';
    }
    if (syncState === 'unauthorized') {
      return 'Device credential rejected';
    }
    if (accountPaused) {
      return 'Business account paused';
    }
    if (syncState === 'error') {
      return 'Offline — using cached catalog and checkout settings';
    }
    if (lastSyncedAt) {
      return `Catalog synced ${formatTimestamp(lastSyncedAt)}`;
    }
    return 'Catalog up to date';
  })();

  const checkoutStatus = (() => {
    if (configSyncing) {
      return 'Refreshing checkout settings…';
    }
    if (!checkoutConfig) {
      return configError
        ? 'Checkout settings unavailable'
        : 'Loading checkout settings…';
    }
    if (!checkoutConfig.settings) {
      return 'Checkout is not configured for this store';
    }
    if (checkoutConfig.employees.length === 0) {
      return 'No active employees are available';
    }
    if (configError) {
      return `Using checkout settings cached ${formatTimestamp(
        checkoutConfig.fetchedAt,
      )}`;
    }
    return `Checkout ${
      checkoutConfig.settings.currencyCode
    } · tax ${formatTaxRatePercent(checkoutConfig.settings.taxRate)} · ${
      checkoutConfig.employees.length
    } employee${checkoutConfig.employees.length === 1 ? '' : 's'}`;
  })();

  const columns = width >= 900 ? 4 : width >= 600 ? 3 : 2;
  const totalLabel =
    cartPreview.preview && settings
      ? formatCurrency(
          cartPreview.preview.totals.total,
          settings.currencyScale,
          settings.currencyCode,
        )
      : '—';

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <View style={styles.titleBlock}>
            <Text style={styles.title} numberOfLines={1}>
              {checkoutConfig?.storeName ??
                `Store ${config.storeId.slice(0, 8)}`}
            </Text>
            <View style={styles.onlineRow}>
              <View
                style={[
                  styles.dot,
                  syncState === 'error' && styles.dotWarn,
                  syncState === 'unauthorized' && styles.dotError,
                  employeeSession.offline && styles.dotWarn,
                ]}
              />
              <Text style={styles.onlineText}>
                {fixedEmployee?.displayName ?? employeeSession.email} · drawer
                open
              </Text>
            </View>
          </View>
          <Pressable
            accessibilityRole="button"
            onPress={confirmSignOut}
            style={styles.linkButton}
          >
            <Text style={styles.linkText}>Disconnect</Text>
          </Pressable>
        </View>

        <View style={styles.tabs}>
          <Pressable
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === 'sell' }}
            onPress={() => setTab('sell')}
            style={[styles.tab, tab === 'sell' && styles.tabSelected]}
          >
            <Text
              style={[styles.tabText, tab === 'sell' && styles.tabTextSelected]}
            >
              Sell
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === 'receipts' }}
            onPress={() => setTab('receipts')}
            style={[styles.tab, tab === 'receipts' && styles.tabSelected]}
          >
            <Text
              style={[
                styles.tabText,
                tab === 'receipts' && styles.tabTextSelected,
              ]}
            >
              Receipts{sales.length > 0 ? ` (${sales.length})` : ''}
            </Text>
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
            <Text
              style={[
                styles.status,
                !ready && styles.statusWarn,
                configError && ready && styles.statusWarn,
              ]}
              testID="checkout-status"
            >
              {checkoutStatus}
            </Text>
            {pendingCount > 0 ? (
              <Text style={styles.statusWarn}>
                {pendingCount} sale{pendingCount === 1 ? '' : 's'} waiting to
                upload
              </Text>
            ) : null}
            {saleSyncError && !accountPaused ? (
              <Text numberOfLines={2} style={styles.errorDetail}>
                {saleSyncError}
              </Text>
            ) : null}
            {syncError || configError ? (
              <Text numberOfLines={2} style={styles.errorDetail}>
                {syncError ?? configError}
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

        <View style={styles.shiftCard}>
          <View style={styles.shiftTextBlock}>
            <Text style={styles.shiftTitle} testID="shift-employee">
              Drawer · expected{' '}
              {formatCurrency(
                activeShift.expectedCash,
                activeShift.currencyScale,
                activeShift.currencyCode,
              )}
            </Text>
            {employeeSession.offline ? (
              <Text style={styles.shiftMeta} testID="offline-sign-in">
                Signed in without internet. Closing the drawer needs an online
                sign-in.
              </Text>
            ) : null}
            <Text style={styles.shiftMeta}>
              Opened {formatTimestamp(Date.parse(activeShift.openedAt))} · float{' '}
              {formatCurrency(
                activeShift.openingFloat,
                activeShift.currencyScale,
                activeShift.currencyCode,
              )}
            </Text>
            <Text style={styles.shiftMeta} testID="shift-expected">
              Cash taken{' '}
              {formatCurrency(
                activeShift.cashTendersTotal,
                activeShift.currencyScale,
                activeShift.currencyCode,
              )}{' '}
              · {activeShift.saleCount} sale
              {activeShift.saleCount === 1 ? '' : 's'}
            </Text>
            {storeDrawers.length > 0 ? (
              <Text style={styles.shiftMeta} testID="other-drawers">
                Also open:{' '}
                {storeDrawers
                  .map(
                    d =>
                      `${employeeName(
                        d.employeeUserId,
                      )} since ${formatTimestamp(d.openedAt)}`,
                  )
                  .join(', ')}
              </Text>
            ) : null}
            {shiftLoading ? (
              <Text style={styles.shiftMeta}>Refreshing drawer totals…</Text>
            ) : null}
            {shiftError && !accountPaused ? (
              <Text style={styles.shiftError}>{shiftError}</Text>
            ) : null}
          </View>
          <View style={styles.shiftActions}>
            <Pressable
              accessibilityRole="button"
              disabled={shiftLoading}
              onPress={refreshShift}
              style={[styles.shiftButton, shiftLoading && styles.disabled]}
            >
              <Text style={styles.shiftButtonText}>Refresh</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => setShiftCloseOpen(true)}
              style={styles.shiftButton}
              testID="open-close-shift"
            >
              <Text style={styles.shiftButtonText}>Close shift</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={signOutEmployee}
              style={styles.shiftLinkButton}
              testID="sign-out-employee"
            >
              <Text style={styles.shiftLinkText}>Sign out</Text>
            </Pressable>
          </View>
        </View>

        {tab === 'sell' ? (
          <>
            <TextInput
              autoCapitalize="none"
              autoCorrect={false}
              onChangeText={text => {
                setQuery(text);
                handleBarcode(text);
              }}
              placeholder="Scan or search name, SKU or barcode"
              style={styles.search}
              testID="catalog-search-input"
              value={query}
            />
            <Text style={styles.resultCount}>
              {visibleEntries.length} of {entries.length} products
              {!ready ? ' · checkout disabled until configured' : ''}
            </Text>
          </>
        ) : null}
      </View>

      {tab === 'sell' ? (
        <>
          <FlatList
            key={`grid-${columns}`}
            numColumns={columns}
            columnWrapperStyle={styles.gridRow}
            contentContainerStyle={styles.listContent}
            data={visibleEntries}
            extraData={[stock, checkoutConfig, ready]}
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
            renderItem={({ item }) => (
              <ProductCard
                entry={item}
                stock={stock}
                currencyScale={checkoutConfig?.settings?.currencyScale}
                canSell={ready}
                onAdd={variant => addToCart(item, variant)}
              />
            )}
          />
          {cart.length > 0 ? (
            <View style={styles.cartBar}>
              {cartPreview.error ? (
                <Text style={styles.cartError}>{cartPreview.error}</Text>
              ) : null}
              <Pressable
                accessibilityRole="button"
                onPress={openCheckout}
                style={({ pressed }) => [
                  styles.reviewButton,
                  pressed && styles.pressed,
                ]}
                testID="review-sale"
              >
                <Text style={styles.reviewCount}>
                  {cart.reduce(
                    (n, line) => n + (Number(line.quantity) || 0),
                    0,
                  )}{' '}
                  item
                  {cart.length === 1 && Number(cart[0].quantity) === 1
                    ? ''
                    : 's'}
                </Text>
                <Text style={styles.reviewText}>Charge {totalLabel}</Text>
              </Pressable>
            </View>
          ) : null}
        </>
      ) : (
        <FlatList
          contentContainerStyle={styles.listContent}
          data={sales}
          keyExtractor={sale =>
            sale instanceof LocalSale ? sale.clientSaleId : sale.serverSaleId
          }
          ListEmptyComponent={
            <View style={styles.empty}>
              <Text style={styles.emptyText}>
                No receipts yet. Completed sales are saved here before upload.
              </Text>
            </View>
          }
          renderItem={({ item }) => (
            <Pressable
              accessibilityRole="button"
              onPress={() =>
                item instanceof LocalSale
                  ? setReceiptId(item.clientSaleId)
                  : setRemoteReceipt(item)
              }
              style={({ pressed }) => [
                styles.receiptRow,
                pressed && styles.pressed,
              ]}
            >
              <View style={styles.receiptRowMain}>
                <Text style={styles.receiptTotal}>
                  {formatCurrency(
                    item.total,
                    item.currencyScale,
                    item.currencyCode,
                  )}
                </Text>
                <Text style={styles.receiptMeta}>
                  {formatTimestamp(
                    item instanceof LocalSale
                      ? item.clientCreatedAt
                      : item.serverCreatedAt,
                  )}{' '}
                  · {employeeName(item.employeeUserId)}
                </Text>
                <Text style={styles.receiptMeta} numberOfLines={1}>
                  {item instanceof RemoteSale
                    ? item.serverSaleId
                    : item.clientSaleId}
                </Text>
              </View>
              <Text
                style={[
                  styles.statusPill,
                  statusPillStyle(
                    item instanceof LocalSale ? item.status : 'synced',
                  ),
                ]}
              >
                {item instanceof LocalSale
                  ? localSaleStatusLabel(item.status)
                  : 'Synced'}
              </Text>
            </Pressable>
          )}
        />
      )}

      {checkoutConfig && fixedEmployee ? (
        <CheckoutModal
          config={checkoutConfig}
          employee={fixedEmployee}
          lines={cart}
          onClose={() => setCheckoutOpen(false)}
          onComplete={completeSale}
          onLinesChange={setCart}
          visible={checkoutOpen}
        />
      ) : null}

      <ShiftCloseModal
        onClose={() => setShiftCloseOpen(false)}
        onConfirm={closeDrawer}
        shift={activeShift}
        visible={shiftCloseOpen}
      />

      <ReceiptModal
        clientSaleId={receiptId}
        db={db}
        employeeName={employeeName}
        onClose={() => setReceiptId(null)}
        onRetry={retrySale}
      />

      <RemoteReceiptModal
        db={db}
        employeeName={
          remoteReceipt ? employeeName(remoteReceipt.employeeUserId) : ''
        }
        onClose={() => setRemoteReceipt(null)}
        sale={remoteReceipt}
      />
    </SafeAreaView>
  );
}

function ProductCard({
  entry,
  stock,
  currencyScale,
  canSell,
  onAdd,
}: {
  entry: CatalogEntry;
  stock: Map<string, string>;
  currencyScale: number | undefined;
  canSell: boolean;
  onAdd: (variant: CatalogEntry['variants'][number]) => void;
}) {
  const archived = entry.product.archivedAt !== null;

  return (
    <View style={[styles.card, archived && styles.cardArchived]}>
      <Text style={styles.productName} numberOfLines={2}>
        {entry.product.name}
      </Text>
      {archived ? <Text style={styles.badge}>Archived</Text> : null}
      {entry.variants.length === 0 ? (
        <Text style={styles.noVariants}>No variants</Text>
      ) : (
        entry.variants.map(variant => {
          const cannotSell =
            !canSell || archived || variant.archivedAt !== null;
          const named =
            entry.variants.length > 1 || variant.archivedAt !== null;
          return (
            <Pressable
              key={variant.id}
              accessibilityRole="button"
              accessibilityLabel={`Add ${entry.product.name} ${variant.name}`}
              disabled={cannotSell}
              onPress={() => onAdd(variant)}
              style={({ pressed }) => [
                styles.variantRow,
                pressed && styles.variantPressed,
                cannotSell && styles.disabled,
              ]}
              testID={`add-${variant.sku}`}
            >
              <View style={styles.variantText}>
                {named ? (
                  <Text style={styles.variantName} numberOfLines={1}>
                    {variant.name}
                    {variant.archivedAt !== null ? ' · archived' : ''}
                  </Text>
                ) : null}
                <Text style={styles.price}>
                  {formatPrice(variant.sellingPrice, currencyScale)}
                </Text>
                <Text
                  style={styles.variantMeta}
                  testID={`stock-${variant.sku}`}
                >
                  {stock.get(variant.externalRef) ?? '0'} in stock
                </Text>
              </View>
              <View style={styles.addButton}>
                <Text style={styles.addText}>+</Text>
              </View>
            </Pressable>
          );
        })
      )}
    </View>
  );
}

const INK = '#0b2a3c';
const MUTED = '#6b8191';
const LINE = '#e6edf1';
const GO = '#ef5b45';

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#f4f7f9' },
  header: {
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 10,
    gap: 10,
    backgroundColor: '#ffffff',
    borderBottomWidth: 1,
    borderBottomColor: LINE,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  titleBlock: { flex: 1, gap: 3 },
  title: { fontSize: 22, fontWeight: '800', color: INK, letterSpacing: -0.4 },
  onlineRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#2bb39a' },
  dotWarn: { backgroundColor: '#d97706' },
  dotError: { backgroundColor: '#dc2626' },
  onlineText: { fontSize: 13, color: MUTED, fontWeight: '500' },
  linkButton: { paddingVertical: 6, paddingHorizontal: 4 },
  linkText: { fontSize: 13, color: MUTED },
  tabs: {
    flexDirection: 'row',
    backgroundColor: '#f4f7f9',
    borderRadius: 12,
    padding: 4,
  },
  tab: { flex: 1, alignItems: 'center', paddingVertical: 9, borderRadius: 9 },
  tabSelected: {
    backgroundColor: '#ffffff',
    shadowColor: '#000',
    shadowOpacity: 0.08,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
    elevation: 2,
  },
  tabText: { fontSize: 15, fontWeight: '600', color: MUTED },
  tabTextSelected: { color: INK },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  statusTextBlock: { flex: 1, gap: 1 },
  status: { fontSize: 12, color: MUTED },
  statusWarn: { fontSize: 12, color: '#b45309', fontWeight: '600' },
  statusError: { color: '#b91c1c' },
  errorDetail: { fontSize: 11, color: MUTED },
  shiftCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 12,
    backgroundColor: '#e3f6f0',
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  shiftTextBlock: { flex: 1, gap: 2 },
  shiftTitle: { fontSize: 15, fontWeight: '700', color: '#0b5a4a' },
  shiftMeta: { fontSize: 12, lineHeight: 17, color: '#1f7a66' },
  shiftError: {
    fontSize: 12,
    lineHeight: 17,
    color: '#b91c1c',
    fontWeight: '600',
  },
  shiftActions: { alignItems: 'flex-end', gap: 6 },
  shiftButton: {
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 7,
    backgroundColor: '#ffffff',
  },
  shiftButtonText: { fontSize: 13, fontWeight: '600', color: '#0b5a4a' },
  shiftLinkButton: { paddingVertical: 2 },
  shiftLinkText: { fontSize: 13, color: '#1f7a66', fontWeight: '600' },
  smallButton: {
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: '#f4f7f9',
  },
  smallButtonText: { fontSize: 13, fontWeight: '600', color: INK },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.35 },
  search: {
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    fontSize: 16,
    color: INK,
    backgroundColor: '#f4f7f9',
  },
  resultCount: { fontSize: 12, color: MUTED },
  listContent: { padding: 12, gap: 12, flexGrow: 1 },
  gridRow: { gap: 12 },
  card: {
    flex: 1,
    backgroundColor: '#ffffff',
    borderRadius: 16,
    padding: 14,
    gap: 10,
    shadowColor: '#000',
    shadowOpacity: 0.05,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 1,
  },
  cardArchived: { opacity: 0.6 },
  productName: { fontSize: 16, fontWeight: '700', color: INK, minHeight: 40 },
  badge: {
    alignSelf: 'flex-start',
    fontSize: 11,
    fontWeight: '600',
    color: MUTED,
    backgroundColor: '#f4f7f9',
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  noVariants: { fontSize: 13, color: '#9fb0bc' },
  variantRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    borderRadius: 12,
    padding: 10,
    backgroundColor: '#f4f7f9',
  },
  variantPressed: { backgroundColor: '#ffe4de' },
  variantText: { flex: 1, gap: 2 },
  variantName: { fontSize: 13, fontWeight: '600', color: '#2d4a5c' },
  variantMeta: { fontSize: 12, color: MUTED },
  price: { fontSize: 20, fontWeight: '800', color: INK },
  addButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: GO,
  },
  addText: {
    color: '#ffffff',
    fontSize: 22,
    fontWeight: '700',
    lineHeight: 24,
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
    fontSize: 15,
    lineHeight: 21,
    color: MUTED,
  },
  cartBar: {
    gap: 6,
    backgroundColor: '#ffffff',
    borderTopWidth: 1,
    borderTopColor: LINE,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  cartError: { fontSize: 13, color: '#b91c1c' },
  reviewButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: GO,
    borderRadius: 14,
    paddingHorizontal: 20,
    paddingVertical: 16,
  },
  reviewCount: { color: '#ffe4de', fontSize: 15, fontWeight: '600' },
  reviewText: { color: '#ffffff', fontSize: 18, fontWeight: '800' },
  receiptRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 16,
  },
  receiptRowMain: { flex: 1, gap: 3 },
  receiptTotal: { fontSize: 18, fontWeight: '800', color: INK },
  receiptMeta: { fontSize: 12, color: MUTED },
  statusPill: {
    overflow: 'hidden',
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
    fontSize: 12,
    fontWeight: '700',
  },
  statusSynced: { backgroundColor: '#d1fae5', color: '#0b5a4a' },
  statusPending: { backgroundColor: '#fef3c7', color: '#92400e' },
  statusProblem: { backgroundColor: '#fee2e2', color: '#991b1b' },
});
