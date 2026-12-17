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
    saveSessionData();
  }, saveDataDebounce);
};

/** Flush pending localStorage writes immediately (used on pause, stop/exit, and tab hide). */
export const flushStorePersistence = (): void => {
  clearTimeout(saveDataTimeout);
  saveDataTimeout = undefined;
  try {
    savePersistentData();
    saveSessionData();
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
let persistentString: string | null = null;
let sessionString: string | null = null;
let cachedSessionUserId: string | number | null = null;
let cachedSessionKey: string | null = null;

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

const saveSessionData = (): void => {
  const state = store.getState();
  if (!state.appModel.loggedIn) return;
  const userId = state.appModel.currentAccount?.userId;
  if (!userId) return;
  const current = state.sessionModel;
  if (current === lastSessionRef && cachedSessionUserId === userId) return;
  lastSessionRef = current;
  const newSessionString = JSON.stringify(current);
  if (newSessionString !== sessionString) {
    sessionString = newSessionString;
    localStorage.setItem(getSessionKey(userId), sessionString);
  }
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
