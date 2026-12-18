import {
  Children,
  cloneElement,
  createContext,
  forwardRef,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

// ======================================================================
// SHARED POSITIONING & OUTSIDE-CLICK HELPERS
// ======================================================================

const clamp = (val, min, max) => Math.max(min, Math.min(val, max));

/**
 * @param {{ anchorRect?: any; point?: { x: number; y: number } | null; contentRect: { width: number; height: number }; side?: string; align?: string; sideOffset?: number; pad?: number }} opts
 */
export const computeAnchoredPosition = ({
  anchorRect = null,
  point = null,
  contentRect,
  side = 'bottom',
  align = 'start',
  sideOffset = 0,
  pad = 8,
}) => {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const cw = Math.min(contentRect.width, Math.max(0, vw - pad * 2));
  const ch = Math.min(contentRect.height, Math.max(0, vh - pad * 2));

  if (point) {
    const left = clamp(point.x + cw + pad > vw ? point.x - cw : point.x, pad, Math.max(pad, vw - cw - pad));
    const top = clamp(point.y + ch + pad > vh ? point.y - ch : point.y, pad, Math.max(pad, vh - ch - pad));
    return { left, top, availableHeight: Math.max(160, vh - pad * 2) };
  }

  const alignHorizontal = () => {
    if (align === 'end') return anchorRect.right - cw;
    if (align === 'center') return anchorRect.left + (anchorRect.width - cw) / 2;
    return anchorRect.left;
  };

  const alignVertical = () => {
    if (align === 'end') return anchorRect.bottom - ch;
    if (align === 'center') return anchorRect.top + (anchorRect.height - ch) / 2;
    return anchorRect.top;
  };

  let left = anchorRect.left;
  let top = anchorRect.bottom + sideOffset;

  if (side === 'right') {
    left = anchorRect.right + sideOffset;
    if (left + cw + pad > vw) left = anchorRect.left - cw - sideOffset;
    top = alignVertical();
  } else if (side === 'left') {
    left = anchorRect.left - cw - sideOffset;
    if (left < pad) left = anchorRect.right + sideOffset;
    top = alignVertical();
  } else if (side === 'top') {
    top = anchorRect.top - ch - sideOffset;
    if (top < pad) top = anchorRect.bottom + sideOffset;
    left = alignHorizontal();
  } else {
    // bottom
    if (top + ch + pad > vh && anchorRect.top - ch - sideOffset >= pad) {
      top = anchorRect.top - ch - sideOffset;
    }
    left = alignHorizontal();
  }

  left = clamp(left, pad, Math.max(pad, vw - cw - pad));
  top = clamp(top, pad, Math.max(pad, vh - ch - pad));

  const spaceBelow = vh - anchorRect.bottom - sideOffset - pad;
  const spaceAbove = anchorRect.top - sideOffset - pad;
  const availableHeight = Math.max(200, Math.max(spaceBelow, spaceAbove));

  return { left, top, availableHeight };
};

const composeHandlers = (a, b) => (event) => {
  a?.(event);
  if (!event.defaultPrevented) b?.(event);
};

// ======================================================================
// MENU PRIMITIVES (DROPDOWN + CONTEXT MENU)
// ======================================================================

const MenuCtx = createContext(null);
const SubCtx = createContext(null);

const createMenuPrimitives = (mode) => {
  const Root = ({ children, open: controlledOpen, onOpenChange }) => {
    const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
    const [point, setPoint] = useState(null);
    const triggerRef = useRef(null);
    const contentRef = useRef(null);

    const open = controlledOpen !== undefined ? controlledOpen : uncontrolledOpen;
    const setOpen = useCallback(
      (next) => {
        if (controlledOpen === undefined) setUncontrolledOpen(next);
        onOpenChange?.(next);
      },
      [controlledOpen, onOpenChange]
    );

    return (
      <MenuCtx.Provider value={{ mode, open, setOpen, point, setPoint, triggerRef, contentRef }}>
        {children}
      </MenuCtx.Provider>
    );
  };

  const Trigger = ({ children, asChild, className, ...rest }) => {
    const ctx = useContext(MenuCtx);

    const onTriggerClick = (event) => {
      if (ctx.mode !== 'dropdown') return;
      event.stopPropagation();
      ctx.setPoint(null);
      ctx.setOpen(!ctx.open);
    };

    const onContextMenu = (event) => {
      if (ctx.mode !== 'context') return;
      event.preventDefault();
      event.stopPropagation();
      ctx.setPoint({ x: event.clientX, y: event.clientY });
      ctx.setOpen(true);
    };

    if (asChild && isValidElement(children)) {
      const child = Children.only(children);
      const childRef = child.props?.ref;
      return cloneElement(child, {
        ...rest,
        ref: (node) => {
          ctx.triggerRef.current = node;
          if (typeof childRef === 'function') childRef(node);
          else if (childRef) childRef.current = node;
        },
        'data-state': ctx.open ? 'open' : 'closed',
        onClick: composeHandlers(child.props.onClick, onTriggerClick),
        onContextMenu: composeHandlers(child.props.onContextMenu, onContextMenu),
      });
    }

    return (
      <button
        type="button"
        ref={ctx.triggerRef}
        className={className}
        data-state={ctx.open ? 'open' : 'closed'}
        onClick={onTriggerClick}
        onContextMenu={onContextMenu}
        {...rest}
      >
        {children}
      </button>
    );
  };

  const Portal = ({ children }) => {
    const sub = useContext(SubCtx);
    const ctx = useContext(MenuCtx);
    const isOpen = sub ? sub.open : ctx?.open;
    if (!isOpen) return null;
    return createPortal(children, document.body);
  };

  const Content = ({
    children,
    className,
    style: inlineStyle,
    side = 'bottom',
    align = 'start',
    sideOffset = 0,
    collisionPadding = 8,
    onEscapeKeyDown,
  }) => {
    const ctx = useContext(MenuCtx);
    const { open, mode: menuMode, setOpen, point, triggerRef, contentRef } = ctx;
    const popperRef = useRef(null);
    const localRef = useRef(null);
    const [pos, setPos] = useState(null);
    const pad = typeof collisionPadding === 'number' ? collisionPadding : 8;

    useLayoutEffect(() => {
      if (!open || !popperRef.current) return;
      const contentRect = popperRef.current.getBoundingClientRect();
      const anchorRect = triggerRef.current?.getBoundingClientRect();
      if (!anchorRect && !point) return;
      const next = computeAnchoredPosition({
        anchorRect,
        point,
        contentRect,
        side,
        align,
        sideOffset,
        pad,
      });
      setPos({ left: next.left, top: next.top });
    }, [open, point, triggerRef, side, align, sideOffset, pad]);

    useEffect(() => {
      if (!open) return;
      const onPointerDown = (event) => {
        const target = event.target;
        if (localRef.current?.contains(target)) return;
        if (target?.closest?.('[data-menu-subcontent="true"]')) return;
        if (menuMode === 'dropdown' && triggerRef.current?.contains(target)) return;
        setOpen(false);
      };
      const onKeyDown = (event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onEscapeKeyDown?.(event);
          setOpen(false);
        }
      };
      const onResize = () => setOpen(false);
      document.addEventListener('pointerdown', onPointerDown, true);
      document.addEventListener('keydown', onKeyDown, true);
      window.addEventListener('resize', onResize);
      return () => {
        document.removeEventListener('pointerdown', onPointerDown, true);
        document.removeEventListener('keydown', onKeyDown, true);
        window.removeEventListener('resize', onResize);
      };
    }, [open, menuMode, setOpen, triggerRef, onEscapeKeyDown]);

    return (
      <div
        ref={popperRef}
        data-menu-popper="true"
        style={{
          position: 'fixed',
          left: pos ? pos.left : -9999,
          top: pos ? pos.top : -9999,
          zIndex: 999,
          width: 'max-content',
          maxWidth: `calc(100vw - ${pad * 2}px)`,
          visibility: pos ? 'visible' : 'hidden',
        }}
      >
        <div
          ref={(node) => {
            localRef.current = node;
            contentRef.current = node;
          }}
          role="menu"
          className={className}
          style={inlineStyle}
        >
          {children}
        </div>
      </div>
    );
  };

  const Group = ({ children, className }) => (
    <div role="group" className={className}>
      {children}
    </div>
  );

  const Label = ({ children, className }) => <div className={className}>{children}</div>;

  const Separator = ({ className }) => <div role="separator" className={className} />;

  const Item = ({ children, className, disabled, asChild, onSelect, onClick, ...rest }) => {
    const ctx = useContext(MenuCtx);

    const activate = (event) => {
      if (disabled) {
        event.preventDefault();
        return;
      }
      onClick?.(event);
      let prevented = false;
      const synthetic = {
        preventDefault: () => {
          prevented = true;
        },
        get defaultPrevented() {
          return prevented;
        },
      };
      onSelect?.(synthetic);
      if (!prevented) ctx?.setOpen(false);
    };

    if (asChild && isValidElement(children)) {
      const child = Children.only(children);
      return cloneElement(child, {
        ...rest,
        role: 'menuitem',
        'data-disabled': disabled ? '' : undefined,
        className: [className, child.props.className].filter(Boolean).join(' ') || undefined,
        onClick: composeHandlers(child.props.onClick, activate),
      });
    }

    return (
      <div
        role="menuitem"
        tabIndex={disabled ? -1 : 0}
        className={className}
        data-disabled={disabled ? '' : undefined}
        aria-disabled={disabled || undefined}
        onClick={activate}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            activate(e);
          }
        }}
        {...rest}
      >
        {children}
      </div>
    );
  };

  const CheckboxItem = ({ children, className, checked, disabled, onCheckedChange, onSelect }) => {
    const ctx = useContext(MenuCtx);

    const activate = (event) => {
      if (disabled) {
        event.preventDefault();
        return;
      }
      onCheckedChange?.(!checked);
      let prevented = false;
      const synthetic = {
        preventDefault: () => {
          prevented = true;
        },
        get defaultPrevented() {
          return prevented;
        },
      };
      onSelect?.(synthetic);
      if (!prevented) ctx?.setOpen(false);
    };

    return (
      <div
        role="menuitemcheckbox"
        aria-checked={!!checked}
        tabIndex={disabled ? -1 : 0}
        className={className}
        data-state={checked ? 'checked' : 'unchecked'}
        data-disabled={disabled ? '' : undefined}
        onClick={activate}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            activate(e);
          }
        }}
      >
        <CheckboxCheckedCtx.Provider value={!!checked}>{children}</CheckboxCheckedCtx.Provider>
      </div>
    );
  };

  const ItemIndicator = ({ children, className }) => {
    const checked = useContext(CheckboxCheckedCtx);
    if (!checked) return null;
    return className ? <span className={className}>{children}</span> : children;
  };

  const Sub = ({ children }) => {
    const [open, setOpen] = useState(false);
    const triggerRef = useRef(null);
    const closeTimerRef = useRef(null);

    const scheduleClose = useCallback(() => {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = setTimeout(() => setOpen(false), 120);
    }, []);

    const cancelClose = useCallback(() => {
      clearTimeout(closeTimerRef.current);
    }, []);

    useEffect(() => () => clearTimeout(closeTimerRef.current), []);

    return (
      <SubCtx.Provider value={{ open, setOpen, triggerRef, scheduleClose, cancelClose }}>{children}</SubCtx.Provider>
    );
  };

  const SubTrigger = ({ children, className, disabled }) => {
    const sub = useContext(SubCtx);
    return (
      <div
        ref={sub.triggerRef}
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={sub.open}
        tabIndex={disabled ? -1 : 0}
        className={className}
        data-state={sub.open ? 'open' : 'closed'}
        data-disabled={disabled ? '' : undefined}
        onMouseEnter={() => {
          if (disabled) return;
          sub.cancelClose();
          sub.setOpen(true);
        }}
        onMouseLeave={sub.scheduleClose}
        onClick={(e) => {
          if (disabled) return;
          e.stopPropagation();
          sub.cancelClose();
          sub.setOpen((prev) => !prev);
        }}
      >
        {children}
      </div>
    );
  };

  const SubContent = ({ children, className, collisionPadding = 8 }) => {
    const sub = useContext(SubCtx);
    const popperRef = useRef(null);
    const [pos, setPos] = useState(null);
    const pad = typeof collisionPadding === 'number' ? collisionPadding : 8;

    useLayoutEffect(() => {
      if (!sub.open || !popperRef.current || !sub.triggerRef.current) return;
      const anchorRect = sub.triggerRef.current.getBoundingClientRect();
      const contentRect = popperRef.current.getBoundingClientRect();
      const next = computeAnchoredPosition({
        anchorRect,
        contentRect,
        side: 'right',
        align: 'start',
        sideOffset: 2,
        pad,
      });
      setPos({ left: next.left, top: next.top });
    }, [sub.open, sub.triggerRef, pad]);

    return (
      <div
        ref={popperRef}
        data-menu-popper="true"
        data-menu-subcontent="true"
        style={{
          position: 'fixed',
          left: pos ? pos.left : -9999,
          top: pos ? pos.top : -9999,
          zIndex: 1000,
          width: 'max-content',
          maxWidth: `calc(100vw - ${pad * 2}px)`,
          visibility: pos ? 'visible' : 'hidden',
        }}
        onMouseEnter={sub.cancelClose}
        onMouseLeave={sub.scheduleClose}
      >
        <div role="menu" className={className}>
          <SubCtx.Provider value={null}>{children}</SubCtx.Provider>
        </div>
      </div>
    );
  };

  return {
    Root,
    Trigger,
    Portal,
    Content,
    Group,
    Label,
    Separator,
    Item,
    CheckboxItem,
    ItemIndicator,
    Sub,
    SubTrigger,
    SubContent,
  };
};

