// ======================================================================
// IMPORTS
// ======================================================================

import GenericTagArray from './GenericTagArray';

// ======================================================================
// COMPONENT
// ======================================================================

const AlbumGenreArray = () => {
  return (
    <GenericTagArray
      collectionKey="AlbumGenres"
      pageTitle="Album Genres"
      singularName="Album Genre"
      variant="albumGenres"
    />
  );
};

// ======================================================================
// EXPORT
// ======================================================================

export default AlbumGenreArray;
