// ======================================================================
// IMPORTS
// ======================================================================

import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDispatch, useSelector } from 'react-redux';
import { NavLink } from 'react-router-dom';
import clsx from 'clsx';

import { ArtworkImage, ContextMenuPlaylists, Icon } from 'js/components';
import { preloadRoutePage } from 'js/utils/routePreload';
import { useGetGlobalData, useKeyControl, useNavigationHistory } from 'js/hooks';
import * as bridge from 'js/services/bridge';
import platformFeatures from 'js/_config/platformFeatures';

import style from './SideBar.module.scss';

// ======================================================================
// COMPONENT
// ======================================================================

const makePrefetchHandlers = (prefetch) => ({
  onPointerEnter: prefetch,
  onPointerDown: prefetch,
  onFocus: prefetch,
});

const prefetchArtists = () => {
  bridge.getAllArtists();
};
const prefetchAlbumArtists = () => {
  preloadRoutePage('AlbumArtistArray');
  bridge.getAllAlbumArtists();
};
const prefetchAlbums = () => {
  bridge.getAllAlbums();
};
const prefetchRecentAlbums = () => {
  bridge.getRecentAlbums();
};
const prefetchRandomAlbums = () => {
  bridge.getRandomAlbums();
};
const prefetchFolders = () => {
  bridge.getFolderItems('root');
};
const prefetchPlaylists = () => {
  bridge.getAllPlaylists();
};
const prefetchArtistCollections = () => {
  preloadRoutePage('ArtistCollectionArray');
  bridge.getAllCollections();
};
const prefetchAlbumCollections = () => {
  preloadRoutePage('AlbumCollectionArray');
  bridge.getAllCollections();
};
const prefetchTag = (pageName, typeKey) => () => {
  preloadRoutePage(pageName);
  bridge.getAllTags(typeKey);
};

