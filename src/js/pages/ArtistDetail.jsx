// ======================================================================
// IMPORTS
// ======================================================================

import { useDispatch, useSelector } from 'react-redux';
import { useParams } from 'react-router-dom';

import {
  Favourite,
  ActionMenu,
  ActionSort,
  ViewGrid,
  ViewList,
  Loading,
  StarRating,
  TitleHeading,
} from 'js/components';
import ActionSelect from 'js/components/ActionSelect/ActionSelect';
import { useContextMenuArtists, useGetArtistDetail } from 'js/hooks';
import { sameEntityId } from 'js/utils';
import platformFeatures from 'js/_config/platformFeatures';

// ======================================================================
// COMPONENT
// ======================================================================

const ArtistDetail = ({ pageVariant = 'Artists' }) => {
  const { libraryId, artistId } = useParams();

  const dispatch = useDispatch();

  const currentService = useSelector(({ appModel }) => appModel.currentService);
  const platformOpts = platformFeatures[currentService] || {};

  const switchToTrackViewOnArtistPlay = useSelector(({ sessionModel }) => sessionModel.switchToTrackViewOnArtistPlay);

  const isLoaded = useSelector(
    ({ sessionModel }) =>
      sessionModel.playingVariant === 'artists' && sameEntityId(sessionModel.playingArtistId, artistId)
  );
  const isPlaying = useSelector(
    ({ playerModel, sessionModel }) =>
      sessionModel.playingVariant === 'artists' &&
      sameEntityId(sessionModel.playingArtistId, artistId) &&
      playerModel.playerPlaying
  );

  const {
    artistInfo,
    artistThumb,
    artistThumbMedium,
    artistName,
    artistCountry,
    artistGenre,
    artistRating,
    artistIsFavourite,

    gridOptions,
    colOptions,
    colTrackOptions,

    sortedArtistAlbums,
    sortedArtistRelated,
    sortedArtistAppearances,

    sortedAllReleasesAndAppearances,
    sortedArtistTracks,
    sortedArtistTracksOrder,

    artistAlbumsGroupByType,

    artistReleasesTotal,
    artistTracksTotal,

    viewArtistAlbums,
    sortArtistAlbums,
    orderArtistAlbums,

    sortArtistTracks,
    orderArtistTracks,

    setViewArtistAlbums,
    setSortArtistAlbums,
    setOrderArtistAlbums,
    setColumnVisibility,
  } = useGetArtistDetail({
    variant: pageVariant,
    libraryId,
    artistId,
  });

  if (!artistInfo) {
    return <Loading forceVisible inline showOffline />;
  }

  if (artistInfo?.error404) {
    return <TitleHeading title="Artist not found" />;
  }

  const doPlay = (isShuffle) => {
    dispatch.playerModel.playerLoadArtist({
      artistId,
      artistName,
      isShuffle,
      playingOrder: sortedArtistTracksOrder,
      trackIndex: sortedArtistTracksOrder ? sortedArtistTracksOrder[0] : 0,
    });

    // Optionally switch to track view when playing
    if (switchToTrackViewOnArtistPlay && viewArtistAlbums !== 'track') {
      dispatch.appModel.setAppState({ scrollToPlaying: true });
      setViewArtistAlbums('track');
    }

    // // Scroll to playing track, if possible
    // else if (viewArtistAlbums === 'track') {
    //   dispatch.appModel.setAppState({ scrollToPlaying: true });
    // }
  };

  // Render primary albums immediately without blocking on slow secondary sections (related/appearances).
  // Only keep the inline loader while no releases have arrived yet and at least one release section is still in flight.
  const hasAnyReleases = sortedAllReleasesAndAppearances.length > 0;
  const allReleaseSectionsSettled = Boolean(sortedArtistAlbums && sortedArtistRelated && sortedArtistAppearances);
  const isLoadingReleases = !artistInfo || (!hasAnyReleases && !allReleaseSectionsSettled);

  // Track view only depends on artistInfo + tracks; never block it on album/related/appearance requests.
  const isLoadingTracks = !artistInfo || !sortedArtistTracks;
  const isLoading = viewArtistAlbums === 'track' ? isLoadingTracks : isLoadingReleases;

  // Check if views are genuinely empty once their required data has settled
  const isEmptyReleases = !isLoadingReleases && !hasAnyReleases;
  const isEmptyTracks = !isLoadingTracks && sortedArtistTracks?.length === 0;

  const isGridView = !isLoadingReleases && !isEmptyReleases && viewArtistAlbums === 'grid';
  const isListView = !isLoadingReleases && !isEmptyReleases && viewArtistAlbums === 'list';
  const isTrackView = !isLoadingTracks && !isEmptyTracks && viewArtistAlbums === 'track';

  // Play/Shuffle works immediately once releases are present (playerLoadArtist fetches tracks on demand if needed).
  const canPlayArtist = Boolean(sortedArtistTracks ? sortedArtistTracks.length > 0 : hasAnyReleases);

  const titleBlock = (
    <Title
      artistAlbumsGroupByType={artistAlbumsGroupByType}
      artistCountry={artistCountry}
      artistGenre={artistGenre}
      artistId={artistId}
      artistIsFavourite={artistIsFavourite}
      artistName={artistName}
      artistRating={artistRating}
      artistReleasesTotal={artistReleasesTotal}
      artistThumb={artistThumb}
      artistThumbMedium={artistThumbMedium}
      artistTracksTotal={artistTracksTotal}
      canPlayArtist={canPlayArtist}
      colOptions={isTrackView ? colTrackOptions : colOptions}
      doPlay={doPlay}
      gridOptions={gridOptions}
      isGridView={isGridView}
      isListView={isListView}
      isLoaded={isLoaded}
      isLoadingReleases={isLoadingReleases}
      isPlaying={isPlaying}
      isTrackView={isTrackView}
      libraryId={libraryId}
      orderArtistAlbums={orderArtistAlbums}
      platformOpts={platformOpts}
      setColumnVisibility={setColumnVisibility}
      setOrderArtistAlbums={setOrderArtistAlbums}
      setSortArtistAlbums={setSortArtistAlbums}
      setViewArtistAlbums={setViewArtistAlbums}
      sortArtistAlbums={sortArtistAlbums}
      viewArtistAlbums={viewArtistAlbums}
    />
  );

  return (
    <>
      {(isLoading ||
        (viewArtistAlbums !== 'track' && isEmptyReleases) ||
        (viewArtistAlbums === 'track' && isEmptyTracks)) &&
        titleBlock}
      {isLoading && <Loading forceVisible inline showOffline />}

      {isGridView && (
        <ViewGrid
          variant="artistAlbums"
          {...(artistAlbumsGroupByType ? { groupBy: 'albumGroup' } : { groupBy: 'releaseGroup' })}
          entries={sortedAllReleasesAndAppearances}
          showArtist={gridOptions.artist}
          showReleaseDate={gridOptions.releaseDate}
          showFavs={gridOptions.isFavourite}
          showRatings={gridOptions.userRating}
        >
          {titleBlock}
        </ViewGrid>
      )}

      {isListView && (
        <ViewList
          variant="artistAlbums"
          {...(artistAlbumsGroupByType ? { groupBy: 'albumGroup' } : { groupBy: 'releaseGroup' })}
          entries={sortedAllReleasesAndAppearances}
          sortKey={sortArtistAlbums}
          orderKey={orderArtistAlbums}
          colOptions={colOptions}
        >
          {titleBlock}
        </ViewList>
      )}

      {isTrackView && (
        <ViewList
          variant="artistTracks"
          // groupBy="albumGroup"
          artistId={artistId}
          artistName={artistName}
          entries={sortedArtistTracks}
          playingOrder={sortedArtistTracksOrder}
          sortKey={sortArtistTracks}
          orderKey={orderArtistTracks}
          colOptions={colTrackOptions}
        >
          {titleBlock}
        </ViewList>
      )}
    </>
  );
};

