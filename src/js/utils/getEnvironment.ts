import config from 'js/_config/config';

import getBrowserName from './getBrowserName';
import getLocalStorage from './getLocalStorage';
import getOperatingSystemName from './getOperatingSystemName';
import setLocalStorage from './setLocalStorage';

interface EnvironmentData {
  appName: string;
  appPlatformId: string;
  appPlatformName: string;
  browserName: string;
  deviceId: string;
  deviceName: string;
  osName: string;
  webBuildDate: string | null;
  webBuildTime: string | null;
  webBuildUnix: string | null;
  webEnvId: string | null;
  webEnvName: string | null;
  webVersion: string | null;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const ordinal = (day: number): string => {
  const mod100 = day % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${day}th`;
  switch (day % 10) {
    case 1:
      return `${day}st`;
    case 2:
      return `${day}nd`;
    case 3:
      return `${day}rd`;
    default:
      return `${day}th`;
  }
};

const pad2 = (n: number): string => String(n).padStart(2, '0');

const formatBuildTimestamp = (unixSec: string | null): { date: string | null; time: string | null } => {
  if (!unixSec) return { date: null, time: null };
  const parsed = parseInt(unixSec, 10);
  if (!Number.isFinite(parsed)) return { date: null, time: null };
  const d = new Date(parsed * 1000);
  if (Number.isNaN(d.getTime())) return { date: null, time: null };
  return {
    date: `${WEEKDAYS[d.getDay()]} ${ordinal(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`,
    time: `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`,
  };
};

let cachedData: EnvironmentData | null = null;

/**
 * Determine various useful information about the user's browser environment.
 * @returns An object containing the user's environment details
 */
const getEnvironment = (): EnvironmentData => {
  if (cachedData !== null) {
    return cachedData;
  }

  const webBuildUnix = import.meta.env.VITE_DATE || null;
  const { date: webBuildDate, time: webBuildTime } = formatBuildTimestamp(webBuildUnix);

  cachedData = {
    appName: 'Chromatix',
    appPlatformId: 'web',
    appPlatformName: 'Web',
    browserName: getBrowserName(),
    deviceId: getDeviceId(),
    deviceName: 'Chromatix for Web',
    osName: getOperatingSystemName(),
    webBuildDate,
    webBuildTime,
    webBuildUnix,
    webEnvId: import.meta.env.VITE_ENV || null,
    webEnvName: capitalise(import.meta.env.VITE_ENV),
    webVersion: import.meta.env.VITE_VERSION || null,
  };

  return cachedData;
};

/**
 * Gets this install's device ID, generating and storing a random one on first use. Jellyfin logs out
 * a user's other sessions on the same device ID, so each install needs its own. Uses getRandomValues
 * rather than randomUUID, which isn't available outside secure contexts (e.g. plain http).
 */
const getDeviceId = (): string => {
  const storedId = getLocalStorage(config.storageDeviceIdKey);
  if (storedId) return storedId;

  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const deviceId = 'chromatix-' + Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  try {
    setLocalStorage(config.storageDeviceIdKey, deviceId);
  } catch {
    // Storage full or unavailable: keep the generated ID for this session only, so the app still loads
  }
  return deviceId;
};

const capitalise = (string?: string): string | null => {
  return string ? string.charAt(0).toUpperCase() + string.slice(1) : null;
};

export default getEnvironment;
