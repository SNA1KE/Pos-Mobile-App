import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

import { OpsRequestError } from '../src/ops/api';
import { EmployeeLoginScreen } from '../src/screens/EmployeeLoginScreen';
import {
  ShiftCloseModal,
  ShiftClosedScreen,
} from '../src/screens/ShiftCloseModal';
import {
  ShiftBlockedScreen,
  ShiftOpenScreen,
} from '../src/screens/ShiftOpenScreen';
import { checkoutConfig } from '../test-utils/sales';
import {
  closedShift,
  employeeSession,
  openShift,
} from '../test-utils/ops';
import { EMPLOYEE_ID } from '../test-utils/sales';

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

async function render(
  element: React.ReactElement,
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await ReactTestRenderer.act(async () => {
    renderer = ReactTestRenderer.create(element);
    await flush();
  });
  return renderer!;
}

function screenText(renderer: ReactTestRenderer.ReactTestRenderer): string {
  return JSON.stringify(renderer.toJSON());
}

describe('employee PIN screen', () => {
  it('signs in the selected employee with a numeric PIN', async () => {
    const onLogin = jest.fn(async () => undefined);
    const renderer = await render(
      <EmployeeLoginScreen
        config={checkoutConfig()}
        configError={null}
        initialError={null}
        onDisconnect={() => undefined}
        onLogin={onLogin}
        onRefreshConfig={async () => undefined}
      />,
    );

    const employeeRow = renderer.root.findByProps({
      testID: `employee-${EMPLOYEE_ID}`,
    });
    await ReactTestRenderer.act(async () => {
      employeeRow.props.onPress();
    });

    const pin = renderer.root.findByProps({ testID: 'employee-pin' });
    await ReactTestRenderer.act(async () => {
      pin.props.onChangeText('12a34');
    });
    expect(renderer.root.findByProps({ testID: 'employee-pin' }).props.value).toBe(
      '1234',
    );

    await ReactTestRenderer.act(async () => {
      await renderer.root.findByProps({ testID: 'employee-login' }).props.onPress();
      await flush();
    });

    expect(onLogin).toHaveBeenCalledTimes(1);
    expect(onLogin).toHaveBeenCalledWith(
      expect.objectContaining({ id: EMPLOYEE_ID, displayName: 'Owner' }),
      '1234',
    );
    expect(screenText(renderer)).not.toContain('Incorrect PIN');
  });

  it('shows a rejected PIN without losing the sign-in form', async () => {
    const onLogin = jest.fn(async () => {
      throw new Error('Incorrect PIN. 4 attempts remaining.');
    });
    const renderer = await render(
      <EmployeeLoginScreen
        config={checkoutConfig()}
        configError={null}
        initialError={null}
        onDisconnect={() => undefined}
        onLogin={onLogin}
        onRefreshConfig={async () => undefined}
      />,
    );

    await ReactTestRenderer.act(async () => {
      renderer.root.findByProps({ testID: `employee-${EMPLOYEE_ID}` }).props.onPress();
    });
    await ReactTestRenderer.act(async () => {
      renderer.root
        .findByProps({ testID: 'employee-pin' })
        .props.onChangeText('0000');
    });
    await ReactTestRenderer.act(async () => {
      await renderer.root.findByProps({ testID: 'employee-login' }).props.onPress();
      await flush();
    });

    expect(screenText(renderer)).toContain('Incorrect PIN. 4 attempts remaining.');
    expect(
      renderer.root.findByProps({ testID: 'employee-login' }).props.accessibilityRole,
    ).toBe('button');
  });

  it('shows the server lockout message when attempts are exhausted', async () => {
    const onLogin = jest.fn(async () => {
      throw new OpsRequestError(
        429,
        'Too many PIN attempts. Try again in 300 seconds.',
      );
    });
    const renderer = await render(
      <EmployeeLoginScreen
        config={checkoutConfig()}
        configError={null}
        initialError={null}
        onDisconnect={() => undefined}
        onLogin={onLogin}
        onRefreshConfig={async () => undefined}
      />,
    );

    await ReactTestRenderer.act(async () => {
      renderer.root.findByProps({ testID: `employee-${EMPLOYEE_ID}` }).props.onPress();
    });
    await ReactTestRenderer.act(async () => {
      renderer.root
        .findByProps({ testID: 'employee-pin' })
        .props.onChangeText('0000');
    });
    await ReactTestRenderer.act(async () => {
      await renderer.root.findByProps({ testID: 'employee-login' }).props.onPress();
      await flush();
    });

    expect(screenText(renderer)).toContain(
      'Too many PIN attempts. Try again in 300 seconds.',
    );
  });
});

