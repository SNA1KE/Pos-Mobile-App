import React, { useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { Database } from '@nozbe/watermelondb';

import { saveDeviceConfig, type DeviceConfig } from '../db/settings';
import { fetchCatalogPage, normalizeBaseUrl } from '../sync/api';

declare const __DEV__: boolean;

// Development builds use the Android emulator's host-loopback alias. Release builds
// start with no default so an operator must enter the (HTTPS) backend URL; a
// development address is never packaged as the production default.
const DEFAULT_BASE_URL = __DEV__ ? 'http://10.0.2.2:3000' : '';
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

interface Props {
  db: Database;
  onEnrolled: (config: DeviceConfig) => void;
}

/**
 * Terminal enrollment. The token is generated once in the web admin (POS devices →
 * Enroll a terminal); this screen only stores it after a live catalog request has
 * proved that the credential is valid. The store id comes back from the server, so the
 * operator cannot type a store or tenant.
 */
export function EnrollmentScreen({ db, onEnrolled }: Props) {
  const [baseUrl, setBaseUrl] = useState(DEFAULT_BASE_URL);
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    const cleanToken = token.trim();
    if (!TOKEN_PATTERN.test(cleanToken)) {
      setError('Enter the 43-character device token from the web admin.');
      return;
    }

    let normalized: string;
    try {
      normalized = normalizeBaseUrl(baseUrl);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Enter a valid server URL.',
      );
      return;
    }

    setPending(true);
    try {
      const page = await fetchCatalogPage({
        baseUrl: normalized,
        token: cleanToken,
        cursor: 0,
        limit: 1,
      });
      const config: DeviceConfig = {
        baseUrl: normalized,
        token: cleanToken,
        storeId: page.storeId,
      };
      await saveDeviceConfig(db, config);
      onEnrolled(config);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'The device could not be connected to this server.',
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.flex}
      >
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.header}>
            <Text style={styles.eyebrow}>POS terminal</Text>
            <Text style={styles.title}>Connect this device</Text>
            <Text style={styles.subtitle}>
              In the web admin open <Text style={styles.bold}>POS devices</Text>{' '}
              → <Text style={styles.bold}>Enroll a terminal</Text>, copy the
              token shown once, and enter it below. The catalog is cached for
              offline search after the first sync.
            </Text>
          </View>

          <View style={styles.card}>
            <Text style={styles.label}>Server URL</Text>
            <TextInput
              autoCapitalize="none"
              autoCorrect={false}
              editable={!pending}
              onChangeText={setBaseUrl}
              placeholder="https://pos.example.com"
              style={styles.input}
              testID="server-url-input"
              value={baseUrl}
            />
            <Text style={styles.hint}>
              Android emulator default: http://10.0.2.2:3000 (the host machine).
            </Text>

            <Text style={[styles.label, styles.spacedLabel]}>Device token</Text>
            <View style={styles.tokenRow}>
              <TextInput
                autoCapitalize="none"
                autoCorrect={false}
                editable={!pending}
                onChangeText={setToken}
                placeholder="Paste the 43-character token"
                secureTextEntry={!showToken}
                style={[styles.input, styles.tokenInput]}
                testID="device-token-input"
                value={token}
              />
              <Pressable
                accessibilityRole="button"
                onPress={() => setShowToken(visible => !visible)}
                style={styles.showButton}
              >
                <Text style={styles.showButtonText}>
                  {showToken ? 'Hide' : 'Show'}
                </Text>
              </Pressable>
            </View>

            {error ? (
              <Text style={styles.error} testID="enrollment-error">
                {error}
              </Text>
            ) : null}

            <Pressable
              accessibilityRole="button"
              disabled={pending}
              onPress={submit}
              style={({ pressed }) => [
                styles.primaryButton,
                (pressed || pending) && styles.buttonPressed,
              ]}
              testID="enroll-button"
            >
              {pending ? (
                <ActivityIndicator color="#ffffff" />
              ) : (
                <Text style={styles.primaryButtonText}>
                  Connect &amp; sync catalog
                </Text>
              )}
            </Pressable>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: '#f4f7f9',
  },
  flex: {
    flex: 1,
  },
  content: {
    flexGrow: 1,
    justifyContent: 'center',
    gap: 28,
    paddingHorizontal: 24,
    paddingVertical: 40,
  },
  header: {
    gap: 8,
  },
  eyebrow: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 1.5,
    textTransform: 'uppercase',
    color: '#6b8191',
  },
  title: {
    fontSize: 30,
    fontWeight: '700',
    color: '#0b2a3c',
    letterSpacing: -0.5,
  },
  subtitle: {
    fontSize: 15,
    lineHeight: 22,
    color: '#4a6273',
  },
  bold: {
    fontWeight: '700',
    color: '#123548',
  },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#e6edf1',
    padding: 20,
    gap: 8,
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    color: '#2d4a5c',
  },
  spacedLabel: {
    marginTop: 12,
  },
  input: {
    borderWidth: 1,
    borderColor: '#d7e1e7',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 11,
    fontSize: 15,
    color: '#0b2a3c',
    backgroundColor: '#ffffff',
  },
  hint: {
    fontSize: 12,
    color: '#6b8191',
  },
  tokenRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  tokenInput: {
    flex: 1,
  },
  showButton: {
    paddingHorizontal: 10,
    paddingVertical: 10,
  },
  showButtonText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#2d4a5c',
  },
  error: {
    marginTop: 8,
    fontSize: 13,
    lineHeight: 19,
    color: '#b91c1c',
  },
  primaryButton: {
    marginTop: 16,
    minHeight: 48,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#0b2a3c',
  },
  buttonPressed: {
    opacity: 0.65,
  },
  primaryButtonText: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '600',
  },
});
