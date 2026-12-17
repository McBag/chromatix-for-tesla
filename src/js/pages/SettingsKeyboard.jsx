// ======================================================================
// IMPORTS
// ======================================================================

import { Icon, TitleHeading } from 'js/components';
import SettingsKeyboard from 'js/components/SettingsKeyboard/SettingsKeyboard';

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
            Keyboard
          </>
        }
      />
      <SettingsKeyboard />
    </>
  );
};

// ======================================================================
// EXPORT
// ======================================================================

export default Component;
