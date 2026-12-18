// Tests generated using AI

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Provider } from 'react-redux';
import { MemoryRouter, Route } from 'react-router-dom';

import axios from 'js/services/http';
import * as bridge from 'js/services/bridge';
import store from 'js/store/store';
import ArtistDetail from './ArtistDetail';

// ======================================================================
// MOCKS
// ======================================================================

vi.mock('js/services/http', () => ({
  default: {
    get: vi.fn(),
    head: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// ======================================================================
// REALISTIC TESLA LTE LATENCY MODEL & PLEX FIXTURES
// ======================================================================

const SERVER_URL = 'https://203-0-113-5.abc123.plex.direct:32400';
const LIBRARY_ID = '1';
const ARTIST_ID = '101';
const ARTIST_NAME = 'Pink Floyd';

const LATENCY_MS = {
  allArtists: 200,
  artistDetails: 250,
  artistAlbums: 300,
  artistRelated: 1100,
  appearanceTrackScan: 1400,
  albumDetailsSingle: 250,
  albumDetailsBatch: 280,
  artistTracks: 900,
};

const APPEARANCE_ALBUM_IDS = ['901', '902', '903', '904', '905', '906'];

const RAW_ARTIST = {
  ratingKey: ARTIST_ID,
  title: ARTIST_NAME,
  Genre: [{ tag: 'Progressive Rock' }],
  Country: [{ tag: 'United Kingdom' }],
  addedAt: 1700000000,
  lastViewedAt: 1705000000,
  userRating: 10,
  thumb: `/library/metadata/${ARTIST_ID}/thumb/111`,
};

const RAW_PRIMARY_ALBUMS = [
  {
    ratingKey: '201',
    title: 'The Dark Side of the Moon',
    parentTitle: ARTIST_NAME,
    parentRatingKey: ARTIST_ID,
    originallyAvailableAt: '1973-03-01',
    addedAt: 1700000100,
    thumb: '/library/metadata/201/thumb/222',
  },
  {
    ratingKey: '202',
    title: 'Wish You Were Here',
    parentTitle: ARTIST_NAME,
    parentRatingKey: ARTIST_ID,
    originallyAvailableAt: '1975-09-12',
    addedAt: 1700000200,
    thumb: '/library/metadata/202/thumb/223',
  },
];

const RAW_RELATED_RESPONSE = {
  Metadata: [
    {
      ...RAW_ARTIST,
      Related: {
        Hub: [
          {
            type: 'album',
            title: 'Live Albums',
            context: 'hub.artist.albums.live',
            Metadata: [
              {
                ratingKey: '301',
                title: 'Pulse (Live)',
                parentTitle: ARTIST_NAME,
                parentRatingKey: ARTIST_ID,
                originallyAvailableAt: '1995-05-29',
                thumb: '/library/metadata/301/thumb/333',
              },
            ],
          },
          {
            type: 'album',
            title: 'Singles & EPs',
            context: 'hub.artist.albums.singles',
            Metadata: [
              {
                ratingKey: '302',
                title: 'Another Brick in the Wall (Single)',
                parentTitle: ARTIST_NAME,
                parentRatingKey: ARTIST_ID,
                originallyAvailableAt: '1979-11-23',
                thumb: '/library/metadata/302/thumb/334',
              },
            ],
          },
        ],
      },
    },
  ],
};

const makeRawTrack = (id: string, title: string, albumId: string, albumTitle: string, isAppearance = false) => ({
  ratingKey: id,
  key: `/library/metadata/${id}`,
  title,
  grandparentTitle: isAppearance ? 'Various Artists' : ARTIST_NAME,
  grandparentRatingKey: isAppearance ? '999' : ARTIST_ID,
  originalTitle: isAppearance ? ARTIST_NAME : undefined,
  parentTitle: albumTitle,
  parentRatingKey: albumId,
  parentYear: 1990,
  index: 1,
  parentIndex: 1,
  thumb: `/library/metadata/${albumId}/thumb/444`,
  Media: [
    {
      audioCodec: 'flac',
      container: 'flac',
      bitrate: 1000,
      duration: 240000,
      Part: [{ key: `/library/parts/${id}/file.flac` }],
    },
  ],
});

const RAW_APPEARANCE_TRACKS = APPEARANCE_ALBUM_IDS.map((albumId, i) =>
  makeRawTrack(`80${i}`, `Appearance Track ${i + 1}`, albumId, `Various Artists Compilation ${i + 1}`, true)
);

const RAW_ARTIST_TRACKS = [
  makeRawTrack('501', 'Time', '201', 'The Dark Side of the Moon'),
  makeRawTrack('502', 'Money', '201', 'The Dark Side of the Moon'),
];

const RAW_APPEARANCE_ALBUMS_BY_ID: Record<string, object> = Object.fromEntries(
  APPEARANCE_ALBUM_IDS.map((albumId, i) => [
    albumId,
    {
      ratingKey: albumId,
      title: `Various Artists Compilation ${i + 1}`,
      parentTitle: 'Various Artists',
      parentRatingKey: '999',
      originallyAvailableAt: `199${i}-06-01`,
      thumb: `/library/metadata/${albumId}/thumb/555`,
    },
  ])
);

const getMock = vi.mocked(axios.get);

interface RequestRecord {
  url: string;
  params?: Record<string, unknown>;
  startedAt: number;
  finishedAt?: number;
  kind: string;
}

interface MockOptions {
  primaryAlbums?: object[];
  relatedResponse?: object;
  appearanceTracks?: object[];
  failRelated?: boolean;
  failAppearances?: boolean;
  failBatch?: boolean;
  artist404?: boolean;
}

const setupPlexServerMock = (options: MockOptions = {}) => {
  const requests: RequestRecord[] = [];
  const t0 = Date.now();

  getMock.mockImplementation((url: string, cfg?: { params?: Record<string, unknown> }) => {
    const params = cfg?.params as Record<string, unknown> | undefined;
    let delayMs = LATENCY_MS.artistDetails;
    let payload: unknown = { MediaContainer: { Metadata: [] } };
    let rejectWith: unknown = null;
    let kind = 'other';

    if (url.endsWith(`/library/sections/${LIBRARY_ID}/all`) && params?.type === 8) {
      kind = 'allArtists';
      delayMs = LATENCY_MS.allArtists;
      payload = { MediaContainer: { Metadata: [RAW_ARTIST] } };
    } else if (url.endsWith(`/library/metadata/${ARTIST_ID}/children`)) {
      kind = 'artistAlbums';
      delayMs = LATENCY_MS.artistAlbums;
      payload = { MediaContainer: { Metadata: options.primaryAlbums ?? RAW_PRIMARY_ALBUMS } };
    } else if (url.endsWith(`/library/metadata/${ARTIST_ID}`) && params?.includeRelated) {
      kind = 'artistRelated';
      delayMs = LATENCY_MS.artistRelated;
      if (options.failRelated) {
        rejectWith = Object.assign(new Error('network error'), { status: 503 });
      } else {
        payload = { MediaContainer: options.relatedResponse ?? RAW_RELATED_RESPONSE };
      }
    } else if (url.endsWith(`/library/metadata/${ARTIST_ID}`)) {
      kind = 'artistDetails';
      delayMs = LATENCY_MS.artistDetails;
      if (options.artist404) {
        rejectWith = Object.assign(new Error('Not found'), { status: 404 });
      } else {
        payload = { MediaContainer: { Metadata: [RAW_ARTIST] } };
      }
    } else if (url.includes('track.originalTitle=')) {
      kind = 'appearanceTrackScan';
      delayMs = LATENCY_MS.appearanceTrackScan;
      if (options.failAppearances) {
        rejectWith = Object.assign(new Error('network error'), { status: 503 });
      } else {
        payload = { MediaContainer: { Metadata: options.appearanceTracks ?? RAW_APPEARANCE_TRACKS } };
      }
    } else if (params?.['artist.id'] === ARTIST_ID) {
      kind = 'artistTracks';
      delayMs = LATENCY_MS.artistTracks;
      payload = { MediaContainer: { Metadata: RAW_ARTIST_TRACKS } };
    } else {
      const metaMatch = url.match(/\/library\/metadata\/([0-9,]+)$/);
      if (metaMatch) {
        const ids = metaMatch[1].split(',');
        const isBatch = ids.length > 1;
        kind = isBatch ? 'albumDetailsBatch' : 'albumDetailsSingle';
        delayMs = isBatch ? LATENCY_MS.albumDetailsBatch : LATENCY_MS.albumDetailsSingle;
        if (isBatch && options.failBatch) {
          rejectWith = new Error('batch unsupported');
        } else {
          payload = {
            MediaContainer: {
              Metadata: ids.map((id) => RAW_APPEARANCE_ALBUMS_BY_ID[id]).filter(Boolean),
            },
          };
        }
      }
    }

    const rec: RequestRecord = { url, params, startedAt: Date.now() - t0, kind };
    requests.push(rec);

    return new Promise((resolve, reject) => {
      setTimeout(() => {
        rec.finishedAt = Date.now() - t0;
        if (rejectWith) {
          reject(rejectWith);
        } else {
          resolve({
            data: payload,
            status: 200,
            statusText: 'OK',
            headers: new Headers(),
          });
        }
      }, delayMs);
    });
  });

  return { requests, t0 };
};

const seedStore = (
  opts: {
    withArtistInAllArtists?: boolean;
    withAlbumInAllAlbums?: boolean;
    viewArtistAlbums?: 'grid' | 'list' | 'track';
  } = {}
) => {
  const { withArtistInAllArtists = true, withAlbumInAllAlbums = false, viewArtistAlbums = 'grid' } = opts;

  store.dispatch.appModel.setAppState({
    inited: true,
    loggedIn: true,
    isOnline: true,
    currentService: 'plex',
    currentAccount: { userId: 42, displayName: 'Driver' },
    serverBaseUrl: SERVER_URL,
    allUsers: [{ userId: 42, uuid: 'u-42', displayName: 'Driver' }],
    allServers: [{ serverId: 'srv-1', accessToken: 'tok-1', connections: [] }],
    allLibraries: [{ libraryId: LIBRARY_ID, title: 'Music' }],
    allArtists: withArtistInAllArtists
      ? [
          {
            kind: 'artist',
            libraryId: LIBRARY_ID,
            artistId: ARTIST_ID,
            title: ARTIST_NAME,
            genre: 'Progressive Rock',
            country: 'United Kingdom',
            userRating: 10,
            isFavourite: false,
            link: `/libraries/${LIBRARY_ID}/artists/${ARTIST_ID}`,
            thumbSm: `${SERVER_URL}/photo/:/transcode?width=360&url=thumb`,
            thumbMd: `${SERVER_URL}/photo/:/transcode?width=680&url=thumb`,
          },
        ]
      : null,
    haveGotAllArtists: withArtistInAllArtists,
    allAlbumArtists: null,
    allArtistAlbums: {},
    allArtistRelatedAlbums: {},
    allArtistAppearanceAlbums: {},
    allArtistTracks: {},
    allAlbums: withAlbumInAllAlbums
      ? [
          {
            kind: 'album',
            libraryId: LIBRARY_ID,
            albumId: '201',
            title: 'The Dark Side of the Moon',
            artist: ARTIST_NAME,
            artistId: ARTIST_ID,
            artistLink: `/libraries/${LIBRARY_ID}/artists/${ARTIST_ID}`,
            link: `/libraries/${LIBRARY_ID}/albums/201`,
          },
        ]
      : null,
    allArtistCollections: [],
    allArtistCollectionItems: {},
    allArtistGenreItems: {},
    allArtistMoodItems: {},
    allArtistStyleItems: {},
    allArtistTagItems: {},
    searchResults: null,
  });

  store.dispatch.sessionModel.setSessionState({
    currentUser: { userId: 42, uuid: 'u-42', displayName: 'Driver' },
    currentServer: { serverId: 'srv-1', accessToken: 'tok-1', connections: [] },
    currentLibrary: { libraryId: LIBRARY_ID, title: 'Music' },
    viewArtistAlbums,
    sortArtistAlbums: 'releaseDate',
    orderArtistAlbums: 'desc',
    artistAlbumsGroupByType: true,
  });
};

// ======================================================================
// MEASURE HELPER
// ======================================================================

interface ArtistLoadMetrics {
  headerVisibleMs: number | null;
  albumsVisibleMs: number | null;
  relatedVisibleMs: number | null;
  appearancesVisibleMs: number | null;
  allSectionsVisibleMs: number | null;
  blockingRequestsBeforeAlbums: number;
  totalRequests: number;
  requestKinds: string[];
}

const renderArtistDetail = async (root: Root) => {
  await act(async () => {
    root.render(
      createElement(Provider, {
        store,
        children: createElement(
          MemoryRouter,
          { initialEntries: [`/libraries/${LIBRARY_ID}/artists/${ARTIST_ID}`] },
          createElement(Route, {
            path: '/libraries/:libraryId/artists/:artistId',
            component: ArtistDetail,
          })
        ),
      })
    );
  });
};

const mountAndMeasure = async (
  container: HTMLDivElement,
  root: Root,
  requests: RequestRecord[]
): Promise<ArtistLoadMetrics> => {
  const start = Date.now();
  let headerVisibleMs: number | null = null;
  let albumsVisibleMs: number | null = null;
  let relatedVisibleMs: number | null = null;
  let appearancesVisibleMs: number | null = null;
  let blockingRequestsBeforeAlbums = 0;

  const sample = () => {
    const elapsed = Date.now() - start;
    const text = container.textContent || '';
    const h1 = container.querySelector('h1')?.textContent || '';
    if (headerVisibleMs === null && h1.includes(ARTIST_NAME)) {
      headerVisibleMs = elapsed;
    }
    if (albumsVisibleMs === null && text.includes('The Dark Side of the Moon')) {
      albumsVisibleMs = elapsed;
      blockingRequestsBeforeAlbums = requests.filter(
        (r) => r.finishedAt !== undefined && r.finishedAt <= elapsed
      ).length;
    }
    if (relatedVisibleMs === null && text.includes('Pulse (Live)')) {
      relatedVisibleMs = elapsed;
    }
    if (appearancesVisibleMs === null && text.includes('Various Artists Compilation 1')) {
      appearancesVisibleMs = elapsed;
    }
  };

  await renderArtistDetail(root);
  sample();

  for (let step = 0; step < 60; step++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    sample();
  }

  const allSectionsVisibleMs =
    albumsVisibleMs !== null && relatedVisibleMs !== null && appearancesVisibleMs !== null
      ? Math.max(albumsVisibleMs, relatedVisibleMs, appearancesVisibleMs)
      : null;

  return {
    headerVisibleMs,
    albumsVisibleMs,
    relatedVisibleMs,
    appearancesVisibleMs,
    allSectionsVisibleMs,
    blockingRequestsBeforeAlbums,
    totalRequests: requests.length,
    requestKinds: requests.map((r) => r.kind),
  };
};

// ======================================================================
// TESTS
// ======================================================================

describe('ArtistDetail progressive loading, SWR cache & Tesla LTE benchmark', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    getMock.mockReset();
    bridge.resetBridgeBootStateForTest();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test('Benchmark (simulated Tesla LTE): progressive albums in 300ms, instant shell, batched appearances, 0-req back-nav', async () => {
    // 1. From Artists list: load allArtists once (realistic app flow), then open ArtistDetail
    seedStore({ withArtistInAllArtists: false });
    setupPlexServerMock();
    bridge.getAllArtists();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LATENCY_MS.allArtists + 50);
    });

    const mockFromArtists = setupPlexServerMock();
    const fromArtists = await mountAndMeasure(container, root, mockFromArtists.requests);

    // Header instant (0ms), primary albums unblocked at 300ms (was 1,650ms!), only 1 blocking request (was 12!),
    // only 4 total requests (no redundant artistDetails, no eager artistTracks, no duplicate scan, batched appearances)
    expect(fromArtists.headerVisibleMs).toBe(0);
    expect(fromArtists.albumsVisibleMs).toBe(300);
    expect(fromArtists.relatedVisibleMs).toBe(1100);
    expect(fromArtists.appearancesVisibleMs).toBe(1700);
    expect(fromArtists.blockingRequestsBeforeAlbums).toBe(1);
    expect(fromArtists.totalRequests).toBe(4);
    expect(fromArtists.requestKinds).toEqual([
      'artistAlbums',
      'artistRelated',
      'appearanceTrackScan',
      'albumDetailsBatch',
    ]);

    // 2. Back-navigation / Revisit 5s later: 0ms render, 0 network requests!
    await act(async () => root.unmount());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    root = createRoot(container);
    const mockRevisit = setupPlexServerMock();
    const revisit = await mountAndMeasure(container, root, mockRevisit.requests);

    expect(revisit.headerVisibleMs).toBe(0);
    expect(revisit.albumsVisibleMs).toBe(0);
    expect(revisit.allSectionsVisibleMs).toBe(0);
    expect(revisit.blockingRequestsBeforeAlbums).toBe(0);
    expect(revisit.totalRequests).toBe(0);

    // 3. Stale-While-Revalidate (> 60s later): still 0ms instant render, revalidates quietly in background
    await act(async () => root.unmount());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(65000);
    });
    root = createRoot(container);
    const mockSwr = setupPlexServerMock();
    const swr = await mountAndMeasure(container, root, mockSwr.requests);

    expect(swr.headerVisibleMs).toBe(0);
    expect(swr.albumsVisibleMs).toBe(0);
    expect(swr.allSectionsVisibleMs).toBe(0);
    expect(swr.totalRequests).toBeGreaterThan(0);

    // 4. Cold visit from Album page (allArtists not loaded, artist known via allAlbums -> Instant-Shell!)
    await act(async () => root.unmount());
    root = createRoot(container);
    bridge.resetBridgeBootStateForTest();
    seedStore({ withArtistInAllArtists: false, withAlbumInAllAlbums: true });
    const mockFromAlbum = setupPlexServerMock();
    const fromAlbum = await mountAndMeasure(container, root, mockFromAlbum.requests);

    // Header visible immediately at 0ms from album shell (was 250ms), albums at 300ms (was 1,900ms)!
    expect(fromAlbum.headerVisibleMs).toBe(0);
    expect(fromAlbum.albumsVisibleMs).toBe(300);
    expect(fromAlbum.totalRequests).toBe(5);
    expect(fromAlbum.requestKinds).toContain('albumDetailsBatch');

    // 5. Cold direct reload (nothing cached in store)
    await act(async () => root.unmount());
    root = createRoot(container);
    bridge.resetBridgeBootStateForTest();
    seedStore({ withArtistInAllArtists: false, withAlbumInAllAlbums: false });
    const mockDirect = setupPlexServerMock();
    const directReload = await mountAndMeasure(container, root, mockDirect.requests);

    expect(directReload.headerVisibleMs).toBe(250);
    expect(directReload.albumsVisibleMs).toBe(300);
    expect(directReload.totalRequests).toBe(5);
  });

  test('Singles-only artist (0 primary albums) waits cleanly without flashing 0 Releases, then shows related hubs', async () => {
    seedStore({ withArtistInAllArtists: true });
    setupPlexServerMock({ primaryAlbums: [], appearanceTracks: [] });

    await renderArtistDetail(root);

    // After primary albums return [] at 300ms, still shows Loading… (never flashes "0 Releases")
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(container.textContent).toContain('Loading…');
    expect(container.textContent).not.toContain('0 Releases');

    // At 1,100ms when related hubs arrive, renders immediately!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(850);
    });
    expect(container.textContent).toContain('Pulse (Live)');
    expect(container.textContent).not.toContain('Loading…');
  });

  test('Empty artist settles cleanly when all release sections are empty or secondary requests fail', async () => {
    seedStore({ withArtistInAllArtists: true });
    setupPlexServerMock({ primaryAlbums: [], failRelated: true, failAppearances: true });

    await renderArtistDetail(root);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    expect(container.textContent).toContain('0 Releases');
    expect(container.textContent).not.toContain('Loading…');
  });

  test('Track view fetches artist tracks and reuses cached appearance tracks without a duplicate scan', async () => {
    // First visit in Grid view populates appearance tracks cache
    seedStore({ withArtistInAllArtists: true, viewArtistAlbums: 'grid' });
    const mockGrid = setupPlexServerMock();
    await renderArtistDetail(root);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(mockGrid.requests.filter((r) => r.kind === 'appearanceTrackScan')).toHaveLength(1);
    expect(mockGrid.requests.filter((r) => r.kind === 'artistTracks')).toHaveLength(0);

    // Switch to Track view: fetches artistTracks ONLY, reuses cached appearance tracks!
    await act(async () => {
      store.dispatch.sessionModel.setSessionState({ viewArtistAlbums: 'track' });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
    });

    expect(mockGrid.requests.filter((r) => r.kind === 'artistTracks')).toHaveLength(1);
    expect(mockGrid.requests.filter((r) => r.kind === 'appearanceTrackScan')).toHaveLength(1);
    expect(container.textContent).toContain('Time');
    expect(container.textContent).toContain('Appearance Track 1');
  });

  test('Falls back to individual album detail requests if batch /library/metadata/{ids} fails', async () => {
    seedStore({ withArtistInAllArtists: true });
    const mock = setupPlexServerMock({ failBatch: true });

    await renderArtistDetail(root);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });

    expect(mock.requests.some((r) => r.kind === 'albumDetailsBatch')).toBe(true);
    expect(mock.requests.filter((r) => r.kind === 'albumDetailsSingle')).toHaveLength(APPEARANCE_ALBUM_IDS.length);
    expect(container.textContent).toContain('Various Artists Compilation 1');
  });

  test('Play button is enabled as soon as primary albums arrive (even before tracks are loaded)', async () => {
    seedStore({ withArtistInAllArtists: true });
    setupPlexServerMock();

    await renderArtistDetail(root);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });

    // Primary albums are visible and Play button is interactive while artistTracks is still unloaded
    expect(container.textContent).toContain('The Dark Side of the Moon');
    expect(store.getState().appModel.allArtistTracks[`${LIBRARY_ID}-${ARTIST_ID}`]).toBeUndefined();
    const playButton = Array.from(container.querySelectorAll('button')).find(
      (btn) => btn.textContent?.trim() === 'Play'
    ) as HTMLButtonElement | undefined;
    expect(playButton).toBeDefined();
    expect(playButton?.disabled).toBe(false);
  });

  test('Shows Artist not found when getArtistDetails returns 404', async () => {
    seedStore({ withArtistInAllArtists: false });
    setupPlexServerMock({ artist404: true });

    await renderArtistDetail(root);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    expect(container.querySelector('h1')?.textContent).toBe('Artist not found');
  });
});
