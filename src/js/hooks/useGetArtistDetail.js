import { useEffect, useMemo, useRef } from 'react';
import { shallowEqual, useDispatch, useSelector } from 'react-redux';

import platformFeatures from 'js/_config/platformFeatures';
import { startArtistLoadTiming } from 'js/debug/artistTiming';
import { findCachedArtist, sortList } from 'js/utils';
import * as bridge from 'js/services/bridge';
import { preloadRoutePage } from 'js/utils/routePreload';
import useSortOptions from './useSortOptions';

/**
 * Loads, caches, and sorts an artist's metadata, releases (albums, related hubs, appearances),
 * and tracks (loaded on demand when Track view is active).
 */
const useGetArtistDetail = ({ variant, libraryId, artistId }) => {
  const dispatch = useDispatch();

  const currentService = useSelector(({ appModel }) => appModel.currentService);
  const platformOpts = platformFeatures[currentService] || {};

  const artistKey = libraryId + '-' + artistId;
  const artistInfo = useSelector(({ appModel }) => findCachedArtist(appModel, variant, artistId), shallowEqual);

  const artistThumb = artistInfo?.thumbSm;
  const artistThumbMedium = artistInfo?.thumbMd;
  const artistName = artistInfo?.title;
  const artistCountry = artistInfo?.country;
  const artistGenre = artistInfo?.genre;
  const artistRating = artistInfo?.userRating;
  const artistIsFavourite = artistInfo?.isFavourite;
  const isArtistShell = Boolean(artistInfo?._isShell);

  const gridArtistAlbumsArtist = useSelector(({ sessionModel }) => sessionModel.gridArtistAlbumsArtist);
  const gridArtistAlbumsReleaseDate = useSelector(({ sessionModel }) => sessionModel.gridArtistAlbumsReleaseDate);
  const gridArtistAlbumsUserRating = useSelector(({ sessionModel }) => sessionModel.gridArtistAlbumsUserRating);
  const gridArtistAlbumsIsFavourite = useSelector(({ sessionModel }) => sessionModel.gridArtistAlbumsIsFavourite);
  const artistAlbumsGroupByType = useSelector(({ sessionModel }) => sessionModel.artistAlbumsGroupByType);

  const colArtistAlbumsGenre = useSelector(({ sessionModel }) => sessionModel.colArtistAlbumsGenre);
  const colArtistAlbumsReleaseDate = useSelector(({ sessionModel }) => sessionModel.colArtistAlbumsReleaseDate);
  const colArtistAlbumsAddedAt = useSelector(({ sessionModel }) => sessionModel.colArtistAlbumsAddedAt);
  const colArtistAlbumsLastPlayed = useSelector(({ sessionModel }) => sessionModel.colArtistAlbumsLastPlayed);
  const colArtistAlbumsUserRating = useSelector(({ sessionModel }) => sessionModel.colArtistAlbumsUserRating);
  const colArtistAlbumsIsFavourite = useSelector(({ sessionModel }) => sessionModel.colArtistAlbumsIsFavourite);

  const colArtistTracksArtwork = useSelector(({ sessionModel }) => sessionModel.colArtistTracksArtwork);
  const colArtistTracksArtist = useSelector(({ sessionModel }) => sessionModel.colArtistTracksArtist);
  const colArtistTracksAlbum = useSelector(({ sessionModel }) => sessionModel.colArtistTracksAlbum);
  const colArtistTracksReleaseDate = useSelector(({ sessionModel }) => sessionModel.colArtistTracksReleaseDate);
  const colArtistTracksCodec = useSelector(({ sessionModel }) => sessionModel.colArtistTracksCodec);
  const colArtistTracksBitrate = useSelector(({ sessionModel }) => sessionModel.colArtistTracksBitrate);
  const colArtistTracksDuration = useSelector(({ sessionModel }) => sessionModel.colArtistTracksDuration);
  const colArtistTracksUserRating = useSelector(({ sessionModel }) => sessionModel.colArtistTracksUserRating);
  const colArtistTracksIsFavourite = useSelector(({ sessionModel }) => sessionModel.colArtistTracksIsFavourite);

  const sortOptions = useSortOptions();

  // Narrow per-artist selectors avoid re-rendering when other artists' data changes.
  const artistAlbums = useSelector(({ appModel }) => appModel.allArtistAlbums[artistKey]);
  const artistRelated = useSelector(({ appModel }) => appModel.allArtistRelatedAlbums[artistKey]);
  const artistAppearances = useSelector(({ appModel }) => appModel.allArtistAppearanceAlbums[artistKey]);
  const artistTracks = useSelector(({ appModel }) => appModel.allArtistTracks[artistKey]);

  const artistAlbumTotal = artistAlbums?.length || 0;
  const artistRelatedTotal = useMemo(
    () => artistRelated?.reduce((acc, entry) => acc + (entry?.related?.length || 0), 0) || 0,
    [artistRelated]
  );
  const artistAppearancesTotal = artistAppearances?.length || 0;
  const artistReleasesTotal = artistAlbumTotal + artistRelatedTotal + artistAppearancesTotal;
  const artistTracksTotal = artistTracks?.length || 0;

  const viewArtistAlbums = useSelector(({ sessionModel }) => sessionModel.viewArtistAlbums);
  const sortArtistAlbums = useSelector(({ sessionModel }) => sessionModel.sortArtistAlbums);
  const orderArtistAlbums = useSelector(({ sessionModel }) => sessionModel.orderArtistAlbums);

  const sortArtistTracks = useSelector(({ sessionModel }) => sessionModel.sortArtistTracks);
  const orderArtistTracks = useSelector(({ sessionModel }) => sessionModel.orderArtistTracks);

  // prevent sorting by a hidden field
  const allowedSort = {
    title: true,
    addedAt:
      platformOpts.enableAddedAt &&
      (viewArtistAlbums === 'grid' || (viewArtistAlbums === 'list' && colArtistAlbumsAddedAt)),
    lastPlayed:
      platformOpts.enableLastPlayed &&
      (viewArtistAlbums === 'grid' || (viewArtistAlbums === 'list' && colArtistAlbumsLastPlayed)),
    genre: viewArtistAlbums === 'list' && colArtistAlbumsGenre,
    releaseDate: viewArtistAlbums === 'grid' || (viewArtistAlbums === 'list' && colArtistAlbumsReleaseDate),
    userRating:
      platformOpts.enableUserRating &&
      (viewArtistAlbums === 'grid' || (viewArtistAlbums === 'list' && colArtistAlbumsUserRating)),
    isFavourite:
      platformOpts.enableIsFavourite &&
      (viewArtistAlbums === 'grid' || (viewArtistAlbums === 'list' && colArtistAlbumsIsFavourite)),
  };
  const actualSortArtistAlbums = allowedSort[sortArtistAlbums] ? sortArtistAlbums : 'title';
  const actualOrderArtistAlbums = allowedSort[sortArtistAlbums] ? orderArtistAlbums : 'asc';

  const allowedTrackSort = {
    title: true,
    artist: colArtistTracksArtist,
    album: colArtistTracksAlbum,
    releaseDate: colArtistTracksReleaseDate,
    codec: colArtistTracksCodec,
    bitrate: colArtistTracksBitrate,
    userRating: platformOpts.enableUserRating && colArtistTracksUserRating,
    isFavourite: platformOpts.enableIsFavourite && colArtistTracksIsFavourite,
    duration: colArtistTracksDuration,
  };
  const actualSortArtistTracks = allowedTrackSort[sortArtistTracks] ? sortArtistTracks : 'title';
  const actualOrderArtistTracks = allowedTrackSort[sortArtistTracks] ? orderArtistTracks : 'asc';

  // Memoised album/related/appearance sorting so unrelated renders don't re-sort or churn references
  const sortedArtistAlbums = useMemo(
    () =>
      artistAlbums
        ? sortList({
            entries: artistAlbums,
            options: actualSortArtistAlbums,
            direction: actualOrderArtistAlbums,
            ...sortOptions,
          })
        : null,
    [artistAlbums, actualSortArtistAlbums, actualOrderArtistAlbums, sortOptions]
  );

  const sortedArtistRelated = useMemo(
    () =>
      artistRelated
        ? artistRelated.map((entry) => {
            const sortedEntry =
              entry && entry.related
                ? sortList({
                    entries: entry.related,
                    options: actualSortArtistAlbums,
                    direction: actualOrderArtistAlbums,
                    ...sortOptions,
                  })
                : [];
            return {
              ...entry,
              related: sortedEntry,
            };
          })
        : null,
    [artistRelated, actualSortArtistAlbums, actualOrderArtistAlbums, sortOptions]
  );

  const sortedArtistAppearances = useMemo(
    () =>
      artistAppearances
        ? sortList({
            entries: artistAppearances,
            options: actualSortArtistAlbums,
            direction: actualOrderArtistAlbums,
            ...sortOptions,
          })
        : null,
    [artistAppearances, actualSortArtistAlbums, actualOrderArtistAlbums, sortOptions]
  );

  // Combine all currently available releases and appearances into a single memoised array
  const sortedAllReleasesAndAppearances = useMemo(() => {
    let sortedAllReleases = [];
    if (sortedArtistAlbums) {
      for (let i = 0; i < sortedArtistAlbums.length; i++) {
        sortedAllReleases.push({
          ...sortedArtistAlbums[i],
          albumGroup: 'Albums',
          releaseGroup: '',
        });
      }
    }
    if (sortedArtistRelated) {
      for (let i = 0; i < sortedArtistRelated.length; i++) {
        const related = sortedArtistRelated[i];
        const relatedItems = related?.related || [];
        for (let j = 0; j < relatedItems.length; j++) {
          sortedAllReleases.push({
            ...relatedItems[j],
            albumGroup: related.title,
            releaseGroup: '',
          });
        }
      }
    }
    if (!artistAlbumsGroupByType && sortedAllReleases.length > 1) {
      sortedAllReleases = sortList({
        entries: sortedAllReleases,
        options: actualSortArtistAlbums,
        direction: actualOrderArtistAlbums,
        ...sortOptions,
      });
    }

    if (sortedArtistAppearances && sortedArtistAppearances.length > 0) {
      const combined = [...sortedAllReleases];
      for (let i = 0; i < sortedArtistAppearances.length; i++) {
        combined.push({
          ...sortedArtistAppearances[i],
          albumGroup: 'Appears On',
          releaseGroup: 'Appears On',
        });
      }
      return combined;
    }

    return sortedAllReleases;
  }, [
    sortedArtistAlbums,
    sortedArtistRelated,
    sortedArtistAppearances,
    artistAlbumsGroupByType,
    actualSortArtistAlbums,
    actualOrderArtistAlbums,
    sortOptions,
  ]);

  // Sort tracks
  const sortedArtistTracks = useMemo(() => {
    if (!artistTracks) return null;
    // Modify sort string for specific cases
    let sortAppend = '';
    if (['album', 'releaseDate'].includes(actualSortArtistTracks)) {
      sortAppend = '-asc-album-asc-discNumber-asc-trackNumber-asc';
      if (actualOrderArtistTracks === 'desc') {
        sortAppend = sortAppend.replace('-discNumber-asc-trackNumber-asc', '-discNumber-desc-trackNumber-desc');
      }
    }
    // Add originalIndex to each entry
    const entriesWithOriginalIndex = artistTracks.map((entry, index) => ({
      ...entry,
      originalIndex: index,
    }));
    // Sort entries
    return sortList({
      entries: entriesWithOriginalIndex,
      options: actualSortArtistTracks + sortAppend,
      direction: actualOrderArtistTracks,
      ...sortOptions,
    });
  }, [artistTracks, actualSortArtistTracks, actualOrderArtistTracks, sortOptions]);

  const sortedArtistTracksOrder = useMemo(() => {
    return sortedArtistTracks?.map((entry) => entry.originalIndex);
  }, [sortedArtistTracks]);

  const setViewArtistAlbums = (viewArtistAlbums) => {
    dispatch.sessionModel.setSessionState({
      viewArtistAlbums,
    });
  };

  const setSortArtistAlbums = (sortArtistAlbums, orderArtistAlbums) => {
    dispatch.sessionModel.setSessionState({
      sortArtistAlbums,
      ...(orderArtistAlbums !== undefined && { orderArtistAlbums }),
    });
  };

  const setOrderArtistAlbums = (orderArtistAlbums) => {
    dispatch.sessionModel.setSessionState({
      sortArtistAlbums: actualSortArtistAlbums,
      orderArtistAlbums,
    });
  };

  const setColumnVisibility = (columnKey, columnValue) => {
    dispatch.sessionModel.setSessionState({
      [columnKey]: columnValue,
    });
  };

  // Per-visit debug timing tracker (?debug=1 only; no-op when debug is off)
  const timingRef = useRef(null);
  const timingKeyRef = useRef('');
  if (timingKeyRef.current !== artistKey) {
    timingKeyRef.current = artistKey;
    const detail = `cached=${artistAlbums ? 1 : 0} shell=${isArtistShell ? 1 : 0}`;
    timingRef.current = startArtistLoadTiming(String(artistId), detail);
  }

  useEffect(() => {
    const tracker = timingRef.current;
    if (!tracker) return;
    if (artistInfo) tracker.mark('header', isArtistShell ? 'shell' : 'full');
    if (artistAlbums) tracker.mark('albums', `${artistAlbums.length}`);
    if (artistRelated) tracker.mark('related', `${artistRelatedTotal}`);
    if (artistAppearances) tracker.mark('appearances', `${artistAppearances.length}`);
    if (artistInfo && !isArtistShell && artistAlbums && artistRelated && artistAppearances) {
      tracker.mark('complete', `${artistReleasesTotal}`);
    }
  }, [
    artistInfo,
    isArtistShell,
    artistAlbums,
    artistRelated,
    artistRelatedTotal,
    artistAppearances,
    artistReleasesTotal,
  ]);

  // Fetch critical artist metadata (skipped by bridge when already fresh) + primary albums
  // and non-blocking related hubs in parallel, and warm AlbumDetail chunk.
  useEffect(() => {
    preloadRoutePage('AlbumDetail');
    if (variant === 'Artists') {
      bridge.getArtistDetails(libraryId, artistId);
    } else if (variant === 'AlbumArtists') {
      bridge.getAlbumArtistDetails(libraryId, artistId);
    }
    bridge.getAllArtistAlbums(libraryId, artistId);
    bridge.getAllArtistRelatedAlbums(libraryId, artistId);
  }, [variant, libraryId, artistId]);

  // Fetch non-blocking artist appearances as soon as artistName is known (from full info or instant-shell)
  useEffect(() => {
    if (libraryId && artistId && artistName) {
      bridge.getAllArtistAppearanceAlbums(libraryId, artistId, artistName);
    }
  }, [libraryId, artistId, artistName]);

  // Only fetch all artist tracks when Track view is actually active; Grid/List view's Play/Shuffle
  // button loads tracks on demand via playerLoadArtist so Grid/List never competes with heavy track scans.
  useEffect(() => {
    if (viewArtistAlbums === 'track' && libraryId && artistId && artistName) {
      bridge.getAllArtistTracks(libraryId, artistId, artistName);
    }
  }, [libraryId, artistId, artistName, viewArtistAlbums]);

  return {
    artistInfo,
    artistThumb,
    artistThumbMedium,
    artistName,
    artistCountry,
    artistGenre,
    artistRating,
    artistIsFavourite,

    sortedArtistAlbums,
    sortedArtistRelated,
    sortedArtistAppearances,

    sortedAllReleasesAndAppearances,
    sortedArtistTracks: sortedArtistTracks,
    sortedArtistTracksOrder: sortedArtistTracksOrder,

    artistAlbumsGroupByType,

    gridOptions: {
      artist: gridArtistAlbumsArtist,
      releaseDate: gridArtistAlbumsReleaseDate,
      userRating: platformOpts.enableUserRating && gridArtistAlbumsUserRating,
      isFavourite: platformOpts.enableIsFavourite && gridArtistAlbumsIsFavourite,
    },

    colOptions: {
      genre: colArtistAlbumsGenre,
      releaseDate: colArtistAlbumsReleaseDate,
      addedAt: platformOpts.enableAddedAt && colArtistAlbumsAddedAt,
      lastPlayed: platformOpts.enableLastPlayed && colArtistAlbumsLastPlayed,
      userRating: platformOpts.enableUserRating && colArtistAlbumsUserRating,
      isFavourite: platformOpts.enableIsFavourite && colArtistAlbumsIsFavourite,
    },

    colTrackOptions: {
      artwork: colArtistTracksArtwork,
      artist: colArtistTracksArtist,
      album: colArtistTracksAlbum,
      releaseDate: colArtistTracksReleaseDate,
      codec: colArtistTracksCodec,
      bitrate: colArtistTracksBitrate,
      duration: colArtistTracksDuration,
      userRating: platformOpts.enableUserRating && colArtistTracksUserRating,
      isFavourite: platformOpts.enableIsFavourite && colArtistTracksIsFavourite,
    },

    artistAlbumTotal,
    artistRelatedTotal,
    artistReleasesTotal,
    artistTracksTotal,

    viewArtistAlbums,
    sortArtistAlbums: actualSortArtistAlbums,
    orderArtistAlbums: actualOrderArtistAlbums,

    sortArtistTracks: actualSortArtistTracks,
    orderArtistTracks: actualOrderArtistTracks,

    setViewArtistAlbums,
    setSortArtistAlbums,
    setOrderArtistAlbums,
    setColumnVisibility,
  };
};

export default useGetArtistDetail;
