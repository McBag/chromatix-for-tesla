// ======================================================================
// IMPORTS
// ======================================================================

import { useSelector } from 'react-redux';
import { NavLink } from 'react-router-dom';

import { Icon } from 'js/components';

import style from './Settings.module.scss';

// ======================================================================
// COMPONENT
// ======================================================================

const SettingsLink = ({ to, icon, iconClass, label }) => (
  <NavLink className={style.entry} to={to} draggable="false">
    <div className={iconClass}>
      <Icon icon={icon} cover stroke strokeWidth={1.5} />
    </div>
    <div>{label}</div>
    <div className={style.entryArrow}>
      <Icon icon="ArrowRightIcon" cover stroke strokeWidth={1.2} />
    </div>
  </NavLink>
);

export const Settings = () => {
  const currentService = useSelector(({ appModel }) => appModel.currentService);

  return (
    <div className={style.wrap}>
      <div className={style.group}>
        <div className={style.title}>General</div>

        {currentService === 'plex' && (
          <SettingsLink to="/settings/accounts" icon="LockIcon" iconClass={style.entryIconSmall} label="Accounts" />
        )}
        <SettingsLink
          to="/settings/appearance"
          icon="PaintPaletteIcon"
          iconClass={style.entryIconSmall}
          label="Appearance"
        />
        <SettingsLink to="/settings/browse" icon="EyeIcon" iconClass={style.entryIconMed} label="Browsing" />
        <SettingsLink
          to="/settings/playback"
          icon="MusicNoteDoubleIcon"
          iconClass={style.entryIconSmall}
          label="Playback"
        />
        <SettingsLink to="/settings/keyboard" icon="KeyboardIcon" iconClass={style.entryIconMed} label="Keyboard" />
        <SettingsLink to="/settings/sidebar" icon="SideBarIcon" iconClass={style.entryIconTiny} label="Sidebar" />
        <SettingsLink to="/settings/controls" icon="ControlBarIcon" iconClass={style.entryIconTiny} label="Controls" />
        <SettingsLink to="/settings/lastfm" icon="LastFMIcon" iconClass={style.entryIconMed} label="Last.fm" />
      </div>

      <div className={style.group}>
        <div className={style.title}>About</div>
        <SettingsLink to="/settings/about" icon="InfoIcon" iconClass={style.entryIconSmall} label="About Chromatix" />
      </div>

      <div className={style.group}>
        <div className={style.legal}>Copyright &copy; {new Date().getFullYear()}</div>
      </div>
    </div>
  );
};

export default Settings;
