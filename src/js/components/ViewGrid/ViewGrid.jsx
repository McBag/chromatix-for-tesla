// ======================================================================
// IMPORTS
// ======================================================================

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { NavLink, useHistory } from 'react-router-dom';
import { useDispatch, useSelector } from 'react-redux';
import { useVirtualizer } from '@tanstack/react-virtual';
import clsx from 'clsx';

import {
  ArtworkImage,
  ContextMenuAlbums,
  ContextMenuArtists,
  ContextMenuCollections,
  ContextMenuPlaylists,
  ContextMenuTracks,
  Favourite,
  Icon,
  StarRating,
} from 'js/components';
import { useScrollToTrack, useScrollToVirtualTrack, useWindowSize } from 'js/hooks';
import * as bridge from 'js/services/bridge';
import { preloadRoutePage } from 'js/utils/routePreload';
import { durationToStringMed, formatReleaseYear } from 'js/utils';
import platformFeatures from 'js/_config/platformFeatures';

import style from './ViewGrid.module.scss';

// ======================================================================
// OPTIONS
// ======================================================================

const isLocal = import.meta.env.VITE_ENV === 'local';

const virtualThreshold = !isLocal ? 36 : 20;

// ======================================================================
// COMPONENT
// ======================================================================

const ViewGrid = ({
  children,
  variant,
  groupBy,
  collectionId,
  folderId,
  entries,
  playingOrder,
  sortKey,
  showArtist = false,
  showDuration = false,
  showFavs = false,
  showRatings = false,
  showReleaseDate = false,
  showTotalItems = false,
  showTotalTracks = false,
  alphabetNav = false,
}) => {
  const currentService = useSelector(({ appModel }) => appModel.currentService);
  const platformOpts = platformFeatures[currentService] || {};
  if (!platformOpts.enableIsFavourite && showFavs) {
    showFavs = false;
  }
  if (!platformOpts.enableUserRating && showRatings) {
    showRatings = false;
  }

  const playerPlaying = useSelector(({ playerModel }) => playerModel.playerPlaying);

  const playingVariant = useSelector(({ sessionModel }) => sessionModel.playingVariant);
  const playingArtistId = useSelector(({ sessionModel }) => sessionModel.playingArtistId);
  const playingAlbumId = useSelector(({ sessionModel }) => sessionModel.playingAlbumId);
  const playingPlaylistId = useSelector(({ sessionModel }) => sessionModel.playingPlaylistId);
  const playingFolderId = useSelector(({ sessionModel }) => sessionModel.playingFolderId);

  // Only folder grids highlight individual tracks; avoid re-rendering artist/album/playlist grids on every track change.
  const playingFolderTrackId = useSelector(({ sessionModel }) =>
    variant === 'folders'
      ? sessionModel.playingTrackList?.[sessionModel.playingTrackKeys?.[sessionModel.playingTrackIndex]]?.trackId
      : null
  );

  const iconImage = lookupIcons[variant];

  const isCurrentlyLoaded = useCallback(
    (entryVariant, entryId) => {
      entryVariant = lookupType[entryVariant] || entryVariant;
      return (
        playingVariant === entryVariant &&
        ((entryVariant === 'artists' && playingArtistId === entryId) ||
          (entryVariant === 'albums' && playingAlbumId === entryId) ||
          (entryVariant === 'playlists' && playingPlaylistId === entryId) ||
          (entryVariant === 'folders' && playingFolderId === folderId && playingFolderTrackId === entryId))
      );
    },
    [
      folderId,
      playingArtistId,
      playingAlbumId,
      playingFolderId,
      playingPlaylistId,
      playingVariant,
      playingFolderTrackId,
    ]
  );

  const entriesWithTrackNumbers = useMemo(() => {
    if (!entries) return null;
    let trackNumber = 0;
    return entries.map((entry) => {
      if (entry.kind === 'track') {
        trackNumber++;
      }
      return {
        ...entry,
        trackNumber: trackNumber - 1, // Adjust to zero-based index
      };
    });
  }, [entries]);

  if (entriesWithTrackNumbers) {
    const ListBodyComponent = entries.length <= virtualThreshold || groupBy ? ListBodyStatic : ListBodyVirtual;

    return (
      <div className={clsx(style.wrap, alphabetNav && style.wrapAlphabetNav)}>
        <ListBodyComponent
          alphabetNav={alphabetNav}
          entries={entriesWithTrackNumbers}
          collectionId={collectionId}
          folderId={folderId}
          groupBy={groupBy}
          iconImage={iconImage}
          isCurrentlyLoaded={isCurrentlyLoaded}
          playerPlaying={playerPlaying}
          playingOrder={playingOrder}
          sortKey={sortKey}
          showArtist={showArtist}
          showDuration={showDuration}
          showFavs={showFavs}
          showRatings={showRatings}
          showReleaseDate={showReleaseDate}
          showTotalItems={showTotalItems}
          showTotalTracks={showTotalTracks}
          titleBlock={children}
          variant={variant}
        />
      </div>
    );
  }
};

