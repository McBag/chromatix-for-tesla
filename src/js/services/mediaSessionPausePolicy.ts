export type MediaSessionPausePolicy = {
  /** Keep MediaMetadata, playbackState='paused', and position; do not tear down keep-alive. */
  keepMediaSessionOnManualPause: boolean;
  /**
   * Keep the silent loop playing during a held pause (default true). Tesla
   * drops the media card after a stop or a Grok interruption if this is off.
   * When false, the silent element is paused in place (no src reset) and the
   * AudioContext stays open — useful as an experiment, not as the default.
   */
  keepSilentKeepAlivePlayingOnPause: boolean;
  /**
   * Map Media Session `stop` to a session-preserving pause.
   * On by default so the Tesla media bar square toggles pause/resume; disable with ?msStop=0.
   */
  registerMediaSessionStopAsPause: boolean;
  /**
   * Lock playback after any manual, Tesla-bar, or external (Grok / audio-focus) pause so
   * unsolicited Media Session `play`, direct `<audio>` resume, or visibility/focus events
   * cannot start playback without an explicit user action. Disable with `?pauseLock=0`.
   */
  pauseLockEnabled: boolean;
  /**
   * Timed lock window (in minutes) attached to the Stop button exit signal.
   * During this window all Media Session taps are blocked; only an explicit in-page Play
   * unlocks early. Configure with `?pauseLockMin=2` (`0` disables the timer).
   */
  exitPauseLockMinutes: number;
  /**
   * After the exit-signal timed lock expires, allow a single tap on the Tesla media card
   * (`play` or `pause`) to reload and resume at the saved position (symmetric exit/return
   * flow). Set false via `?pauseLock=strict` or `?pauseLockStrict=1` for in-page Play only.
   */
  allowMediaSessionResumeAfterExitLock: boolean;
  /**
   * Automatically resume playback after a brief audio-focus / voice-assistant interruption
   * once focus or AudioContext returns while visible (within 2 minutes). Disable with `?msIntResume=0`.
   */
  autoResumeAfterInterruption: boolean;
};

export const defaultMediaSessionPausePolicy: MediaSessionPausePolicy = {
  keepMediaSessionOnManualPause: true,
  keepSilentKeepAlivePlayingOnPause: true,
  registerMediaSessionStopAsPause: true,
  pauseLockEnabled: true,
  exitPauseLockMinutes: 2,
  allowMediaSessionResumeAfterExitLock: true,
  autoResumeAfterInterruption: true,
};

export const mediaSessionPausePolicy: MediaSessionPausePolicy = {
  ...defaultMediaSessionPausePolicy,
};

const STORAGE_KEY = 'chromatix_debug_ms_policy_v4';
const DEBUG_FLAG_KEY = 'chromatix_debug';

const searchBoolKeyMap = {
  msHold: 'keepMediaSessionOnManualPause',
  msSilent: 'keepSilentKeepAlivePlayingOnPause',
  msStop: 'registerMediaSessionStopAsPause',
  msIntResume: 'autoResumeAfterInterruption',
} as const;

type BoolPolicyKey = (typeof searchBoolKeyMap)[keyof typeof searchBoolKeyMap];
type PolicyKey = keyof MediaSessionPausePolicy;

const MAX_EXIT_PAUSE_LOCK_MINUTES = 60;

const parseExitLockMinutes = (value: string | null): number | undefined => {
  if (value == null || value.trim() === '') return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;
  return Math.min(parsed, MAX_EXIT_PAUSE_LOCK_MINUTES);
};

const listeners = new Set<() => void>();

export const subscribeMediaSessionPausePolicy = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const notify = (): void => {
  listeners.forEach((listener) => listener());
};

const isDebugEnabled = (): boolean => {
  if (typeof window === 'undefined') return false;
  try {
    const param = new URLSearchParams(window.location.search).get('debug');
    if (param === '1') return true;
    if (param === '0') return false;
    return localStorage.getItem(DEBUG_FLAG_KEY) === '1';
  } catch {
    return false;
  }
};

