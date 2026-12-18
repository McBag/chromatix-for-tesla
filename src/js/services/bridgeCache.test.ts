// Tests generated using AI

import store from 'js/store/store';
import * as bridge from './bridge';
import * as plexTools from './plexTools';

vi.mock('./plexTools', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./plexTools')>()),
  getAllArtists: vi.fn(),
  getAllAlbums: vi.fn(),
  getRecentAlbums: vi.fn(),
  getRandomAlbums: vi.fn(),
  getAlbumDetails: vi.fn(),
  getAlbumTracks: vi.fn(),
  getFolderItems: vi.fn(),
  getAllPlaylists: vi.fn(),
  getPlaylistDetails: vi.fn(),
  getPlaylistTracks: vi.fn(),
  createPlaylist: vi.fn(),
  editPlaylist: vi.fn(),
  deletePlaylist: vi.fn(),
  addTracksToPlaylist: vi.fn(),
  getAllCollections: vi.fn(),
  getCollectionItems: vi.fn(),
  addItemsToCollection: vi.fn(),
  getAllTags: vi.fn(),
  getTagItems: vi.fn(),
  searchLibrary: vi.fn(),
  abortAllRequests: vi.fn(),
  logout: vi.fn(),
}));

const plex = plexTools as unknown as Record<string, ReturnType<typeof vi.fn>>;

const LIB_ID = '1';
const SERVER = { serverId: 'srv-1', name: 'Music Server', accessToken: 'tok-1', connections: [] };
const LIBRARY = { libraryId: LIB_ID, title: 'Music' };

const seedLoggedInStore = () => {
  store.dispatch.appModel.setAppState({
    inited: true,
    loggedIn: true,
    currentService: 'plex',
    serverBaseUrl: 'https://server.example.invalid:32400',
    history: { push: vi.fn(), replace: vi.fn() },
    allArtists: null,
    haveGotAllArtists: false,
    allAlbums: null,
    haveGotAllAlbums: false,
    recentAlbums: null,
    haveGotRecentAlbums: false,
    randomAlbums: null,
    haveGotRandomAlbums: false,
    allAlbumTracks: {},
    allFolderItems: {},
    allPlaylists: null,
    allPlaylistTracks: {},
    allPlaylistEdits: {},
    allArtistCollections: null,
    allAlbumCollections: null,
    allArtistCollectionItems: {},
    allAlbumCollectionItems: {},
    allArtistGenres: null,
    allArtistGenreItems: {},
    searchResultCounter: 0,
    searchResults: null,
  });
  store.dispatch.sessionModel.setSessionState({
    currentServer: SERVER,
    currentLibrary: LIBRARY,
  });
};

