// ======================================================================
// IMPORTS
// ======================================================================

import { Icon, TitleHeading } from 'js/components';
import SettingsBrowse from 'js/components/SettingsBrowse/SettingsBrowse';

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
            Browsing
          </>
        }
      />
      <SettingsBrowse />
    </>
  );
};

// ======================================================================
// EXPORT
// ======================================================================

export default Component;
