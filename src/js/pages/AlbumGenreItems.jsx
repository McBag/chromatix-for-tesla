// ======================================================================
// IMPORTS
// ======================================================================

import GenericTagItems from './GenericTagItems';

// ======================================================================
// COMPONENT
// ======================================================================

const AlbumGenreItems = () => {
  return (
    <GenericTagItems
      collectionFilter="genreId"
      collectionKey="AlbumGenres"
      itemsKey="AlbumGenreItems"
      singularName="Album"
      variant="albums"
    />
  );
};

// ======================================================================
// EXPORT
// ======================================================================

export default AlbumGenreItems;
