import { useEffect, useMemo } from 'react';
import { useSelector } from 'react-redux';

import { sortList } from 'js/utils';
import * as bridge from 'js/services/bridge';
import useSortOptions from './useSortOptions';

/**
 * Fetches and prepares data that should be loaded once, app-wide, as soon as the sidebar mounts:
 * the playlist list (for the sidebar's own playlist section) and artist/album collections
 * (so "Add to collection" context menus don't need to fetch on a per-row basis).
 */

const useGetGlobalData = () => {
  const currentLibraryId = useSelector(({ sessionModel }) => sessionModel.currentLibrary?.libraryId);
  const rawPlaylists = useSelector(({ appModel }) => appModel.allPlaylists);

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
    bridge.getAllPlaylists();
    // Collections are only used by "Add to collection" context menus; defer slightly so
    // the primary view (Artists / Albums) and sidebar playlists don't compete on boot.
    const timer = setTimeout(() => {
      bridge.getAllCollections();
    }, 300);
    return () => clearTimeout(timer);
  }, []);

  return {
    hasPlaylists,
    sortedPlaylists,
  };
};

export default useGetGlobalData;