describe('shift screens', () => {
  it('opens a shift with a normalized opening float', async () => {
    const onOpenShift = jest.fn(async () => undefined);
    const renderer = await render(
      <ShiftOpenScreen
        onOpenShift={onOpenShift}
        onRefreshShift={async () => undefined}
        onSignOut={() => undefined}
        session={employeeSession()}
        shiftError={null}
        shiftLoading={false}
      />,
    );

    await ReactTestRenderer.act(async () => {
      renderer.root
        .findByProps({ testID: 'opening-float' })
        .props.onChangeText('50');
    });
    await ReactTestRenderer.act(async () => {
      await renderer.root.findByProps({ testID: 'open-shift' }).props.onPress();
      await flush();
    });

    expect(onOpenShift).toHaveBeenCalledWith('50');
    expect(screenText(renderer)).toContain('Open shift required');
  });

  it('blocks sales when another employee already owns the terminal drawer', async () => {
    const onSignOut = jest.fn();
    const other = openShift({
      employeeUserId: '99999999-9999-4999-8999-999999999999',
      employeeDisplayName: 'Other Cashier',
      employeeEmail: 'other@example.test',
    });
    const renderer = await render(
      <ShiftBlockedScreen
        onRefreshShift={async () => undefined}
        onSignOut={onSignOut}
        session={employeeSession()}
        shift={other}
        shiftError="Connection unavailable."
      />,
    );

    const text = screenText(renderer);
    expect(text).toContain('Drawer already open');
    expect(text).toContain('Other Cashier');
    expect(text).toContain('Connection unavailable.');
    expect(renderer.root.findAllByProps({ testID: 'open-shift' })).toHaveLength(0);

    await ReactTestRenderer.act(async () => {
      renderer.root.findByProps({ testID: 'blocked-sign-out' }).props.onPress();
    });
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it('shows the authoritative expected, counted and negative variance after close', async () => {
    const onDone = jest.fn();
    const renderer = await render(
      <ShiftClosedScreen
        employeeName="Owner"
        onDone={onDone}
        shift={closedShift()}
      />,
    );

    const text = screenText(renderer);
    expect(text).toContain('Shift closed');
    expect(text).toContain('USD 72.00');
    expect(text).toContain('USD 70.00');
    expect(text).toContain('USD -2.00');
    expect(text).toContain('Short by two');

    await ReactTestRenderer.act(async () => {
      renderer.root.findByProps({ testID: 'shift-closed-done' }).props.onPress();
    });
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('submits counted cash and a note for server-side reconciliation', async () => {
    const onConfirm = jest.fn(async () => undefined);
    const renderer = await render(
      <ShiftCloseModal
        onClose={() => undefined}
        onConfirm={onConfirm}
        shift={openShift()}
        visible
      />,
    );

    await ReactTestRenderer.act(async () => {
      renderer.root
        .findByProps({ testID: 'counted-cash' })
        .props.onChangeText('70');
      renderer.root
        .findByProps({ testID: 'closing-note' })
        .props.onChangeText('Short by two');
    });
    await ReactTestRenderer.act(async () => {
      await renderer.root.findByProps({ testID: 'close-shift' }).props.onPress();
      await flush();
    });

    expect(onConfirm).toHaveBeenCalledWith('70', 'Short by two');
  });
});