// ======================================================================
// LIST BODY - STATIC
// ======================================================================

const ListBodyStatic = ({
  entries,
  collectionId,
  folderId,
  groupBy,
  iconImage,
  isCurrentlyLoaded,
  playerPlaying,
  playingOrder,
  sortKey,
  showArtist,
  showDuration,
  showFavs,
  showRatings,
  showReleaseDate,
  showTotalItems,
  showTotalTracks,
  titleBlock,
  variant,
}) => {
  useScrollToTrack();

  useEffect(() => {
    const onScrollToIndex = (event) => {
      const index = event.detail?.index;
      if (index == null) return;
      document.querySelector(`[data-entry-index="${index}"]`)?.scrollIntoView({ block: 'start', behavior: 'auto' });
    };

    window.addEventListener('chromatix-scroll-to-index', onScrollToIndex);
    return () => window.removeEventListener('chromatix-scroll-to-index', onScrollToIndex);
  }, []);

  // If items are grouped, we need to add a group row before each group
  const entriesWithGroups = !groupBy
    ? entries
    : entries.reduce((acc, entry) => {
        if (entry[groupBy] && acc[acc.length - 1]?.[groupBy] !== entry[groupBy]) {
          acc.push({ kind: 'group', groupName: entry[groupBy] });
        }
        acc.push(entry);
        return acc;
      }, []);

  const currentLibraryId = useSelector(({ sessionModel }) => sessionModel.currentLibrary?.libraryId);
  const optionCircularArtistImages = useSelector(({ sessionModel }) => sessionModel.optionCircularArtistImages);

  return (
    <div id="scrollable" className={clsx(style.scrollableOuter, style.scrollableOuterStatic)}>
      <div id="scrollable-inner" className={style.scrollableInner}>
        {titleBlock}

        {(() => {
          let entryIndexCounter = 0;

          return entriesWithGroups.map((entry, index) => {
            const entryKey = getEntryKey(entry, index);

            if (entry.kind === 'group') {
              return <GroupRow key={index} entry={entry} />;
            }

            const entryIndex = entryIndexCounter++;

            return (
              <ListEntry
                key={variant + '-' + entryKey}
                variant={variant}
                collectionId={collectionId}
                iconImage={iconImage}
                folderId={folderId}
                playingOrder={playingOrder}
                sortKey={sortKey}
                showArtist={showArtist}
                showDuration={showDuration}
                showFavs={showFavs}
                showRatings={showRatings}
                showReleaseDate={showReleaseDate}
                showTotalItems={showTotalItems}
                showTotalTracks={showTotalTracks}
                isCurrentlyLoaded={isCurrentlyLoaded(variant, entryKey)}
                isCurrentlyPlaying={playerPlaying}
                entryIndex={entryIndex}
                currentLibraryId={currentLibraryId}
                optionCircularArtistImages={optionCircularArtistImages}
                {...entry}
              />
            );
          });
        })()}
      </div>
    </div>
  );
};

// ======================================================================
// LIST BODY - VIRTUAL
// ======================================================================

// Config
const tableHeadHeight = 204;
// const groupHeightFirst = 45;
// const groupHeightGeneral = 94;
const fixedElementCount = 1; // 1 for the header