describe('Testing bridge sidebar SWR caching, parallel fetches and invalidation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.clearAllMocks();
    bridge.resetBridgeBootStateForTest();
    seedLoggedInStore();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test('caches allAlbums within 60s SWR window and skips redundant getAlbumDetails when album is cached', async () => {
    const albums = [{ albumId: '2001', libraryId: LIB_ID, title: 'First Album', artist: 'Alpha' }];
    plex.getAllAlbums.mockResolvedValue(albums);
    plex.getAlbumDetails.mockResolvedValue(albums[0]);

    await bridge.getAllAlbums();
    expect(plex.getAllAlbums).toHaveBeenCalledTimes(1);

    // Warm revisit within 60s triggers 0 network requests
    await bridge.getAllAlbums();
    expect(plex.getAllAlbums).toHaveBeenCalledTimes(1);

    // AlbumDetail skips metadata refetch when album is already in fresh allAlbums
    await bridge.getAlbumDetails(LIB_ID, '2001');
    expect(plex.getAlbumDetails).toHaveBeenCalledTimes(0);

    // After 60s expiry, revalidation runs again
    vi.advanceTimersByTime(61000);
    await bridge.getAllAlbums();
    expect(plex.getAllAlbums).toHaveBeenCalledTimes(2);
  });

  test('caches folders, playlists, playlist details/tracks and invalidates on playlist mutations', async () => {
    const playlists = [{ playlistId: '9001', libraryId: LIB_ID, title: 'Roadtrip', totalTracks: 2 }];
    const tracks = [{ trackId: 't1', title: 'Track 1' }];
    const folders = [{ kind: 'aaafolder', folderId: '5001', title: 'Rock' }];

    plex.getFolderItems.mockResolvedValue(folders);
    plex.getAllPlaylists.mockResolvedValue(playlists);
    plex.getPlaylistDetails.mockResolvedValue(playlists[0]);
    plex.getPlaylistTracks.mockResolvedValue(tracks);
    plex.addTracksToPlaylist.mockResolvedValue(undefined);

    await bridge.getFolderItems('root');
    await bridge.getFolderItems('root');
    expect(plex.getFolderItems).toHaveBeenCalledTimes(1);

    await bridge.getAllPlaylists();
    await bridge.getAllPlaylists();
    expect(plex.getAllPlaylists).toHaveBeenCalledTimes(1);

    // Clicking a sidebar playlist skips redundant getPlaylistDetails when allPlaylists is fresh
    await bridge.getPlaylistDetails(LIB_ID, '9001');
    expect(plex.getPlaylistDetails).toHaveBeenCalledTimes(0);

    await bridge.getPlaylistTracks(LIB_ID, '9001');
    await bridge.getPlaylistTracks(LIB_ID, '9001');
    expect(plex.getPlaylistTracks).toHaveBeenCalledTimes(1);

    // Mutation must force-refresh details & tracks and invalidate allPlaylists
    await bridge.addTracksToPlaylist({ playlistId: '9001', trackIds: ['t2'] });
    expect(plex.getPlaylistDetails).toHaveBeenCalledTimes(1);
    expect(plex.getPlaylistTracks).toHaveBeenCalledTimes(2);

    await bridge.getAllPlaylists();
    expect(plex.getAllPlaylists).toHaveBeenCalledTimes(2);
  });

  test('fetches collection items and tag items in parallel with parent lists without serial waterfall', async () => {
    let resolveCollections!: (val: unknown) => void;
    let resolveTags!: (val: unknown) => void;
    plex.getAllCollections.mockReturnValue(
      new Promise((r) => {
        resolveCollections = r;
      })
    );
    plex.getCollectionItems.mockResolvedValue([{ artistId: '1001', title: 'Artist 1' }]);
    plex.getAllTags.mockReturnValue(
      new Promise((r) => {
        resolveTags = r;
      })
    );
    plex.getTagItems.mockResolvedValue([{ artistId: '1001', title: 'Artist 1' }]);

    // Start parent list + child items together
    const parentColl = bridge.getAllCollections();
    const childColl = bridge.getCollectionItems(LIB_ID, '6001', 'Artist');

    const parentTags = bridge.getAllTags('ArtistGenres');
    const childTags = bridge.getTagItems(LIB_ID, '8001', 'ArtistGenreItems');

    // Child HTTP requests must start immediately without waiting for parent to settle
    await Promise.resolve();
    expect(plex.getCollectionItems).toHaveBeenCalledTimes(1);
    expect(plex.getTagItems).toHaveBeenCalledTimes(1);

    resolveCollections({
      allArtistCollections: [{ collectionId: '6001', libraryId: LIB_ID, title: 'Favs' }],
      allAlbumCollections: [],
    });
    resolveTags([{ genreId: '8001', libraryId: LIB_ID, title: 'Rock' }]);

    await Promise.all([parentColl, childColl, parentTags, childTags]);

    // Warm revisit within 60s uses cache (0 extra requests)
    await bridge.getAllCollections();
    await bridge.getCollectionItems(LIB_ID, '6001', 'Artist');
    await bridge.getAllTags('ArtistGenres');
    await bridge.getTagItems(LIB_ID, '8001', 'ArtistGenreItems');
    expect(plex.getAllCollections).toHaveBeenCalledTimes(1);
    expect(plex.getCollectionItems).toHaveBeenCalledTimes(1);
    expect(plex.getAllTags).toHaveBeenCalledTimes(1);
    expect(plex.getTagItems).toHaveBeenCalledTimes(1);
  });

  test('caches searchLibrary queries within 60s and clears cache on clearLibraryCache', async () => {
    const results = [{ type: 'album', albumId: '2001', title: 'Album 002' }];
    plex.searchLibrary.mockResolvedValue(results);

    bridge.searchLibrary('Album 002');
    await vi.runAllTimersAsync();
    expect(plex.searchLibrary).toHaveBeenCalledTimes(1);
    expect(store.getState().appModel.searchResults).toEqual(results);

    // Same query (case/whitespace insensitive) hits cache with 0 API calls
    bridge.searchLibrary('  album 002 ');
    expect(plex.searchLibrary).toHaveBeenCalledTimes(1);

    // Library switch / logout invalidates search cache
    bridge.clearLibraryCache();
    bridge.searchLibrary('Album 002');
    await vi.runAllTimersAsync();
    expect(plex.searchLibrary).toHaveBeenCalledTimes(2);
  });

  test('models.app keeps LRU cache up to 25 entries and skips no-op Redux writes on identical refreshes', () => {
    const tracks = [{ trackId: 't1', title: 'Song A', duration: 180000 }];
    store.dispatch.appModel.storeAlbumTracks({ libraryId: LIB_ID, albumId: '2001', albumTracks: tracks });
    const firstMapRef = store.getState().appModel.allAlbumTracks;

    // Identical re-store should be a no-op (keeps exact reference identity)
    store.dispatch.appModel.storeAlbumTracks({
      libraryId: LIB_ID,
      albumId: '2001',
      albumTracks: [{ trackId: 't1', title: 'Song A', duration: 180000 }],
    });
    expect(store.getState().appModel.allAlbumTracks).toBe(firstMapRef);

    // Store 24 more albums (total 25) -> album 2001 must still be cached (old FIFO limit was 5)
    for (let i = 2; i <= 25; i++) {
      store.dispatch.appModel.storeAlbumTracks({
        libraryId: LIB_ID,
        albumId: String(2000 + i),
        albumTracks: [{ trackId: `t-${i}`, title: `Song ${i}`, duration: 180000 }],
      });
    }
    expect(Object.keys(store.getState().appModel.allAlbumTracks)).toHaveLength(25);
    expect(store.getState().appModel.allAlbumTracks[`${LIB_ID}-2001`]).toBeDefined();
  });

  test('caches recentAlbums and randomAlbums with 1000-album limit and lets AlbumDetail reuse cached entries', async () => {
    const oversized = Array.from({ length: 1200 }, (_, i) => ({
      albumId: String(3000 + i),
      libraryId: LIB_ID,
      title: `Recent ${i}`,
      artist: 'Artist',
      addedAt: 1_700_000_000 + i,
    }));
    plex.getRecentAlbums.mockResolvedValue(oversized);
    plex.getRandomAlbums.mockResolvedValue(oversized);
    plex.getAlbumDetails.mockResolvedValue(oversized[0]);

    await bridge.getRecentAlbums();
    expect(plex.getRecentAlbums).toHaveBeenCalledWith(
      expect.objectContaining({ libraryId: LIB_ID, limit: bridge.ALBUM_VIEW_LIMIT })
    );
    expect(store.getState().appModel.recentAlbums).toHaveLength(1000);

    // Warm revisit within 60s hits SWR cache (0 extra requests)
    await bridge.getRecentAlbums();
    expect(plex.getRecentAlbums).toHaveBeenCalledTimes(1);

    // AlbumDetail skips metadata refetch when album is already in fresh recentAlbums
    await bridge.getAlbumDetails(LIB_ID, '3000');
    expect(plex.getAlbumDetails).toHaveBeenCalledTimes(0);

    await bridge.getRandomAlbums();
    expect(plex.getRandomAlbums).toHaveBeenCalledWith(
      expect.objectContaining({ libraryId: LIB_ID, limit: bridge.ALBUM_VIEW_LIMIT })
    );
    expect(store.getState().appModel.randomAlbums).toHaveLength(1000);

    // Rating update propagates into recentAlbums and randomAlbums
    store.dispatch.appModel.setAlbumRating({ ratingKey: '3000', rating: 8, isFavourite: true });
    expect(store.getState().appModel.recentAlbums[0].userRating).toBe(8);
    expect(store.getState().appModel.randomAlbums[0].isFavourite).toBe(true);
  });
});
