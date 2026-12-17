// ======================================================================
// IMPORTS
// ======================================================================

import { useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import * as Dialog from '@radix-ui/react-dialog';

import { Button, FormInput } from 'js/components';
import ModalWindow from 'js/components/ModalWindow/ModalWindow';
import * as bridge from 'js/services/bridge';
import { validateEntityName } from 'js/utils';
import style from './modals.module.scss';

// ======================================================================
// COMPONENT
// ======================================================================

const CollectionAdd = () => {
  const dispatch = useDispatch();
  const currentModalData = useSelector(({ dialogModel }) => dialogModel.currentModalData);
  const allArtistCollections = useSelector(({ appModel }) => appModel.allArtistCollections);
  const allAlbumCollections = useSelector(({ appModel }) => appModel.allAlbumCollections);
  const [title, setTitle] = useState('');
  const [loading, setLoading] = useState(false);

  const allCollections = currentModalData?.type === 'artist' ? allArtistCollections : allAlbumCollections;
  const existingTitles = (allCollections || []).map((collection) => collection.title);
  const validationError = validateEntityName(title, existingTitles);

  const handleSubmit = async () => {
    if (validationError) return;
    setLoading(true);
    dispatch.appModel.showBlocker();
    try {
      await bridge.createCollection({
        title: title.trim(),
        type: currentModalData.type,
        itemIds: [currentModalData.itemId],
      });
      dispatch.dialogModel.closeModal();
    } catch (error) {
      console.error(error);
      dispatch.appModel.addNotification({
        title: 'Could not create collection',
        description: 'Nothing was saved. Check the server and try again.',
      });
    } finally {
      setLoading(false);
      dispatch.appModel.hideBlocker();
    }
  };

  return (
    <ModalWindow variant="playlist">
      <Dialog.Title asChild>
        <h1 className={style.title}>New Collection</h1>
      </Dialog.Title>

      <Dialog.Description asChild>
        <div className={style.body}>
          <FormInput
            size="large"
            color="secondary"
            type="text"
            placeholder="Collection title"
            value={title}
            autoFocus
            maxLength={128}
            disabled={loading}
            onChange={setTitle}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSubmit();
            }}
            error={title.trim() && validationError ? validationError : undefined}
          />
        </div>
      </Dialog.Description>

      <div className={style.buttons}>
        <Button onClick={handleSubmit} size="small" color="mono" disabled={!!validationError} loading={loading}>
          Create Collection
        </Button>
        <Button onClick={() => dispatch.dialogModel.closeModal()} size="small" color="onSecondary" disabled={loading}>
          Cancel
        </Button>
      </div>
    </ModalWindow>
  );
};

// ======================================================================
// EXPORT
// ======================================================================

export default CollectionAdd;
