// ======================================================================
// BOOT TIMING LOGGING (OPT-IN VIA ?debug=1)
// ======================================================================

import { dlog } from 'js/debug/audioDebug';

const nowMs = (): number =>
  typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();

let bootStartMs = nowMs();

/** Reset the boot timing origin (called at the start of bridge.init). */
export const resetBootClock = (): void => {
  bootStartMs = nowMs();
};

/** Elapsed milliseconds since boot start, rounded to whole ms. */
export const bootElapsedMs = (): number => Math.max(0, Math.round(nowMs() - bootStartMs));

/** Emit a short timing line into the ?debug=1 overlay (no-op when debug is off). */
export const bootLog = (step: string, detail?: string): void => {
  const suffix = detail ? ` (${detail})` : '';
  dlog(`BOOT ${step} +${bootElapsedMs()}ms${suffix}`);
};
