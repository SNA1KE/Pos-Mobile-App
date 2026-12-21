import React, { useEffect, useState } from 'react';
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

import { normalizeMoneyInput } from '../sales/local';
import { formatCurrency } from '../sales/format';
import type { OpsShift } from '../ops/types';

interface CloseProps {
  shift: OpsShift;
  visible: boolean;
  onClose: () => void;
  onConfirm: (countedCash: string, note: string | null) => Promise<void>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : 'The shift could not be closed.';
}

/**
 * Counted cash is the only financial value the closer supplies. Expected cash and
 * variance are returned by the server, which also revokes the employee session.
 */
export function ShiftCloseModal({
  shift,
  visible,
  onClose,
  onConfirm,
}: CloseProps) {
  const [countedCash, setCountedCash] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (visible) {
      setCountedCash('');
      setNote('');
      setBusy(false);
      setError(null);
    }
  }, [visible]);

  async function submit() {
    const parsed = normalizeMoneyInput(countedCash);
    if (parsed === null) {
      setError('Enter the physical cash counted in the drawer.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onConfirm(parsed, note.trim() || null);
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
            <Text style={styles.eyebrow}>Close shift</Text>
            <Text style={styles.title}>Count the drawer</Text>
            <Text style={styles.meta}>
              Opened {new Date(shift.openedAt).toLocaleString()} · float{' '}
              {formatCurrency(
                shift.openingFloat,
                shift.currencyScale,
                shift.currencyCode,
              )}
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
          <View style={styles.summaryGrid}>
            <View style={styles.summaryCard}>
              <Text style={styles.sectionLabel}>Cash tenders</Text>
              <Text style={styles.summaryValue}>
                {formatCurrency(
                  shift.cashTendersTotal,
                  shift.currencyScale,
                  shift.currencyCode,
                )}
              </Text>
              <Text style={styles.meta}>
                Change{' '}
                {formatCurrency(
                  shift.changeTotal,
                  shift.currencyScale,
                  shift.currencyCode,
                )}
              </Text>
            </View>
            <View style={styles.summaryCard}>
              <Text style={styles.sectionLabel}>Expected cash</Text>
              <Text style={styles.summaryValue}>
                {formatCurrency(
                  shift.expectedCash,
                  shift.currencyScale,
                  shift.currencyCode,
                )}
              </Text>
              <Text style={styles.meta}>
                {shift.saleCount} completed sale
                {shift.saleCount === 1 ? '' : 's'}
              </Text>
            </View>
          </View>

          <View style={styles.card}>
            <Text style={styles.sectionLabel}>Counted cash</Text>
            <TextInput
              keyboardType="decimal-pad"
              onChangeText={value => {
                setCountedCash(value);
                setError(null);
              }}
              placeholder="0.00"
              style={styles.input}
              testID="counted-cash"
              value={countedCash}
            />
            <Text style={styles.fieldLabel}>Note (optional)</Text>
            <TextInput
              maxLength={500}
              onChangeText={setNote}
              placeholder="For example: bank drop or variance explanation"
              style={styles.noteInput}
              testID="closing-note"
              value={note}
            />
          </View>

          <Text style={styles.footnote}>
            Expected cash and variance are computed by the server from the
            opening float, linked cash tenders and change. Closing also revokes
            this employee session. Queued sales recorded before this close are
            still uploaded for manager review.
          </Text>

          {error ? <Text style={styles.error}>{error}</Text> : null}
        </ScrollView>

        <View style={styles.footer}>
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={submit}
            style={[styles.primaryButton, busy && styles.disabled]}
            testID="close-shift"
          >
            {busy ? (
              <ActivityIndicator color="#ffffff" />
            ) : (
              <Text style={styles.primaryText}>Close shift</Text>
            )}
          </Pressable>
        </View>
      </SafeAreaView>
    </Modal>
  );
}

interface ClosedProps {
  shift: OpsShift;
  employeeName: string;
  onDone: () => void;
}

/** Terminal-side receipt for the close. The authoritative record remains on the server. */
export function ShiftClosedScreen({
  shift,
  employeeName,
  onDone,
}: ClosedProps) {
  const variance = shift.variance ?? '0';
  const hasVariance = variance !== '0';

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.headerBlock}>
          <Text style={styles.eyebrow}>Shift closed</Text>
          <Text style={styles.title}>Drawer counted</Text>
          <Text style={styles.meta}>
            {employeeName} ·{' '}
            {new Date(shift.closedAt ?? shift.openedAt).toLocaleString()}
          </Text>
        </View>

        <View style={styles.summaryGrid}>
          <View style={styles.summaryCard}>
            <Text style={styles.sectionLabel}>Expected</Text>
            <Text style={styles.summaryValue}>
              {formatCurrency(
                shift.expectedCash,
                shift.currencyScale,
                shift.currencyCode,
              )}
            </Text>
          </View>
          <View style={styles.summaryCard}>
            <Text style={styles.sectionLabel}>Counted</Text>
            <Text style={styles.summaryValue}>
              {shift.closingCountedCash === null
                ? '—'
                : formatCurrency(
                    shift.closingCountedCash,
                    shift.currencyScale,
                    shift.currencyCode,
                  )}
            </Text>
          </View>
        </View>

        <View style={[styles.card, hasVariance && styles.varianceCard]}>
          <Text style={styles.sectionLabel}>Variance</Text>
          <Text
            style={[styles.varianceValue, hasVariance && styles.varianceText]}
          >
            {formatCurrency(variance, shift.currencyScale, shift.currencyCode)}
          </Text>
          <Text style={styles.meta}>
            Opening float{' '}
            {formatCurrency(
              shift.openingFloat,
              shift.currencyScale,
              shift.currencyCode,
            )}{' '}
            · cash tenders{' '}
            {formatCurrency(
              shift.cashTendersTotal,
              shift.currencyScale,
              shift.currencyCode,
            )}{' '}
            · change{' '}
            {formatCurrency(
              shift.changeTotal,
              shift.currencyScale,
              shift.currencyCode,
            )}
          </Text>
          {shift.closingNote ? (
            <Text style={styles.noteText}>{shift.closingNote}</Text>
          ) : null}
        </View>

        <Text style={styles.footnote}>
          The employee session is now signed out. Any receipt recorded before
          the close stays on this terminal and is uploaded with its original
          shift and employee session for manager review.
        </Text>

        <Pressable
          accessibilityRole="button"
          onPress={onDone}
          style={styles.primaryButton}
          testID="shift-closed-done"
        >
          <Text style={styles.primaryText}>Sign in another employee</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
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
  headerBlock: { gap: 2 },
  eyebrow: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.4,
    textTransform: 'uppercase',
    color: '#6b8191',
  },
  title: {
    fontSize: 26,
    fontWeight: '700',
    color: '#0b2a3c',
    letterSpacing: -0.5,
  },
  meta: { fontSize: 12, lineHeight: 17, color: '#6b8191' },
  closeButton: { paddingVertical: 8 },
  closeText: {
    fontSize: 14,
    color: '#4a6273',
    textDecorationLine: 'underline',
  },
  content: { padding: 20, gap: 14, flexGrow: 1 },
  summaryGrid: { flexDirection: 'row', gap: 10 },
  summaryCard: {
    flex: 1,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e6edf1',
    borderRadius: 12,
    padding: 14,
    gap: 3,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 1,
    color: '#6b8191',
  },
  summaryValue: {
    fontSize: 20,
    fontWeight: '700',
    color: '#0b2a3c',
    fontFamily: 'monospace',
  },
  card: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e6edf1',
    borderRadius: 12,
    padding: 14,
    gap: 8,
  },
  varianceCard: { borderColor: '#fecaca', backgroundColor: '#fef2f2' },
  varianceValue: {
    fontSize: 24,
    fontWeight: '700',
    color: '#166534',
    fontFamily: 'monospace',
  },
  varianceText: { color: '#b91c1c' },
  noteText: { fontSize: 13, color: '#2d4a5c', fontStyle: 'italic' },
  input: {
    borderWidth: 1,
    borderColor: '#d7e1e7',
    borderRadius: 9,
    paddingHorizontal: 12,
    paddingVertical: 11,
    fontSize: 22,
    fontFamily: 'monospace',
    color: '#0b2a3c',
    backgroundColor: '#ffffff',
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: '#2d4a5c',
    marginTop: 5,
  },
  noteInput: {
    borderWidth: 1,
    borderColor: '#d7e1e7',
    borderRadius: 9,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: '#0b2a3c',
    backgroundColor: '#ffffff',
  },
  footnote: { fontSize: 12, lineHeight: 18, color: '#6b8191' },
  error: { fontSize: 13, color: '#b91c1c' },
  footer: {
    padding: 16,
    borderTopWidth: 1,
    borderTopColor: '#e6edf1',
    backgroundColor: '#f4f7f9',
  },
  primaryButton: {
    backgroundColor: '#0b2a3c',
    borderRadius: 10,
    paddingVertical: 15,
    alignItems: 'center',
  },
  primaryText: { color: '#ffffff', fontSize: 16, fontWeight: '700' },
  disabled: { opacity: 0.4 },
});
