// @vitest-environment jsdom

import { act, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';

export async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
  });
}

export function renderHookHarness<T>(useValue: () => T) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  let currentValue!: T;

  function Harness({ onValue }: { onValue: (value: T) => void }) {
    const value = useValue();
    useLayoutEffect(() => {
      onValue(value);
    });
    return null;
  }

  const updateCurrent = (value: T) => {
    currentValue = value;
  };

  act(() => {
    root.render(<Harness onValue={updateCurrent} />);
  });

  return {
    get current() {
      return currentValue;
    },
    async rerender() {
      await act(async () => {
        root.render(<Harness onValue={updateCurrent} />);
      });
    },
    unmount() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}
