import { useEffect, useMemo } from 'react';
import { useSelector } from 'react-redux';

import platformFeatures from 'js/_config/platformFeatures';
import { sortList } from 'js/utils';
import * as bridge from 'js/services/bridge';
import { preloadRoutePage } from 'js/utils/routePreload';
import store from 'js/store/store';
import useSortOptions from './useSortOptions';

/**
 * Fetches and prepares data that should be loaded once, app-wide, as soon as the sidebar mounts:
 * the playlist list (for the sidebar's own playlist section) and artist/album collections
 * (so "Add to collection" context menus don't need to fetch on a per-row basis).
 *
 * Once the initial landing view has rendered, gently warms up other enabled sidebar tabs
 * (Albums, root Folders, Browse tags) in staggered idle steps so switching tabs feels instant
 * without competing with boot or audio playback.
 */

const PLEX_TAG_WARMUP = [
  ['menuShowArtistGenres', 'menuArtistGenres', 'ArtistGenres'],
  ['menuShowAlbumGenres', 'menuAlbumGenres', 'AlbumGenres'],
  ['menuShowArtistMoods', 'menuArtistMoods', 'ArtistMoods'],
  ['menuShowAlbumMoods', 'menuAlbumMoods', 'AlbumMoods'],
  ['menuShowArtistStyles', 'menuArtistStyles', 'ArtistStyles'],
  ['menuShowAlbumStyles', 'menuAlbumStyles', 'AlbumStyles'],
];

const useGetGlobalData = () => {
  const currentService = useSelector(({ appModel }) => appModel.currentService);
  const currentLibraryId = useSelector(({ sessionModel }) => sessionModel.currentLibrary?.libraryId);
  const rawPlaylists = useSelector(({ appModel }) => appModel.allPlaylists);
  const landingDataReady = useSelector(
    ({ appModel }) =>
      appModel.haveGotAllArtists ||
      appModel.haveGotAllAlbums ||
      appModel.haveGotRecentAlbums ||
      appModel.haveGotRandomAlbums
  );

  const sortOptions = useSortOptions();

  const sortedPlaylists = useMemo(() => {
    const filtered = rawPlaylists?.filter(
      (playlist) => playlist.libraryId === currentLibraryId && !playlist.error404 && !playlist.isExtra
    );
    if (!filtered || filtered.length === 0) return [];
    return sortList({
      entries: filtered,
      options: 'title',
      direction: 'asc',
      ...sortOptions,
    });
  }, [rawPlaylists, currentLibraryId, sortOptions]);

  const hasPlaylists = sortedPlaylists.length > 0;

  useEffect(() => {
    if (hasPlaylists) {
      preloadRoutePage('PlaylistDetail');
    }
  }, [hasPlaylists]);

  useEffect(() => {
    if (!currentLibraryId) return;
    bridge.getAllPlaylists();
    // Collections are used by "Add to collection" context menus and Collections sidebar tabs;
    // defer slightly so the primary view (Artists / Albums) and sidebar playlists don't compete on boot.
    const timer = setTimeout(() => {
      bridge.getAllCollections();
    }, 300);
    return () => clearTimeout(timer);
  }, [currentLibraryId]);

  // Staggered idle warm-up for secondary sidebar tabs once the initial landing view has painted.
  useEffect(() => {
    if (!landingDataReady || !currentLibraryId || !currentService) return;
    const platformOpts = platformFeatures[currentService] || {};
    let cancelled = false;
    const timers = [];

    const scheduleStep = (delayMs, fn) => {
      const id = setTimeout(() => {
        if (cancelled) return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        fn();
      }, delayMs);
      timers.push(id);
    };

    // Stage 1: warm Albums (powers Albums, Recently Added, Random Albums & AlbumDetail cache)
    // and root Folders (lightweight Plex directory listing), plus Artists if booted on another route.
    scheduleStep(200, () => {
      const { appModel, sessionModel } = store.getState();
      if (platformOpts.menuAlbums && sessionModel.menuShowAlbums && !appModel.haveGotAllAlbums) {
        bridge.getAllAlbums();
      }
      if (platformOpts.menuFolders && sessionModel.menuShowFolders) {
        bridge.getFolderItems('root');
      }
      if (platformOpts.menuArtists && sessionModel.menuShowArtists && !appModel.haveGotAllArtists) {
        bridge.getAllArtists();
      }
    });

    // Stage 2: warm enabled Browse tag lists in small staggered batches so we never saturate the server.
    if (currentService === 'plex') {
      const { sessionModel } = store.getState();
      const enabledTags = PLEX_TAG_WARMUP.filter(
        ([sessionKey, platformKey]) => sessionModel[sessionKey] && platformOpts[platformKey]
      ).map(([, , typeKey]) => typeKey);

      for (let i = 0; i < enabledTags.length; i += 2) {
        const batch = enabledTags.slice(i, i + 2);
        scheduleStep(650 + (i / 2) * 250, () => {
          batch.forEach((typeKey) => bridge.getAllTags(typeKey));
        });
      }
    } else if (currentService === 'jellyfin') {
      scheduleStep(650, () => {
        bridge.getAllTags();
      });
    }

    return () => {
      cancelled = true;
      timers.forEach((id) => clearTimeout(id));
    };
  }, [landingDataReady, currentLibraryId, currentService]);

  return {
    hasPlaylists,
    sortedPlaylists,
  };
};

export default useGetGlobalData;