const Title = ({
  artistAlbumsGroupByType,
  artistCountry,
  artistGenre,
  artistId,
  artistIsFavourite,
  artistName,
  artistRating,
  artistReleasesTotal,
  artistThumb,
  artistThumbMedium,
  artistTracksTotal,
  canPlayArtist,
  colOptions,
  doPlay,
  gridOptions,
  isGridView,
  isListView,
  isLoaded,
  isLoadingReleases,
  isPlaying,
  isTrackView,
  libraryId,
  orderArtistAlbums,
  platformOpts,
  setColumnVisibility,
  setOrderArtistAlbums,
  setSortArtistAlbums,
  setViewArtistAlbums,
  sortArtistAlbums,
  viewArtistAlbums,
}) => {
  const optionCircularArtistImages = useSelector(({ sessionModel }) => sessionModel.optionCircularArtistImages);

  const contextEntries = useContextMenuArtists({ artistId, title: artistName }, { showPlay: false });

  let subtitle = <>&nbsp;</>;
  // Track view count
  if (isTrackView && artistTracksTotal) {
    subtitle = artistTracksTotal + ' Track' + (artistTracksTotal > 1 ? 's' : '');
  }
  // Album view count
  else if (!isLoadingReleases) {
    subtitle = artistReleasesTotal + ' Release' + (artistReleasesTotal !== 1 ? 's' : '');
  }

  return (
    <TitleHeading
      key={libraryId + '-' + artistId}
      thumb={artistThumb}
      thumbExpand={artistThumbMedium}
      circleThumb={optionCircularArtistImages}
      title={artistName}
      subtitle={subtitle}
      padding={!isGridView && !isListView && !isTrackView}
      detail={
        <>
          {[
            platformOpts.enableIsFavourite && (
              <Favourite
                key="favourite"
                variant="title"
                type="artist"
                itemId={artistId}
                isFavourite={artistIsFavourite}
                editable
              />
            ),
            artistCountry,
            artistGenre,
            platformOpts.enableUserRating && (
              <StarRating
                key="rating"
                variant="title"
                type="artist"
                ratingKey={artistId}
                rating={artistRating}
                editable
              />
            ),
          ]
            .filter(Boolean)
            .reduce((acc, item, index) => {
              if (index === 0) return [item];

              // Check if the first item is a Favourite component
              const firstItem = acc[0];
              const isFirstItemFavourite = firstItem?.key === 'favourite';
              const separator =
                index === 1 && isFirstItemFavourite ? (
                  <span key={`sep-${index}`}>&nbsp; </span>
                ) : (
                  <span
                    key={`sep-${index}`}
                    style={{
                      paddingInline: 2,
                    }}
                  >
                    {' '}
                    •{' '}
                  </span>
                );

              return [...acc, separator, item];
            }, [])}
        </>
      }
      optionsMenu={
        <>
          <div className="actionIconWrap">
            <ActionSelect
              variant="Large"
              value={viewArtistAlbums}
              options={[
                { value: 'grid', label: 'Grid view' },
                { value: 'list', label: 'List view' },
                { value: 'track', label: 'Track view' },
              ]}
              setter={setViewArtistAlbums}
              icon={
                viewArtistAlbums === 'grid'
                  ? 'GridIcon'
                  : viewArtistAlbums === 'list'
                    ? 'ListIcon'
                    : 'MusicNoteSingleIcon'
              }
            />
            {viewArtistAlbums === 'grid' && (
              <>
                <ActionSort
                  variant="Large"
                  sortValue={sortArtistAlbums}
                  orderValue={orderArtistAlbums}
                  options={[
                    { value: 'title', label: 'Alphabetical' },
                    // { value: 'artist', label: 'Artist' },
                    // { value: 'artist-asc-releaseDate-asc', label: 'Artist, oldest release first' },
                    // { value: 'artist-asc-releaseDate-desc', label: 'Artist, newest release first' },
                    ...(platformOpts?.enableAddedAt ? [{ value: 'addedAt', label: 'Date added' }] : []),
                    ...(platformOpts?.enableLastPlayed ? [{ value: 'lastPlayed', label: 'Date played' }] : []),
                    { value: 'releaseDate', label: 'Date released' },
                    ...(platformOpts?.enableIsFavourite ? [{ value: 'isFavourite', label: 'Favourites' }] : []),
                    ...(platformOpts?.enableUserRating ? [{ value: 'userRating', label: 'Rating' }] : []),
                  ]}
                  setSort={setSortArtistAlbums}
                  setOrder={setOrderArtistAlbums}
                />
                <ActionMenu
                  variant="Large"
                  label="Options"
                  icon="CogIcon"
                  setter={setColumnVisibility}
                  entries={[
                    {
                      variant: 'checkbox',
                      label: 'Show artists',
                      attr: 'gridArtistAlbumsArtist',
                      checked: gridOptions.artist,
                    },
                    {
                      variant: 'checkbox',
                      label: 'Show release dates',
                      attr: 'gridArtistAlbumsReleaseDate',
                      checked: gridOptions.releaseDate,
                    },
                    ...(platformOpts?.enableIsFavourite
                      ? [
                          {
                            variant: 'checkbox',
                            label: 'Show favourites',
                            attr: 'gridArtistAlbumsIsFavourite',
                            checked: gridOptions.isFavourite,
                          },
                        ]
                      : []),
                    ...(platformOpts?.enableUserRating
                      ? [
                          {
                            variant: 'checkbox',
                            label: 'Show star ratings',
                            attr: 'gridArtistAlbumsUserRating',
                            checked: gridOptions.userRating,
                          },
                        ]
                      : []),
                    {
                      variant: 'divider',
                    },
                    {
                      variant: 'checkbox',
                      label: 'Group by type',
                      attr: 'artistAlbumsGroupByType',
                      checked: artistAlbumsGroupByType,
                    },
                    {
                      variant: 'divider',
                    },
                    {
                      variant: 'checkbox',
                      label: 'Circular artist images',
                      attr: 'optionCircularArtistImages',
                      checked: optionCircularArtistImages,
                    },
                  ]}
                />
              </>
            )}
            {viewArtistAlbums === 'list' && (
              <ActionMenu
                variant="Large"
                label="Options"
                icon="CogIcon"
                setter={setColumnVisibility}
                entries={[
                  {
                    variant: 'checkbox',
                    label: 'Title',
                    disabled: true,
                    checked: true,
                  },
                  {
                    variant: 'checkbox',
                    label: 'Genre',
                    attr: 'colArtistAlbumsGenre',
                    checked: colOptions.genre,
                  },
                  {
                    variant: 'checkbox',
                    label: 'Released',
                    attr: 'colArtistAlbumsReleaseDate',
                    checked: colOptions.releaseDate,
                  },
                  ...(platformOpts?.enableAddedAt
                    ? [
                        {
                          variant: 'checkbox',
                          label: 'Added',
                          attr: 'colArtistAlbumsAddedAt',
                          checked: colOptions.addedAt,
                        },
                      ]
                    : []),
                  ...(platformOpts?.enableLastPlayed
                    ? [
                        {
                          variant: 'checkbox',
                          label: 'Last played',
                          attr: 'colArtistAlbumsLastPlayed',
                          checked: colOptions.lastPlayed,
                        },
                      ]
                    : []),
                  ...(platformOpts?.enableIsFavourite
                    ? [
                        {
                          variant: 'checkbox',
                          label: 'Favourite',
                          attr: 'colArtistAlbumsIsFavourite',
                          checked: colOptions.isFavourite,
                        },
                      ]
                    : []),
                  ...(platformOpts?.enableUserRating
                    ? [
                        {
                          variant: 'checkbox',
                          label: 'Rating',
                          attr: 'colArtistAlbumsUserRating',
                          checked: colOptions.userRating,
                        },
                      ]
                    : []),
                  {
                    variant: 'divider',
                  },
                  {
                    variant: 'checkbox',
                    label: 'Group by type',
                    attr: 'artistAlbumsGroupByType',
                    checked: artistAlbumsGroupByType,
                  },
                  {
                    variant: 'divider',
                  },
                  {
                    variant: 'checkbox',
                    label: 'Circular artist images',
                    attr: 'optionCircularArtistImages',
                    checked: optionCircularArtistImages,
                  },
                ]}
              />
            )}
            {viewArtistAlbums === 'track' && (
              <ActionMenu
                variant="Large"
                label="Options"
                icon="CogIcon"
                setter={setColumnVisibility}
                entries={[
                  {
                    variant: 'checkbox',
                    label: 'Artwork',
                    attr: 'colArtistTracksArtwork',
                    checked: colOptions.artwork,
                  },
                  {
                    variant: 'checkbox',
                    label: 'Title',
                    disabled: true,
                    checked: true,
                  },
                  {
                    variant: 'checkbox',
                    label: 'Artist',
                    attr: 'colArtistTracksArtist',
                    checked: colOptions.artist,
                  },
                  {
                    variant: 'checkbox',
                    label: 'Album',
                    attr: 'colArtistTracksAlbum',
                    checked: colOptions.album,
                  },
                  {
                    variant: 'checkbox',
                    label: 'Released',
                    attr: 'colArtistTracksReleaseDate',
                    checked: colOptions.releaseDate,
                  },
                  {
                    variant: 'checkbox',
                    label: 'Audio codec',
                    attr: 'colArtistTracksCodec',
                    checked: colOptions.codec,
                  },
                  {
                    variant: 'checkbox',
                    label: 'Bitrate',
                    attr: 'colArtistTracksBitrate',
                    checked: colOptions.bitrate,
                  },
                  {
                    variant: 'checkbox',
                    label: 'Duration',
                    attr: 'colArtistTracksDuration',
                    checked: colOptions.duration,
                  },
                  ...(platformOpts?.enableIsFavourite
                    ? [
                        {
                          variant: 'checkbox',
                          label: 'Favourite',
                          attr: 'colArtistTracksIsFavourite',
                          checked: colOptions.isFavourite,
                        },
                      ]
                    : []),
                  ...(platformOpts?.enableUserRating
                    ? [
                        {
                          variant: 'checkbox',
                          label: 'Rating',
                          attr: 'colArtistTracksUserRating',
                          checked: colOptions.userRating,
                        },
                      ]
                    : []),
                  {
                    variant: 'divider',
                  },
                  {
                    variant: 'checkbox',
                    label: 'Circular artist images',
                    attr: 'optionCircularArtistImages',
                    checked: optionCircularArtistImages,
                  },
                ]}
              />
            )}
          </div>
          {platformOpts.menuArtistCollections && (
            <div className="actionIconWrap">
              <ActionMenu variant="Large" label="More" icon="EllipsisIcon" entries={contextEntries} />
            </div>
          )}
        </>
      }
      showPlay={true}
      isLoaded={isLoaded}
      isPlaying={isPlaying}
      handlePlay={canPlayArtist ? doPlay : null}
    />
  );
};

// ======================================================================
// EXPORT
// ======================================================================

export default ArtistDetail;
