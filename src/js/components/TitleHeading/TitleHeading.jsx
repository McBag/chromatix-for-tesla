// ======================================================================
// IMPORTS
// ======================================================================

import { useRef } from 'react';
import { useDispatch } from 'react-redux';
import clsx from 'clsx';

import { ArtworkImage, Icon, PlaybackButton } from 'js/components';
import { useNearTop } from 'js/hooks';

import style from './TitleHeading.module.scss';

// ======================================================================
// COMPONENT
// ======================================================================

const TitleHeading = ({
  title,
  subtitle,
  detail,
  thumb,
  thumbPlaceholder,
  thumbExpand,
  circleThumb = false,
  icon,
  showPlay,
  showQueue,
  optionsMenu,
  handlePlay,
  handleQueue,
  isLoaded = false,
  isPlaying = false,
  filters,
  padding = true,
}) => {
  const dispatch = useDispatch();

  const triggerRef = useRef(null);
  const isNearTop = useNearTop(triggerRef, 90);

  const titleLength = typeof title === 'string' ? title.replace(/<[^>]*>/g, '').length : 0;
  const titleSize = titleLength <= 10 ? 'xl' : titleLength <= 30 ? 'lg' : titleLength <= 40 ? 'md' : 'sm';

  return (
    <>
      <div
        className={clsx(style.stickyWrap, { [style.stickyWrapVisible]: isNearTop, [style.stickyWrapPadding]: padding })}
        aria-hidden="true"
      >
        <div className={style.stickyContent}>{title && <h1 className={style.stickyTitle}>{title}</h1>}</div>
      </div>
      <div className={clsx(style.wrap, { [style.wrapPadding]: padding })}>
        {thumb && (
          <button
            type="button"
            className={clsx(style.thumb, { [style.thumbCircle]: circleThumb })}
            aria-label="View larger artwork"
            onClick={() => {
              dispatch.dialogModel.showModal({
                modal: 'ImagePreview',
                data: { src: thumbExpand || thumb, title },
              });
            }}
          >
            <ArtworkImage src={thumb} placeholderSrc={thumbPlaceholder} alt={title} debugKind="cover" />
          </button>
        )}

        {icon && (
          <div className={style.thumbBg}>
            <div className={style.thumbIcon}>
              <Icon icon={icon} cover stroke strokeWidth={1.6} />
            </div>
          </div>
        )}

        {!icon && thumb === null && <div className={clsx(style.thumb, { [style.thumbCircle]: circleThumb })}></div>}

        <div className={style.content}>
          {title && <h1 className={clsx(style.title, style[titleSize])}>{title}</h1>}

          {subtitle && <h2 className={style.subtitle}>{subtitle}</h2>}

          {detail && <div className={style.detail}>{detail}</div>}

          {(showPlay || showQueue || optionsMenu) && (
            <div className={style.buttons}>
              {showPlay && (
                <>
                  <PlaybackButton
                    isPlaying={isPlaying}
                    isLoaded={isLoaded}
                    onClick={() =>
                      isPlaying
                        ? dispatch.playerModel.playerPause()
                        : isLoaded
                          ? dispatch.playerModel.playerResume()
                          : handlePlay && handlePlay(false)
                    }
                  />
                  <PlaybackButton variant="shuffle" onClick={() => handlePlay && handlePlay(true)} />
                </>
              )}

              {showQueue && (
                <button type="button" className={style.queueButton} onClick={() => handleQueue && handleQueue()}>
                  <span className={style.queueIcon}>
                    <Icon icon="QueueIcon" cover stroke strokeWidth={1.4} />
                  </span>
                  <span className={style.queueText}>Queue</span>
                </button>
              )}

              {optionsMenu && optionsMenu}
            </div>
          )}
          {filters && <div className={style.filters}>{filters}</div>}
        </div>

        <div ref={triggerRef} className={style.stickyTrigger}></div>
      </div>
    </>
  );
};

// ======================================================================
// EXPORT
// ======================================================================

export default TitleHeading;
