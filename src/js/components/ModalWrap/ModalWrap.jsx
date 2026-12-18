import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';

import { useWindowSize } from 'js/hooks';

import style from './ModalWrap.module.scss';

export const ModalWrap = ({ children, close, open = true }) => {
  const modalRef = useRef(null);
  const { windowWidth, windowHeight } = useWindowSize();
  const [hasOverflow, setHasOverflow] = useState(false);

  useLayoutEffect(() => {
    if (open && modalRef.current) {
      setHasOverflow(modalRef.current.scrollHeight > modalRef.current.clientHeight);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, windowWidth, windowHeight]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close?.();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, close]);

  if (!open) return null;

  return createPortal(
    <div className={style.wrap} role="dialog" aria-modal="true">
      <div className={style.blackout} onClick={close} />
      <div className={clsx(style.center, { [style.centerWithOverflow]: hasOverflow })}>
        <div
          ref={modalRef}
          className={style.overflow}
          onClick={(event) => {
            if (event.target === event.currentTarget) close?.();
          }}
        >
          {children}
        </div>
      </div>
    </div>,
    document.body
  );
};

export default ModalWrap;
