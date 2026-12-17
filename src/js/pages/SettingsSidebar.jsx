// ======================================================================
// IMPORTS
// ======================================================================

import { Icon, TitleHeading } from 'js/components';
import SettingsSidebar from 'js/components/SettingsSidebar/SettingsSidebar';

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
            Sidebar
          </>
        }
      />
      <SettingsSidebar />
    </>
  );
};

// ======================================================================
// EXPORT
// ======================================================================

export default Component;
