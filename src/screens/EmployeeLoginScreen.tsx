import React, { useMemo, useState } from 'react';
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

import type { CheckoutConfig, Employee } from '../sales/types';

interface Props {
  config: CheckoutConfig | null;
  configError: string | null;
  initialError: string | null;
  onLogin: (employee: Employee, pin: string) => Promise<void>;
  onRefreshConfig: () => Promise<void>;
  onDisconnect: () => void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : 'The employee could not sign in.';
}

/**
 * Online employee PIN sign-in.
 *
 * The PIN is checked by the server against a salted hash; the terminal never caches a
 * PIN or a PIN hash. After a successful login the returned employee-session token is
 * cached so already-authorized sales can continue offline, but a new sign-in always
 * requires connectivity.
 */
export function EmployeeLoginScreen({
  config,
  configError,
  initialError,
  onLogin,
  onRefreshConfig,
  onDisconnect,
}: Props) {
  const [employeeId, setEmployeeId] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const employees = useMemo(() => config?.employees ?? [], [config]);
  const selected = useMemo(
    () => employees.find(employee => employee.id === employeeId) ?? null,
    [employeeId, employees],
  );

  async function submit() {
    if (!selected) {
      setError('Choose an employee.');
      return;
    }
    if (!/^\d{4,12}$/.test(pin)) {
      setError('Enter your 4–12 digit PIN.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onLogin(selected, pin);
      setPin('');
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
      await onRefreshConfig();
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
          <Text style={styles.eyebrow}>Employee sign-in</Text>
          <Text style={styles.title}>
            {config?.storeName ?? 'Point of sale'}
          </Text>
          <Text style={styles.meta}>
            {config?.storeId ?? 'Store settings are still loading.'}
          </Text>
        </View>

        <View style={styles.notice}>
          <Text style={styles.noticeText}>
            Without internet, employees who signed in on this till in the last 7
            days can still sign in with their PIN and open a drawer. Closing a
            drawer needs internet.
          </Text>
        </View>

        {!config || config.employees.length === 0 ? (
          <View style={styles.card}>
            <Text style={styles.sectionLabel}>Active employees</Text>
            <Text style={styles.emptyText}>
              {configError ??
                'No active employees are available for this store.'}
            </Text>
            <Pressable
              accessibilityRole="button"
              disabled={refreshing}
              onPress={refresh}
              style={[styles.secondaryButton, refreshing && styles.disabled]}
            >
              {refreshing ? (
                <ActivityIndicator color="#18181b" />
              ) : (
                <Text style={styles.secondaryText}>Refresh employee list</Text>
              )}
            </Pressable>
          </View>
        ) : (
          <View style={styles.card}>
            <Text style={styles.sectionLabel}>Employee</Text>
            {employees.map(employee => {
              const chosen = employee.id === employeeId;
              return (
                <Pressable
                  accessibilityRole="radio"
                  accessibilityState={{ checked: chosen }}
                  key={employee.id}
                  onPress={() => {
                    setEmployeeId(employee.id);
                    setError(null);
                  }}
                  style={[
                    styles.employeeRow,
                    chosen && styles.employeeSelected,
                  ]}
                  testID={`employee-${employee.id}`}
                >
                  <View style={styles.employeeText}>
                    <Text style={styles.employeeName}>
                      {employee.displayName ?? employee.email}
                    </Text>
                    <Text style={styles.meta}>
                      {employee.role} · {employee.email}
                    </Text>
                  </View>
                  <Text style={styles.employeeCheck}>
                    {chosen ? 'Selected' : 'Choose'}
                  </Text>
                </Pressable>
              );
            })}

            <Text style={styles.fieldLabel}>PIN</Text>
            <TextInput
              autoComplete="off"
              keyboardType="number-pad"
              maxLength={12}
              onChangeText={value => {
                setPin(value.replace(/\D/g, ''));
                setError(null);
              }}
              placeholder="••••"
              secureTextEntry
              style={styles.input}
              testID="employee-pin"
              value={pin}
            />
          </View>
        )}

        {initialError ? <Text style={styles.error}>{initialError}</Text> : null}
        {error ? <Text style={styles.error}>{error}</Text> : null}

        <Pressable
          accessibilityRole="button"
          disabled={busy || employees.length === 0}
          onPress={submit}
          style={[
            styles.primaryButton,
            (busy || employees.length === 0) && styles.disabled,
          ]}
          testID="employee-login"
        >
          {busy ? (
            <ActivityIndicator color="#ffffff" />
          ) : (
            <Text style={styles.primaryText}>Sign in</Text>
          )}
        </Pressable>

        <Pressable
          accessibilityRole="button"
          onPress={onDisconnect}
          style={styles.linkButton}
        >
          <Text style={styles.linkText}>Disconnect this terminal</Text>
        </Pressable>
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
  notice: {
    borderWidth: 1,
    borderColor: '#fde68a',
    borderRadius: 10,
    backgroundColor: '#fffbeb',
    padding: 12,
  },
  noticeText: { fontSize: 12, lineHeight: 18, color: '#854d0e' },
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
  },
  emptyText: { fontSize: 13, lineHeight: 19, color: '#6b8191' },
  employeeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderColor: '#e6edf1',
    borderRadius: 9,
    padding: 10,
    gap: 8,
  },
  employeeSelected: { borderColor: '#0b2a3c', backgroundColor: '#f8fafb' },
  employeeText: { flex: 1 },
  employeeName: { fontSize: 14, fontWeight: '600', color: '#123548' },
  employeeCheck: { fontSize: 12, color: '#4a6273' },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: '#2d4a5c',
    marginTop: 6,
  },
  input: {
    borderWidth: 1,
    borderColor: '#d7e1e7',
    borderRadius: 9,
    paddingHorizontal: 12,
    paddingVertical: 11,
    fontSize: 20,
    letterSpacing: 6,
    color: '#0b2a3c',
    backgroundColor: '#ffffff',
  },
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
    alignItems: 'center',
  },
  secondaryText: { fontSize: 13, fontWeight: '600', color: '#123548' },
  linkButton: { alignItems: 'center', paddingVertical: 8 },
  linkText: { fontSize: 13, color: '#4a6273', textDecorationLine: 'underline' },
  error: { fontSize: 13, color: '#b91c1c' },
  disabled: { opacity: 0.4 },
});
