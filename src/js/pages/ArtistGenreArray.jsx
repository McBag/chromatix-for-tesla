// ======================================================================
// IMPORTS
// ======================================================================

import GenericTagArray from './GenericTagArray';

// ======================================================================
// COMPONENT
// ======================================================================

const ArtistGenreArray = () => {
  return (
    <GenericTagArray
      collectionKey="ArtistGenres"
      pageTitle="Artist Genres"
      singularName="Artist Genre"
      variant="artistGenres"
    />
  );
};

// ======================================================================
// EXPORT
// ======================================================================

export default ArtistGenreArray;
