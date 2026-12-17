// ======================================================================
// IMPORTS
// ======================================================================

import { Suspense } from 'react';
import { useSelector } from 'react-redux';
import { Redirect, Route, Switch } from 'react-router-dom';

import { defaultRoutes, authRoutes } from 'js/_config/routes';
import BrowserRouteValidate from 'js/app/BrowserRouteValidate';
import { lazyWithPreload } from 'js/utils/lazyWithPreload';
import { Loading } from 'js/components';
import ArtistArray from 'js/pages/ArtistArray';
import Home from 'js/pages/Home';

const isProduction = import.meta.env.VITE_ENV === 'production';

// Keep the default logged-out (Home) and logged-in (ArtistArray) landing pages eager for
// immediate first paint (avoids React 19's 300ms Suspense throttle); lazy-load all other
// route pages so rarely-visited views (settings, changelog, login, tag/collection pages,
// detail views) don't bloat the initial entry bundle.
const pages = {
  Home,
  LoginJelly: lazyWithPreload(() => import('js/pages/LoginJelly')),

  UserArray: lazyWithPreload(() => import('js/pages/UserArray')),
  ServerArray: lazyWithPreload(() => import('js/pages/ServerArray')),
  LibraryArray: lazyWithPreload(() => import('js/pages/LibraryArray')),

  ArtistArray,
  ArtistDetail: lazyWithPreload(() => import('js/pages/ArtistDetail')),
  ArtistCollectionArray: lazyWithPreload(() => import('js/pages/ArtistCollectionArray')),
  ArtistCollectionItems: lazyWithPreload(() => import('js/pages/ArtistCollectionItems')),
  ArtistGenreArray: lazyWithPreload(() => import('js/pages/ArtistGenreArray')),
  ArtistGenreItems: lazyWithPreload(() => import('js/pages/ArtistGenreItems')),
  ArtistMoodArray: lazyWithPreload(() => import('js/pages/ArtistMoodArray')),
  ArtistMoodItems: lazyWithPreload(() => import('js/pages/ArtistMoodItems')),
  ArtistStyleArray: lazyWithPreload(() => import('js/pages/ArtistStyleArray')),
  ArtistStyleItems: lazyWithPreload(() => import('js/pages/ArtistStyleItems')),
  ArtistTagArray: lazyWithPreload(() => import('js/pages/ArtistTagArray')),
  ArtistTagItems: lazyWithPreload(() => import('js/pages/ArtistTagItems')),

  AlbumArtistArray: lazyWithPreload(() => import('js/pages/AlbumArtistArray')),
  AlbumArtistDetail: lazyWithPreload(() => import('js/pages/AlbumArtistDetail')),

  AlbumArray: lazyWithPreload(() => import('js/pages/AlbumArray')),
  AlbumDetail: lazyWithPreload(() => import('js/pages/AlbumDetail')),
  RecentlyAdded: lazyWithPreload(() => import('js/pages/RecentlyAdded')),
  RandomAlbums: lazyWithPreload(() => import('js/pages/RandomAlbums')),
  AlbumCollectionArray: lazyWithPreload(() => import('js/pages/AlbumCollectionArray')),
  AlbumCollectionItems: lazyWithPreload(() => import('js/pages/AlbumCollectionItems')),
  AlbumGenreArray: lazyWithPreload(() => import('js/pages/AlbumGenreArray')),
  AlbumGenreItems: lazyWithPreload(() => import('js/pages/AlbumGenreItems')),
  AlbumMoodArray: lazyWithPreload(() => import('js/pages/AlbumMoodArray')),
  AlbumMoodItems: lazyWithPreload(() => import('js/pages/AlbumMoodItems')),
  AlbumStyleArray: lazyWithPreload(() => import('js/pages/AlbumStyleArray')),
  AlbumStyleItems: lazyWithPreload(() => import('js/pages/AlbumStyleItems')),
  AlbumTagArray: lazyWithPreload(() => import('js/pages/AlbumTagArray')),
  AlbumTagItems: lazyWithPreload(() => import('js/pages/AlbumTagItems')),

  FolderItems: lazyWithPreload(() => import('js/pages/FolderItems')),

  PlaylistArray: lazyWithPreload(() => import('js/pages/PlaylistArray')),
  PlaylistDetail: lazyWithPreload(() => import('js/pages/PlaylistDetail')),

  Settings: lazyWithPreload(() => import('js/pages/Settings')),
  SettingsAbout: lazyWithPreload(() => import('js/pages/SettingsAbout')),
  SettingsAccounts: lazyWithPreload(() => import('js/pages/SettingsAccounts')),
  SettingsAppearance: lazyWithPreload(() => import('js/pages/SettingsAppearance')),
  SettingsBrowse: lazyWithPreload(() => import('js/pages/SettingsBrowse')),
  SettingsChangelog: lazyWithPreload(() => import('js/pages/SettingsChangelog')),
  SettingsControls: lazyWithPreload(() => import('js/pages/SettingsControls')),
  SettingsDownloads: lazyWithPreload(() => import('js/pages/SettingsDownloads')),
  SettingsKeyboard: lazyWithPreload(() => import('js/pages/SettingsKeyboard')),
  SettingsLastFM: lazyWithPreload(() => import('js/pages/SettingsLastFM')),
  SettingsPlayback: lazyWithPreload(() => import('js/pages/SettingsPlayback')),
  SettingsSidebar: lazyWithPreload(() => import('js/pages/SettingsSidebar')),
  SettingsTagImages: lazyWithPreload(() => import('js/pages/SettingsTagImages')),

  ...(!isProduction
    ? {
        Landing: lazyWithPreload(() => import('js/pages/Landing')),
        DevComponents: lazyWithPreload(() => import('js/pages/DevComponents')),
        DevIcons: lazyWithPreload(() => import('js/pages/DevIcons')),
        DevIndex: lazyWithPreload(() => import('js/pages/DevIndex')),
        DevModals: lazyWithPreload(() => import('js/pages/DevModals')),
        DevSettings: lazyWithPreload(() => import('js/pages/DevSettings')),
        DevTags: lazyWithPreload(() => import('js/pages/DevTags')),
      }
    : {}),

  Error404Auth: lazyWithPreload(() => import('js/pages/Error404Auth')),
  Error404Default: lazyWithPreload(() => import('js/pages/Error404Default')),
};

