// ======================================================================
// IMPORTS
// ======================================================================

import { Suspense } from 'react';
import { useSelector } from 'react-redux';
import { Redirect, Route, Switch } from 'react-router-dom';

import { defaultRoutes, authRoutes } from 'js/_config/routes';
import BrowserRouteValidate from 'js/app/BrowserRouteValidate';
import { lazyWithPreload } from 'js/utils/lazyWithPreload';
import { registerRoutePreloader } from 'js/utils/routePreload';
import { Loading } from 'js/components';
import AlbumArray from 'js/pages/AlbumArray';
import ArtistArray from 'js/pages/ArtistArray';
import ArtistDetail from 'js/pages/ArtistDetail';
import FolderItems from 'js/pages/FolderItems';
import Home from 'js/pages/Home';
import PlaylistArray from 'js/pages/PlaylistArray';
import RandomAlbums from 'js/pages/RandomAlbums';
import RecentlyAdded from 'js/pages/RecentlyAdded';

// Keep the default logged-out (Home), primary Library sidebar tabs (ArtistArray, AlbumArray,
// RecentlyAdded, RandomAlbums, FolderItems, PlaylistArray), and core ArtistDetail eager for
// immediate first paint without React 19's 300ms Suspense throttle (~4.5 KB gzip added);
// lazy-load secondary/detail/browse/settings routes in cohesive chunks so the entry bundle
// stays slim while preloading finishes in a handful of parallel requests.
const pages = {
  Home,
  LoginJelly: lazyWithPreload(() => import('js/pages/LoginJelly'), { priority: 'low' }),

  UserArray: lazyWithPreload(() => import('js/pages/UserArray'), { priority: 'low' }),
  ServerArray: lazyWithPreload(() => import('js/pages/ServerArray'), { priority: 'low' }),
  LibraryArray: lazyWithPreload(() => import('js/pages/LibraryArray'), { priority: 'low' }),

  ArtistArray,
  ArtistDetail,
  ArtistCollectionArray: lazyWithPreload(() => import('js/pages/ArtistCollectionArray'), { priority: 'high' }),
  ArtistCollectionItems: lazyWithPreload(() => import('js/pages/ArtistCollectionItems'), { priority: 'high' }),
  ArtistGenreArray: lazyWithPreload(() => import('js/pages/ArtistGenreArray'), { priority: 'high' }),
  ArtistGenreItems: lazyWithPreload(() => import('js/pages/ArtistGenreItems'), { priority: 'high' }),
  ArtistMoodArray: lazyWithPreload(() => import('js/pages/ArtistMoodArray')),
  ArtistMoodItems: lazyWithPreload(() => import('js/pages/ArtistMoodItems')),
  ArtistStyleArray: lazyWithPreload(() => import('js/pages/ArtistStyleArray')),
  ArtistStyleItems: lazyWithPreload(() => import('js/pages/ArtistStyleItems')),
  ArtistTagArray: lazyWithPreload(() => import('js/pages/ArtistTagArray')),
  ArtistTagItems: lazyWithPreload(() => import('js/pages/ArtistTagItems')),

  AlbumArtistArray: lazyWithPreload(() => import('js/pages/AlbumArtistArray')),
  AlbumArtistDetail: lazyWithPreload(() => import('js/pages/AlbumArtistDetail')),

  AlbumArray,
  AlbumDetail: lazyWithPreload(() => import('js/pages/AlbumDetail'), { priority: 'high' }),
  RecentlyAdded,
  RandomAlbums,
  AlbumCollectionArray: lazyWithPreload(() => import('js/pages/AlbumCollectionArray'), { priority: 'high' }),
  AlbumCollectionItems: lazyWithPreload(() => import('js/pages/AlbumCollectionItems'), { priority: 'high' }),
  AlbumGenreArray: lazyWithPreload(() => import('js/pages/AlbumGenreArray'), { priority: 'high' }),
  AlbumGenreItems: lazyWithPreload(() => import('js/pages/AlbumGenreItems'), { priority: 'high' }),
  AlbumMoodArray: lazyWithPreload(() => import('js/pages/AlbumMoodArray')),
  AlbumMoodItems: lazyWithPreload(() => import('js/pages/AlbumMoodItems')),
  AlbumStyleArray: lazyWithPreload(() => import('js/pages/AlbumStyleArray')),
  AlbumStyleItems: lazyWithPreload(() => import('js/pages/AlbumStyleItems')),
  AlbumTagArray: lazyWithPreload(() => import('js/pages/AlbumTagArray')),
  AlbumTagItems: lazyWithPreload(() => import('js/pages/AlbumTagItems')),

  FolderItems,

  PlaylistArray,
  PlaylistDetail: lazyWithPreload(() => import('js/pages/PlaylistDetail'), { priority: 'high' }),

  Settings: lazyWithPreload(() => import('js/pages/Settings'), { priority: 'high' }),
  SettingsAbout: lazyWithPreload(() => import('js/pages/SettingsAbout')),
  SettingsAccounts: lazyWithPreload(() => import('js/pages/SettingsAccounts')),
  SettingsAppearance: lazyWithPreload(() => import('js/pages/SettingsAppearance')),
  SettingsBrowse: lazyWithPreload(() => import('js/pages/SettingsBrowse')),
  SettingsControls: lazyWithPreload(() => import('js/pages/SettingsControls')),
  SettingsKeyboard: lazyWithPreload(() => import('js/pages/SettingsKeyboard')),
  SettingsLastFM: lazyWithPreload(() => import('js/pages/SettingsLastFM')),
  SettingsPlayback: lazyWithPreload(() => import('js/pages/SettingsPlayback')),
  SettingsSidebar: lazyWithPreload(() => import('js/pages/SettingsSidebar')),

  Error404Auth: lazyWithPreload(() => import('js/pages/Error404Auth'), { priority: 'low' }),
  Error404Default: lazyWithPreload(() => import('js/pages/Error404Default'), { priority: 'low' }),
};

registerRoutePreloader((pageName) => {
  const page = pages[pageName];
  if (page && typeof page.preload === 'function') {
    void page.preload().catch(() => {});
  }
});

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