const ListBodyVirtual = ({
  alphabetNav,
  entries,
  collectionId,
  folderId,
  iconImage,
  isCurrentlyLoaded,
  playerPlaying,
  playingOrder,
  showArtist,
  showDuration,
  showFavs,
  showRatings,
  showReleaseDate,
  showTotalItems,
  showTotalTracks,
  sortKey,
  titleBlock,
  variant,
}) => {
  // Element refs
  const innerRef = useRef(null);
  const outerRef = useRef(null);
  const measureRef = useRef(null);
  const isInLayoutEffectRef = useRef(false);

  const contentWidth = useSelector(({ appModel }) => appModel.contentWidth);
  const contentBreakpoint = useSelector(({ appModel }) => appModel.contentBreakpoint);
  const currentLibraryId = useSelector(({ sessionModel }) => sessionModel.currentLibrary?.libraryId);
  const optionCircularArtistImages = useSelector(({ sessionModel }) => sessionModel.optionCircularArtistImages);

  const initialDimensions = useMemo(
    () => {
      if (!contentWidth || contentWidth <= 0) {
        return { columnCount: 0, columnHeight: 0 };
      }
      const padLeft = contentWidth >= 800 ? 30 : contentWidth >= 540 ? 20 : 10;
      const padRight = alphabetNav ? 36 : padLeft;
      const innerWidth = contentWidth - padLeft - padRight;
      return (
        calculateDimensions(
          variant,
          iconImage,
          showArtist,
          showDuration,
          showRatings,
          showReleaseDate,
          showTotalItems,
          showTotalTracks,
          contentWidth,
          innerWidth
        ) || { columnCount: 0, columnHeight: 0 }
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const [dimensions, setDimensions] = useState(initialDimensions);
  const numColumns = dimensions.columnCount;
  const rowHeight = dimensions.columnHeight;
  const { windowHeight } = useWindowSize();
  const queueIsVisible = useSelector(({ sessionModel }) => sessionModel.queueIsVisible);

  const totalItems = entries.length;

  // Measure container synchronously before paint and observe resizes directly
  // so fullscreen/maximize transitions never paint stale column counts or 1-column flashes.
  useLayoutEffect(() => {
    const outerEl = outerRef.current;
    const innerEl = innerRef.current;
    if (!outerEl || !innerEl) return;

    const updateDimensions = (sync = false) => {
      const outerWidth = outerEl.clientWidth;
      const innerWidth = innerEl.clientWidth;
      const next = calculateDimensions(
        variant,
        iconImage,
        showArtist,
        showDuration,
        showRatings,
        showReleaseDate,
        showTotalItems,
        showTotalTracks,
        outerWidth,
        innerWidth
      );
      if (!next) return;

      const applyUpdate = () => {
        setDimensions((prev) =>
          prev.columnCount === next.columnCount && prev.columnHeight === next.columnHeight ? prev : next
        );
      };

      if (sync && !isInLayoutEffectRef.current) {
        try {
          flushSync(applyUpdate);
        } catch {
          applyUpdate();
        }
      } else {
        applyUpdate();
      }
    };

    isInLayoutEffectRef.current = true;
    updateDimensions(false);
    isInLayoutEffectRef.current = false;

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => {
        updateDimensions(true);
      });
      observer.observe(outerEl);
      observer.observe(innerEl);
      return () => observer.disconnect();
    }

    const onResize = () => updateDimensions(false);
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, [
    variant,
    iconImage,
    showArtist,
    showDuration,
    showRatings,
    showReleaseDate,
    showTotalItems,
    showTotalTracks,
    queueIsVisible,
    contentBreakpoint,
    alphabetNav,
  ]);

  // Calculate number of rows needed given total items and columns
  const numRows = numColumns ? Math.ceil(totalItems / numColumns) : 0;

  // Helper to determine row heights
  const estimateSize = useCallback(
    (index) => {
      if (index === 0) {
        return tableHeadHeight;
      } else {
        return rowHeight;
      }
    },
    [rowHeight]
  );

  // Helper to determine the header height
  const measureElement = useCallback((element) => {
    if (!innerRef.current) return tableHeadHeight;
    const innerTop = innerRef.current.getBoundingClientRect().top;
    const elementTop = element.getBoundingClientRect().top;
    return Math.round(elementTop - innerTop);
  }, []);

  // Setup the virtualizer
  const rowVirtualizer = useVirtualizer({
    count: numRows + fixedElementCount,
    getScrollElement: () => outerRef.current,
    overscan: 2,
    estimateSize,
    measureElement,
  });

  const setMeasureNode = useCallback(
    (node) => {
      measureRef.current = node;
      rowVirtualizer.measureElement(node);
    },
    [rowVirtualizer]
  );

  // Re-measure cached row offsets synchronously whenever row height or column count changes
  const prevRowDimensionsRef = useRef({ columnCount: numColumns, columnHeight: rowHeight });
  useLayoutEffect(() => {
    const prev = prevRowDimensionsRef.current;
    if (prev.columnCount !== numColumns || prev.columnHeight !== rowHeight) {
      prevRowDimensionsRef.current = { columnCount: numColumns, columnHeight: rowHeight };
      rowVirtualizer.measure();
      if (measureRef.current) {
        rowVirtualizer.measureElement(measureRef.current);
      }
    }
  }, [numColumns, rowHeight, rowVirtualizer]);

  // Scroll to a specific track, when required
  const scrollToVirtualTrack = useCallback(
    (index) => {
      if (!numColumns || !rowHeight) return;
      const rowIndex = Math.floor(index / numColumns) + 0.5;
      const scrollOffset = tableHeadHeight + rowIndex * rowHeight - (windowHeight - 100) / 2;
      rowVirtualizer.scrollToOffset(scrollOffset, {
        align: 'start',
        behavior: 'auto',
      });

      // Note: using "scrollToIndex" would be better, but it is broken - it prevents me from scrolling the page.
      // It seems to clash with the use of "ref={rowVirtualizer.measureElement}" for some reason.

      // rowVirtualizer.scrollToIndex(index, {
      //   align: 'center',
      //   behavior: 'auto',
      // });
    },
    [rowVirtualizer, windowHeight, numColumns, rowHeight]
  );
  useScrollToVirtualTrack(entries, scrollToVirtualTrack);

  const scrollToEntryIndex = useCallback(
    (index) => {
      if (!numColumns || !rowHeight) return;
      // scrollToIndex fights measureElement and then blocks page scrolling.
      const contentRow = Math.floor(index / numColumns);
      const scrollOffset = tableHeadHeight + contentRow * rowHeight;
      rowVirtualizer.scrollToOffset(scrollOffset, {
        align: 'start',
        behavior: 'auto',
      });
    },
    [rowVirtualizer, numColumns, rowHeight]
  );

  useEffect(() => {
    const onScrollToIndex = (event) => {
      const index = event.detail?.index;
      if (index == null) return;
      scrollToEntryIndex(index);
    };

    window.addEventListener('chromatix-scroll-to-index', onScrollToIndex);
    return () => window.removeEventListener('chromatix-scroll-to-index', onScrollToIndex);
  }, [scrollToEntryIndex]);

  return (
    <div ref={outerRef} id="scrollable" className={clsx(style.scrollableOuter, style.scrollableOuterVirtual)}>
      <div
        ref={innerRef}
        id="scrollable-inner"
        className={clsx(style.scrollableInner, style.scrollableInnerVirtual)}
        style={{
          height: `${rowVirtualizer.getTotalSize()}px`,
        }}
      >
        {rowVirtualizer.getVirtualItems().map((virtualEntry, index) => {
          if (index === 0) {
            // Note - adding contentBreakpoint to the key is a hacky workaround to force a re-render if content breakpoint changes
            return (
              <React.Fragment key={'title-' + contentBreakpoint}>
                {titleBlock}
                <div
                  key={'title-' + contentBreakpoint}
                  id="measure"
                  className={style.measure}
                  data-index={index}
                  ref={setMeasureNode}
                ></div>
              </React.Fragment>
            );
          } else if (numColumns > 0 && rowHeight > 0) {
            const items = [];

            const rowIndex = virtualEntry.index - fixedElementCount;
            const startIndex = rowIndex * numColumns;
            const endIndex = Math.min(startIndex + numColumns, totalItems);

            for (let i = startIndex; i < endIndex; i++) {
              const entry = entries[i];

              // Determine the entry key
              const entryKey = getEntryKey(entry, virtualEntry.index);

              // Catch missing entries
              if (!entry) {
                return null;
              }

              items.push(
                <ListEntry
                  key={variant + '-' + entryKey}
                  variant={variant}
                  collectionId={collectionId}
                  iconImage={iconImage}
                  folderId={folderId}
                  playingOrder={playingOrder}
                  currentLibraryId={currentLibraryId}
                  optionCircularArtistImages={optionCircularArtistImages}
                  sortKey={sortKey}
                  showArtist={showArtist}
                  showDuration={showDuration}
                  showFavs={showFavs}
                  showRatings={showRatings}
                  showReleaseDate={showReleaseDate}
                  showTotalItems={showTotalItems}
                  showTotalTracks={showTotalTracks}
                  isCurrentlyLoaded={isCurrentlyLoaded(variant, entryKey)}
                  isCurrentlyPlaying={playerPlaying}
                  entryIndex={i}
                  {...entry}
                />
              );
            }

            return (
              <VirtualRow key={virtualEntry.index} virtualEntry={virtualEntry} numColumns={numColumns}>
                {items}
              </VirtualRow>
            );
          } else {
            return null;
          }
        })}
      </div>
    </div>
  );
};

// Helper to determine the number of columns based on container width
// Note: This function must match the grid layout defined in the CSS.
export const calculateDimensions = (
  variant,
  iconImage,
  showArtist,
  showDuration,
  showRatings,
  showReleaseDate,
  showTotalItems,
  showTotalTracks,
  outerWidth,
  innerWidth
) => {
  if (!outerWidth || !innerWidth || outerWidth <= 0 || innerWidth <= 0) {
    return null;
  }

  let minColumnWidth = 140;
  if (outerWidth >= 860) {
    minColumnWidth = 180;
  } else if (outerWidth >= 620) {
    minColumnWidth = 160;
  }
  const isWide = outerWidth >= 540;
  const colGap = isWide ? 10 : 0;
  const rowGap = isWide ? 20 : 10;

  // This is how auto-fill with minmax() calculates columns:
  // Find how many minimum-width columns (plus gaps) fit
  const columnCount = Math.max(1, Math.floor((innerWidth + colGap) / (minColumnWidth + colGap)));

  // In CSS grid, the remaining space is evenly distributed (1fr)
  // Calculate the actual column width after distribution
  const usableWidth = Math.max(0, innerWidth - colGap * (columnCount - 1));
  const columnWidth = Math.floor(usableWidth / columnCount);

  // Calculate column height, based on variant
  const isSquareCard = !iconImage || variant === 'folders';
  const imageHeight = isSquareCard ? columnWidth : (columnWidth - 20) * 0.6 + 20;
  const titleHeight = 28.8;
  const subtitleLineHeight = 15.4;
  const subtitleLines =
    variant === 'folders'
      ? showArtist
        ? 1
        : 0
      : ['albums', 'artistAlbums'].includes(variant)
        ? (showArtist ? 1 : 0) + (showReleaseDate ? 1 : 0)
        : variant === 'playlists'
          ? (showTotalTracks ? 1 : 0) + (showDuration ? 1 : 0)
          : variant === 'collections'
            ? showTotalItems
              ? 1
              : 0
            : 0;
  const subtitleHeight = subtitleLines * subtitleLineHeight;
  const ratingHeight =
    showRatings && ['albums', 'artistAlbums', 'artists', 'playlists', 'collections'].includes(variant) ? 19 : 0;
  const columnHeight = Math.ceil(imageHeight + titleHeight + subtitleHeight + ratingHeight + rowGap);

  return {
    columnCount,
    columnHeight,
  };
};

// ======================================================================
// VIRTUAL ROW
// ======================================================================

const VirtualRow = ({ children, numColumns, virtualEntry }) => {
  return (
    <div
      className={style.virtualRow}
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        width: '100%',
        transform: `translateY(${virtualEntry.start}px)`,
        gridTemplateColumns: `repeat(${numColumns}, minmax(0, 1fr))`,
      }}
    >
      {children}
    </div>
  );
};

