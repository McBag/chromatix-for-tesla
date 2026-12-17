// ======================================================================
// IMPORTS
// ======================================================================

import { useSelector } from 'react-redux';

import { Button } from 'js/components';
import ModalWindow from 'js/components/ModalWindow/ModalWindow';
import style from './modals.module.scss';

// ======================================================================
// COMPONENT
// ======================================================================

const Alert = () => {
  const alertQueue = useSelector(({ dialogModel }) => dialogModel.alertQueue);
  const currentAlert = alertQueue[0];

  if (!currentAlert) return null;

  const { icon, title, body, button, action } = currentAlert;

  return (
    <ModalWindow icon={icon}>
      {title && <h1 className={style.title}>{title}</h1>}

      {body && <div className={style.body}>{body}</div>}

      <div className={style.buttons}>
        <Button size="small" color="mono" onClick={action}>
          {button}
        </Button>
      </div>
    </ModalWindow>
  );
};

// ======================================================================
// EXPORT
// ======================================================================

export default Alert;
