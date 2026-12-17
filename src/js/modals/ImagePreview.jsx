// ======================================================================
// IMPORTS
// ======================================================================

import { useDispatch, useSelector } from 'react-redux';
import clsx from 'clsx';

import ModalWindow from 'js/components/ModalWindow/ModalWindow';

import style from './modals.module.scss';

// ======================================================================
// COMPONENT
// ======================================================================

const ImagePreview = () => {
  const dispatch = useDispatch();

  const currentModalData = useSelector((state) => state.dialogModel.currentModalData);

  if (!currentModalData?.src) return null;

  return (
    <ModalWindow variant="ImagePreview">
      <div className="u-hidden">
        <h1>Image preview</h1>
        <p>This is an expanded preview of a thumbnail image.</p>
      </div>

      <div className={style.imagePreview}>
        <img src={currentModalData.src} alt={currentModalData?.title} />
      </div>

      <button
        type="button"
        className={clsx(style.closeButton, style.closeButtonImagePreview)}
        onClick={() => dispatch.dialogModel.closeModal()}
      >
        <span className="u-hidden">Close</span>
      </button>
    </ModalWindow>
  );
};

// ======================================================================
// EXPORT
// ======================================================================

export default ImagePreview;
