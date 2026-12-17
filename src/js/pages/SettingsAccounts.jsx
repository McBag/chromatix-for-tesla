// ======================================================================
// IMPORTS
// ======================================================================

import { Icon, TitleHeading } from 'js/components';
import SettingsAccounts from 'js/components/SettingsAccounts/SettingsAccounts';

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
            Accounts
          </>
        }
      />
      <SettingsAccounts />
    </>
  );
};

// ======================================================================
// EXPORT
// ======================================================================

export default Component;
