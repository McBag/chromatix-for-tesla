import { useMemo, useRef } from 'react';

import { ActionToggle, ActionWrap, Loading, TitleHeading, ViewGrid, ViewList } from 'js/components';
import { useGetAlbumArray } from 'js/hooks';
import { ALBUM_VIEW_LIMIT } from 'js/services/bridge';

const shuffle = (entries) => {
  const list = [...entries];
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
};

const RandomAlbums = () => {
  const {
    viewAlbums,
    sortAlbums,
    orderAlbums,
    gridOptions,
    colOptions,
    setViewAlbums,
    sortedAlbums: sourceAlbums,
  } = useGetAlbumArray({ skipSort: true, mode: 'random' });

  const shuffleKeyRef = useRef('');
  const shuffledRef = useRef(null);
  const sortedAlbums = useMemo(() => {
    if (!sourceAlbums) return sourceAlbums;
    const capped = sourceAlbums.slice(0, ALBUM_VIEW_LIMIT);
    const key = capped.map((album) => album.albumId).join('\0');
    if (shuffledRef.current && shuffleKeyRef.current === key) return shuffledRef.current;
    const next = shuffle(capped);
    shuffleKeyRef.current = key;
    shuffledRef.current = next;
    return next;
  }, [sourceAlbums]);

  const isLoading = !sortedAlbums;
  const isEmptyList = !isLoading && sortedAlbums?.length === 0;
  const isGridView = !isLoading && !isEmptyList && viewAlbums === 'grid';
  const isListView = !isLoading && !isEmptyList && viewAlbums === 'list';

  const titleBlock = (
    <>
      <TitleHeading
        title="Random Albums"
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

export default RandomAlbums;
