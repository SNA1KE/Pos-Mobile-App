import type { Database } from '@nozbe/watermelondb';
import { Q } from '@nozbe/watermelondb';
import React, { useEffect, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { RemoteSale, RemoteSaleLine, RemoteSaleTender } from '../db/models';
import { formatCurrency, formatTimestamp } from '../sales/format';

interface Props {
  db: Database;
  sale: RemoteSale | null;
  employeeName: string;
  onClose: () => void;
}

const TENDERS: Record<string, string> = {
  cash: 'Cash',
  check: 'Check',
  external_terminal: 'External terminal',
};

/** Read-only receipt for a sale made on another till, from the synced copy on this one. */
export function RemoteReceiptModal({ db, sale, employeeName, onClose }: Props) {
  const [lines, setLines] = useState<RemoteSaleLine[]>([]);
  const [tenders, setTenders] = useState<RemoteSaleTender[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLines([]);
    setTenders([]);
    setLoaded(false);
    setError(null);
    if (!sale) {
      return undefined;
    }
    const own = Q.where('remote_sale_server_id', sale.serverSaleId);
    Promise.all([
      db.get<RemoteSaleLine>('remote_sale_lines').query(own).fetch(),
      db.get<RemoteSaleTender>('remote_sale_tenders').query(own).fetch(),
    ])
      .then(([nextLines, nextTenders]) => {
        if (!cancelled) {
          setLines(nextLines);
          setTenders(nextTenders);
          setLoaded(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError('The receipt could not be loaded.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [db, sale]);

  const money = (value: string) =>
    sale ? formatCurrency(value, sale.currencyScale, sale.currencyCode) : value;
  const row = (key: string, label: string, value: string, strong = false) => (
    <View key={key} style={styles.row}>
      <Text style={[styles.label, strong && styles.strong]}>{label}</Text>
      <Text style={[styles.value, strong && styles.strong]}>{value}</Text>
    </View>
  );

  return (
    <Modal
      animationType="slide"
      onRequestClose={onClose}
      visible={sale !== null}
    >
      <SafeAreaView edges={['top', 'bottom']} style={styles.safe}>
        {sale ? (
          <ScrollView contentContainerStyle={styles.content}>
            <View style={styles.row}>
              <Text style={styles.title}>{money(sale.total)}</Text>
              <Pressable
                accessibilityRole="button"
                hitSlop={12}
                onPress={onClose}
              >
                <Text style={styles.close}>Close</Text>
              </Pressable>
            </View>
            <Text style={styles.meta}>
              Sale #{sale.serverSaleNumber} · made on another till
            </Text>
            <Text style={styles.meta}>
              {formatTimestamp(sale.serverCreatedAt)} · {employeeName}
            </Text>
            {error ? <Text style={styles.error}>{error}</Text> : null}
            <View style={styles.card} testID="remote-receipt">
              {loaded && lines.length === 0 ? (
                <Text style={styles.meta}>
                  The items of this older sale are only in the web dashboard.
                </Text>
              ) : null}
              {lines.map(line =>
                row(
                  line.id,
                  `${line.quantity} × ${line.productName}${
                    line.variantName ? ` · ${line.variantName}` : ''
                  }`,
                  money(line.lineTotal),
                ),
              )}
              <View style={styles.divider} />
              {row('subtotal', 'Subtotal', money(sale.subtotal))}
              {sale.discountTotal !== '0'
                ? row('discount', 'Discounts', `-${money(sale.discountTotal)}`)
                : null}
              {row('tax', 'Tax', money(sale.taxTotal))}
              {row('total', 'Total', money(sale.total), true)}
              <View style={styles.divider} />
              {tenders.map(tender =>
                row(
                  tender.id,
                  TENDERS[tender.tenderType] ?? tender.tenderType,
                  money(tender.amount),
                ),
              )}
            </View>
          </ScrollView>
        ) : null}
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#f4f7f9' },
  content: { padding: 20, gap: 8 },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  title: { fontSize: 24, fontWeight: '700', color: '#0b2a3c' },
  close: { fontSize: 15, color: '#2d4a5c', textDecorationLine: 'underline' },
  meta: { fontSize: 13, color: '#6b8191' },
  error: { fontSize: 14, color: '#b91c1c' },
  card: {
    marginTop: 12,
    padding: 16,
    gap: 10,
    borderWidth: 1,
    borderColor: '#e6edf1',
    borderRadius: 12,
    backgroundColor: '#ffffff',
  },
  divider: { height: 1, backgroundColor: '#e6edf1' },
  label: { flex: 1, fontSize: 15, color: '#2d4a5c' },
  value: { fontSize: 15, color: '#0b2a3c' },
  strong: { fontWeight: '700', color: '#0b2a3c' },
});
