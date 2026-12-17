// ======================================================================
// IMPORTS
// ======================================================================

import { Suspense } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import { lazyWithPreload } from 'js/utils/lazyWithPreload';

const ModalWrap = lazyWithPreload(() => import('js/components/ModalWrap/ModalWrap'));

const modals = {
  Alert: lazyWithPreload(() => import('js/modals/Alert')),
  CollectionAdd: lazyWithPreload(() => import('js/modals/CollectionAdd')),
  CollectionEdit: lazyWithPreload(() => import('js/modals/CollectionEdit')),
  Confirmation: lazyWithPreload(() => import('js/modals/Confirmation')),
  ImagePreview: lazyWithPreload(() => import('js/modals/ImagePreview')),
  PlaylistAdd: lazyWithPreload(() => import('js/modals/PlaylistAdd')),
  PlaylistEdit: lazyWithPreload(() => import('js/modals/PlaylistEdit')),
  ReleaseNotes: lazyWithPreload(() => import('js/modals/ReleaseNotes')),
};

// ======================================================================
// COMPONENT
// ======================================================================

const Modals = () => {
  const dispatch = useDispatch();
  const alertQueue = useSelector(({ dialogModel }) => dialogModel.alertQueue);
  const currentConfirmData = useSelector(({ dialogModel }) => dialogModel.currentConfirmData);
  const currentModal = useSelector(({ dialogModel }) => dialogModel.currentModal);

  const getComponent = () => {
    // alert
    if (alertQueue.length > 0) {
      return modals.Alert;
    }
    // confirm
    else if (currentConfirmData) {
      return modals.Confirmation;
    }
    // modal
    else if (currentModal && modals[currentModal]) {
      return modals[currentModal];
    }
    // default
    return null;
  };

  const closeCurrentModal = () => {
    // alert
    if (alertQueue.length > 0) {
      dispatch.dialogModel.closeAlert();
    }
    // confirm
    else if (currentConfirmData) {
      dispatch.dialogModel.closeConfirm();
    }
    // modal
    else {
      dispatch.dialogModel.closeModal();
    }
  };

  const ActualComponent = getComponent();

  if (ActualComponent) {
    return (
      <Suspense fallback={null}>
        <ModalWrap close={closeCurrentModal}>
          <ActualComponent />
        </ModalWrap>
      </Suspense>
    );
  } else {
    return null;
  }
};

// ======================================================================
// EXPORT
// ======================================================================

export default Modals;
