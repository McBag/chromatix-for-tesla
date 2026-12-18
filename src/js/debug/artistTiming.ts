// ======================================================================
// ARTIST PAGE LOAD TIMING LOGGING (OPT-IN VIA ?debug=1)
// ======================================================================

import { dlog } from 'js/debug/audioDebug';

const nowMs = (): number =>
  typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();

export interface ArtistLoadTracker {
  mark: (step: string, detail?: string) => void;
}

/**
 * Start a per-visit timing tracker for ArtistDetail. Emits short `ARTIST_LOAD ... +<ms>ms`
 * lines into the `?debug=1` overlay (no-op when debug is off, no hostnames/tokens).
 */
export const startArtistLoadTiming = (artistId: string, detail?: string): ArtistLoadTracker => {
  const startMs = nowMs();
  const seen = new Set<string>();
  const suffix = detail ? ` (${detail})` : '';
  dlog(`ARTIST_LOAD start id=${artistId}${suffix}`);

  return {
    mark(step: string, stepDetail?: string) {
      if (seen.has(step)) return;
      seen.add(step);
      const elapsed = Math.max(0, Math.round(nowMs() - startMs));
      const extra = stepDetail ? ` (${stepDetail})` : '';
      dlog(`ARTIST_LOAD ${step} id=${artistId} +${elapsed}ms${extra}`);
    },
  };
};
