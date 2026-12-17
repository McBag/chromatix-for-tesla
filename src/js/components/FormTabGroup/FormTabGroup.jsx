import clsx from 'clsx';

import style from './FormTabGroup.module.scss';

const FormTabGroup = ({ name, value, onChange, options, disabled }) => {
  return (
    <div role="radiogroup" aria-label={name} className={style.buttons}>
      {options?.map(({ label, value: optionValue, disabled: optionDisabled, icon }) => {
        const isActive = value === optionValue;
        return (
          <button
            key={optionValue}
            type="button"
            role="radio"
            aria-checked={isActive}
            disabled={disabled || optionDisabled}
            onClick={() => {
              if (!isActive) onChange(optionValue);
            }}
            className={clsx(style.item, {
              [style.itemActive]: isActive,
            })}
            style={{ zIndex: isActive ? 2 : 'initial' }}
          >
            {icon && <span className={style.icon}>{icon}</span>}
            {label && <span className={style.label}>{label}</span>}
          </button>
        );
      })}
    </div>
  );
};

export default FormTabGroup;
