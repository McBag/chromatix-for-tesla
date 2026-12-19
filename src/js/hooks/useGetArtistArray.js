import { useEffect, useMemo } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import platformFeatures from 'js/_config/platformFeatures';
import { sortList } from 'js/utils';
import * as bridge from 'js/services/bridge';
import useSortOptions from './useSortOptions';

const useGetArtistArray = ({ variant }) => {
  const dispatch = useDispatch();

  const currentService = useSelector(({ appModel }) => appModel.currentService);
  const platformOpts = platformFeatures[currentService] || {};

  const currentLibrary = useSelector(({ sessionModel }) => sessionModel.currentLibrary);
  const currentLibraryId = currentLibrary?.libraryId;
  const serverBaseUrl = useSelector(({ appModel }) => appModel.serverBaseUrl);

  // [NOTE] variant is 'Artists' or 'AlbumArtists', which matches the suffix used by this view's session state keys
  const viewArtists = useSelector(({ sessionModel }) => sessionModel[`view${variant}`]);
  const sortArtists = useSelector(({ sessionModel }) => sessionModel[`sort${variant}`]);
  const orderArtists = useSelector(({ sessionModel }) => sessionModel[`order${variant}`]);

  const gridUserRating = useSelector(({ sessionModel }) => sessionModel[`grid${variant}UserRating`]);
  const gridIsFavourite = useSelector(({ sessionModel }) => sessionModel[`grid${variant}IsFavourite`]);

  const colCountry = useSelector(({ sessionModel }) => sessionModel[`col${variant}Country`]);
  const colGenre = useSelector(({ sessionModel }) => sessionModel[`col${variant}Genre`]);
  const colAddedAt = useSelector(({ sessionModel }) => sessionModel[`col${variant}AddedAt`]);
  const colLastPlayed = useSelector(({ sessionModel }) => sessionModel[`col${variant}LastPlayed`]);
  const colUserRating = useSelector(({ sessionModel }) => sessionModel[`col${variant}UserRating`]);
  const colIsFavourite = useSelector(({ sessionModel }) => sessionModel[`col${variant}IsFavourite`]);

  const sortOptions = useSortOptions();

  // prevent sorting by a hidden field
  const allowedSort = {
    title: true,
    addedAt: platformOpts.enableAddedAt && (viewArtists === 'grid' || (viewArtists === 'list' && colAddedAt)),
    country: platformOpts.enableCountry && viewArtists === 'list' && colCountry,
    lastPlayed: platformOpts.enableLastPlayed && (viewArtists === 'grid' || (viewArtists === 'list' && colLastPlayed)),
    genre: viewArtists === 'list' && colGenre,
    userRating: platformOpts.enableUserRating && (viewArtists === 'grid' || (viewArtists === 'list' && colUserRating)),
    isFavourite:
      platformOpts.enableIsFavourite && (viewArtists === 'grid' || (viewArtists === 'list' && colIsFavourite)),
  };
  const actualSortArtists = allowedSort[sortArtists] ? sortArtists : 'title';
  const actualOrderArtists = allowedSort[sortArtists] ? orderArtists : 'asc';

  const haveGotAllArtists = useSelector(({ appModel }) => appModel[`haveGotAll${variant}`]);
  const rawArtists = useSelector(({ appModel }) => appModel[`all${variant}`]);
  const sortedArtists = useMemo(() => {
    if (!haveGotAllArtists || !rawArtists) return null;
    const filtered = rawArtists.filter(
      (artist) => artist.libraryId === currentLibraryId && !artist.error404 && !artist.isExtra
    );
    return sortList({
      entries: filtered,
      options: actualSortArtists,
      direction: actualOrderArtists,
      ...sortOptions,
    });
  }, [haveGotAllArtists, rawArtists, currentLibraryId, actualSortArtists, actualOrderArtists, sortOptions]);

  const setViewArtists = (viewArtists) => {
    dispatch.sessionModel.setSessionState({
      [`view${variant}`]: viewArtists,
    });
  };

  const setSortArtists = (sortArtists, orderArtists) => {
    dispatch.sessionModel.setSessionState({
      [`sort${variant}`]: sortArtists,
      ...(orderArtists !== undefined && { [`order${variant}`]: orderArtists }),
    });
  };

  const setOrderArtists = (orderArtists) => {
    dispatch.sessionModel.setSessionState({
      [`sort${variant}`]: actualSortArtists,
      [`order${variant}`]: orderArtists,
    });
  };

  const setColumnVisibility = (columnKey, columnValue) => {
    dispatch.sessionModel.setSessionState({
      [columnKey]: columnValue,
    });
  };

  useEffect(() => {
    if (variant === 'Artists') {
      bridge.getAllArtists();
    } else if (variant === 'AlbumArtists') {
      bridge.getAllAlbumArtists();
    }
    // Re-run once the server connection / library is (re)established during a cold start, so a mount
    // that happened before boot finished (or during a connection fallback) still loads its data.
  }, [variant, serverBaseUrl, currentLibraryId]);

  return {
    viewArtists,
    sortArtists: actualSortArtists,
    orderArtists: actualOrderArtists,

    gridOptions: {
      userRating: platformOpts.enableUserRating && gridUserRating,
      isFavourite: platformOpts.enableIsFavourite && gridIsFavourite,
    },

    colOptions: {
      country: platformOpts.enableCountry && colCountry,
      genre: colGenre,
      addedAt: platformOpts.enableAddedAt && colAddedAt,
      lastPlayed: platformOpts.enableLastPlayed && colLastPlayed,
      userRating: platformOpts.enableUserRating && colUserRating,
      isFavourite: platformOpts.enableIsFavourite && colIsFavourite,
    },

    setViewArtists,
    setSortArtists,
    setOrderArtists,
    setColumnVisibility,

    sortedArtists,
  };
};

export default useGetArtistArray;
