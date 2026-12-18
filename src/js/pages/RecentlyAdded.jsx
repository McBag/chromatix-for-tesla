import { useMemo } from 'react';

import { ActionToggle, ActionWrap, Loading, TitleHeading, ViewGrid, ViewList } from 'js/components';
import { useGetAlbumArray } from 'js/hooks';
import { ALBUM_VIEW_LIMIT } from 'js/services/bridge';

const RecentlyAdded = () => {
  const {
    viewAlbums,
    sortAlbums,
    orderAlbums,
    gridOptions,
    colOptions,
    setViewAlbums,
    sortedAlbums: sourceAlbums,
  } = useGetAlbumArray({ skipSort: true, mode: 'recent' });

  const sortedAlbums = useMemo(() => {
    if (!sourceAlbums) return sourceAlbums;
    return [...sourceAlbums].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0)).slice(0, ALBUM_VIEW_LIMIT);
  }, [sourceAlbums]);

  const isLoading = !sortedAlbums;
  const isEmptyList = !isLoading && sortedAlbums?.length === 0;
  const isGridView = !isLoading && !isEmptyList && viewAlbums === 'grid';
  const isListView = !isLoading && !isEmptyList && viewAlbums === 'list';

  const titleBlock = (
    <>
      <TitleHeading
        title="Recently Added"
        subtitle={sortedAlbums ? `${sortedAlbums.length} albums` : <>&nbsp;</>}
        padding={!isListView && !isGridView}
      />
      <ActionWrap padding={true} inset={isListView || isGridView}>
        <ActionToggle
          value={viewAlbums}
          options={[
            { value: 'grid', label: 'Grid view' },
            { value: 'list', label: 'List view' },
          ]}
          setter={setViewAlbums}
          icon={viewAlbums === 'grid' ? 'GridIcon' : 'ListIcon'}
        />
      </ActionWrap>
    </>
  );

  return (
    <>
      {(isLoading || isEmptyList) && titleBlock}
      {isLoading && <Loading forceVisible inline showOffline />}
      {isGridView && (
        <ViewGrid
          variant="albums"
          entries={sortedAlbums}
          showFavs={gridOptions.isFavourite}
          showRatings={gridOptions.userRating}
        >
          {titleBlock}
        </ViewGrid>
      )}
      {isListView && (
        <ViewList
          variant="albums"
          entries={sortedAlbums}
          sortKey={sortAlbums}
          orderKey={orderAlbums}
          colOptions={colOptions}
        >
          {titleBlock}
        </ViewList>
      )}
      {isEmptyList && <Loading forceVisible inline showOffline />}
    </>
  );
};

export default RecentlyAdded;
