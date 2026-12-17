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

const computeAnchoredPosition = ({
  anchorRect,
  point,
  contentRect,
  side = 'bottom',
  align = 'start',
  sideOffset = 4,
  pad = 8,
}) => {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const cw = contentRect.width;
  const ch = contentRect.height;

  if (point) {
    const left = clamp(point.x + cw + pad > vw ? point.x - cw : point.x, pad, Math.max(pad, vw - cw - pad));
    const top = clamp(point.y + ch + pad > vh ? point.y - ch : point.y, pad, Math.max(pad, vh - ch - pad));
    return { left, top, availableHeight: Math.max(160, vh - pad * 2) };
  }

  let left = anchorRect.left;
  let top = anchorRect.bottom + sideOffset;

  if (side === 'right') {
    left = anchorRect.right + sideOffset;
    if (left + cw + pad > vw) left = anchorRect.left - cw - sideOffset;
    top = align === 'end' ? anchorRect.bottom - ch : anchorRect.top;
  } else if (side === 'top') {
    top = anchorRect.top - ch - sideOffset;
    if (top < pad) top = anchorRect.bottom + sideOffset;
    left = align === 'end' ? anchorRect.right - cw : anchorRect.left;
  } else {
    // bottom
    if (top + ch + pad > vh && anchorRect.top - ch - sideOffset >= pad) {
      top = anchorRect.top - ch - sideOffset;
    }
    left = align === 'end' ? anchorRect.right - cw : anchorRect.left;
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
      return cloneElement(child, {
        ...rest,
        ref: (node) => {
          ctx.triggerRef.current = node;
          if (typeof child.ref === 'function') child.ref(node);
          else if (child.ref) child.ref.current = node;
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
    collisionPadding = 8,
    onEscapeKeyDown,
  }) => {
    const ctx = useContext(MenuCtx);
    const localRef = useRef(null);
    const [pos, setPos] = useState(null);

    useLayoutEffect(() => {
      if (!ctx.open || !localRef.current) return;
      const contentRect = localRef.current.getBoundingClientRect();
      const anchorRect = ctx.triggerRef.current?.getBoundingClientRect();
      if (!anchorRect && !ctx.point) return;
      const pad = typeof collisionPadding === 'number' ? collisionPadding : 8;
      const next = computeAnchoredPosition({
        anchorRect,
        point: ctx.point,
        contentRect,
        side,
        align,
        pad,
      });
      setPos({ left: next.left, top: next.top });
    }, [ctx.open, ctx.point, ctx.triggerRef, side, align, collisionPadding]);

    useEffect(() => {
      if (!ctx.open) return;
      const onPointerDown = (event) => {
        const target = event.target;
        if (localRef.current?.contains(target)) return;
        if (target?.closest?.('[data-menu-subcontent="true"]')) return;
        if (ctx.mode === 'dropdown' && ctx.triggerRef.current?.contains(target)) return;
        ctx.setOpen(false);
      };
      const onKeyDown = (event) => {
        if (event.key === 'Escape') {
          onEscapeKeyDown?.(event);
          ctx.setOpen(false);
        }
      };
      const onScroll = () => ctx.setOpen(false);
      document.addEventListener('pointerdown', onPointerDown, true);
      document.addEventListener('keydown', onKeyDown, true);
      window.addEventListener('resize', onScroll);
      return () => {
        document.removeEventListener('pointerdown', onPointerDown, true);
        document.removeEventListener('keydown', onKeyDown, true);
        window.removeEventListener('resize', onScroll);
      };
    }, [ctx, onEscapeKeyDown]);

    const offsetLeft = parseFloat(inlineStyle?.left) || 0;
    const offsetTop = parseFloat(inlineStyle?.top) || 0;

    return (
      <div
        ref={(node) => {
          localRef.current = node;
          ctx.contentRef.current = node;
        }}
        role="menu"
        className={className}
        style={{
          ...inlineStyle,
          position: 'fixed',
          left: pos ? pos.left + offsetLeft : -9999,
          top: pos ? pos.top + offsetTop : -9999,
          visibility: pos ? 'visible' : 'hidden',
        }}
      >
        {children}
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
    const localRef = useRef(null);
    const [pos, setPos] = useState(null);

    useLayoutEffect(() => {
      if (!sub.open || !localRef.current || !sub.triggerRef.current) return;
      const anchorRect = sub.triggerRef.current.getBoundingClientRect();
      const contentRect = localRef.current.getBoundingClientRect();
      const next = computeAnchoredPosition({
        anchorRect,
        contentRect,
        side: 'right',
        align: 'start',
        sideOffset: 2,
        pad: typeof collisionPadding === 'number' ? collisionPadding : 8,
      });
      setPos({ left: next.left, top: next.top });
    }, [sub.open, sub.triggerRef, collisionPadding]);

    return (
      <div
        ref={localRef}
        role="menu"
        data-menu-subcontent="true"
        className={className}
        style={{
          position: 'fixed',
          left: pos ? pos.left : -9999,
          top: pos ? pos.top : -9999,
          visibility: pos ? 'visible' : 'hidden',
        }}
        onMouseEnter={sub.cancelClose}
        onMouseLeave={sub.scheduleClose}
      >
        <SubCtx.Provider value={null}>{children}</SubCtx.Provider>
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

const SelectContent = ({ children, className, sideOffset = 4 }) => {
  const ctx = useContext(SelectCtx);
  const localRef = useRef(null);
  const [layout, setLayout] = useState(null);

  useLayoutEffect(() => {
    if (!ctx.open || !localRef.current || !ctx.triggerRef.current) return;
    const anchorRect = ctx.triggerRef.current.getBoundingClientRect();
    const contentRect = localRef.current.getBoundingClientRect();
    const next = computeAnchoredPosition({
      anchorRect,
      contentRect,
      side: 'bottom',
      align: 'start',
      sideOffset,
      pad: 8,
    });
    setLayout({
      left: next.left,
      top: next.top,
      triggerWidth: anchorRect.width,
      availableHeight: next.availableHeight,
    });
  }, [ctx.open, ctx.triggerRef, sideOffset]);

  useEffect(() => {
    if (!ctx.open) return;
    const onPointerDown = (event) => {
      if (localRef.current?.contains(event.target) || ctx.triggerRef.current?.contains(event.target)) return;
      ctx.setOpen(false);
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        ctx.setOpen(false);
        ctx.triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [ctx]);

  return (
    <div
      ref={localRef}
      role="listbox"
      className={className}
      style={{
        position: 'fixed',
        left: layout ? layout.left : -9999,
        top: layout ? layout.top : -9999,
        visibility: layout ? 'visible' : 'hidden',
        '--radix-select-trigger-width': layout ? `${layout.triggerWidth}px` : undefined,
        '--radix-select-content-available-height': layout ? `${layout.availableHeight}px` : undefined,
      }}
    >
      {children}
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
