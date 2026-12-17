// ======================================================================
// IMPORTS
// ======================================================================

import GenericTagArray from './GenericTagArray';

// ======================================================================
// COMPONENT
// ======================================================================

const ArtistTagArray = () => {
  return (
    <GenericTagArray
      collectionKey="ArtistTags"
      pageTitle="Artist Tags"
      singularName="Artist Tag"
      variant="artistTags"
    />
  );
};

// ======================================================================
// EXPORT
// ======================================================================

export default ArtistTagArray;
