import type { Database } from '@nozbe/watermelondb';
import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { LocalSale } from '../db/models';
import { formatConfiguredMoney, formatCurrency, formatTaxRatePercent, formatTimestamp } from '../sales/format';
import {
  getLocalSale,
  localSaleStatusLabel,
  type LocalSaleDetail,
} from '../sales/local';
import { generateReceiptData, noopPrinterModule } from '../printer/printer';

interface Props {
  db: Database;
  clientSaleId: string | null;
  onClose: () => void;
  onRetry: (clientSaleId: string) => Promise<void>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'The receipt could not be loaded.';
}

/** Default printer configuration (58mm, auto-cut). */
const defaultPrinterConfig: import('../printer/printer').PrinterConfig = {
  layout: '58mm',
  leftMargin: 0,
  rightMargin: 0,
  lineSpacing: 30,
  autoCut: true,
};

/** Printer module instance (noop by default; native module replaces it). */
let printerModule: import('../printer/printer').PrinterModule = noopPrinterModule;

/** Set the printer module (native bridge should call this). */
export function setPrinterModule(module: import('../printer/printer').PrinterModule): void {
  printerModule = module;
}

/** Print the current receipt. */
async function printReceipt(detail: LocalSaleDetail): Promise<void> {
  // Generate receipt data from the immutable sale snapshot
  const receiptData = generateReceiptData(detail, defaultPrinterConfig);

  // Print via the printer module
  try {
    await printerModule.print(receiptData);
  } catch (e) {
    console.error('Print error:', e);
    Alert.alert('Print error', 'Could not print receipt. Check printer connection.');
  }
}

function statusStyle(status: LocalSale['status']) {
  if (status === 'synced') {
    return styles.statusSynced;
  }
  if (status === 'pending') {
    return styles.statusPending;
  }
  return styles.statusProblem;
}

function tenderLabel(type: string): string {
  if (type === 'cash') {
    return 'Cash';
  }
  if (type === 'check') {
    return 'Check';
  }
  return 'External terminal';
}

/**
 * Immutable local receipt. The financial fields come from the sale committed on this
 * terminal, not from a later catalog or checkout-settings read. Upload status is shown
 * separately so a pending or rejected upload is visible without altering the receipt.
 */