const CheckboxCheckedCtx = createContext(false);

export const DropdownMenu = createMenuPrimitives('dropdown');
export const ContextMenuPrimitive = createMenuPrimitives('context');

// ======================================================================
// SELECT PRIMITIVES (replaces @radix-ui/react-select)
// ======================================================================

const SelectCtx = createContext(null);
const SelectItemCtx = createContext(false);

const SelectRoot = ({ children, value, onValueChange, disabled }) => {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef(null);
  const [selectedLabel, setSelectedLabel] = useState('');

  const registerLabel = useCallback(
    (itemValue, label) => {
      if (itemValue === value) setSelectedLabel(label);
    },
    [value]
  );

  return (
    <SelectCtx.Provider
      value={{ value, onValueChange, disabled, open, setOpen, triggerRef, selectedLabel, registerLabel }}
    >
      {children}
    </SelectCtx.Provider>
  );
};

const SelectTrigger = ({ children, className, id, ...rest }) => {
  const ctx = useContext(SelectCtx);
  return (
    <button
      ref={ctx.triggerRef}
      type="button"
      role="combobox"
      aria-expanded={ctx.open}
      id={id}
      disabled={ctx.disabled}
      data-state={ctx.open ? 'open' : 'closed'}
      data-disabled={ctx.disabled ? '' : undefined}
      className={className}
      onClick={() => {
        if (!ctx.disabled) ctx.setOpen((prev) => !prev);
      }}
      {...rest}
    >
      {children}
    </button>
  );
};