// ======================================================================
// GROUP ROW
// ======================================================================

const GroupRow = ({ entry }) => {
  return <div className={style.groupRow}>{entry.groupName}</div>;
};

// ======================================================================
// ENTRY
// ======================================================================

const ListEntry = React.memo(
  ({
    variant,
    trackNumber,
    thumbSm,
    title,
    albumId,
    albumLink,
    artist,
    artistId,
    artistLink,
    collectionId,
    folderId,
    iconImage,
    playlistId,
    playlistItemID,
    trackId,
    type,
    releaseDate,
    totalTracks,
    duration,
    totalItems,
    isFavourite,
    userRating,
    link,

    playingOrder,
    sortKey,
    showArtist,
    showDuration,
    showFavs,
    showRatings,
    showReleaseDate,
    showTotalItems,
    showTotalTracks,

    isCurrentlyLoaded,
    isCurrentlyPlaying,
    entryIndex,
    currentLibraryId,
    optionCircularArtistImages,
  }) => {
    const history = useHistory();
    const dispatch = useDispatch();

    const resolvedArtistLink =
      artistLink || (artistId && currentLibraryId ? `/libraries/${currentLibraryId}/artists/${artistId}` : null);

    const entryLink =
      link ||
      (variant === 'albums' && albumId && currentLibraryId
        ? `/libraries/${currentLibraryId}/albums/${albumId}`
        : variant === 'artists' && artistId && currentLibraryId
          ? `/libraries/${currentLibraryId}/artists/${artistId}`
          : null);

    // Play button handler
    const handlePlay = useCallback(
      (event) => {
        event.stopPropagation();
        if (isCurrentlyLoaded) {
          dispatch.playerModel.playerResume();
        } else {
          if (variant === 'artists') {
            dispatch.playerModel.playerLoadArtist({ artistId, artistName: artist });
          } else if (variant === 'albums' || variant === 'artistAlbums') {
            dispatch.playerModel.playerLoadAlbum({ albumId });
          } else if (variant === 'playlists') {
            dispatch.playerModel.playerLoadPlaylist({ playlistId });
          } else if (variant === 'folders') {
            // console.log(1111, trackNumber, folderId, playingOrder, sortKey);
            dispatch.playerModel.playerLoadTrackItem({
              playingVariant: 'folders',
              playingFolderId: folderId,
              playingOrder: sortKey ? playingOrder : null,
              playingTrackIndex: sortKey ? playingOrder[trackNumber] : trackNumber,
            });
          }
        }
      },
      [
        variant,
        trackNumber,
        artistId,
        artist,
        albumId,
        folderId,
        playlistId,
        playingOrder,
        sortKey,
        isCurrentlyLoaded,
        dispatch,
      ]
    );

    // Handle card click
    const handleCardClick = useCallback(
      (_event) => {
        if (entryLink) {
          history.push(entryLink);
        }
      },
      [entryLink, history]
    );

    // Start chunk + data fetch on pointer-down (60-120ms before click completes) without spamming on hover
    const handleCardPointerDown = useCallback(() => {
      if (!currentLibraryId) return;
      if ((variant === 'albums' || variant === 'artistAlbums') && albumId) {
        preloadRoutePage('AlbumDetail');
        bridge.getAlbumTracks(currentLibraryId, albumId);
      } else if (variant === 'playlists' && playlistId) {
        preloadRoutePage('PlaylistDetail');
        bridge.getPlaylistTracks(currentLibraryId, playlistId);
      } else if (variant === 'artists' && artistId) {
        bridge.getArtistDetails(currentLibraryId, artistId);
        bridge.getAllArtistAlbums(currentLibraryId, artistId);
      } else if (variant === 'collections' && collectionId && (type === 'artist' || type === 'album')) {
        const typeKey = type === 'artist' ? 'Artist' : 'Album';
        preloadRoutePage(`${typeKey}CollectionItems`);
        bridge.getCollectionItems(currentLibraryId, collectionId, typeKey);
      } else if (variant === 'folders' && entryLink?.includes('/folders/')) {
        const targetFolderId = entryLink.split('/folders/')[1];
        if (targetFolderId) bridge.getFolderItems(targetFolderId);
      } else if (TAG_PREFETCH_MAP[variant] && entryLink) {
        const tagId = entryLink.split('/').pop();
        if (tagId) {
          const [pageName, itemsKey] = TAG_PREFETCH_MAP[variant];
          preloadRoutePage(pageName);
          bridge.getTagItems(currentLibraryId, tagId, itemsKey);
        }
      }
    }, [variant, currentLibraryId, albumId, playlistId, artistId, collectionId, type, entryLink]);

    const handleQueue = useCallback(
      (event) => {
        event.stopPropagation();
        if (albumId) {
          dispatch.playerModel.addAlbumToQueue({ albumId });
        }
      },
      [albumId, dispatch]
    );

    // Handle card double click
    const handleCardDoubleClick = useCallback(
      (event) => {
        if (variant === 'folders' && trackId) {
          handlePlay(event);
        }
      },
      [variant, trackId, handlePlay]
    );

    // Handle enter key when card is focused
    const handleKeyDown = useCallback(
      (event) => {
        if (event.key === 'Enter') {
          if (variant === 'folders' && trackId) {
            handlePlay(event);
          } else {
            handleCardClick(event);
          }
        }
      },
      [variant, trackId, handlePlay, handleCardClick]
    );

    // Allow nested links without triggering parent link
    const handleLinkClick = useCallback((event) => {
      event.stopPropagation();
    }, []);

    // Pause button handler
    const handlePause = useCallback(
      (event) => {
        event.stopPropagation();
        dispatch.playerModel.playerPause();
      },
      [dispatch]
    );

    // Ratings
    const ratingKeyMap = {
      albums: albumId,
      artistAlbums: albumId,
      artists: artistId,
      playlists: playlistId,
      collections: collectionId,
    };
    const ratingKey = ratingKeyMap[variant] || null;

    // Icons
    const isIconCard = iconImage && !thumbSm && !trackId;
    const isSquareCard = !isIconCard || variant === 'folders';

    // Context menu is only applicable to artist, album, playlist, collection, and track cards
    const isArtist = variant === 'artists';
    const isAlbum = variant === 'albums' || variant === 'artistAlbums';
    const isPlaylist = variant === 'playlists';
    const isCollection = variant === 'collections';
    const isTrack = variant === 'folders' && !!trackId;

    const isCircle = isArtist && optionCircularArtistImages;

    const card = (
      <div
        id={variant === 'folders' && trackId ? trackId : null}
        data-entry-index={entryIndex >= 0 ? entryIndex : undefined}
        className={clsx(style.card, {
          [style.cardCurrent]: isCurrentlyLoaded,
          [style.cardLink]: entryLink,
          [style.cardAlbums]: variant === 'albums',
          [style.cardArtistAlbums]: variant === 'artistAlbums',
        })}
        onClick={handleCardClick}
        onPointerDown={handleCardPointerDown}
        onDoubleClick={handleCardDoubleClick}
        onKeyDown={handleKeyDown}
        tabIndex={0}
      >
        {/* Thumbnail */}
        <div className={style.thumbWrap}>
          <div
            className={clsx(style.thumb, {
              [style.thumbSquare]: isSquareCard,
              [style.thumbWithIcon]: isIconCard,
              [style.thumbCircle]: isCircle,
            })}
          >
            {/* Artwork */}
            <ArtworkImage src={thumbSm} alt={title} loading="lazy" decoding="async" />

            {/* Icon */}
            {isIconCard && (
              <div className={style.icon}>
                <Icon icon={iconImage} cover stroke strokeWidth={1.6} />
              </div>
            )}
          </div>

          {(variant === 'albums' || variant === 'artistAlbums') && (
            <div className={style.moreButtonWrap}>
              <button
                type="button"
                className={style.moreButton}
                onClick={handleQueue}
                tabIndex={-1}
                aria-label="Add album to queue"
              >
                <Icon icon="QueueIcon" cover stroke strokeWidth={1.4} />
              </button>
            </div>
          )}

          {/* Play / Pause Button */}
          {(variant === 'artists' ||
            variant === 'albums' ||
            variant === 'artistAlbums' ||
            variant === 'playlists' ||
            (variant === 'folders' && trackId)) && (
            <div className={style.controlButtonWrap}>
              {isCurrentlyLoaded && isCurrentlyPlaying && (
                <button type="button" className={style.pauseButton} onClick={handlePause} tabIndex={-1}>
                  <Icon icon="PauseFilledIcon" cover />
                </button>
              )}
              {!(isCurrentlyLoaded && isCurrentlyPlaying) && (
                <button type="button" className={style.playButton} onClick={handlePlay} tabIndex={-1}>
                  <Icon icon="PlayFilledIcon" cover />
                </button>
              )}
            </div>
          )}
        </div>

        {/* Body */}
        <div className={style.body}>
          {title && (
            <div className={clsx(style.title, 'text-trim')}>
              {showFavs && isFavourite && (
                <span className={style.favourite}>
                  <Favourite
                    variant="grid"
                    type={lookupType[variant] || variant}
                    itemId={ratingKey}
                    isFavourite={true}
                    editable
                  />
                </span>
              )}
              {title}
            </div>
          )}

          {showArtist && artist && !resolvedArtistLink && (
            <div className={clsx(style.subtitle, 'text-trim')}>{artist}</div>
          )}

          {showArtist && artist && resolvedArtistLink && (
            <NavLink
              className={clsx(style.subtitle, 'text-trim')}
              to={resolvedArtistLink}
              onClick={handleLinkClick}
              tabIndex={-1}
              draggable="false"
            >
              {artist}
            </NavLink>
          )}

          {showReleaseDate && releaseDate && (
            <div className={clsx(style.subtitle, 'text-trim')}>{formatReleaseYear(releaseDate)}</div>
          )}

          {showTotalTracks && (totalTracks || totalTracks === 0) && (
            <div className={clsx(style.subtitle, 'text-trim')}>
              {totalTracks} track{totalTracks !== 1 ? 's' : ''}
            </div>
          )}

          {showDuration && <div className={clsx(style.subtitle, 'text-trim')}>{durationToStringMed(duration)}</div>}

          {showTotalItems && (totalItems || totalItems === 0) && (
            <div className={clsx(style.subtitle, 'text-trim')}>
              {totalItems} {type === 'artist' ? 'Artist' : 'Album'}
              {totalItems !== 1 ? 's' : ''}
            </div>
          )}

          {showRatings && (
            // typeof userRating !== 'undefined' && userRating > 0 && (
            <div className={style.rating}>
              <StarRating
                variant="card"
                type={lookupType[variant] || variant}
                ratingKey={ratingKey}
                rating={userRating}
                editable
              />
            </div>
          )}
        </div>
      </div>
    );

    if (isArtist) {
      return <ContextMenuArtists artist={{ artistId, title, collectionId, link }}>{card}</ContextMenuArtists>;
    }

    if (isAlbum) {
      return (
        <ContextMenuAlbums
          album={{ albumId, title, artistId, artistLink, collectionId, link }}
          showArtist={variant !== 'artistAlbums'}
        >
          {card}
        </ContextMenuAlbums>
      );
    }

    if (isPlaylist) {
      return <ContextMenuPlaylists playlist={{ playlistId, playlistTitle: title, link }}>{card}</ContextMenuPlaylists>;
    }

    if (isCollection) {
      return (
        <ContextMenuCollections collection={{ collectionId, collectionTitle: title, collectionType: type, link }}>
          {card}
        </ContextMenuCollections>
      );
    }

    if (isTrack) {
      return (
        <ContextMenuTracks
          track={{ trackId, title, artistLink, albumLink, playlistItemID }}
          playlistId={null}
          showArtist={true}
          showAlbum={true}
        >
          {card}
        </ContextMenuTracks>
      );
    }

    return card;
  }
);

