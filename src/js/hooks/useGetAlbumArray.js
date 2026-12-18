import { useEffect, useMemo } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import platformFeatures from 'js/_config/platformFeatures';
import { sortList } from 'js/utils';
import * as bridge from 'js/services/bridge';
import { preloadRoutePage } from 'js/utils/routePreload';
import useSortOptions from './useSortOptions';

const useGetAlbumArray = ({ skipSort = false, mode = 'all' } = {}) => {
  const dispatch = useDispatch();

  const currentService = useSelector(({ appModel }) => appModel.currentService);
  const platformOpts = platformFeatures[currentService] || {};

  const currentLibrary = useSelector(({ sessionModel }) => sessionModel.currentLibrary);
  const currentLibraryId = currentLibrary?.libraryId;

  const viewAlbums = useSelector(({ sessionModel }) => sessionModel.viewAlbums);
  const sortAlbums = useSelector(({ sessionModel }) => sessionModel.sortAlbums);
  const orderAlbums = useSelector(({ sessionModel }) => sessionModel.orderAlbums);

  const gridAlbumsArtist = useSelector(({ sessionModel }) => sessionModel.gridAlbumsArtist);
  const gridAlbumsReleaseDate = useSelector(({ sessionModel }) => sessionModel.gridAlbumsReleaseDate);
  const gridAlbumsUserRating = useSelector(({ sessionModel }) => sessionModel.gridAlbumsUserRating);
  const gridAlbumsIsFavourite = useSelector(({ sessionModel }) => sessionModel.gridAlbumsIsFavourite);

  const colAlbumsArtist = useSelector(({ sessionModel }) => sessionModel.colAlbumsArtist);
  const colAlbumsGenre = useSelector(({ sessionModel }) => sessionModel.colAlbumsGenre);
  const colAlbumsReleaseDate = useSelector(({ sessionModel }) => sessionModel.colAlbumsReleaseDate);
  const colAlbumsAddedAt = useSelector(({ sessionModel }) => sessionModel.colAlbumsAddedAt);
  const colAlbumsLastPlayed = useSelector(({ sessionModel }) => sessionModel.colAlbumsLastPlayed);
  const colAlbumsUserRating = useSelector(({ sessionModel }) => sessionModel.colAlbumsUserRating);
  const colAlbumsIsFavourite = useSelector(({ sessionModel }) => sessionModel.colAlbumsIsFavourite);

  const sortOptions = useSortOptions();

  // prevent sorting by a hidden field
  const allowedSort = {
    title: true,
    artist: viewAlbums === 'grid' || (viewAlbums === 'list' && colAlbumsArtist),
    'artist-asc-releaseDate-asc': viewAlbums === 'grid',
    'artist-asc-releaseDate-desc': viewAlbums === 'grid',
    addedAt: platformOpts.enableAddedAt && (viewAlbums === 'grid' || (viewAlbums === 'list' && colAlbumsAddedAt)),
    lastPlayed:
      platformOpts.enableLastPlayed && (viewAlbums === 'grid' || (viewAlbums === 'list' && colAlbumsLastPlayed)),
    genre: viewAlbums === 'list' && colAlbumsGenre,
    releaseDate: viewAlbums === 'grid' || (viewAlbums === 'list' && colAlbumsReleaseDate),
    userRating:
      platformOpts.enableUserRating && (viewAlbums === 'grid' || (viewAlbums === 'list' && colAlbumsUserRating)),
    isFavourite:
      platformOpts.enableIsFavourite && (viewAlbums === 'grid' || (viewAlbums === 'list' && colAlbumsIsFavourite)),
  };
  const actualSortAlbums = allowedSort[sortAlbums] ? sortAlbums : 'title';
  const actualOrderAlbums = allowedSort[sortAlbums] ? orderAlbums : 'asc';

  const haveGotAlbums = useSelector(({ appModel }) =>
    mode === 'recent'
      ? appModel.haveGotRecentAlbums
      : mode === 'random'
        ? appModel.haveGotRandomAlbums
        : appModel.haveGotAllAlbums
  );
  const rawAlbums = useSelector(({ appModel }) =>
    mode === 'recent' ? appModel.recentAlbums : mode === 'random' ? appModel.randomAlbums : appModel.allAlbums
  );
  const filteredAlbums = useMemo(() => {
    if (!haveGotAlbums || !rawAlbums) return null;
    const filtered = rawAlbums.filter(
      (album) => album.libraryId === currentLibraryId && !album.error404 && !album.isExtra
    );
    return mode === 'recent' || mode === 'random' ? filtered.slice(0, bridge.ALBUM_VIEW_LIMIT) : filtered;
  }, [haveGotAlbums, rawAlbums, currentLibraryId, mode]);

  const sortedAlbums = useMemo(() => {
    if (!filteredAlbums) return null;
    if (skipSort) return filteredAlbums;
    return sortList({
      entries: filteredAlbums,
      options: actualSortAlbums,
      direction: actualOrderAlbums,
      ...sortOptions,
    });
  }, [filteredAlbums, skipSort, actualSortAlbums, actualOrderAlbums, sortOptions]);

  const setViewAlbums = (viewAlbums) => {
    dispatch.sessionModel.setSessionState({
      viewAlbums,
    });
  };

  const setSortAlbums = (sortAlbums, orderAlbums) => {
    dispatch.sessionModel.setSessionState({
      sortAlbums,
      ...(orderAlbums !== undefined && { orderAlbums }),
    });
  };

  const setOrderAlbums = (orderAlbums) => {
    dispatch.sessionModel.setSessionState({
      sortAlbums: actualSortAlbums,
      orderAlbums,
    });
  };

  const setColumnVisibility = (columnKey, columnValue) => {
    dispatch.sessionModel.setSessionState({
      [columnKey]: columnValue,
    });
  };

  useEffect(() => {
    preloadRoutePage('AlbumDetail');
    if (mode === 'recent') {
      bridge.getRecentAlbums();
    } else if (mode === 'random') {
      bridge.getRandomAlbums();
    } else {
      bridge.getAllAlbums();
    }
  }, [mode]);

  return {
    viewAlbums,
    sortAlbums: actualSortAlbums,
    orderAlbums: actualOrderAlbums,

    gridOptions: {
      artist: gridAlbumsArtist,
      releaseDate: gridAlbumsReleaseDate,
      userRating: platformOpts.enableUserRating && gridAlbumsUserRating,
      isFavourite: platformOpts.enableIsFavourite && gridAlbumsIsFavourite,
    },

    colOptions: {
      artist: colAlbumsArtist,
      genre: colAlbumsGenre,
      releaseDate: colAlbumsReleaseDate,
      addedAt: platformOpts.enableAddedAt && colAlbumsAddedAt,
      lastPlayed: platformOpts.enableLastPlayed && colAlbumsLastPlayed,
      userRating: platformOpts.enableUserRating && colAlbumsUserRating,
      isFavourite: platformOpts.enableIsFavourite && colAlbumsIsFavourite,
    },

    setViewAlbums,
    setSortAlbums,
    setOrderAlbums,
    setColumnVisibility,

    sortedAlbums,
  };
};

export default useGetAlbumArray;