const SelectValue = ({ placeholder }) => {
  const ctx = useContext(SelectCtx);
  return <>{ctx.selectedLabel || placeholder || ''}</>;
};

const SelectPortal = ({ children }) => {
  const ctx = useContext(SelectCtx);
  if (!ctx.open) return null;
  return createPortal(children, document.body);
};

const SelectContent = ({ children, className, sideOffset = 0 }) => {
  const ctx = useContext(SelectCtx);
  const { open, setOpen, triggerRef } = ctx;
  const popperRef = useRef(null);
  const localRef = useRef(null);
  const [layout, setLayout] = useState(null);

  useLayoutEffect(() => {
    if (!open || !popperRef.current || !triggerRef.current) return;
    const pad = 8;
    const anchorRect = triggerRef.current.getBoundingClientRect();
    const vh = window.innerHeight;
    const spaceBelow = vh - anchorRect.bottom - sideOffset - pad;
    const spaceAbove = anchorRect.top - sideOffset - pad;
    const availableHeight = Math.max(200, Math.max(spaceBelow, spaceAbove));

    // Apply sizing CSS variables before measuring so min-width / max-height are reflected in contentRect.
    popperRef.current.style.setProperty('--radix-select-trigger-width', `${anchorRect.width}px`);
    popperRef.current.style.setProperty('--radix-select-content-available-height', `${availableHeight}px`);

    const contentRect = popperRef.current.getBoundingClientRect();
    const next = computeAnchoredPosition({
      anchorRect,
      contentRect,
      side: 'bottom',
      align: 'start',
      sideOffset,
      pad,
    });
    setLayout({
      left: next.left,
      top: next.top,
      triggerWidth: anchorRect.width,
      availableHeight: next.availableHeight,
    });
  }, [open, triggerRef, sideOffset]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event) => {
      if (localRef.current?.contains(event.target) || triggerRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onResize = () => setOpen(false);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open, setOpen, triggerRef]);

  return (
    <div
      ref={popperRef}
      data-menu-popper="true"
      style={{
        position: 'fixed',
        left: layout ? layout.left : -9999,
        top: layout ? layout.top : -9999,
        zIndex: 999,
        width: 'max-content',
        maxWidth: 'calc(100vw - 16px)',
        visibility: layout ? 'visible' : 'hidden',
        '--radix-select-trigger-width': layout ? `${layout.triggerWidth}px` : undefined,
        '--radix-select-content-available-height': layout ? `${layout.availableHeight}px` : undefined,
      }}
    >
      <div ref={localRef} role="listbox" className={className}>
        {children}
      </div>
    </div>
  );
};

