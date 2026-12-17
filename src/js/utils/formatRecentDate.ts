/**
 * Formats a timestamp as a relative time string (e.g., "2 hours ago", "3 days ago").
 * Matches dayjs relativeTime thresholds without an external dependency.
 * @param timeStamp - Unix timestamp in seconds
 * @returns Formatted relative time string, or null if timestamp is invalid
 */

const formatRecentDate = (timeStamp: number): string | null => {
  if (!timeStamp || !Number.isFinite(timeStamp)) {
    return null;
  }

  const diffMs = Date.now() - timeStamp * 1000;
  if (!Number.isFinite(diffMs)) {
    return null;
  }

  const absSec = Math.abs(diffMs) / 1000;
  const isFuture = diffMs < 0;
  const wrap = (text: string) => (isFuture ? `in ${text}` : `${text} ago`);

  if (absSec < 45) return wrap('a few seconds');
  if (absSec < 90) return wrap('a minute');
  const mins = Math.round(absSec / 60);
  if (absSec < 45 * 60) return wrap(`${mins} minutes`);
  if (absSec < 90 * 60) return wrap('an hour');
  const hours = Math.round(absSec / 3600);
  if (absSec < 22 * 3600) return wrap(`${hours} hours`);
  if (absSec < 36 * 3600) return wrap('a day');
  const days = Math.round(absSec / 86400);
  if (days < 26) return wrap(`${days} days`);
  if (days < 46) return wrap('a month');
  const months = Math.round(days / 30.436875);
  if (days < 320) return wrap(`${Math.max(2, months)} months`);
  if (days < 548) return wrap('a year');
  const years = Math.round(days / 365.2425);
  return wrap(`${Math.max(2, years)} years`);
};

export default formatRecentDate;
