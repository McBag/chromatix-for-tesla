// Tests generated using AI

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const { storeState, playerState, dispatchMock, playerXMock } = vi.hoisted(() => {
  const storeState = {
    playerModel: {
      playerInited: true,
      playerPlaying: true,
      playerInteractionCount: 0,
    },
    sessionModel: {
      playingTrackIndex: 0,
      playingTrackKeys: [0],
      playingTrackList: [{ duration: 240_000 }],
      playingTrackProgress: 0,
    },
  };

  const playerState = {
    currentProgressSec: 0,
  };

  const dispatchMock = {
    playerModel: {
      playerProgress: vi.fn((ms: number) => {
        storeState.sessionModel.playingTrackProgress = ms;
      }),
    },
  };

  const playerXMock = {
    getCurrentProgress: vi.fn(() => playerState.currentProgressSec),
    setProgress: vi.fn((ms: number) => {
      playerState.currentProgressSec = ms / 1000;
    }),
  };

  return { storeState, playerState, dispatchMock, playerXMock };
});

vi.mock('react-redux', () => ({
  useDispatch: () => dispatchMock,
  useSelector: (selector: (state: typeof storeState) => unknown) => selector(storeState),
}));

vi.mock('js/services/player', () => playerXMock);

import usePlayerProgress from './usePlayerProgress';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const setDocumentHidden = (hidden: boolean) => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: hidden ? 'hidden' : 'visible',
  });
};

describe('Testing "usePlayerProgress" hook', () => {
  let container: HTMLDivElement;
  let root: Root;
  let renderCount = 0;
  let latestApi: ReturnType<typeof usePlayerProgress> | null = null;

  const HookHost = () => {
    renderCount += 1;
    latestApi = usePlayerProgress();
    return null;
  };

  const renderHost = () => {
    act(() => {
      root.render(createElement(HookHost));
    });
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-25T12:00:00Z'));
    vi.clearAllMocks();
    renderCount = 0;
    latestApi = null;
    playerState.currentProgressSec = 0;
    storeState.playerModel.playerInited = true;
    storeState.playerModel.playerPlaying = true;
    storeState.playerModel.playerInteractionCount = 0;
    storeState.sessionModel.playingTrackIndex = 0;
    storeState.sessionModel.playingTrackProgress = 0;
    setDocumentHidden(false);

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    setDocumentHidden(false);
    vi.useRealTimers();
  });

  test('does not poll or dispatch playerProgress while paused', () => {
    storeState.playerModel.playerPlaying = false;
    playerState.currentProgressSec = 42;
    renderHost();
    const initialRenders = renderCount;

    act(() => {
      vi.advanceTimersByTime(65_000);
    });

    expect(dispatchMock.playerModel.playerProgress).not.toHaveBeenCalled();
    expect(renderCount).toBe(initialRenders);
  });

  test('when hidden, avoids 250ms scrubber re-renders and keeps 30s wall-clock store progress cadence', () => {
    setDocumentHidden(true);
    renderHost();
    const rendersAfterMount = renderCount;

    // Advance 15s while hidden: old 250ms x 30 counter fired twice by 15s; wall-clock 30s must NOT fire yet
    playerState.currentProgressSec = 15;
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(dispatchMock.playerModel.playerProgress).not.toHaveBeenCalled();
    expect(renderCount).toBe(rendersAfterMount);

    // At 30s elapsed, dispatches once (without re-rendering hidden scrubber UI)
    playerState.currentProgressSec = 30;
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(dispatchMock.playerModel.playerProgress).toHaveBeenCalledTimes(1);
    expect(dispatchMock.playerModel.playerProgress).toHaveBeenCalledWith(30_000);
    expect(renderCount).toBe(rendersAfterMount);

    // Returning visible immediately syncs scrubber UI to live position
    playerState.currentProgressSec = 34;
    setDocumentHidden(false);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(latestApi?.trackProgress).toBe(34_000);
  });

  test('does not dispatch playerProgress on every drag step; commits once on mouseUp', () => {
    renderHost();

    act(() => {
      latestApi!.handleProgressMouseDown();
      latestApi!.handleProgressChange(10);
      latestApi!.handleProgressChange(25);
      latestApi!.handleProgressChange(40);
    });

    expect(latestApi!.trackProgress).toBe(40_000);
    expect(dispatchMock.playerModel.playerProgress).not.toHaveBeenCalled();
    expect(playerXMock.setProgress).not.toHaveBeenCalled();

    act(() => {
      latestApi!.handleProgressMouseUp(40);
    });

    expect(playerXMock.setProgress).toHaveBeenCalledWith(40_000);
    expect(dispatchMock.playerModel.playerProgress).toHaveBeenCalledTimes(1);
    expect(dispatchMock.playerModel.playerProgress).toHaveBeenCalledWith(40_000);
  });
});