// ======================================================================
// COMPONENT
// ======================================================================

const BrowserRouteSwitch = () => {
  const loggedIn = useSelector(({ appModel }) => appModel.loggedIn);
  // currentLibraryId is passed into authRoutes so xRedirects can resolve the active library
  const currentLibraryId = useSelector(({ sessionModel }) => sessionModel.currentLibrary?.libraryId);

  // Serve entirely different route sets depending on auth state
  if (loggedIn) {
    return renderRoutes(authRoutes, { currentLibraryId });
  } else {
    return renderRoutes(defaultRoutes);
  }
};

// Renders a list of route config objects as a React Router <Switch>.
// storeParams supplies store-derived values (e.g. currentLibraryId) for resolving xRedirect paths.
const renderRoutes = (routes, storeParams = {}) => {
  return (
    <Switch>
      {routes.map(({ component, ...route }, index) => {
        if (component || route.path) {
          const ActualComponent = pages[component];
          // xRedirect routes must be exact so they don't accidentally swallow child paths
          const exact = route.xRedirect ? true : route.exact;

          return (
            <Route
              key={index}
              {...route}
              exact={exact}
              render={(props) => {
                // xRedirect - a dynamic redirect that interpolates both URL params and store values.
                // Used to migrate legacy paths (e.g. /artists) to the current URL shape (/libraries/:id/artists).
                if (route.xRedirect) {
                  // Merge store values and URL params; URL params win if both supply the same key
                  const params = { ...storeParams, ...props.match.params };

                  // Replace every :token in the xRedirect string with its resolved value from params
                  // e.g. '/libraries/:currentLibraryId/artists' → '/libraries/abc123/artists'
                  const resolved = route.xRedirect.replace(/:(\w+)/g, (_, key) => params[key] ?? '');

                  // If any param was missing the replacement leaves an empty segment ("//"); fall back to /libraries
                  // This should never happen.
                  const target = resolved.includes('//') ? '/libraries' : resolved;

                  // console.log('Redirecting from', props.location.pathname, 'to', target);

                  return <Redirect to={target} />;
                }

                // Static redirect — no interpolation needed
                if (route.redirect) {
                  return <Redirect to={route.redirect} />;
                }

                // Default - render the component
                return (
                  <>
                    {ActualComponent && (
                      <BrowserRouteValidate {...route} {...props}>
                        <Suspense fallback={<Loading forceVisible inline />}>
                          <ActualComponent {...props} />
                        </Suspense>
                      </BrowserRouteValidate>
                    )}
                  </>
                );
              }}
            />
          );
        } else {
          return null;
        }
      })}
    </Switch>
  );
};

// ======================================================================
// EXPORT
// ======================================================================

export default BrowserRouteSwitch;