const SelectViewport = ({ children, className }) => <div className={className}>{children}</div>;
const SelectGroup = ({ children, className }) => (
  <div role="group" className={className}>
    {children}
  </div>
);
const SelectLabel = ({ children, className }) => <div className={className}>{children}</div>;

const SelectItem = forwardRef(({ children, className, value, disabled, ...rest }, ref) => {
  const ctx = useContext(SelectCtx);
  const [highlighted, setHighlighted] = useState(false);
  const checked = ctx.value === value;

  const activate = () => {
    if (disabled) return;
    ctx.onValueChange?.(value);
    ctx.setOpen(false);
    ctx.triggerRef.current?.focus();
  };

  return (
    <div
      ref={ref}
      role="option"
      aria-selected={checked}
      tabIndex={disabled ? -1 : 0}
      className={className}
      data-state={checked ? 'checked' : 'unchecked'}
      data-highlighted={highlighted && !disabled ? '' : undefined}
      data-disabled={disabled ? '' : undefined}
      onMouseEnter={() => setHighlighted(true)}
      onMouseLeave={() => setHighlighted(false)}
      onFocus={() => setHighlighted(true)}
      onBlur={() => setHighlighted(false)}
      onClick={activate}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          activate();
        }
      }}
      {...rest}
    >
      <SelectItemCtx.Provider value={{ checked, value }}>{children}</SelectItemCtx.Provider>
    </div>
  );
});

const SelectItemText = ({ children }) => {
  const ctx = useContext(SelectCtx);
  const item = useContext(SelectItemCtx);
  useEffect(() => {
    if (item && item.value === ctx?.value && typeof children === 'string') {
      ctx.registerLabel(item.value, children);
    }
  }, [ctx, item, children]);
  return <span>{children}</span>;
};

const SelectItemIndicator = ({ children, className }) => {
  const item = useContext(SelectItemCtx);
  if (!item?.checked) return null;
  return className ? <span className={className}>{children}</span> : children;
};

export const SelectPrimitive = {
  Root: SelectRoot,
  Trigger: SelectTrigger,
  Value: SelectValue,
  Portal: SelectPortal,
  Content: SelectContent,
  Viewport: SelectViewport,
  Group: SelectGroup,
  Label: SelectLabel,
  Item: SelectItem,
  ItemText: SelectItemText,
  ItemIndicator: SelectItemIndicator,
};
