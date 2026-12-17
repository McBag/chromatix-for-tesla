// ======================================================================
// IMPORTS
// ======================================================================

import { Icon, TitleHeading } from 'js/components';
import SettingsControls from 'js/components/SettingsControls/SettingsControls';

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
            Controls
          </>
        }
      />
      <SettingsControls />
    </>
  );
};

// ======================================================================
// EXPORT
// ======================================================================

export default Component;
