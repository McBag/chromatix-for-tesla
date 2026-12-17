// ======================================================================
// IMPORTS
// ======================================================================

import GenericTagItems from './GenericTagItems';

// ======================================================================
// COMPONENT
// ======================================================================

const ArtistGenreItems = () => {
  return (
    <GenericTagItems
      collectionFilter="genreId"
      collectionKey="ArtistGenres"
      itemsKey="ArtistGenreItems"
      singularName="Artist"
      variant="artists"
    />
  );
};

// ======================================================================
// EXPORT
// ======================================================================

export default ArtistGenreItems;
