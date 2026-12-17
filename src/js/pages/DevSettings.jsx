// ======================================================================
// IMPORTS
// ======================================================================

import { TitleHeading } from 'js/components';
import SettingsAbout from 'js/components/SettingsAbout/SettingsAbout';
import SettingsAccounts from 'js/components/SettingsAccounts/SettingsAccounts';
import SettingsAppearance from 'js/components/SettingsAppearance/SettingsAppearance';
import SettingsBrowse from 'js/components/SettingsBrowse/SettingsBrowse';
// import SettingsChangelog from 'js/components/SettingsChangelog/SettingsChangelog';
import SettingsControls from 'js/components/SettingsControls/SettingsControls';
import SettingsDownloads from 'js/components/SettingsDownloads/SettingsDownloads';
import SettingsKeyboard from 'js/components/SettingsKeyboard/SettingsKeyboard';
import SettingsPlayback from 'js/components/SettingsPlayback/SettingsPlayback';
import SettingsSidebar from 'js/components/SettingsSidebar/SettingsSidebar';
import SettingsTagImages from 'js/components/SettingsTagImages/SettingsTagImages';

// ======================================================================
// COMPONENT
// ======================================================================

const Component = () => {
  return (
    <>
      <TitleHeading title="All Settings" />
      <SettingsAccounts debug={true} />
      <SettingsAppearance debug={true} />
      <SettingsBrowse debug={true} />
      <SettingsPlayback />
      <SettingsTagImages />
      <SettingsKeyboard />
      <SettingsSidebar />
      <SettingsControls />
      <SettingsDownloads />
      <SettingsAbout />
      {/* <SettingsChangelog /> */}
    </>
  );
};

// ======================================================================
// EXPORT
// ======================================================================

export default Component;
