import React, { useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { normalizeMoneyInput } from '../sales/local';
import type { OpsEmployeeSession, OpsShift } from '../ops/types';

interface Props {
  session: OpsEmployeeSession;
  shiftError: string | null;
  shiftLoading: boolean;
  onOpenShift: (openingFloat: string) => Promise<void>;
  onRefreshShift: () => Promise<void>;
  onSignOut: () => void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : 'The shift could not be opened.';
}

/**
 * A sale requires an open, server-created shift. Opening one needs connectivity because
 * the server owns the shift id and audits the opening float; pricing and sales remain
 * offline after the drawer is open.
 */
export function ShiftOpenScreen({
  session,
  shiftError,
  shiftLoading,
  onOpenShift,
  onRefreshShift,
  onSignOut,
}: Props) {
  const [openingFloat, setOpeningFloat] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    const parsed = normalizeMoneyInput(openingFloat);
    if (parsed === null) {
      setError('Enter the physical opening float.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onOpenShift(parsed);
      setOpeningFloat('');
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function refresh() {
    setRefreshing(true);
    setError(null);
    try {
      await onRefreshShift();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.header}>
          <Text style={styles.eyebrow}>Open shift required</Text>
          <Text style={styles.title}>
            {session.displayName ?? session.email}
          </Text>
          <Text style={styles.meta}>
            {session.role} · store {session.storeId.slice(0, 8)} · session
            expires {new Date(session.expiresAt).toLocaleTimeString()}
          </Text>
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionLabel}>Opening float</Text>
          <Text style={styles.helper}>
            Count the cash already in the drawer. Expected cash is this float
            plus cash tenders less change; the server computes it and cannot be
            overridden.
          </Text>
          <TextInput
            keyboardType="decimal-pad"
            onChangeText={value => {
              setOpeningFloat(value);
              setError(null);
            }}
            placeholder="0.00"
            style={styles.input}
            testID="opening-float"
            value={openingFloat}
          />
          <Text style={styles.currencyHint}>
            Exact decimal amount; count the drawer first.
          </Text>
        </View>

        {shiftLoading ? (
          <View style={styles.loadingRow}>
            <ActivityIndicator />
            <Text style={styles.meta}>
              Checking this terminal for an open shift…
            </Text>
          </View>
        ) : null}
        {shiftError ? <Text style={styles.error}>{shiftError}</Text> : null}
        {error ? <Text style={styles.error}>{error}</Text> : null}

        <Pressable
          accessibilityRole="button"
          disabled={busy || shiftLoading}
          onPress={submit}
          style={[
            styles.primaryButton,
            (busy || shiftLoading) && styles.disabled,
          ]}
          testID="open-shift"
        >
          {busy ? (
            <ActivityIndicator color="#ffffff" />
          ) : (
            <Text style={styles.primaryText}>Open shift</Text>
          )}
        </Pressable>

        <View style={styles.actionRow}>
          <Pressable
            accessibilityRole="button"
            disabled={refreshing}
            onPress={refresh}
            style={[styles.secondaryButton, refreshing && styles.disabled]}
          >
            {refreshing ? (
              <ActivityIndicator color="#18181b" />
            ) : (
              <Text style={styles.secondaryText}>Check again</Text>
            )}
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={onSignOut}
            style={styles.linkButton}
          >
            <Text style={styles.linkText}>Sign out employee</Text>
          </Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

interface BlockedProps {
  session: OpsEmployeeSession;
  shift: OpsShift;
  shiftError: string | null;
  onRefreshShift: () => Promise<void>;
  onSignOut: () => void;
}

/**
 * One device can have only one open drawer. If a different employee opened it, this
 * employee cannot take sales or close it; a manager closes it in the web admin.
 */
export function ShiftBlockedScreen({
  session,
  shift,
  shiftError,
  onRefreshShift,
  onSignOut,
}: BlockedProps) {
  const [refreshing, setRefreshing] = useState(false);

  async function refresh() {
    setRefreshing(true);
    try {
      await onRefreshShift();
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Text style={styles.eyebrow}>Drawer already open</Text>
          <Text style={styles.title}>
            {shift.employeeDisplayName ??
              shift.employeeEmail ??
              'Another employee'}
          </Text>
          <Text style={styles.meta}>
            This terminal has an open shift owned by that employee. Only that
            employee can close it on the terminal; a manager or owner can close
            it in the web admin.
          </Text>
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionLabel}>Open shift</Text>
          <Text style={styles.meta}>
            Opened {new Date(shift.openedAt).toLocaleString()}
          </Text>
          <Text style={styles.meta}>
            Opening float {shift.currencyCode} {shift.openingFloat} ·{' '}
            {shift.saleCount} sale
            {shift.saleCount === 1 ? '' : 's'}
          </Text>
          <Text style={styles.meta}>
            Expected cash {shift.currencyCode} {shift.expectedCash}
          </Text>
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionLabel}>Current sign-in</Text>
          <Text style={styles.employeeName}>
            {session.displayName ?? session.email}
          </Text>
          <Text style={styles.meta}>
            {session.role} · {session.email}
          </Text>
        </View>

        {shiftError ? <Text style={styles.error}>{shiftError}</Text> : null}

        <View style={styles.actionRow}>
          <Pressable
            accessibilityRole="button"
            disabled={refreshing}
            onPress={refresh}
            style={[styles.secondaryButton, refreshing && styles.disabled]}
          >
            {refreshing ? (
              <ActivityIndicator color="#18181b" />
            ) : (
              <Text style={styles.secondaryText}>Check again</Text>
            )}
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={onSignOut}
            style={styles.linkButton}
            testID="blocked-sign-out"
          >
            <Text style={styles.linkText}>Sign out employee</Text>
          </Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#f4f7f9' },
  content: { padding: 20, gap: 14, flexGrow: 1, justifyContent: 'center' },
  header: { gap: 2 },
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
  meta: { fontSize: 12, color: '#6b8191' },
  card: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e6edf1',
    borderRadius: 12,
    padding: 14,
    gap: 9,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 1,
    color: '#6b8191',
  },
  helper: { fontSize: 13, lineHeight: 19, color: '#4a6273' },
  employeeName: { fontSize: 15, fontWeight: '600', color: '#123548' },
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
  currencyHint: { fontSize: 11, color: '#9fb0bc' },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  primaryButton: {
    backgroundColor: '#0b2a3c',
    borderRadius: 10,
    paddingVertical: 15,
    alignItems: 'center',
  },
  primaryText: { color: '#ffffff', fontSize: 16, fontWeight: '700' },
  secondaryButton: {
    borderWidth: 1,
    borderColor: '#d7e1e7',
    borderRadius: 9,
    paddingVertical: 10,
    paddingHorizontal: 18,
    alignItems: 'center',
  },
  secondaryText: { fontSize: 13, fontWeight: '600', color: '#123548' },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  linkButton: { paddingVertical: 8 },
  linkText: { fontSize: 13, color: '#4a6273', textDecorationLine: 'underline' },
  error: { fontSize: 13, color: '#b91c1c' },
  disabled: { opacity: 0.4 },
});
