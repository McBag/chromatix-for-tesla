// ======================================================================
// IMPORTS
// ======================================================================

import { useCallback, useEffect, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import * as playerX from 'js/services/player';

// ======================================================================
// CONSTANTS & TYPES
// ======================================================================

const VISIBLE_POLL_MS = 1_000;
const HIDDEN_POLL_MS = 5_000;
const STORE_PROGRESS_INTERVAL_MS = 30_000;

interface UsePlayerProgressOptions {
  updateStore?: boolean;
}

interface UsePlayerProgressReturn {
  trackProgress: number;
  trackProgressCurrent: number;
  trackProgressMax: number;
  handleProgressChange: (value: number) => void;
  handleProgressMouseDown: () => void;
  handleProgressMouseUp: (value?: number) => void;
  isDisabled: boolean;
}

// ======================================================================
// HOOK
// ======================================================================

/**
 * Tracks live playback progress for the scrubber UI and reports periodic 30-second
 * timeline updates to the store/server without polling while paused or re-rendering while hidden.
 */
const usePlayerProgress = (options: UsePlayerProgressOptions = {}): UsePlayerProgressReturn => {
  const { updateStore = true } = options;

  const dispatch = useDispatch();

  const lastStoreProgressAtRef = useRef(Date.now());
  const didMountRef = useRef(false);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const mouseDownRef = useRef(false);

  const playerInited = useSelector(({ playerModel }: any) => playerModel.playerInited);
  const playerPlaying = useSelector(({ playerModel }: any) => playerModel.playerPlaying);
  const playerInteractionCount = useSelector(({ playerModel }: any) => playerModel.playerInteractionCount);

  const playingTrackIndex = useSelector(({ sessionModel }: any) => sessionModel.playingTrackIndex);
  const storedTrackProgress = useSelector(({ sessionModel }: any) => sessionModel.playingTrackProgress || 0);
  const realIndex = useSelector(
    ({ sessionModel }: any) => sessionModel.playingTrackKeys?.[sessionModel.playingTrackIndex]
  );
  const hasTrack = useSelector(({ sessionModel }: any) =>
    Boolean(sessionModel.playingTrackList?.[sessionModel.playingTrackKeys?.[sessionModel.playingTrackIndex]])
  );
  const trackDuration = useSelector(
    ({ sessionModel }: any) =>
      sessionModel.playingTrackList?.[sessionModel.playingTrackKeys?.[sessionModel.playingTrackIndex]]?.duration || 0
  );

  const [trackProgress, setTrackProgress] = useState(playerX.getCurrentProgress() * 1000 || 0);
  const latestProgressRef = useRef(trackProgress);
  latestProgressRef.current = trackProgress;

  const isDisabled = !hasTrack;

  const trackProgressCurrent = trackProgress / 1000;
  const trackProgressMax = trackDuration ? trackDuration / 1000 : 0;

  // Handle progress change (only update local slider while dragging; commit on mouse/touch up)
  const handleProgressChange = useCallback(
    (value: number) => {
      const ms = value * 1000;
      latestProgressRef.current = ms;
      setTrackProgress(ms);
      if (updateStore && !mouseDownRef.current) {
        lastStoreProgressAtRef.current = Date.now();
        dispatch.playerModel.playerProgress(ms);
      }
    },
    [dispatch, updateStore]
  );

  // Handle mouse down (on scrubber)
  const handleProgressMouseDown = useCallback(() => {
    mouseDownRef.current = true;
  }, []);

  // Handle mouse up (on scrubber)
  const handleProgressMouseUp = useCallback(
    (value?: number) => {
      mouseDownRef.current = false;
      const ms = typeof value === 'number' && Number.isFinite(value) ? value * 1000 : latestProgressRef.current;
      latestProgressRef.current = ms;
      setTrackProgress(ms);
      playerX.setProgress(ms);
      if (updateStore) {
        lastStoreProgressAtRef.current = Date.now();
        dispatch.playerModel.playerProgress(ms);
      }
    },
    [dispatch, updateStore]
  );

  // Handle track progress updates
  const updateTrackProgress = useCallback(() => {
    if (mouseDownRef.current) return;
    const newTrackProgress = Math.round(playerX.getCurrentProgress()) * 1000;

    // Skip scrubber React re-renders while the tab is hidden (no visible UI).
    if (!document.hidden) {
      setTrackProgress((prev) => (prev === newTrackProgress ? prev : newTrackProgress));
    }

    if (updateStore) {
      // Wall-clock 30s cadence regardless of visible/hidden poll rate.
      const now = Date.now();
      if (now - lastStoreProgressAtRef.current >= STORE_PROGRESS_INTERVAL_MS) {
        lastStoreProgressAtRef.current = now;
        dispatch.playerModel.playerProgress(newTrackProgress);
      }
    }
  }, [dispatch, updateStore]);

  // Poll only while actively playing (1s visible for UI, 5s hidden for 30s server timeline updates)
  useEffect(() => {
    if (!playerInited || !playerPlaying) {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
      return undefined;
    }

    const startInterval = () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
      }
      const intervalMs = document.hidden ? HIDDEN_POLL_MS : VISIBLE_POLL_MS;
      intervalRef.current = setInterval(updateTrackProgress, intervalMs);
    };

    lastStoreProgressAtRef.current = Date.now();
    startInterval();

    const handleVisibility = () => {
      if (!document.hidden && !mouseDownRef.current) {
        const liveMs = Math.round(playerX.getCurrentProgress()) * 1000;
        setTrackProgress((prev) => (prev === liveMs ? prev : liveMs));
      }
      startInterval();
    };

    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };
  }, [playerInited, playerPlaying, playingTrackIndex, updateTrackProgress]);

  // Keep scrubber synced with pause/seek position updates when paused
  useEffect(() => {
    if (!playerPlaying && !mouseDownRef.current) {
      const liveMs = Math.round(playerX.getCurrentProgress()) * 1000;
      const synced = liveMs > 0 ? liveMs : Math.round(storedTrackProgress / 1000) * 1000;
      setTrackProgress((prev) => (prev === synced ? prev : synced));
    }
  }, [playerPlaying, storedTrackProgress]);

  // If a new track is selected, sync progress from the player (0 for new tracks,
  // saved position when restoring a paused track after reload/tab discard).
  useEffect(() => {
    if (didMountRef.current) {
      lastStoreProgressAtRef.current = Date.now();
      const restoredMs = Math.round(playerX.getCurrentProgress()) * 1000;
      setTrackProgress(restoredMs > 0 ? restoredMs : 0);
    } else {
      didMountRef.current = true;
    }
  }, [realIndex, playerInteractionCount]);

  return {
    trackProgress,
    trackProgressCurrent,
    trackProgressMax,
    handleProgressChange,
    handleProgressMouseDown,
    handleProgressMouseUp,
    isDisabled,
  };
};

export default usePlayerProgress;