export function ReceiptModal({ db, clientSaleId, onClose, onRetry }: Props) {
  const [detail, setDetail] = useState<LocalSaleDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [retrying, setRetrying] = useState(false);

  const reload = useCallback(async () => {
    if (!clientSaleId) {
      setDetail(null);
      return;
    }
    setLoading(true);
    try {
      const next = await getLocalSale(db, clientSaleId);
      setDetail(next);
      setError(next ? null : 'The local receipt could not be found.');
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setLoading(false);
    }
  }, [clientSaleId, db]);

  useEffect(() => {
    if (clientSaleId) {
      reload();
    } else {
      setDetail(null);
      setError(null);
    }
  }, [clientSaleId, reload]);

  useEffect(() => {
    const subscription = db
      .withChangesForTables(['local_sales'])
      .subscribe(() => {
        if (clientSaleId) {
          reload();
        }
      });
    return () => subscription.unsubscribe();
  }, [clientSaleId, db, reload]);

  async function retry() {
    if (!detail || retrying) {
      return;
    }
    setRetrying(true);
    setError(null);
    try {
      await onRetry(detail.sale.clientSaleId);
      await reload();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setRetrying(false);
    }
  }

  const sale = detail?.sale ?? null;
  const status = sale?.status ?? 'pending';

  return (
    <Modal
      animationType="slide"
      onRequestClose={onClose}
      transparent={false}
      visible={clientSaleId !== null}
    >
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <View style={styles.header}>
          <View>
            <Text style={styles.eyebrow}>Receipt</Text>
            <Text style={styles.title}>
              {sale ? formatCurrency(sale.total, sale.currencyScale, sale.currencyCode) : 'Sale'}
            </Text>
          </View>
          <Pressable accessibilityRole="button" onPress={onClose} style={styles.closeButton}>
            <Text style={styles.closeText}>Close</Text>
          </Pressable>
          {detail && sale ? (
            <Pressable accessibilityRole="button" onPress={() => detail && printReceipt(detail)} style={styles.printButton}>
              <Text style={styles.printButtonText}>Print</Text>
            </Pressable>
          ) : null}
        </View>

        {loading && !detail ? (
          <View style={styles.center}>
            <ActivityIndicator />
          </View>
        ) : error && !detail ? (
          <View style={styles.center}>
            <Text style={styles.error}>{error}</Text>
          </View>
        ) : detail && sale ? (
          <ScrollView contentContainerStyle={styles.content}>
            <View style={styles.statusRow}>
              <Text style={[styles.statusPill, statusStyle(status)]}>
                {localSaleStatusLabel(status)}
              </Text>
              {sale.serverSaleNumber !== null ? (
                <Text style={styles.saleNumber}>Server sale #{sale.serverSaleNumber}</Text>
              ) : (
                <Text style={styles.saleNumber}>Local only</Text>
              )}
            </View>

            {status === 'pending' ? (
              <Text style={styles.notice}>
                Saved on this terminal before upload. It uploads automatically when the server is
                reachable; retrying uses the same sale id, so it cannot create a duplicate.
              </Text>
            ) : status === 'rejected' ? (
              <Text style={styles.problem}>
                The server rejected this sale. It remains on the terminal for review.
                {sale.lastError ? ` ${sale.lastError}` : ''}
              </Text>
            ) : status === 'conflict' ? (
              <Text style={styles.problem}>
                The server reports an idempotency conflict for this sale id. No additional sale
                was created. This receipt needs owner review.
                {sale.lastError ? ` ${sale.lastError}` : ''}
              </Text>
            ) : null}

            {error ? <Text style={styles.error}>{error}</Text> : null}

            <View style={styles.receipt}>
              <Text style={styles.storeName}>{sale.storeName}</Text>
              <Text style={styles.meta}>{formatTimestamp(sale.clientCreatedAt)}</Text>
              <Text style={styles.meta}>Employee: {sale.employeeEmail}</Text>
              <Text style={styles.meta} numberOfLines={1}>
                Client sale: {sale.clientSaleId}
              </Text>
              {sale.serverCreatedAt !== null ? (
                <Text style={styles.meta}>
                  Server recorded: {formatTimestamp(sale.serverCreatedAt)}
                </Text>
              ) : null}

              <View style={styles.divider} />

              {detail.lines.map((line) => (
                <View key={line.id} style={styles.line}>
                  <View style={styles.lineMain}>
                    <Text style={styles.lineName}>
                      {line.productName}
                      {line.variantName ? ` · ${line.variantName}` : ''}
                    </Text>
                    <Text style={styles.lineMeta}>
                      {line.sku} · {line.quantity} × {line.unitPrice}
                    </Text>
                    {line.discount !== '0' ? (
                      <Text style={styles.lineMeta}>\n                        Discount {formatConfiguredMoney(line.discount, sale.currencyScale)}\n                      </Text>
                    ) : null}
                    {line.taxAmount !== '0' ? (
                      <Text style={styles.lineMeta}>
                        Tax {formatConfiguredMoney(line.taxAmount, sale.currencyScale)} at{' '}\n                        {formatTaxRatePercent(line.taxRate)}
                      </Text>
                    ) : null}
                  </View>
                  <Text style={styles.lineTotal}>\n                    {formatConfiguredMoney(line.lineTotal, sale.currencyScale)}\n                  </Text>
                </View>
              ))}

              <View style={styles.divider} />

              <View style={styles.totalRow}>
                <Text style={styles.totalLabel}>Subtotal</Text>
                <Text style={styles.totalValue}>\n                  {formatConfiguredMoney(sale.subtotal, sale.currencyScale)}\n                </Text>
              </View>
              {sale.discountTotal !== '0' ? (
                <View style={styles.totalRow}>
                  <Text style={styles.totalLabel}>Discounts</Text>
                  <Text style={styles.totalValue}>\n                    -{formatConfiguredMoney(sale.discountTotal, sale.currencyScale)}\n                  </Text>
                </View>
              ) : null}
              <View style={styles.totalRow}>
                <Text style={styles.totalLabel}>
                  Tax ({formatTaxRatePercent(sale.taxRate)}
                  {sale.taxInclusive ? ', included' : ''})
                </Text>
                <Text style={styles.totalValue}>\n                  {formatConfiguredMoney(sale.taxTotal, sale.currencyScale)}\n                </Text>
              </View>
              <View style={[styles.totalRow, styles.grandTotalRow]}>
                <Text style={styles.grandTotalLabel}>Total {sale.currencyCode}</Text>
                <Text style={styles.grandTotalValue}>\n                  {formatConfiguredMoney(sale.total, sale.currencyScale)}\n                </Text>
              </View>

              <View style={styles.divider} />

              <Text style={styles.sectionLabel}>Tenders</Text>
              {detail.tenders.map((tender) => (
                <View key={tender.id} style={styles.tenderRow}>
                  <View style={styles.lineMain}>
                    <Text style={styles.lineName}>{tenderLabel(tender.tenderType)}</Text>
                    {tender.reference ? (
                      <Text style={styles.lineMeta}>Ref: {tender.reference}</Text>
                    ) : null}
                    {tender.externalResult ? (
                      <Text style={styles.lineMeta}>Result: {tender.externalResult}</Text>
                    ) : null}
                  </View>
                  <Text style={styles.lineTotal}>\n                    {formatConfiguredMoney(tender.amount, sale.currencyScale)}\n                  </Text>
                </View>
              ))}
              <View style={styles.totalRow}>
                <Text style={styles.totalLabel}>Tendered</Text>
                <Text style={styles.totalValue}>\n                  {formatConfiguredMoney(sale.tendersTotal, sale.currencyScale)}\n                </Text>
              </View>
              {sale.changeTotal !== '0' ? (
                <View style={styles.totalRow}>
                  <Text style={styles.totalLabel}>Change</Text>
                  <Text style={styles.totalValue}>\n                  {formatConfiguredMoney(sale.changeTotal, sale.currencyScale)}\n                </Text>
                </View>
              ) : null}
            </View>

            {status === 'pending' ? (
              <Pressable
                accessibilityRole="button"
                disabled={retrying}
                onPress={retry}
                style={({ pressed }) => [
                  styles.retryButton,
                  pressed && styles.pressed,
                  retrying && styles.disabled,
                ]}
                testID="receipt-retry"
              >
                {retrying ? (
                  <ActivityIndicator color="#ffffff" />
                ) : (
                  <Text style={styles.retryText}>Retry upload now</Text>
                )}
              </Pressable>
            ) : null}
          </ScrollView>
        ) : null}
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#f7f7f5' },
  header: {
    paddingHorizontal: 20,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: 1,
    borderBottomColor: '#e4e4e7',
  },
  eyebrow: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.4,
    textTransform: 'uppercase',
    color: '#71717a',
  },
  title: { fontSize: 24, fontWeight: '700', color: '#18181b' },
  closeButton: { paddingVertical: 8, paddingHorizontal: 4 },
  closeText: { fontSize: 14, color: '#52525b', textDecorationLine: 'underline' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  content: { padding: 16, gap: 12 },
  statusRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  statusPill: {
    overflow: 'hidden',
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
    fontSize: 12,
    fontWeight: '700',
  },
  statusSynced: { backgroundColor: '#dcfce7', color: '#166534' },
  statusPending: { backgroundColor: '#fef3c7', color: '#92400e' },
  statusProblem: { backgroundColor: '#fee2e2', color: '#991b1b' },
  saleNumber: { fontSize: 12, color: '#71717a', fontFamily: 'monospace' },
  notice: {
    fontSize: 13,
    lineHeight: 19,
    color: '#92400e',
    backgroundColor: '#fffbeb',
    borderWidth: 1,
    borderColor: '#fde68a',
    borderRadius: 10,
    padding: 12,
  },
  problem: {
    fontSize: 13,
    lineHeight: 19,
    color: '#991b1b',
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
    borderRadius: 10,
    padding: 12,
  },
  error: { fontSize: 13, color: '#b91c1c', textAlign: 'center' },
  receipt: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e4e4e7',
    borderRadius: 14,
    padding: 16,
    gap: 6,
  },
  storeName: { fontSize: 18, fontWeight: '700', color: '#18181b' },
  meta: { fontSize: 12, color: '#71717a' },
  divider: { height: 1, backgroundColor: '#e4e4e7', marginVertical: 10 },
  line: { flexDirection: 'row', gap: 12, paddingVertical: 5 },
  lineMain: { flex: 1, gap: 2 },
  lineName: { fontSize: 14, fontWeight: '600', color: '#27272a' },
  lineMeta: { fontSize: 12, color: '#71717a' },
  lineTotal: { fontSize: 14, fontWeight: '600', color: '#18181b' },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2 },
  totalLabel: { fontSize: 13, color: '#52525b' },
  totalValue: { fontSize: 13, color: '#27272a', fontFamily: 'monospace' },
  grandTotalRow: { marginTop: 6, paddingTop: 10, borderTopWidth: 1, borderTopColor: '#e4e4e7' },
  grandTotalLabel: { fontSize: 16, fontWeight: '700', color: '#18181b' },
  grandTotalValue: { fontSize: 18, fontWeight: '700', color: '#18181b', fontFamily: 'monospace' },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 1,
    color: '#71717a',
    marginBottom: 4,
  },
  tenderRow: { flexDirection: 'row', gap: 12, paddingVertical: 4 },
  retryButton: {
    backgroundColor: '#18181b',
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center',
  },
  retryText: { color: '#ffffff', fontWeight: '700', fontSize: 15 },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.5 },
  printButton: {
    paddingVertical: 8,
    paddingHorizontal: 4,
    marginLeft: 8,
    backgroundColor: '#2c3e50',
    borderRadius: 6,
  },
  printButtonText: { color: '#ffffff', fontSize: 12, fontWeight: '600' },
});
