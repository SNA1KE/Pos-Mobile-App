/**
 * @format
 */

import type { Database } from '@nozbe/watermelondb';
import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

import App from '../App';

// App constructs the native SQLite database only when no database is injected.
jest.mock('../src/db/database', () => ({
  createAppDatabase: jest.fn(),
}));

// The real native SafeAreaProvider waits for an onInsetsChange event, which never
// fires under react-test-renderer. Render its children directly for this UI test.
jest.mock('react-native-safe-area-context', () => {
  const ReactModule = require('react');
  const { View } = require('react-native');
  return {
    SafeAreaProvider: ({ children }: { children: React.ReactNode }) =>
      ReactModule.createElement(ReactModule.Fragment, null, children),
    SafeAreaView: ({ children, ...props }: { children: React.ReactNode }) =>
      ReactModule.createElement(View, props, children),
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  };
});

const emptyDb = {
  get: () => ({
    query: () => ({
      fetch: async () => [],
    }),
  }),
} as unknown as Database;

test('renders the enrollment screen when no device is configured', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;

  await ReactTestRenderer.act(async () => {
    renderer = ReactTestRenderer.create(<App db={emptyDb} />);
  });

  // Allow the injected settings read (three async queries) to resolve.
  await ReactTestRenderer.act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(renderer).toBeDefined();
  const inputs = renderer!.root.findAllByProps({ testID: 'server-url-input' });
  expect(inputs.length).toBeGreaterThan(0);
  expect(renderer!.root.findAllByProps({ testID: 'enroll-button' }).length).toBeGreaterThan(
    0,
  );
});
