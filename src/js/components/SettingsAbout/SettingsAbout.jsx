import { getEnvironment } from 'js/utils';

import style from './SettingsAbout.module.scss';

const envData = getEnvironment();

export const SettingsAbout = () => {
  return (
    <>
      <div className="settingsGroup">
        <div className={style.title}>Chromatix Web App</div>
        <div className={style.body}>
          <p>
            Version: <strong>{envData.webVersion}</strong>
          </p>
          <p>
            Environment: <strong>{envData.webEnvName}</strong>
          </p>
          <p>
            Compiled: <strong>{envData.webBuildDate}</strong> at <strong>{envData.webBuildTime}</strong>
          </p>
        </div>
      </div>

      <div className="settingsGroup">
        <div className={style.legal}>Copyright &copy; {new Date().getFullYear()}</div>
      </div>
    </>
  );
};

export default SettingsAbout;