const SideBar = memo(() => {
  const dispatch = useDispatch();

  const { canGoBack, canGoForward, goBack, goForward } = useNavigationHistory();
  const { hasPlaylists, sortedPlaylists } = useGetGlobalData();

  const currentService = useSelector(({ appModel }) => appModel.currentService);
  const currentLibraryId = useSelector(({ sessionModel }) => sessionModel.currentLibrary?.libraryId);

  const menuShowIcons = useSelector(({ sessionModel }) => sessionModel.menuShowIcons);
  const menuShowSearch = useSelector(({ sessionModel }) => sessionModel.menuShowSearch);
  const menuShowAllPlaylists = useSelector(({ sessionModel }) => sessionModel.menuShowAllPlaylists);
  const menuShowAddPlaylist = useSelector(({ sessionModel }) => sessionModel.menuShowAddPlaylist);
  const menuShowSeparateBrowseSection = useSelector(({ sessionModel }) => sessionModel.menuShowSeparateBrowseSection);

  // Library section is always expanded (Tesla: no collapse — easier touch nav).
  const menuOpenBrowse = useSelector(({ sessionModel }) => sessionModel.menuOpenBrowse);
  const menuOpenPlaylists = useSelector(({ sessionModel }) => sessionModel.menuOpenPlaylists);

  const menuShowArtists = useSelector(({ sessionModel }) => sessionModel.menuShowArtists);
  const menuShowAlbumArtists = useSelector(({ sessionModel }) => sessionModel.menuShowAlbumArtists);
  const menuShowAlbums = useSelector(({ sessionModel }) => sessionModel.menuShowAlbums);
  const menuShowFolders = useSelector(({ sessionModel }) => sessionModel.menuShowFolders);
  const menuShowPlaylists = useSelector(({ sessionModel }) => sessionModel.menuShowPlaylists);
  const menuShowArtistCollections = useSelector(({ sessionModel }) => sessionModel.menuShowArtistCollections);
  const menuShowAlbumCollections = useSelector(({ sessionModel }) => sessionModel.menuShowAlbumCollections);
  const menuShowArtistGenres = useSelector(({ sessionModel }) => sessionModel.menuShowArtistGenres);
  const menuShowAlbumGenres = useSelector(({ sessionModel }) => sessionModel.menuShowAlbumGenres);
  const menuShowArtistStyles = useSelector(({ sessionModel }) => sessionModel.menuShowArtistStyles);
  const menuShowAlbumStyles = useSelector(({ sessionModel }) => sessionModel.menuShowAlbumStyles);
  const menuShowArtistMoods = useSelector(({ sessionModel }) => sessionModel.menuShowArtistMoods);
  const menuShowAlbumMoods = useSelector(({ sessionModel }) => sessionModel.menuShowAlbumMoods);
  const menuShowArtistTags = useSelector(({ sessionModel }) => sessionModel.menuShowArtistTags);
  const menuShowAlbumTags = useSelector(({ sessionModel }) => sessionModel.menuShowAlbumTags);

  // When Browse is not a separate section, its items sit under Library and stay visible.
  const browseIsOpen = menuShowSeparateBrowseSection ? menuOpenBrowse : true;

  const platformOpts = platformFeatures[currentService] || {};

  const libraryIsVisible =
    (menuShowArtists && platformOpts.menuArtists) ||
    (menuShowAlbumArtists && platformOpts.menuAlbumArtists) ||
    (menuShowAlbums && platformOpts.menuAlbums) ||
    (menuShowFolders && platformOpts.menuFolders) ||
    (menuShowPlaylists && platformOpts.menuPlaylists);

  const browseIsVisible =
    (menuShowArtistCollections && platformOpts.menuArtistCollections) ||
    (menuShowAlbumCollections && platformOpts.menuAlbumCollections) ||
    (menuShowArtistGenres && platformOpts.menuArtistGenres) ||
    (menuShowAlbumGenres && platformOpts.menuAlbumGenres) ||
    (menuShowArtistMoods && platformOpts.menuArtistMoods) ||
    (menuShowAlbumMoods && platformOpts.menuAlbumMoods) ||
    (menuShowArtistStyles && platformOpts.menuArtistStyles) ||
    (menuShowAlbumStyles && platformOpts.menuAlbumStyles) ||
    (menuShowArtistTags && platformOpts.menuArtistTags) ||
    (menuShowAlbumTags && platformOpts.menuAlbumTags);

  const playlistsIsVisible = menuShowAllPlaylists && hasPlaylists;

  return (
    <>
      <div className={style.nav} data-allow-key-controls>
        <button type="button" className={style.prev} disabled={!canGoBack} onClick={goBack} aria-label="Back">
          <span className={style.navArea}>
            <Icon icon="PreviousIcon" cover stroke />
          </span>
        </button>
        <button type="button" className={style.next} disabled={!canGoForward} onClick={goForward} aria-label="Forward">
          <span className={style.navArea}>
            <Icon icon="NextIcon" cover stroke />
          </span>
        </button>
      </div>
      <div className={style.wrap} data-allow-key-controls>
        {menuShowSearch && <SearchField />}

        {(libraryIsVisible || (browseIsVisible && !menuShowSeparateBrowseSection)) && (
          <>
            <div className={style.labelStatic}>Library</div>
            {libraryIsVisible && (
              <>
                {menuShowArtists && platformOpts.menuArtists && (
                  <NavLink
                    className={style.link}
                    activeClassName={style.linkActive}
                    to={`/libraries/${currentLibraryId}/artists`}
                    draggable="false"
                    {...makePrefetchHandlers(prefetchArtists)}
                  >
                    {menuShowIcons && (
                      <span className={style.icon}>
                        <Icon icon="PeopleIcon" cover stroke />
                      </span>
                    )}
                    Artists
                  </NavLink>
                )}
                {menuShowAlbumArtists && platformOpts.menuAlbumArtists && (
                  <NavLink
                    className={style.link}
                    activeClassName={style.linkActive}
                    to={`/libraries/${currentLibraryId}/album-artists`}
                    draggable="false"
                    {...makePrefetchHandlers(prefetchAlbumArtists)}
                  >
                    {menuShowIcons && (
                      <span className={style.icon}>
                        <Icon icon="PersonSquareIcon" cover stroke />
                      </span>
                    )}
                    Album Artists
                  </NavLink>
                )}
                {menuShowAlbums && platformOpts.menuAlbums && (
                  <NavLink
                    className={style.link}
                    activeClassName={style.linkActive}
                    to={`/libraries/${currentLibraryId}/albums`}
                    draggable="false"
                    {...makePrefetchHandlers(prefetchAlbums)}
                  >
                    {menuShowIcons && (
                      <span className={style.icon}>
                        <Icon icon="PlayCircleIcon" cover stroke />
                      </span>
                    )}
                    Albums
                  </NavLink>
                )}
                {menuShowAlbums && platformOpts.menuAlbums && (
                  <NavLink
                    className={style.link}
                    activeClassName={style.linkActive}
                    to={`/libraries/${currentLibraryId}/recently-added`}
                    draggable="false"
                    {...makePrefetchHandlers(prefetchRecentAlbums)}
                  >
                    {menuShowIcons && (
                      <span className={style.icon}>
                        <Icon icon="ClockRewindIcon" cover stroke />
                      </span>
                    )}
                    Recently Added
                  </NavLink>
                )}
                {menuShowAlbums && platformOpts.menuAlbums && (
                  <NavLink
                    className={style.link}
                    activeClassName={style.linkActive}
                    to={`/libraries/${currentLibraryId}/random-albums`}
                    draggable="false"
                    {...makePrefetchHandlers(prefetchRandomAlbums)}
                  >
                    {menuShowIcons && (
                      <span className={style.icon}>
                        <Icon icon="DiscIcon" cover stroke />
                      </span>
                    )}
                    Random Albums
                  </NavLink>
                )}
                {menuShowFolders && platformOpts.menuFolders && (
                  <NavLink
                    className={style.link}
                    activeClassName={style.linkActive}
                    to={`/libraries/${currentLibraryId}/folders`}
                    draggable="false"
                    {...makePrefetchHandlers(prefetchFolders)}
                  >
                    {menuShowIcons && (
                      <span className={style.icon}>
                        <Icon icon="FolderIcon" cover stroke />
                      </span>
                    )}
                    Folders
                  </NavLink>
                )}
                {menuShowPlaylists && platformOpts.menuPlaylists && (
                  <NavLink
                    className={style.link}
                    activeClassName={style.linkActive}
                    to={`/libraries/${currentLibraryId}/playlists`}
                    exact={menuOpenPlaylists}
                    draggable="false"
                    {...makePrefetchHandlers(prefetchPlaylists)}
                  >
                    {menuShowIcons && (
                      <span className={style.icon}>
                        <Icon icon="MusicNoteDoubleIcon" cover stroke />
                      </span>
                    )}
                    Playlists
                  </NavLink>
                )}
              </>
            )}
          </>
        )}

        {browseIsVisible && (
          <>
            {menuShowSeparateBrowseSection && (
              <button
                type="button"
                className={style.label}
                onClick={() => {
                  dispatch.sessionModel.setSessionState({ menuOpenBrowse: !menuOpenBrowse });
                }}
              >
                Browse
                <span className={style.labelIcon}>
                  {browseIsOpen ? (
                    <Icon icon="ArrowDownIcon" cover stroke strokeWidth={1.4} />
                  ) : (
                    <Icon icon="ArrowRightIcon" cover stroke strokeWidth={1.4} />
                  )}
                </span>
              </button>
            )}
            {browseIsOpen && (
              <>
                {menuShowArtistCollections && platformOpts.menuArtistCollections && (
                  <NavLink
                    className={style.link}
                    activeClassName={style.linkActive}
                    to={`/libraries/${currentLibraryId}/artist-collections`}
                    draggable="false"
                    {...makePrefetchHandlers(prefetchArtistCollections)}
                  >
                    {menuShowIcons && (
                      <span className={style.icon}>
                        <Icon icon="ArtistCollectionsIcon" cover stroke />
                      </span>
                    )}
                    Artist Collections
                  </NavLink>
                )}
                {menuShowAlbumCollections && platformOpts.menuAlbumCollections && (
                  <NavLink
                    className={style.link}
                    activeClassName={style.linkActive}
                    to={`/libraries/${currentLibraryId}/album-collections`}
                    draggable="false"
                    {...makePrefetchHandlers(prefetchAlbumCollections)}
                  >
                    {menuShowIcons && (
                      <span className={style.icon}>
                        <Icon icon="AlbumCollectionsIcon" cover stroke />
                      </span>
                    )}
                    Album Collections
                  </NavLink>
                )}
                {menuShowArtistGenres && platformOpts.menuArtistGenres && (
                  <NavLink
                    className={style.link}
                    activeClassName={style.linkActive}
                    to={`/libraries/${currentLibraryId}/artist-genres`}
                    draggable="false"
                    {...makePrefetchHandlers(prefetchTag('ArtistGenreArray', 'ArtistGenres'))}
                  >
                    {menuShowIcons && (
                      <span className={style.icon}>
                        <Icon icon="ArtistGenresIcon" cover stroke />
                      </span>
                    )}
                    Artist Genres
                  </NavLink>
                )}
                {menuShowAlbumGenres && platformOpts.menuAlbumGenres && (
                  <NavLink
                    className={style.link}
                    activeClassName={style.linkActive}
                    to={`/libraries/${currentLibraryId}/album-genres`}
                    draggable="false"
                    {...makePrefetchHandlers(prefetchTag('AlbumGenreArray', 'AlbumGenres'))}
                  >
                    {menuShowIcons && (
                      <span className={style.icon}>
                        <Icon icon="AlbumGenresIcon" cover stroke />
                      </span>
                    )}
                    Album Genres
                  </NavLink>
                )}
                {menuShowArtistMoods && platformOpts.menuArtistMoods && (
                  <NavLink
                    className={style.link}
                    activeClassName={style.linkActive}
                    to={`/libraries/${currentLibraryId}/artist-moods`}
                    draggable="false"
                    {...makePrefetchHandlers(prefetchTag('ArtistMoodArray', 'ArtistMoods'))}
                  >
                    {menuShowIcons && (
                      <span className={style.icon}>
                        <Icon icon="ArtistMoodsIcon" cover stroke />
                      </span>
                    )}
                    Artist Moods
                  </NavLink>
                )}
                {menuShowAlbumMoods && platformOpts.menuAlbumMoods && (
                  <NavLink
                    className={style.link}
                    activeClassName={style.linkActive}
                    to={`/libraries/${currentLibraryId}/album-moods`}
                    draggable="false"
                    {...makePrefetchHandlers(prefetchTag('AlbumMoodArray', 'AlbumMoods'))}
                  >
                    {menuShowIcons && (
                      <span className={style.icon}>
                        <Icon icon="AlbumMoodsIcon" cover stroke />
                      </span>
                    )}
                    Album Moods
                  </NavLink>
                )}
                {menuShowArtistStyles && platformOpts.menuArtistStyles && (
                  <NavLink
                    className={style.link}
                    activeClassName={style.linkActive}
                    to={`/libraries/${currentLibraryId}/artist-styles`}
                    draggable="false"
                    {...makePrefetchHandlers(prefetchTag('ArtistStyleArray', 'ArtistStyles'))}
                  >
                    {menuShowIcons && (
                      <span className={style.icon}>
                        <Icon icon="ArtistStylesIcon" cover stroke />
                      </span>
                    )}
                    Artist Styles
                  </NavLink>
                )}
                {menuShowAlbumStyles && platformOpts.menuAlbumStyles && (
                  <NavLink
                    className={style.link}
                    activeClassName={style.linkActive}
                    to={`/libraries/${currentLibraryId}/album-styles`}
                    draggable="false"
                    {...makePrefetchHandlers(prefetchTag('AlbumStyleArray', 'AlbumStyles'))}
                  >
                    {menuShowIcons && (
                      <span className={style.icon}>
                        <Icon icon="AlbumStylesIcon" cover stroke />
                      </span>
                    )}
                    Album Styles
                  </NavLink>
                )}
                {menuShowArtistTags && platformOpts.menuArtistTags && (
                  <NavLink
                    className={style.link}
                    activeClassName={style.linkActive}
                    to={`/libraries/${currentLibraryId}/artist-tags`}
                    draggable="false"
                    {...makePrefetchHandlers(prefetchTag('ArtistTagArray', 'ArtistTags'))}
                  >
                    {menuShowIcons && (
                      <span className={style.icon}>
                        <Icon icon="ArtistTagsIcon" cover stroke />
                      </span>
                    )}
                    Artist Tags
                  </NavLink>
                )}
                {menuShowAlbumTags && platformOpts.menuAlbumTags && (
                  <NavLink
                    className={style.link}
                    activeClassName={style.linkActive}
                    to={`/libraries/${currentLibraryId}/album-tags`}
                    draggable="false"
                    {...makePrefetchHandlers(prefetchTag('AlbumTagArray', 'AlbumTags'))}
                  >
                    {menuShowIcons && (
                      <span className={style.icon}>
                        <Icon icon="AlbumTagsIcon" cover stroke />
                      </span>
                    )}
                    Album Tags
                  </NavLink>
                )}
              </>
            )}
          </>
        )}

        {playlistsIsVisible && (
          <>
            <button
              type="button"
              className={style.label}
              onClick={() => {
                dispatch.sessionModel.setSessionState({ menuOpenPlaylists: !menuOpenPlaylists });
              }}
            >
              Playlists
              <span className={style.labelIcon}>
                {menuOpenPlaylists ? (
                  <Icon icon="ArrowDownIcon" cover stroke strokeWidth={1.4} />
                ) : (
                  <Icon icon="ArrowRightIcon" cover stroke strokeWidth={1.4} />
                )}
              </span>
            </button>
            {menuOpenPlaylists && (
              <>
                {menuShowAddPlaylist && (
                  <button
                    type="button"
                    className={style.link}
                    draggable="false"
                    onClick={() => dispatch.dialogModel.showModal('PlaylistAdd')}
                  >
                    {menuShowIcons && (
                      <span className={style.icon}>
                        <Icon icon="PlusCircleIcon" cover stroke />
                      </span>
                    )}
                    New Playlist
                  </button>
                )}
                {sortedPlaylists.map((playlist) => (
                  <SidebarPlaylistLink key={playlist.playlistId} playlist={playlist} menuShowIcons={menuShowIcons} />
                ))}
              </>
            )}
          </>
        )}
      </div>
    </>
  );
});