const parseBool = (value: string | null): boolean | undefined => {
  if (value === '1' || value === 'true') return true;
  if (value === '0' || value === 'false') return false;
  return undefined;
};

export const parseMediaSessionPausePolicySearch = (search: string): Partial<MediaSessionPausePolicy> => {
  const query = search.startsWith('?') ? search.slice(1) : search;
  const params = new URLSearchParams(query);
  const patch: Partial<MediaSessionPausePolicy> = {};
  (Object.entries(searchBoolKeyMap) as [keyof typeof searchBoolKeyMap, BoolPolicyKey][]).forEach(([param, key]) => {
    const parsed = parseBool(params.get(param));
    if (parsed !== undefined) patch[key] = parsed;
  });

  const pauseLockParam = params.get('pauseLock');
  if (pauseLockParam === 'strict') {
    patch.pauseLockEnabled = true;
    patch.allowMediaSessionResumeAfterExitLock = false;
  } else {
    const parsedPauseLock = parseBool(pauseLockParam);
    if (parsedPauseLock !== undefined) patch.pauseLockEnabled = parsedPauseLock;
  }

  const parsedStrict = parseBool(params.get('pauseLockStrict'));
  if (parsedStrict !== undefined) {
    patch.allowMediaSessionResumeAfterExitLock = !parsedStrict;
  }

  const parsedMinutes = parseExitLockMinutes(params.get('pauseLockMin'));
  if (parsedMinutes !== undefined) {
    patch.exitPauseLockMinutes = parsedMinutes;
  }

  return patch;
};

const readStoredPolicy = (): Partial<MediaSessionPausePolicy> => {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<MediaSessionPausePolicy>;
    const patch: Partial<MediaSessionPausePolicy> = {};
    (Object.keys(defaultMediaSessionPausePolicy) as PolicyKey[]).forEach((key) => {
      if (key === 'exitPauseLockMinutes') {
        const val = parsed[key];
        if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
          patch.exitPauseLockMinutes = Math.min(val, MAX_EXIT_PAUSE_LOCK_MINUTES);
        }
      } else if (typeof parsed[key] === 'boolean') {
        patch[key] = parsed[key];
      }
    });
    return patch;
  } catch {
    return {};
  }
};

const persistPolicy = (): void => {
  if (typeof window === 'undefined' || !isDebugEnabled()) return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(mediaSessionPausePolicy));
  } catch {
    // ignore
  }
};

export const describeMediaSessionPausePolicy = (policy: MediaSessionPausePolicy = mediaSessionPausePolicy): string =>
  `hold=${policy.keepMediaSessionOnManualPause ? 1 : 0} silentPlaying=${policy.keepSilentKeepAlivePlayingOnPause ? 1 : 0} stopAsPause=${policy.registerMediaSessionStopAsPause ? 1 : 0} pauseLock=${policy.pauseLockEnabled ? 1 : 0} lockMin=${policy.exitPauseLockMinutes} exitTapResume=${policy.allowMediaSessionResumeAfterExitLock ? 1 : 0} intResume=${policy.autoResumeAfterInterruption ? 1 : 0}`;

export const setMediaSessionPausePolicy = (patch: Partial<MediaSessionPausePolicy>): void => {
  Object.assign(mediaSessionPausePolicy, patch);
  persistPolicy();
  notify();
};

export const applyMediaSessionPausePolicyFromSearch = (search?: string): void => {
  Object.assign(mediaSessionPausePolicy, defaultMediaSessionPausePolicy);
  if (isDebugEnabled()) {
    Object.assign(mediaSessionPausePolicy, readStoredPolicy());
  }
  if (typeof window !== 'undefined' || search != null) {
    const query = search ?? (typeof window !== 'undefined' ? window.location.search : '');
    Object.assign(mediaSessionPausePolicy, parseMediaSessionPausePolicySearch(query));
  }
};

if (typeof window !== 'undefined') {
  applyMediaSessionPausePolicyFromSearch();
}
