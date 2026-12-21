import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { compareMoney, subtractMoney } from '../sales/money';
import {
  normalizeMoneyInput,
  previewSale,
  SaleValidationError,
  type DraftLine,
  type DraftTender,
} from '../sales/local';
import { formatConfiguredMoney, formatTaxRatePercent } from '../sales/format';
import type { CheckoutConfig, Employee, TenderType } from '../sales/types';

interface Props {
  config: CheckoutConfig;
  employee: Employee;
  lines: DraftLine[];
  visible: boolean;
  onClose: () => void;
  onLinesChange: (lines: DraftLine[]) => void;
  onComplete: (tenders: DraftTender[]) => Promise<void>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : 'The sale could not be completed.';
}

function tenderTitle(type: TenderType): string {
  if (type === 'cash') {
    return 'Cash';
  }
  if (type === 'check') {
    return 'Check';
  }
  return 'External terminal';
}

/**
 * Cart review and tender capture. The total is recomputed with the same exact
 * arithmetic used by the offline commit and server; no floating point is involved.
 * The local sale is not written until the operator confirms a tender.
 */
export function CheckoutModal({
  config,
  employee,
  lines,
  visible,
  onClose,
  onLinesChange,
  onComplete,
}: Props) {
  const [tenderType, setTenderType] = useState<TenderType>('cash');
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [autoAmount, setAutoAmount] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const settings = config.settings;
  const scale = settings?.currencyScale ?? 2;

  const previewResult = useMemo(() => {
    try {
      return {
        preview: previewSale(config, lines),
        error: null as string | null,
      };
    } catch (caught) {
      return {
        preview: null,
        error:
          caught instanceof SaleValidationError
            ? caught.message
            : errorMessage(caught),
      };
    }
  }, [config, lines]);

  const total = previewResult.preview?.totals.total ?? '0';

  useEffect(() => {
    if (visible) {
      setTenderType('cash');
      setReference('');
      setAutoAmount(true);
      setError(null);
      setBusy(false);
    }
  }, [visible]);

  useEffect(() => {
    if (visible && autoAmount) {
      setAmount(total);
    }
  }, [autoAmount, total, visible]);

  const amountCheck = useMemo(() => {
    const normalized = normalizeMoneyInput(amount);
    if (normalized === null || normalized === '0') {
      return {
        value: null,
        short: null,
        change: null,
        error: 'Enter a tender amount.',
      };
    }
    if (compareMoney(normalized, total) < 0) {
      return {
        value: normalized,
        short: true,
        change: null,
        error: 'Tender is less than the total.',
      };
    }
    const change = subtractMoney(normalized, total, scale);
    if (compareMoney(change, '0') > 0 && tenderType !== 'cash') {
      return {
        value: normalized,
        short: false,
        change,
        error:
          'Only cash can produce change. Reduce this tender to the exact total.',
      };
    }
    return { value: normalized, short: false, change, error: null };
  }, [amount, scale, tenderType, total]);

  const referenceRequired =
    tenderType === 'check' || tenderType === 'external_terminal';
  const canComplete =
    !busy &&
    previewResult.preview !== null &&
    previewResult.error === null &&
    amountCheck.error === null &&
    (!referenceRequired || reference.trim().length > 0);

  function changeQuantity(variantId: string, quantity: string) {
    onLinesChange(
      lines.map(line =>
        line.variantId === variantId ? { ...line, quantity } : line,
      ),
    );
  }

  function removeLine(variantId: string) {
    onLinesChange(lines.filter(line => line.variantId !== variantId));
  }

  function selectTender(type: TenderType) {
    setTenderType(type);
    setReference('');
    setAutoAmount(true);
    setAmount(total);
    setError(null);
  }

  async function complete() {
    if (!canComplete || amountCheck.value === null) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onComplete([
        {
          tenderType,
          amount: amountCheck.value,
          reference: reference.trim() || null,
          externalResult: null,
        },
      ]);
    } catch (caught) {
      setError(errorMessage(caught));
      setBusy(false);
    }
  }

  return (
    <Modal animationType="slide" onRequestClose={onClose} visible={visible}>
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <View style={styles.header}>
          <View>
            <Text style={styles.eyebrow}>Checkout</Text>
            <Text style={styles.title}>{config.storeName}</Text>
            <Text style={styles.meta}>
              {settings
                ? `${settings.currencyCode} · tax ${formatTaxRatePercent(
                    settings.taxRate,
                  )}${settings.taxInclusive ? ' included' : ''}`
                : 'Checkout is not configured'}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            onPress={onClose}
            style={styles.closeButton}
          >
            <Text style={styles.closeText}>Cancel</Text>
          </Pressable>
        </View>

        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
        >
          {previewResult.error ? (
            <Text style={styles.error}>{previewResult.error}</Text>
          ) : null}

          {previewResult.preview?.lines.map(line => (
            <View key={line.variantId} style={styles.lineCard}>
              <View style={styles.lineTop}>
                <View style={styles.lineText}>
                  <Text style={styles.lineName}>
                    {line.productName}
                    {line.variantName ? ` · ${line.variantName}` : ''}
                  </Text>
                  <Text style={styles.meta}>
                    {line.sku} · {line.unitPrice} each
                  </Text>
                </View>
                <Text style={styles.lineTotal}>
                  {formatConfiguredMoney(line.calculation.total, scale)}
                </Text>
              </View>
              <View style={styles.lineControls}>
                <Text style={styles.qtyLabel}>Quantity</Text>
                <TextInput
                  autoCorrect={false}
                  keyboardType="decimal-pad"
                  onChangeText={value => changeQuantity(line.variantId, value)}
                  style={styles.qtyInput}
                  testID={`quantity-${line.sku}`}
                  value={line.quantity}
                />
                <Pressable
                  accessibilityRole="button"
                  onPress={() => removeLine(line.variantId)}
                  style={styles.removeButton}
                >
                  <Text style={styles.removeText}>Remove</Text>
                </Pressable>
              </View>
            </View>
          ))}

          <View style={styles.card}>
            <Text style={styles.sectionLabel}>Signed-in employee</Text>
            <View style={[styles.employeeRow, styles.employeeSelected]}>
              <View style={{ flex: 1 }}>
                <Text style={styles.employeeEmail}>
                  {employee.displayName ?? employee.email}
                </Text>
                <Text style={styles.meta}>{employee.role}</Text>
              </View>
              <Text style={styles.employeeCheck}>Fixed for this sale</Text>
            </View>
          </View>

          <View style={styles.card}>
            <Text style={styles.sectionLabel}>Tender</Text>
            <View style={styles.tenderButtons}>
              {(['cash', 'check', 'external_terminal'] as const).map(type => (
                <Pressable
                  accessibilityRole="radio"
                  accessibilityState={{ checked: tenderType === type }}
                  key={type}
                  onPress={() => selectTender(type)}
                  style={[
                    styles.tenderButton,
                    tenderType === type && styles.tenderSelected,
                  ]}
                >
                  <Text
                    style={[
                      styles.tenderButtonText,
                      tenderType === type && styles.tenderButtonTextSelected,
                    ]}
                  >
                    {tenderTitle(type)}
                  </Text>
                </Pressable>
              ))}
            </View>

            <Text style={styles.fieldLabel}>Amount tendered</Text>
            <TextInput
              keyboardType="decimal-pad"
              onChangeText={value => {
                setAutoAmount(false);
                setAmount(value);
              }}
              placeholder="0.00"
              style={styles.input}
              testID="tender-amount"
              value={amount}
            />

            {referenceRequired ? (
              <>
                <Text style={styles.fieldLabel}>
                  {tenderType === 'check'
                    ? 'Check number / reference'
                    : 'Terminal reference'}
                </Text>
                <TextInput
                  autoCapitalize="characters"
                  autoCorrect={false}
                  onChangeText={setReference}
                  placeholder={
                    tenderType === 'check'
                      ? 'Required check reference'
                      : 'Required terminal reference'
                  }
                  style={styles.input}
                  testID="tender-reference"
                  value={reference}
                />
              </>
            ) : null}

            {amountCheck.error ? (
              <Text style={styles.fieldError}>{amountCheck.error}</Text>
            ) : null}
            {!amountCheck.error &&
            amountCheck.change &&
            compareMoney(amountCheck.change, '0') > 0 ? (
              <Text style={styles.changeText}>
                Change due: {formatConfiguredMoney(amountCheck.change, scale)}
              </Text>
            ) : null}
          </View>

          <View style={styles.card}>
            <View style={styles.totalRow}>
              <Text style={styles.meta}>Subtotal</Text>
              <Text style={styles.totalValue}>
                {formatConfiguredMoney(
                  previewResult.preview?.totals.subtotal ?? '0',
                  scale,
                )}
              </Text>
            </View>
            <View style={styles.totalRow}>
              <Text style={styles.meta}>Tax</Text>
              <Text style={styles.totalValue}>
                {formatConfiguredMoney(
                  previewResult.preview?.totals.taxTotal ?? '0',
                  scale,
                )}
              </Text>
            </View>
            <View style={[styles.totalRow, styles.grandRow]}>
              <Text style={styles.grandLabel}>Total</Text>
              <Text style={styles.grandValue}>
                {settings?.currencyCode} {formatConfiguredMoney(total, scale)}
              </Text>
            </View>
          </View>

          {error ? <Text style={styles.error}>{error}</Text> : null}
          <Text style={styles.footnote}>
            Completing writes the receipt to this terminal first. Upload happens
            after and can be retried safely.
          </Text>
        </ScrollView>

        <View style={styles.footer}>
          <Pressable
            accessibilityRole="button"
            disabled={!canComplete}
            onPress={complete}
            style={({ pressed }) => [
              styles.completeButton,
              pressed && styles.pressed,
              !canComplete && styles.disabled,
            ]}
            testID="complete-sale"
          >
            {busy ? (
              <ActivityIndicator color="#ffffff" />
            ) : (
              <Text style={styles.completeText}>Complete sale</Text>
            )}
          </Pressable>
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#f4f7f9' },
  header: {
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#e6edf1',
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 12,
  },
  eyebrow: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.4,
    textTransform: 'uppercase',
    color: '#6b8191',
  },
  title: { fontSize: 24, fontWeight: '700', color: '#0b2a3c' },
  meta: { fontSize: 12, color: '#6b8191' },
  closeButton: { paddingVertical: 8 },
  closeText: {
    fontSize: 14,
    color: '#4a6273',
    textDecorationLine: 'underline',
  },
  content: { padding: 16, gap: 12, paddingBottom: 24 },
  error: { fontSize: 13, color: '#b91c1c' },
  lineCard: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e6edf1',
    borderRadius: 12,
    padding: 14,
    gap: 10,
  },
  lineTop: { flexDirection: 'row', gap: 12 },
  lineText: { flex: 1, gap: 2 },
  lineName: { fontSize: 15, fontWeight: '600', color: '#0b2a3c' },
  lineTotal: {
    fontSize: 15,
    fontWeight: '600',
    color: '#0b2a3c',
    fontFamily: 'monospace',
  },
  lineControls: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  qtyLabel: { fontSize: 12, color: '#6b8191' },
  qtyInput: {
    width: 78,
    borderWidth: 1,
    borderColor: '#d7e1e7',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 6,
    fontSize: 14,
    color: '#0b2a3c',
    backgroundColor: '#ffffff',
  },
  removeButton: { marginLeft: 'auto', paddingVertical: 6 },
  removeText: { fontSize: 13, color: '#b91c1c' },
  card: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e6edf1',
    borderRadius: 12,
    padding: 14,
    gap: 8,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 1,
    color: '#6b8191',
    marginBottom: 2,
  },
  employeeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderColor: '#e6edf1',
    borderRadius: 9,
    padding: 10,
  },
  employeeSelected: { borderColor: '#0b2a3c', backgroundColor: '#f8fafb' },
  employeeEmail: { fontSize: 14, fontWeight: '600', color: '#123548' },
  employeeCheck: { fontSize: 12, color: '#4a6273' },
  tenderButtons: { flexDirection: 'row', gap: 8 },
  tenderButton: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#d7e1e7',
    borderRadius: 9,
    paddingVertical: 10,
    paddingHorizontal: 6,
    alignItems: 'center',
  },
  tenderSelected: { backgroundColor: '#0b2a3c', borderColor: '#0b2a3c' },
  tenderButtonText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#2d4a5c',
    textAlign: 'center',
  },
  tenderButtonTextSelected: { color: '#ffffff' },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: '#2d4a5c',
    marginTop: 4,
  },
  input: {
    borderWidth: 1,
    borderColor: '#d7e1e7',
    borderRadius: 9,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    color: '#0b2a3c',
    backgroundColor: '#ffffff',
  },
  fieldError: { fontSize: 12, color: '#b91c1c' },
  changeText: { fontSize: 13, fontWeight: '600', color: '#166534' },
  totalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 2,
  },
  totalValue: { fontSize: 14, color: '#123548', fontFamily: 'monospace' },
  grandRow: {
    borderTopWidth: 1,
    borderTopColor: '#e6edf1',
    marginTop: 4,
    paddingTop: 8,
  },
  grandLabel: { fontSize: 16, fontWeight: '700', color: '#0b2a3c' },
  grandValue: {
    fontSize: 18,
    fontWeight: '700',
    color: '#0b2a3c',
    fontFamily: 'monospace',
  },
  footnote: { fontSize: 12, lineHeight: 17, color: '#6b8191' },
  footer: {
    padding: 16,
    borderTopWidth: 1,
    borderTopColor: '#e6edf1',
    backgroundColor: '#f4f7f9',
  },
  completeButton: {
    backgroundColor: '#ef5b45',
    borderRadius: 14,
    paddingVertical: 17,
    alignItems: 'center',
  },
  completeText: { color: '#ffffff', fontSize: 18, fontWeight: '800' },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.4 },
});
