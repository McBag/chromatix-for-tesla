// ======================================================================
// IMPORTS
// ======================================================================

import { init } from '@rematch/core';

import { appModel } from 'js/store/models.app';
import { dialogModel } from 'js/store/models.dialog';
import { persistentModel } from 'js/store/models.persistent';
import { playerModel } from 'js/store/models.player';
import { sessionModel } from 'js/store/models.session';
import config from 'js/_config/config';
import { keccak224 } from 'js/utils/crypto';

// ======================================================================
// TYPES
// ======================================================================

// For now, we'll use a simpler typing approach
// [TODO] Improve typing when models are converted to TypeScript
type Store = any;

// ======================================================================
// STORE
// ======================================================================

const store: Store = init({
  models: {
    appModel,
    dialogModel,
    persistentModel,
    playerModel,
    sessionModel,
  },
});

// ======================================================================
// LOCALSTORAGE - cache state of store for subsequent visits
// ======================================================================

store.subscribe(() => {
  try {
    saveData();
  } catch (error) {
    // browser does not support local storage
  }
});

// debounce - use timeout to prevent writing data too many times in quick succession

let saveDataTimeout: ReturnType<typeof setTimeout> | undefined;
const saveDataDebounce: number = 100;

const saveData = (): void => {
  clearTimeout(saveDataTimeout);
  saveDataTimeout = setTimeout(function () {
    savePersistentData();
    saveSessionData(false);
  }, saveDataDebounce);
};

/** Flush pending localStorage writes immediately (used on pause, stop/exit, seek, and tab hide). */
export const flushStorePersistence = (): void => {
  clearTimeout(saveDataTimeout);
  saveDataTimeout = undefined;
  try {
    savePersistentData();
    saveSessionData(true);
  } catch {
    // browser does not support local storage
  }
};

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushStorePersistence);
  window.addEventListener('beforeunload', flushStorePersistence);
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flushStorePersistence();
  });
}

// actually save the data

let lastPersistentRef: unknown = null;
let lastSessionRef: unknown = null;
let lastPersistedSessionRef: unknown = null;
let persistentString: string | null = null;
let sessionString: string | null = null;
let cachedSessionUserId: string | number | null = null;
let cachedSessionKey: string | null = null;

/**
 * Return true when `prev` and `next` session snapshots differ exclusively in `playingTrackProgress`.
 * Used to skip main-thread-blocking `JSON.stringify(sessionModel)` + `localStorage.setItem()`
 * during steady active playback (progress is still flushed on seek, pause, stop, hide, and unload).
 */
export const isOnlyPlayingTrackProgressChanged = (prev: unknown, next: unknown): boolean => {
  if (!prev || !next || typeof prev !== 'object' || typeof next !== 'object') return false;
  if (prev === next) return false;
  const prevObj = prev as Record<string, unknown>;
  const nextObj = next as Record<string, unknown>;
  const prevKeys = Object.keys(prevObj);
  const nextKeys = Object.keys(nextObj);
  if (prevKeys.length !== nextKeys.length) return false;
  let progressChanged = false;
  for (const key of nextKeys) {
    if (!Object.prototype.hasOwnProperty.call(prevObj, key)) return false;
    if (key === 'playingTrackProgress') {
      if (!Object.is(prevObj[key], nextObj[key])) progressChanged = true;
      continue;
    }
    if (!Object.is(prevObj[key], nextObj[key])) return false;
  }
  return progressChanged;
};

const getSessionKey = (userId: string | number): string => {
  if (cachedSessionUserId === userId && cachedSessionKey) return cachedSessionKey;
  cachedSessionUserId = userId;
  cachedSessionKey = config.storageSessionKey + '-' + keccak224('music' + userId);
  return cachedSessionKey;
};

const savePersistentData = (): void => {
  const current = store.getState().persistentModel;
  if (current === lastPersistentRef) return;
  lastPersistentRef = current;
  const newPersistentString = JSON.stringify(current);
  if (newPersistentString !== persistentString) {
    persistentString = newPersistentString;
    localStorage.setItem(config.storagePersistentKey, persistentString);
  }
};

const saveSessionData = (force: boolean = false): void => {
  const state = store.getState();
  if (!state.appModel.loggedIn) return;
  const userId = state.appModel.currentAccount?.userId;
  if (!userId) return;
  const current = state.sessionModel;
  if (force) {
    if (current === lastPersistedSessionRef && cachedSessionUserId === userId) return;
  } else if (current === lastSessionRef && cachedSessionUserId === userId) {
    return;
  }
  if (
    !force &&
    state.playerModel?.playerPlaying &&
    cachedSessionUserId === userId &&
    isOnlyPlayingTrackProgressChanged(lastPersistedSessionRef, current)
  ) {
    lastSessionRef = current;
    return;
  }
  lastSessionRef = current;
  const newSessionString = JSON.stringify(current);
  if (newSessionString !== sessionString) {
    sessionString = newSessionString;
    localStorage.setItem(getSessionKey(userId), sessionString);
  }
  lastPersistedSessionRef = current;
};

// ======================================================================
// DEBUGGING - BROWSER CONSOLE ACCESS
// ======================================================================

const isLocal = import.meta.env.VITE_ENV === 'local';

if (isLocal && config.globalStore) {
  (window as any).store = store;

  // store.getState().appModel.xxxxxx
  // store.dispatch.appModel.xxxxxx
}

// ======================================================================
// EXPORT
// ======================================================================

export default store;
