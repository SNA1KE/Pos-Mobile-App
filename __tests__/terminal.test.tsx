import React from 'react';
import { Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';

import { saveCheckoutConfig } from '../src/sales/config';
import { listLocalSales } from '../src/sales/local';
import { syncPendingSales } from '../src/sales/upload';
import {
  InventoryBalance,
  Product,
  RemoteSale,
  RemoteSaleLine,
  Variant,
} from '../src/db/models';
import { saveOpsState } from '../src/ops/storage';
import { TerminalScreen } from '../src/screens/TerminalScreen';
import { employeeSession, openShift } from '../test-utils/ops';
import {
  checkoutConfig,
  PRODUCT_ID,
  STORE_ID,
  VARIANT_ID,
} from '../test-utils/sales';
import { closeTestAdapter, createTestDatabase } from '../test-utils/catalog';

jest.mock('../src/sync/engine', () => ({
  syncCatalog: jest.fn(async () => undefined),
}));

jest.mock('../src/sales/config', () => {
  const actual = jest.requireActual('../src/sales/config');
  return {
    ...actual,
    // Keep cached configuration behavior; only the live refresh is offline.
    syncCheckoutConfig: jest.fn(async () => {
      throw new Error('offline in UI test');
    }),
  };
});

jest.mock('../src/sales/upload', () => ({
  syncPendingSales: jest.fn(async () => ({
    attempted: 0,
    synced: 0,
    rejected: 0,
    conflict: 0,
    failed: 0,
  })),
  uploadLocalSale: jest.fn(async (options: unknown, clientSaleId: string) => ({
    clientSaleId,
    status: 'pending',
  })),
}));

jest.mock('../src/ops/api', () => {
  const actual = jest.requireActual('../src/ops/api');
  const { openShift: makeShift } = jest.requireActual('../test-utils/ops');
  return {
    ...actual,
    fetchCurrentShift: jest.fn(async () => makeShift()),
  };
});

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

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('TerminalScreen offline checkout UI', () => {
  it('adds a variant, edits quantity, completes the sale and keeps the receipt local', async () => {
    const { db, adapter } = createTestDatabase();
    let renderer: ReactTestRenderer.ReactTestRenderer | undefined;

    try {
      await saveCheckoutConfig(db, checkoutConfig());
      await saveOpsState(db, {
        employeeSession: employeeSession(),
        shift: openShift(),
      });
      await db.write(async () => {
        const product = await db.get<Product>('products').create((record) => {
          record.externalRef = PRODUCT_ID;
          record.name = 'UI Coffee';
          record.description = 'Offline test';
          record.archivedAt = null;
          record.remoteCreatedAt = 1;
          record.remoteUpdatedAt = 1;
        });
        await db.get<Variant>('variants').create((record) => {
          record.externalRef = VARIANT_ID;
          record.productExternalRef = product.externalRef;
          record.name = 'Cup';
          record.sku = 'UI-SKU';
          record.barcode = '999000111';
          record.sellingPrice = '10';
          record.cost = null;
          record.attributesJson = null;
          record.archivedAt = null;
          record.remoteUpdatedAt = 1;
        });
        await db.get<InventoryBalance>('inventory_balances').create((record) => {
          record.storeId = STORE_ID;
          record.variantExternalRef = VARIANT_ID;
          record.quantity = '4';
          record.lastAppliedPosition = '1';
        });
        // A sale synced from another till.
        await db.get<RemoteSale>('remote_sales').create((record) => {
          record.serverSaleId = 'remote-1';
          record.serverSaleNumber = 7;
          record.storeId = STORE_ID;
          record.employeeUserId = 'someone-else';
          record.currencyCode = 'USD';
          record.currencyScale = 2;
          record.subtotal = '30';
          record.taxTotal = '3';
          record.discountTotal = '0';
          record.total = '33';
          record.status = 'completed';
          record.sourceEventPosition = '1';
          record.serverCreatedAt = 1;
          record.appliedAt = 1;
        });
        await db.get<RemoteSaleLine>('remote_sale_lines').create((record) => {
          record.remoteSaleServerId = 'remote-1';
          record.sku = 'UI-SKU';
          record.productName = 'Remote Coffee';
          record.quantity = '3';
          record.unitPrice = '10';
          record.taxAmount = '3';
          record.lineTotal = '33';
        });
      });

      await ReactTestRenderer.act(async () => {
        renderer = ReactTestRenderer.create(
          <TerminalScreen
            config={{ baseUrl: 'http://server.test', token: 'x'.repeat(43), storeId: STORE_ID }}
            db={db}
            onSignedOut={() => undefined}
          />,
        );
        for (let index = 0; index < 6; index += 1) {
          await flush();
        }
      });

      expect(
        renderer!.root.findAllByProps({ testID: 'catalog-search-input' }).length,
      ).toBeGreaterThan(0);
      expect(renderer!.root.findAllByProps({ testID: 'add-UI-SKU' }).length).toBeGreaterThan(0);

      /** Every piece of text on screen, one element per line. */
      const screen = () =>
        renderer!.root
          .findAllByType(Text)
          .map((node) => [node.props.children].flat(3).filter((x) => typeof x !== 'object').join(''))
          .join('\n');
      expect(screen()).toContain('4 in stock');
      expect(screen()).toContain('10.00');

      await ReactTestRenderer.act(async () => {
        renderer!.root.findByProps({ testID: 'add-UI-SKU' }).props.onPress();
        await flush();
      });

      expect(
        renderer!.root.findAllByProps({ testID: 'review-sale' }).length,
      ).toBeGreaterThan(0);

      await ReactTestRenderer.act(async () => {
        renderer!.root.findByProps({ testID: 'review-sale' }).props.onPress();
        await flush();
      });

      const quantity = renderer!.root.findAllByProps({ testID: 'quantity-UI-SKU' })[0];
      expect(quantity.props.value).toBe('1');
      expect(
        renderer!.root.findAllByProps({ testID: 'tender-amount' })[0].props.value,
      ).toBe('11');

      await ReactTestRenderer.act(async () => {
        quantity.props.onChangeText('2');
        await flush();
      });

      expect(
        renderer!.root.findAllByProps({ testID: 'quantity-UI-SKU' })[0].props.value,
      ).toBe('2');
      expect(
        renderer!.root.findAllByProps({ testID: 'tender-amount' })[0].props.value,
      ).toBe('22');

      const complete = renderer!.root.findAllByProps({ testID: 'complete-sale' })[0];
      expect(complete.props.disabled).toBe(false);

      await ReactTestRenderer.act(async () => {
        await complete.props.onPress();
        await flush();
      });

      const sales = await listLocalSales(db);
      expect(sales).toHaveLength(1);
      expect(sales[0]).toMatchObject({
        status: 'pending',
        storeName: 'Test Store',
        employeeEmail: 'owner@example.test',
        shiftId: openShift().id,
        employeeSessionId: employeeSession().employeeSessionId,
        employeeSessionToken: employeeSession().token,
        subtotal: '20',
        taxTotal: '2',
        total: '22',
      });
      expect(syncPendingSales).toHaveBeenCalledTimes(1);

      // The receipt modal is opened immediately from the local ledger.
      expect(renderer!.root.findAllByProps({ testID: 'receipt-retry' }).length).toBeGreaterThan(0);
      // Receipts must not print a literal backslash-n; Print asks for the printer address first.
      expect(screen()).toContain('UI-SKU · 2 × 10');
      expect(screen()).not.toContain('\\n');
      expect(screen().split('\n')).toContain('Print');

      // A sale from another till opens with its own lines.
      const press = async (text: string) => {
        let target = renderer!.root
          .findAllByType(Text)
          .find((node) => [node.props.children].flat().join('') === text)!;
        while (!target.props.onPress) {
          target = target.parent!;
        }
        await ReactTestRenderer.act(async () => {
          target.props.onPress();
          for (let index = 0; index < 6; index += 1) {
            await flush();
          }
        });
      };
      await press('Receipts (2)');
      await press('USD 33.00');
      expect(screen()).toContain('Remote Coffee');
    } finally {
      if (renderer) {
        await ReactTestRenderer.act(async () => {
          renderer!.unmount();
        });
      }
      closeTestAdapter(adapter);
    }
  });
});
