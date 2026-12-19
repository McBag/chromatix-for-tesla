import { act, createElement, type ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router-dom';
import { init } from '@rematch/core';

import RawViewGrid, { calculateDimensions } from './ViewGrid';

const ViewGrid = RawViewGrid as unknown as ComponentType<Record<string, unknown>>;

vi.mock('js/components', () => ({
  ArtworkImage: ({ alt }: { alt?: string }) => createElement('img', { alt }),
  ContextMenuAlbums: ({ children }: { children?: unknown }) => children ?? null,
  ContextMenuArtists: ({ children }: { children?: unknown }) => children ?? null,
  ContextMenuCollections: ({ children }: { children?: unknown }) => children ?? null,
  ContextMenuPlaylists: ({ children }: { children?: unknown }) => children ?? null,
  ContextMenuTracks: ({ children }: { children?: unknown }) => children ?? null,
  Favourite: () => null,
  Icon: () => null,
  StarRating: () => null,
}));

vi.mock('js/hooks', () => ({
  useScrollToTrack: vi.fn(),
  useScrollToVirtualTrack: vi.fn(),
  useWindowSize: () => ({ windowHeight: 1200, windowWidth: 1600 }),
}));

vi.mock('js/services/bridge', () => ({
  getAlbumTracks: vi.fn(),
  getAllArtistAlbums: vi.fn(),
  getArtistDetails: vi.fn(),
  getCollectionItems: vi.fn(),
  getFolderItems: vi.fn(),
  getPlaylistTracks: vi.fn(),
  getTagItems: vi.fn(),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const createArtists = (count: number) =>
  Array.from({ length: count }, (_, idx) => ({
    artistId: String(idx + 1),
    title: `Artist ${idx + 1}`,
    thumbSm: `/thumb/${idx + 1}.jpg`,
    libraryId: '3',
  }));

const createStore = ({ contentWidth = 0, contentBreakpoint = 0 } = {}) =>
  init({
    models: {
      appModel: {
        state: {
          currentService: 'plex',
          contentWidth,
          contentBreakpoint,
        },
        reducers: {},
      },
      playerModel: {
        state: {
          playerPlaying: false,
        },
        reducers: {},
      },
      sessionModel: {
        state: {
          currentLibrary: { libraryId: '3' },
          optionCircularArtistImages: false,
          playingVariant: null,
          playingArtistId: null,
          playingAlbumId: null,
          playingPlaylistId: null,
          playingFolderId: null,
          playingTrackList: null,
          playingTrackKeys: null,
          playingTrackIndex: 0,
          queueIsVisible: false,
        },
        reducers: {},
      },
    },
  });

describe('ViewGrid calculateDimensions', () => {
  test('returns null when outerWidth or innerWidth is zero or negative instead of collapsing to 1 column', () => {
    expect(calculateDimensions('artists', undefined, false, false, true, false, false, false, 0, 0)).toBeNull();
    expect(calculateDimensions('artists', undefined, false, false, true, false, false, false, 0, -40)).toBeNull();
    expect(calculateDimensions('artists', undefined, false, false, true, false, false, false, 1600, 0)).toBeNull();
  });

  test('computes multi-column layout directly from outerWidth without relying on stale contentBreakpoint', () => {
    const windowed = calculateDimensions('artists', undefined, false, false, true, false, false, false, 1400, 1334);
    expect(windowed).toEqual({
      columnCount: 7,
      columnHeight: Math.ceil(Math.floor((1334 - 60) / 7) + 28.8 + 19 + 20),
    });

    const fullscreen = calculateDimensions('artists', undefined, false, false, true, false, false, false, 2800, 2734);
    expect(fullscreen).toEqual({
      columnCount: 14,
      columnHeight: Math.ceil(Math.floor((2734 - 130) / 14) + 28.8 + 19 + 20),
    });
  });

  test('clamps columnCount to at least 1 before dividing width on very narrow containers', () => {
    const narrow = calculateDimensions('artists', undefined, false, false, false, false, false, false, 120, 100);
    expect(narrow).not.toBeNull();
    expect(narrow!.columnCount).toBe(1);
    expect(Number.isFinite(narrow!.columnHeight)).toBe(true);
    expect(narrow!.columnHeight).toBeGreaterThan(0);
  });
});

describe('ViewGrid virtual layout sizing and fullscreen resize', () => {
  let container: HTMLDivElement;
  let root: Root;
  let currentOuterWidth = 0;
  let currentInnerWidth = 0;
  let currentOuterHeight = 1000;
  let resizeCallbacks: Array<() => void> = [];
  const originalResizeObserver = globalThis.ResizeObserver;
  const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  const originalClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
  const originalGetBCR = HTMLElement.prototype.getBoundingClientRect;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    currentOuterWidth = 0;
    currentInnerWidth = 0;
    currentOuterHeight = 1000;
    resizeCallbacks = [];

    globalThis.ResizeObserver = class MockResizeObserver {
      callback: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.callback = cb;
      }
      observe(target: Element) {
        resizeCallbacks.push(() => {
          this.callback(
            [
              {
                target,
                contentRect: target.getBoundingClientRect(),
                borderBoxSize: [],
                contentBoxSize: [],
                devicePixelContentBoxSize: [],
              } as ResizeObserverEntry,
            ],
            this as unknown as ResizeObserver
          );
        });
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;

    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get() {
        if ((this as HTMLElement).id === 'scrollable') return currentOuterWidth;
        if ((this as HTMLElement).id === 'scrollable-inner') return currentInnerWidth;
        return 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get() {
        if ((this as HTMLElement).id === 'scrollable') return currentOuterHeight;
        return 0;
      },
    });
    HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.id === 'scrollable') {
        return {
          width: currentOuterWidth,
          height: currentOuterHeight,
          top: 0,
          left: 0,
          right: currentOuterWidth,
          bottom: currentOuterHeight,
          x: 0,
          y: 0,
          toJSON: () => {},
        } as DOMRect;
      }
      if (this.id === 'measure') {
        return {
          width: currentInnerWidth,
          height: 0,
          top: 204,
          left: 0,
          right: currentInnerWidth,
          bottom: 204,
          x: 0,
          y: 204,
          toJSON: () => {},
        } as DOMRect;
      }
      return {
        width: currentInnerWidth,
        height: 0,
        top: 0,
        left: 0,
        right: currentInnerWidth,
        bottom: 0,
        x: 0,
        y: 0,
        toJSON: () => {},
      } as DOMRect;
    };
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    globalThis.ResizeObserver = originalResizeObserver;
    if (originalClientWidth) {
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', originalClientWidth);
    }
    if (originalClientHeight) {
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalClientHeight);
    }
    HTMLElement.prototype.getBoundingClientRect = originalGetBCR;
    vi.restoreAllMocks();
  });

  const getVirtualRowGridTemplates = () =>
    Array.from(container.querySelectorAll<HTMLElement>('#scrollable-inner > div[style*="grid-template-columns"]')).map(
      (el) => el.style.gridTemplateColumns
    );

  test('never renders a 1-column row on cold start when Redux contentWidth is still 0', () => {
    const store = createStore({ contentWidth: 0, contentBreakpoint: 0 });
    const entries = createArtists(100);

    // Before layout width is non-zero, no distorted 1-column virtual rows are rendered
    act(() => {
      root.render(
        createElement(
          Provider,
          { store } as any,
          createElement(
            MemoryRouter,
            null,
            createElement(ViewGrid, { variant: 'artists', entries, showRatings: true, alphabetNav: true })
          )
        )
      );
    });

    expect(getVirtualRowGridTemplates()).toEqual([]);
  });

  test('cold start measures container synchronously in useLayoutEffect and updates immediately on fullscreen resize', () => {
    currentOuterWidth = 1400;
    currentInnerWidth = 1334;
    const store = createStore({ contentWidth: 0, contentBreakpoint: 0 });
    const entries = createArtists(100);

    act(() => {
      root.render(
        createElement(
          Provider,
          { store } as any,
          createElement(
            MemoryRouter,
            null,
            createElement(ViewGrid, { variant: 'artists', entries, showRatings: true, alphabetNav: true })
          )
        )
      );
    });

    const initialTemplates = getVirtualRowGridTemplates();
    expect(initialTemplates.length).toBeGreaterThan(0);
    expect(initialTemplates).toEqual(Array(initialTemplates.length).fill('repeat(7, minmax(0px, 1fr))'));

    // Maximize to fullscreen: ResizeObserver updates columns immediately without waiting for debounced windowWidth
    currentOuterWidth = 2800;
    currentInnerWidth = 2734;
    act(() => {
      for (const cb of resizeCallbacks) cb();
    });

    const fullscreenTemplates = getVirtualRowGridTemplates();
    expect(fullscreenTemplates.length).toBeGreaterThan(0);
    expect(fullscreenTemplates).toEqual(Array(fullscreenTemplates.length).fill('repeat(14, minmax(0px, 1fr))'));

    // Transient 0-width measurement during fullscreen/window transition preserves the 14-column layout
    currentOuterWidth = 0;
    currentInnerWidth = 0;
    act(() => {
      for (const cb of resizeCallbacks) cb();
    });

    const afterTransientZeroTemplates = getVirtualRowGridTemplates();
    expect(afterTransientZeroTemplates.length).toBeGreaterThan(0);
    expect(afterTransientZeroTemplates).toEqual(
      Array(afterTransientZeroTemplates.length).fill('repeat(14, minmax(0px, 1fr))')
    );
  });
});
