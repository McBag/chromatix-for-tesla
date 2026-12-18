// Tests generated using AI

import { act, createElement, type ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Provider } from 'react-redux';
import { init } from '@rematch/core';

import { PrimaryControls as RawPrimaryControls } from './ControlBar';

const PrimaryControls = RawPrimaryControls as ComponentType<{ fullPageMode?: boolean }>;

vi.mock('js/components', () => ({
  ArtworkImage: () => null,
  ContextMenuTracks: ({ children }: { children?: unknown }) => children ?? null,
  Favourite: () => null,
  Icon: ({ icon }: { icon: string }) => createElement('span', { 'data-icon': icon }),
  PopoverMenu: () => null,
  RangeSlider: () => null,
  StarRating: () => null,
}));

vi.mock('js/hooks', () => ({
  useKeyPlaybackControls: vi.fn(),
  useMediaControls: vi.fn(),
  useMediaMeta: vi.fn(),
  usePlayerProgress: vi.fn(),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface TestStateOverrides {
  playerPlaying?: boolean;
  playerLoading?: boolean;
  hasTrack?: boolean;
}

const createTestStore = ({
  playerPlaying = false,
  playerLoading = false,
  hasTrack = true,
}: TestStateOverrides = {}) => {
  const playerResumeSpy = vi.fn();
  const playerPauseSpy = vi.fn();
  const playerStopSpy = vi.fn();

  const store = init({
    models: {
      playerModel: {
        state: {
          playerPlaying,
          playerLoading,
        },
        reducers: {
          setPlayerState(
            state: { playerPlaying: boolean; playerLoading: boolean },
            payload: Partial<{ playerPlaying: boolean; playerLoading: boolean }>
          ) {
            return { ...state, ...payload };
          },
        },
        effects: (dispatch: any) => ({
          playerResume() {
            playerResumeSpy();
            dispatch.playerModel.setPlayerState({ playerPlaying: true });
          },
          playerPause() {
            playerPauseSpy();
            dispatch.playerModel.setPlayerState({ playerPlaying: false });
          },
          playerStop() {
            playerStopSpy();
            dispatch.playerModel.setPlayerState({ playerPlaying: false, playerLoading: false });
          },
          playerPrev: vi.fn(),
          playerNext: vi.fn(),
          playerShuffleToggle: vi.fn(),
          playerRepeatToggle: vi.fn(),
        }),
      },
      sessionModel: {
        state: {
          playingTrackList: hasTrack
            ? [{ trackId: 't1', title: 'Baby Come On', artist: '+44', album: 'When Your Heart Stops Beating' }]
            : [],
          playingTrackKeys: hasTrack ? [0] : [],
          playingTrackIndex: 0,
          playingRepeatAll: false,
          playingRepeatOnce: false,
          playingShuffle: false,
        },
        reducers: {},
      },
    },
  });

  return { store, playerResumeSpy, playerPauseSpy, playerStopSpy };
};

describe('ControlBar PrimaryControls Play/Pause button', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  test.each([false, true])(
    'shows PauseFilledIcon and never a spinner while playing even when playerLoading is true (fullPageMode=%s)',
    async (fullPageMode) => {
      const { store } = createTestStore({ playerPlaying: true, playerLoading: true });

      await act(async () => {
        root.render(
          createElement(Provider, {
            store,
            children: createElement(PrimaryControls, { fullPageMode }),
          })
        );
      });

      const pauseIcon = container.querySelector('[data-icon="PauseFilledIcon"]');
      const playIcon = container.querySelector('[data-icon="PlayFilledIcon"]');
      const spinner = container.querySelector('[class*="loading"]');

      expect(pauseIcon).not.toBeNull();
      expect(playIcon).toBeNull();
      expect(spinner).toBeNull();
    }
  );

  test.each([false, true])(
    'shows PlayFilledIcon and never a spinner while paused even when playerLoading is true (fullPageMode=%s)',
    async (fullPageMode) => {
      const { store } = createTestStore({ playerPlaying: false, playerLoading: true });

      await act(async () => {
        root.render(
          createElement(Provider, {
            store,
            children: createElement(PrimaryControls, { fullPageMode }),
          })
        );
      });

      const playIcon = container.querySelector('[data-icon="PlayFilledIcon"]');
      const pauseIcon = container.querySelector('[data-icon="PauseFilledIcon"]');
      const spinner = container.querySelector('[class*="loading"]');

      expect(playIcon).not.toBeNull();
      expect(pauseIcon).toBeNull();
      expect(spinner).toBeNull();
    }
  );

  test.each([false, true])(
    'toggles immediately between Play and Pause icons on click without showing a spinner (fullPageMode=%s)',
    async (fullPageMode) => {
      const { store, playerResumeSpy, playerPauseSpy } = createTestStore({
        playerPlaying: false,
        playerLoading: true,
      });

      await act(async () => {
        root.render(
          createElement(Provider, {
            store,
            children: createElement(PrimaryControls, { fullPageMode }),
          })
        );
      });

      const playButton = container.querySelector('[data-icon="PlayFilledIcon"]')?.closest('button');
      expect(playButton).not.toBeNull();

      // Click Play -> immediately shows PauseFilledIcon (never a spinner)
      await act(async () => {
        playButton!.click();
      });

      expect(playerResumeSpy).toHaveBeenCalledTimes(1);
      expect(container.querySelector('[data-icon="PauseFilledIcon"]')).not.toBeNull();
      expect(container.querySelector('[data-icon="PlayFilledIcon"]')).toBeNull();
      expect(container.querySelector('[class*="loading"]')).toBeNull();

      // Click Pause -> immediately shows PlayFilledIcon
      const pauseButton = container.querySelector('[data-icon="PauseFilledIcon"]')?.closest('button');
      expect(pauseButton).not.toBeNull();

      await act(async () => {
        pauseButton!.click();
      });

      expect(playerPauseSpy).toHaveBeenCalledTimes(1);
      expect(container.querySelector('[data-icon="PlayFilledIcon"]')).not.toBeNull();
      expect(container.querySelector('[data-icon="PauseFilledIcon"]')).toBeNull();
      expect(container.querySelector('[class*="loading"]')).toBeNull();
    }
  );

  test('keeps the Tesla outline Stop button intact next to Play/Pause', async () => {
    const { store, playerStopSpy } = createTestStore({ playerPlaying: true, playerLoading: false });

    await act(async () => {
      root.render(
        createElement(Provider, {
          store,
          children: createElement(PrimaryControls, { fullPageMode: false }),
        })
      );
    });

    const stopButton = container.querySelector('button[aria-label="Stop"]') as HTMLButtonElement | null;
    expect(stopButton).not.toBeNull();
    expect(stopButton?.querySelector('[data-icon="StopIcon"]')).not.toBeNull();

    await act(async () => {
      stopButton!.click();
    });

    expect(playerStopSpy).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-icon="PlayFilledIcon"]')).not.toBeNull();
  });
});
