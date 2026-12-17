// ======================================================================
// IMPORTS
// ======================================================================

import GenericTagItems from './GenericTagItems';

// ======================================================================
// COMPONENT
// ======================================================================

const ArtistStyleItems = () => {
  return (
    <GenericTagItems
      collectionFilter="styleId"
      collectionKey="ArtistStyles"
      itemsKey="ArtistStyleItems"
      singularName="Artist"
      variant="artists"
    />
  );
};

// ======================================================================
// EXPORT
// ======================================================================

export default ArtistStyleItems;
