// ======================================================================
// IMPORTS
// ======================================================================

import { Icon, TitleHeading } from 'js/components';
import SettingsAppearance from 'js/components/SettingsAppearance/SettingsAppearance';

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
            Appearance
          </>
        }
      />
      <SettingsAppearance />
    </>
  );
};

// ======================================================================
// EXPORT
// ======================================================================

export default Component;
