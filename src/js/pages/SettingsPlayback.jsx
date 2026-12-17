// ======================================================================
// IMPORTS
// ======================================================================

import { Icon, TitleHeading } from 'js/components';
import SettingsPlayback from 'js/components/SettingsPlayback/SettingsPlayback';

// ======================================================================
// COMPONENT
// ======================================================================

const Component = () => {
  return (
    <>
      <TitleHeading
        title={
          <>
            Settings{' '}
            <span className="u-gt">
              <Icon icon="ArrowRightIcon" cover stroke strokeWidth={3} />
            </span>{' '}
            Playback
          </>
        }
      />
      <SettingsPlayback />
    </>
  );
};

// ======================================================================
// EXPORT
// ======================================================================

export default Component;
