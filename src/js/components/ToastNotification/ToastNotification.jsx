import { useCallback, useEffect, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import clsx from 'clsx';

import style from './ToastNotification.module.scss';

const isProduction = import.meta.env.VITE_ENV === 'production';
const defaultDuration = 6000;

const ToastItem = ({ item, onDismiss }) => {
  useEffect(() => {
    const duration = item.duration || defaultDuration;
    if (duration <= 0 || duration === Infinity) return undefined;
    const timer = setTimeout(() => onDismiss(item.id), duration);
    return () => clearTimeout(timer);
  }, [item.id, item.duration, onDismiss]);

  return (
    <div role="status" aria-live="polite" className={clsx(style.toast, { [style.toastDebug]: item.debug })}>
      <button
        type="button"
        className={style.closeButton}
        aria-label="Close notification"
        onClick={() => onDismiss(item.id)}
      >
        ×
      </button>
      {item.title && <div className={style.title}>{item.title}</div>}
      {item.description && <div className={style.description}>{item.description}</div>}
    </div>
  );
};

const ToastNotification = () => {
  const dispatch = useDispatch();
  const [isHovering, setIsHovering] = useState(false);
  const notifications = useSelector(({ appModel }) => appModel.notifications);

  const handleDismiss = useCallback(
    (id) => {
      dispatch.appModel.removeNotification(id);
    },
    [dispatch]
  );

  const visibleList = (notifications || []).filter((n) => !n.debug || !isProduction).slice(-(isHovering ? 30 : 3));

  if (visibleList.length === 0) return null;

  return (
    <div className={style.wrap} onMouseEnter={() => setIsHovering(true)} onMouseLeave={() => setIsHovering(false)}>
      {visibleList.map((item) => (
        <ToastItem key={item.id} item={item} onDismiss={handleDismiss} />
      ))}
    </div>
  );
};

export default ToastNotification;
