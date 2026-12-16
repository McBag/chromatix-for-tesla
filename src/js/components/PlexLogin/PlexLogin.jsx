// ======================================================================
// IMPORTS
// ======================================================================

import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';

import { Button, FormInput } from 'js/components';
import * as bridge from 'js/services/bridge';
import * as plexTools from 'js/services/plexTools';
import { dlog } from 'js/debug/audioDebug';

import style from './PlexLogin.module.scss';

// ======================================================================
// OPTIONS
// ======================================================================

const pollIntervalMs = plexTools.linkPinPollIntervalMs || 2500;

const formatRemaining = (seconds) => {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

// ======================================================================
// COMPONENT
// ======================================================================

/**
 * Tesla-friendly Plex login: a short code to enter at plex.tv/link on the phone
 * (main way), or e-mail/password with an optional 2FA code. No popups or redirects.
 */
export const PlexLogin = () => {
  // link code
  const [pin, setPin] = useState(null); // { id, code, expiresAt }
  const [pinState, setPinState] = useState('loading'); // loading | waiting | expired | error | done
  const [remaining, setRemaining] = useState(0);
  const pollRef = useRef(null);
  const generationRef = useRef(0);

  // password
  const [showPassword, setShowPassword] = useState(false);
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [needsCode, setNeedsCode] = useState(false);
  const [code, setCode] = useState('');
  const [pwError, setPwError] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearTimeout(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const startPin = useCallback(async () => {
    stopPolling();
    const generation = ++generationRef.current;
    setPinState('loading');
    setPin(null);
    try {
      const next = await plexTools.createLinkPin();
      if (generation !== generationRef.current) return;
      setPin({ id: next.id, code: next.code, expiresAt: Date.now() + next.expiresIn * 1000 });
      setRemaining(next.expiresIn);
      setPinState('waiting');
    } catch (error) {
      if (generation !== generationRef.current) return;
      dlog(`AUTH link pin request failed (${error?.response?.status ?? error?.code ?? 'error'})`);
      setPinState('error');
    }
  }, [stopPolling]);

  useEffect(() => {
    startPin();
    return () => {
      generationRef.current += 1;
      stopPolling();
    };
  }, [startPin, stopPolling]);

  // poll the pin until it is authorised or expires
  useEffect(() => {
    if (pinState !== 'waiting' || !pin) return undefined;
    const generation = generationRef.current;
    let cancelled = false;

    const poll = async () => {
      if (cancelled || generation !== generationRef.current) return;
      if (Date.now() >= pin.expiresAt) {
        dlog('AUTH link pin timed out');
        setPinState('expired');
        return;
      }
      try {
        const token = await plexTools.pollLinkPin(pin.id);
        if (cancelled || generation !== generationRef.current) return;
        if (token) {
          setPinState('done');
          bridge.completePlexLogin();
          return;
        }
      } catch (error) {
        if (cancelled || generation !== generationRef.current) return;
        if (error?.pinExpired) {
          dlog('AUTH link pin expired');
          setPinState('expired');
          return;
        }
        // network hiccup: keep polling
      }
      pollRef.current = setTimeout(poll, pollIntervalMs);
    };

    pollRef.current = setTimeout(poll, pollIntervalMs);
    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [pin, pinState, stopPolling]);

  // countdown
  useEffect(() => {
    if (pinState !== 'waiting' || !pin) return undefined;
    const id = setInterval(() => {
      const left = (pin.expiresAt - Date.now()) / 1000;
      setRemaining(left);
      if (left <= 0) setPinState('expired');
    }, 1000);
    return () => clearInterval(id);
  }, [pin, pinState]);

  const handlePasswordSubmit = async (event) => {
    event.preventDefault();
    if (submitting) return;
    setPwError(null);
    if (!login.trim() || !password) {
      setPwError('Bitte E-Mail/Benutzername und Passwort eingeben.');
      return;
    }
    if (needsCode && !code.trim()) {
      setPwError('Bitte den Bestätigungscode eingeben.');
      return;
    }
    setSubmitting(true);
    try {
      await plexTools.signInWithPassword({
        login: login.trim(),
        password,
        verificationCode: needsCode ? code.trim() : undefined,
      });
      generationRef.current += 1;
      stopPolling();
      setPassword('');
      bridge.completePlexLogin();
    } catch (error) {
      if (error?.twoFactorRequired) {
        setNeedsCode(true);
        setCode('');
        setPwError(needsCode ? 'Der Code war nicht gültig. Bitte erneut versuchen.' : null);
      } else if (error?.invalidCredentials) {
        setPwError('E-Mail oder Passwort ist falsch.');
      } else if (error?.response?.status === 429) {
        setPwError('Zu viele Versuche. Bitte kurz warten.');
      } else {
        setPwError('Plex ist gerade nicht erreichbar. Bitte erneut versuchen.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className={style.wrap}>
      <section className={style.card} aria-label="Mit Code anmelden">
        <h2 className={style.title}>Mit Code anmelden</h2>
        <p className={style.text}>
          Öffne am Handy <strong>plex.tv/link</strong> und gib diesen Code ein:
        </p>

        <div className={clsx(style.code, { [style.codeMuted]: pinState !== 'waiting' })} aria-live="polite">
          {pinState === 'loading' && '····'}
          {pinState !== 'loading' && (pin?.code || '····')}
        </div>

        {pinState === 'waiting' && (
          <p className={style.hint}>Warte auf Bestätigung … Code gültig noch {formatRemaining(remaining)}</p>
        )}
        {pinState === 'done' && <p className={style.hint}>Bestätigt, Anmeldung läuft …</p>}
        {pinState === 'expired' && <p className={style.hint}>Der Code ist abgelaufen.</p>}
        {pinState === 'error' && <p className={style.error}>Plex ist nicht erreichbar.</p>}

        {(pinState === 'expired' || pinState === 'error') && (
          <Button onClick={startPin} color="primary" size="large" wrap={false}>
            Neuen Code holen
          </Button>
        )}
      </section>

      <div className={style.divider}>oder</div>

      {!showPassword && (
        <button type="button" className={style.linkButton} onClick={() => setShowPassword(true)}>
          Mit E-Mail und Passwort anmelden
        </button>
      )}

      {showPassword && (
        <form className={style.card} onSubmit={handlePasswordSubmit} aria-label="Mit E-Mail und Passwort anmelden">
          <h2 className={style.title}>Mit E-Mail und Passwort</h2>
          <FormInput
            type="text"
            name="login"
            value={login}
            onChange={setLogin}
            placeholder="E-Mail oder Benutzername"
            autoComplete="username"
            autoCapitalize="none"
            disabled={submitting}
          />
          <div className={style.gap}></div>
          <FormInput
            type="password"
            name="password"
            value={password}
            onChange={setPassword}
            placeholder="Passwort"
            autoComplete="current-password"
            disabled={submitting}
          />
          {needsCode && (
            <>
              <div className={style.gap}></div>
              <FormInput
                type="text"
                name="code"
                value={code}
                onChange={setCode}
                placeholder="2FA-Code"
                autoComplete="one-time-code"
                disabled={submitting}
              />
            </>
          )}
          {pwError && <p className={style.error}>{pwError}</p>}
          <div className={style.gap}></div>
          <Button type="submit" color="secondary" size="medium" wrap={false} disabled={submitting}>
            {submitting ? 'Anmelden …' : 'Anmelden'}
          </Button>
        </form>
      )}

      <div className={style.jelly}>
        <Link to="/login-jellyfin" className={style.linkButton}>
          Mit Jellyfin anmelden
        </Link>
      </div>
    </div>
  );
};

export default PlexLogin;
