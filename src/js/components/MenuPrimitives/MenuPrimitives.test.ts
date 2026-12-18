// Tests generated using AI

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import {
  computeAnchoredPosition,
  DropdownMenu as RawDropdownMenu,
  SelectPrimitive as RawSelectPrimitive,
} from './MenuPrimitives';

const DropdownMenu = RawDropdownMenu as unknown as Record<string, React.ComponentType<any>>;
const SelectPrimitive = RawSelectPrimitive as unknown as Record<string, React.ComponentType<any>>;

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('Testing "MenuPrimitives" positioning and popper wrapper', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  test('computeAnchoredPosition right-aligns a compact menu to a top-right trigger without spanning the viewport', () => {
    const pos = computeAnchoredPosition({
      anchorRect: { left: 1080, right: 1260, top: 20, bottom: 72, width: 180, height: 52 },
      contentRect: { width: 220, height: 240 },
      side: 'bottom',
      align: 'end',
      sideOffset: 0,
      pad: 8,
    });

    expect(pos.left).toBe(1040);
    expect(pos.top).toBe(72);
    expect(pos.left + 220).toBe(1260);
  });

  test('computeAnchoredPosition clamps to viewport padding on narrow screens and flips when near bottom/right edges', () => {
    Object.defineProperty(window, 'innerWidth', { value: 320, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 400, configurable: true });

    const clamped = computeAnchoredPosition({
      anchorRect: { left: 10, right: 60, top: 340, bottom: 380, width: 50, height: 40 },
      contentRect: { width: 260, height: 180 },
      side: 'bottom',
      align: 'end',
      sideOffset: 4,
      pad: 8,
    });

    // Flips above trigger and clamps left to pad=8
    expect(clamped.left).toBe(8);
    expect(clamped.top).toBe(156);

    const flippedRight = computeAnchoredPosition({
      anchorRect: { left: 260, right: 310, top: 40, bottom: 72, width: 50, height: 32 },
      contentRect: { width: 160, height: 100 },
      side: 'right',
      align: 'start',
      sideOffset: 2,
      pad: 8,
    });
    expect(flippedRight.left).toBe(98);
    expect(flippedRight.top).toBe(40);
  });

  test('DropdownMenu renders content inside a max-content fixed popper wrapper and stops Escape propagation', () => {
    const onSelect = vi.fn();
    const docEscape = vi.fn();
    document.addEventListener('keydown', docEscape);

    act(() => {
      root.render(
        React.createElement(
          DropdownMenu.Root,
          null,
          React.createElement(DropdownMenu.Trigger, { className: 'trigger' }, 'Account'),
          React.createElement(
            DropdownMenu.Portal,
            null,
            React.createElement(
              DropdownMenu.Content,
              { side: 'bottom', align: 'end', className: 'user-menu' },
              React.createElement(DropdownMenu.Item, { onSelect }, 'Settings')
            )
          )
        )
      );
    });

    const trigger = container.querySelector('button.trigger') as HTMLButtonElement;
    expect(trigger).toBeTruthy();
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
      left: 1080,
      right: 1260,
      top: 20,
      bottom: 72,
      width: 180,
      height: 52,
      x: 1080,
      y: 20,
      toJSON: () => {},
    });

    act(() => {
      trigger.click();
    });

    const popper = document.body.querySelector('[data-menu-popper="true"]') as HTMLDivElement;
    const menu = popper?.querySelector('[role="menu"]') as HTMLDivElement;
    expect(popper).toBeTruthy();
    expect(menu).toBeTruthy();
    expect(popper.style.position).toBe('fixed');
    expect(popper.style.width).toBe('max-content');
    expect(popper.style.maxWidth).toContain('100vw');
    expect(popper.style.maxWidth).toContain('16px');
    // Inner menu does NOT receive position: fixed inline (so CSS min-width: 100% never expands to 100vw)
    expect(menu.style.position).toBe('');

    // Escape closes menu and stops propagation so parent modals stay open
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
    expect(docEscape).not.toHaveBeenCalled();

    document.removeEventListener('keydown', docEscape);
  });

  test('SelectPrimitive wraps listbox in a fixed max-content popper and populates trigger sizing CSS variables', () => {
    const onValueChange = vi.fn();

    act(() => {
      root.render(
        React.createElement(
          SelectPrimitive.Root,
          { value: 'a', onValueChange },
          React.createElement(SelectPrimitive.Trigger, { className: 'select-trigger' }, 'Alpha'),
          React.createElement(
            SelectPrimitive.Portal,
            null,
            React.createElement(
              SelectPrimitive.Content,
              { sideOffset: 4, className: 'select-content' },
              React.createElement(
                SelectPrimitive.Item,
                { value: 'a' },
                React.createElement(SelectPrimitive.ItemText, null, 'Alpha')
              ),
              React.createElement(
                SelectPrimitive.Item,
                { value: 'b' },
                React.createElement(SelectPrimitive.ItemText, null, 'Beta')
              )
            )
          )
        )
      );
    });

    const trigger = container.querySelector('button.select-trigger') as HTMLButtonElement;
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      right: 360,
      top: 120,
      bottom: 160,
      width: 260,
      height: 40,
      x: 100,
      y: 120,
      toJSON: () => {},
    });

    act(() => {
      trigger.click();
    });

    const popper = document.body.querySelector('[data-menu-popper="true"]') as HTMLDivElement;
    const listbox = popper?.querySelector('[role="listbox"]') as HTMLDivElement;
    expect(popper).toBeTruthy();
    expect(listbox).toBeTruthy();
    expect(popper.style.width).toBe('max-content');
    expect(popper.style.getPropertyValue('--radix-select-trigger-width')).toBe('260px');

    const betaOption = Array.from(listbox.querySelectorAll('[role="option"]'))[1] as HTMLDivElement;
    act(() => {
      betaOption.click();
    });

    expect(onValueChange).toHaveBeenCalledWith('b');
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
  });
});