// ======================================================================
// HELPERS
// ======================================================================

const TAG_PREFETCH_MAP = {
  artistGenres: ['ArtistGenreItems', 'ArtistGenreItems'],
  albumGenres: ['AlbumGenreItems', 'AlbumGenreItems'],
  artistMoods: ['ArtistMoodItems', 'ArtistMoodItems'],
  albumMoods: ['AlbumMoodItems', 'AlbumMoodItems'],
  artistStyles: ['ArtistStyleItems', 'ArtistStyleItems'],
  albumStyles: ['AlbumStyleItems', 'AlbumStyleItems'],
  artistTags: ['ArtistTagItems', 'ArtistTagItems'],
  albumTags: ['AlbumTagItems', 'AlbumTagItems'],
};

const getEntryKey = (entry, fallback) => {
  const entryKey =
    // prioritise track id
    entry.trackId ||
    entry.folderId ||
    entry.collectionId ||
    entry.genreId ||
    entry.moodId ||
    entry.playlistId ||
    entry.styleId ||
    entry.tagId ||
    // lastly, use album / artist (as these may be present in the above variants)
    entry.albumId ||
    entry.artistId ||
    // fallback
    fallback;
  return entryKey;
};

const lookupType = {
  artistAlbums: 'albums',
};

const lookupIcons = {
  folders: 'FolderIcon',
  artistGenres: 'ArtistGenresIcon',
  artistMoods: 'ArtistMoodsIcon',
  artistStyles: 'ArtistStylesIcon',
  artistTags: 'ArtistTagsIcon',
  albumGenres: 'AlbumGenresIcon',
  albumMoods: 'AlbumMoodsIcon',
  albumStyles: 'AlbumStylesIcon',
  albumTags: 'AlbumTagsIcon',
};

// ======================================================================
// EXPORT
// ======================================================================

export default ViewGrid;
