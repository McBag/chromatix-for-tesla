// ======================================================================
// IMPORTS
// ======================================================================

import { PlexLogin } from 'js/components/PlexLogin/PlexLogin';

import style from './PageLogin.module.scss';

// ======================================================================
// COMPONENT
// ======================================================================

/**
 * Tesla login page: only the Plex link-code login (main way) and Plex e-mail/password,
 * plus a small link to the Jellyfin login.
 */
export const PageLogin = () => {
  return (
    <div className={style.wrap}>
      <h1 className={style.h1}>Chromatix</h1>
      <div className="mt-30"></div>
      <PlexLogin />
      <div className="mt-40"></div>
      <div className={style.legal}>Copyright &copy; {new Date().getFullYear()}</div>
    </div>
  );
};

// ======================================================================
// EXPORT
// ======================================================================

export default PageLogin;
