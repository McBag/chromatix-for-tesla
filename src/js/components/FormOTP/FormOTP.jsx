import { useEffect, useRef, useState } from 'react';

import style from './FormOTP.module.scss';

const FormOTP = ({ value = '', onChange, length = 4, autoFocus }) => {
  const inputRef = useRef(null);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (autoFocus) {
      inputRef.current?.focus();
    }
  }, [autoFocus]);

  const chars = String(value).slice(0, length);
  const activeIndex = Math.min(chars.length, length - 1);

  return (
    <div className={style.wrap} onClick={() => inputRef.current?.focus()}>
      <input
        ref={inputRef}
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={length}
        value={chars}
        className={style.hiddenInput}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, length))}
        aria-label="PIN code"
      />
      <div className={style.container}>
        {Array.from({ length }, (_, idx) => {
          const hasChar = idx < chars.length;
          const isActive = focused && idx === activeIndex;
          return (
            <div key={idx} className={style.slot} data-active={isActive}>
              {hasChar ? '*' : null}
              {isActive && !hasChar && <div className={style.caret} />}
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default FormOTP;