const SidebarPlaylistLink = ({ playlist, menuShowIcons }) => {
  const handlePrefetch = () => {
    preloadRoutePage('PlaylistDetail');
    if (playlist.libraryId && playlist.playlistId) {
      bridge.getPlaylistTracks(playlist.libraryId, playlist.playlistId);
    }
  };
  return (
    <ContextMenuPlaylists
      playlist={{ playlistId: playlist.playlistId, playlistTitle: playlist.title, link: playlist.link }}
    >
      <NavLink
        className={style.link}
        activeClassName={style.linkActive}
        to={playlist.link}
        draggable="false"
        {...makePrefetchHandlers(handlePrefetch)}
      >
        {menuShowIcons && (
          <span className={style.icon}>
            <Icon icon="PlaylistIcon" cover stroke />
          </span>
        )}
        {playlist.title}
      </NavLink>
    </ContextMenuPlaylists>
  );
};

const SearchField = () => {
  const dispatch = useDispatch();

  const searchInputRef = useRef(null);
  const searchResultsRef = useRef(null);
  const clearButtonRef = useRef(null);

  const [searchValue, setSearchValue] = useState('');
  const [debouncedSearchValue, setDebouncedSearchValue] = useState(searchValue);
  const [searchResultsVisible, setSearchResultsVisible] = useState(false);

  const searchResults = useSelector(({ appModel }) => appModel.searchResults);
  const currentLibrary = useSelector(({ sessionModel }) => sessionModel.currentLibrary);

  const { libraryId } = currentLibrary;

  const focusOnInput = () => {
    searchInputRef.current?.focus();
    searchInputRef.current?.setSelectionRange(searchInputRef.current.value.length, searchInputRef.current.value.length);
  };

  // Focus first search result on enter
  useKeyControl('Enter', () => {
    if (document.activeElement === searchInputRef.current) {
      setSearchResultsVisible(true);
      setTimeout(function () {
        const firstLink = searchResultsRef.current?.querySelector('a');
        if (firstLink) {
          firstLink.focus();
        }
      }, 10);
    }
  });

  // Focus search input with keyboard shortcut
  useKeyControl('Command+F', focusOnInput, true);
  useKeyControl('Command+K', focusOnInput, true);

  // Blur search input on escape
  useKeyControl('Escape', () => {
    setSearchResultsVisible(false);
    searchInputRef.current?.blur();
  });

  // Clear search value when library changes
  useEffect(() => {
    setSearchValue('');
  }, [libraryId]);

  // Handle search value changes, with a debounce
  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedSearchValue(searchValue);
    }, 180);

    return () => {
      clearTimeout(handler);
    };
  }, [searchValue]);

  // Submit search value when the debounced value changes
  useEffect(() => {
    if (debouncedSearchValue && debouncedSearchValue.length > 1) {
      bridge.searchLibrary(debouncedSearchValue);
      if (!searchResultsVisible) {
        setSearchResultsVisible(true);
      }
    } else {
      if (searchResultsVisible) {
        setSearchResultsVisible(false);
      }
      if (searchResults) {
        dispatch.appModel.setAppState({ searchResults: null });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearchValue]);

  const searchWrapRef = useRef(null);
  const [popoverPos, setPopoverPos] = useState(null);

  useLayoutEffect(() => {
    if (!searchResultsVisible || !searchWrapRef.current) return;
    const updatePos = () => {
      const rect = searchWrapRef.current?.getBoundingClientRect();
      if (rect) {
        const pad = 8;
        const popoverWidth = Math.min(searchResultsRef.current?.offsetWidth || 360, window.innerWidth - pad * 2);
        const maxLeft = Math.max(pad, window.innerWidth - popoverWidth - pad);
        const left = Math.max(pad, Math.min(Math.round(rect.right + 26), maxLeft));
        const top = Math.max(42, Math.min(Math.round(rect.top), Math.max(42, window.innerHeight - 140)));
        setPopoverPos({ left, top });
      }
    };
    updatePos();
    window.addEventListener('resize', updatePos);
    return () => window.removeEventListener('resize', updatePos);
  }, [searchResultsVisible]);

  useEffect(() => {
    if (!searchResultsVisible) return;
    const onPointerDown = (event) => {
      const target = event.target;
      if (
        searchWrapRef.current?.contains(target) ||
        searchResultsRef.current?.contains(target) ||
        clearButtonRef.current?.contains(target)
      ) {
        return;
      }
      setSearchResultsVisible(false);
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setSearchResultsVisible(false);
        focusOnInput();
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchResultsVisible]);

  return (
    <div ref={searchWrapRef} className={style.search} role="search">
      <div className={style.searchInput}>
        <input
          ref={searchInputRef}
          type="text"
          name="Search"
          placeholder="Search"
          value={searchValue}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck="false"
          onChange={(event) => setSearchValue(event.target.value)}
          onFocus={() => {
            if (searchValue && debouncedSearchValue && debouncedSearchValue.length > 1 && !searchResultsVisible) {
              setSearchResultsVisible(true);
            }
          }}
        />
        <div className={style.searchIcon}>
          <Icon icon="SearchIcon" cover stroke />
        </div>
        {searchValue && (
          <button
            type="button"
            ref={clearButtonRef}
            className={style.crossIcon}
            onClick={() => {
              setSearchValue('');
              setTimeout(function () {
                focusOnInput();
              }, 20);
            }}
          >
            <span>
              <Icon icon="CrossSmallIcon" cover stroke />
            </span>
          </button>
        )}
      </div>
      {searchResultsVisible &&
        popoverPos &&
        createPortal(
          <div
            ref={searchResultsRef}
            className={style.searchPopover}
            style={{ position: 'fixed', left: popoverPos.left, top: popoverPos.top }}
          >
            <SearchResults setSearchResultsVisible={setSearchResultsVisible} />
          </div>,
          document.body
        )}
    </div>
  );
};

const SearchResults = ({ setSearchResultsVisible }) => {
  const dispatch = useDispatch();

  const searchResults = useSelector(({ appModel }) => appModel.searchResults);
  const optionCircularArtistImages = useSelector(({ sessionModel }) => sessionModel.optionCircularArtistImages);

  if (!searchResults) {
    return <div className={style.searchLoading}>Loading…</div>;
  }

  if (searchResults.length === 0) {
    return <div className={style.searchNoResults}>No results found</div>;
  }

  return (
    <div className={style.searchResults}>
      {searchResults.map((result, index) => {
        return (
          <NavLink
            key={index}
            className={style.searchEntry}
            to={result.link}
            onClick={() => {
              setSearchResultsVisible(false);
              if (result.type === 'track') {
                dispatch.appModel.setAppState({ scrollToTrack: result.trackId });
              }
            }}
            draggable="false"
          >
            <div className={style.searchTypeIcon}>
              <Icon icon={result.icon} cover stroke />
            </div>
            <div
              className={clsx(style.searchThumb, {
                [style.searchThumbCircle]: result.type === 'artist' && optionCircularArtistImages,
              })}
            >
              <ArtworkImage src={result.thumbSm} alt={result.title} loading="lazy" decoding="async" />
            </div>
            <div>
              <div className={style.searchTitle}>{result.title}</div>
              <div className={style.searchType}>{result.type}</div>
            </div>
          </NavLink>
        );
      })}
    </div>
  );
};

// ======================================================================
// EXPORT
// ======================================================================

export default SideBar;
