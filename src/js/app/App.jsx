// ======================================================================
// IMPORTS
// ======================================================================

import { memo, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useDispatch, useSelector } from 'react-redux';
import { useHistory, useLocation } from 'react-router-dom';
import clsx from 'clsx';

import Modals from 'js/app/Modals';
import { Blocker, ControlBar, Loading, SideBar, ToastNotification, UserMenu } from 'js/components';
import {
  useColorTheme,
  useGotRequiredData,
  useNetworkStatus,
  usePlaybackKeepAlive,
  useRemoteControl,
  useScrollRestoration,
  useStyleOptions,
  useTeslaOptimization,
} from 'js/hooks';
import ErrorPage from 'js/pages/ErrorPage';
import { getEnvironment } from 'js/utils';
import { lazyWithPreload, schedulePreloadLazyComponents } from 'js/utils/lazyWithPreload';
import BrowserRouteSwitch from 'js/app/BrowserRouteSwitch';
import { DebugEventWatch } from 'js/debug/DebugEventWatch';
import { bootLog } from 'js/debug/bootTiming';

// ======================================================================
// COMPONENT
// ======================================================================

const FullPagePlayer = lazyWithPreload(() => import('js/components/FullPagePlayer/FullPagePlayer'));
const Queue = lazyWithPreload(() => import('js/components/Queue/Queue'));

const isLocal = import.meta.env.VITE_ENV === 'local';
const isPreview = import.meta.env.VITE_ENV === 'preview';
const isProduction = import.meta.env.VITE_ENV === 'production';

const envData = getEnvironment();

const ERROR_CONFIGS = [
  ['errorAllUsers', 'Sorry, there was an error retrieving your available users.', 'dismissErrorAllUsers'],
  [
    'errorFastestConnection',
    'Sorry, it was not possible to connect to the requested server.',
    'dismissErrorFastestConnection',
  ],
  ['errorLibraries', 'Sorry, there was an error retrieving your available libraries.', 'dismissErrorLibraries'],
  ['errorLogin', 'Sorry, there was an error logging in to your account.', 'dismissErrorLogin'],
  ['errorServers', 'Sorry, there was an error retrieving your available servers.', 'dismissErrorServers'],
  ['errorSwitchUser', 'Sorry, there was an error switching your user.', 'dismissErrorSwitchUser'],
  ['errorUser', 'Sorry, there was an error retrieving your user data.', 'dismissErrorUser'],
];

// Isolated sibling component so playback state subscriptions in these hooks
// do not re-render the entire App tree on every track change or play/pause toggle.
const PlaybackMonitors = memo(() => {
  usePlaybackKeepAlive();
  useRemoteControl();
  useTeslaOptimization();
  return null;
});

const App = () => {
  // Split chunks (pages, modals, full-page player) are fetched in the background after
  // start-up so later navigation does not depend on the network (Tesla dead zones).
  useEffect(() => {
    schedulePreloadLazyComponents();
  }, []);

  return (
    <>
      <PlaybackMonitors />
      <AppInner />
    </>
  );
};

const AppInner = () => {
  const inited = useSelector(({ appModel }) => appModel.inited);
  const loggedIn = useSelector(({ appModel }) => appModel.loggedIn);

  const activeError = useSelector(({ appModel }) => ERROR_CONFIGS.find(([key]) => appModel[key]) || null);

  const themeKeyFocus = useSelector(({ sessionModel }) => sessionModel.themeKeyFocus);
  const currentUser = useSelector(({ sessionModel }) => sessionModel.currentUser);
  const currentServer = useSelector(({ sessionModel }) => sessionModel.currentServer);
  const currentLibrary = useSelector(({ sessionModel }) => sessionModel.currentLibrary);
  const isLightTheme = useSelector(({ sessionModel }) => sessionModel.isLightTheme);
  const winCustomScrollbars = useSelector(({ sessionModel }) => sessionModel.winCustomScrollbars);
  const winAutoHideScrollbars = useSelector(({ sessionModel }) => sessionModel.winAutoHideScrollbars);

  const gotRequiredData = useGotRequiredData();

  const dispatch = useDispatch();
  const history = useHistory();

  useColorTheme();
  useNetworkStatus();
  useScrollRestoration();
  useStyleOptions();

  const uiReadyLoggedRef = useRef(false);

  useEffect(() => {
    if (inited) {
      document.getElementById('app-boot-loader')?.remove();
    }
  }, [inited]);

  useEffect(() => {
    const uiReady = inited && (!loggedIn || gotRequiredData);
    if (uiReady && !uiReadyLoggedRef.current) {
      uiReadyLoggedRef.current = true;
      bootLog('uiReady', loggedIn ? 'loggedIn' : 'loggedOut');
    } else if (!uiReady) {
      uiReadyLoggedRef.current = false;
    }
  }, [inited, loggedIn, gotRequiredData]);

  // disable console logs in production
  useEffect(() => {
    if (isProduction) {
      console.log('Console logs are disabled in production');
      console.debug = () => {};
      console.error = () => {};
      console.log = () => {};
    }
  }, []);

  // set document title based on environment
  useEffect(() => {
    if (isLocal && !document.title.includes('(Local)')) {
      document.title += ' (Local)';
    } else if (isPreview && !document.title.includes('(Preview)')) {
      document.title += ' (Preview)';
    }
  }, []);

  // initialise on load
  useEffect(() => {
    document.documentElement.setAttribute('data-env', envData.webEnvId);
    document.documentElement.setAttribute('data-browser', envData.browserName);
    document.documentElement.setAttribute('data-os', envData.osName);

    // save history for reference within models
    dispatch.appModel.init({
      history: history,
    });

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-logged-in', loggedIn);
  }, [loggedIn]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', isLightTheme ? 'light' : 'dark');
  }, [isLightTheme]);

  useEffect(() => {
    document.documentElement.setAttribute('data-access-focus', themeKeyFocus);
  }, [themeKeyFocus]);

  useEffect(() => {
    if (envData.osName !== 'Linux' && envData.osName !== 'Windows') return;
    document.documentElement.setAttribute('data-scrollbars-custom', winCustomScrollbars);
    document.documentElement.setAttribute('data-scrollbars-autohide', winAutoHideScrollbars);
  }, [winCustomScrollbars, winAutoHideScrollbars]);

  if (activeError) {
    const [, message, dismissAction] = activeError;
    return (
      <div className="wrap">
        <ErrorPage
          title="Oops!"
          body={
            <>
              {message}
              <br />
              <br />
              Please try again.
            </>
          }
          buttonText="Ok"
          buttonClick={dispatch.appModel[dismissAction]}
        />
        {loggedIn && <UserMenu withoutLibrary />}
      </div>
    );
  }

  if (!inited || (loggedIn && !gotRequiredData)) {
    return (
      <div className="wrap">
        <div className="loading"></div>
      </div>
    );
  }

  if (!loggedIn) {
    return (
      <div className="wrap wrap--home">
        <BrowserRouteSwitch />
      </div>
    );
  }

  if (!currentUser || !currentServer || !currentLibrary) {
    return (
      <div className="wrap">
        <BrowserRouteSwitch />
        <UserMenu />
      </div>
    );
  }

  return <AppMain />;
};

const breakPoints = [540, 620, 680, 800, 860, 920, 980, 1100, 1220];

const AppMain = memo(() => {
  const dispatch = useDispatch();
  const location = useLocation();

  const contentRef = useRef();
  const isInLayoutEffectRef = useRef(false);

  const [contentLayout, setContentLayout] = useState({
    breakpoint: 0,
    containerClass: '',
    width: 0,
  });

  const fullPageMode = useSelector(({ appModel }) => appModel.fullPageMode);
  const queueIsVisible = useSelector(({ sessionModel }) => sessionModel.queueIsVisible);

  // Disable full page view on history change
  useEffect(() => {
    if (fullPageMode) {
      dispatch.appModel.fullPageOff();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location]);

  // Measure content container synchronously before paint and on every container resize
  // so cq-* classes and Redux contentWidth/contentBreakpoint stay in sync without 100ms debounce lag.
  useLayoutEffect(() => {
    if (fullPageMode) return;
    const contentEl = contentRef.current;
    if (!contentEl) return;

    const updateContentSize = (sync = false) => {
      const newWidth = contentEl.offsetWidth;
      if (!newWidth || newWidth <= 0) return;

      const bpList = breakPoints.filter((bp) => bp <= newWidth);
      const newContainerClass = bpList.map((bp) => 'cq-' + bp).join(' ');
      const newBreakpoint = bpList[bpList.length - 1] || 0;

      const applyUpdate = () => {
        setContentLayout((prev) => {
          if (
            prev.width === newWidth &&
            prev.breakpoint === newBreakpoint &&
            prev.containerClass === newContainerClass
          ) {
            return prev;
          }
          return {
            breakpoint: newBreakpoint,
            containerClass: newContainerClass,
            width: newWidth,
          };
        });
      };

      if (sync && !isInLayoutEffectRef.current) {
        try {
          flushSync(applyUpdate);
        } catch {
          applyUpdate();
        }
      } else {
        applyUpdate();
      }
    };

    isInLayoutEffectRef.current = true;
    updateContentSize(false);
    isInLayoutEffectRef.current = false;

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => {
        updateContentSize(true);
      });
      observer.observe(contentEl);
      return () => observer.disconnect();
    }

    const onResize = () => updateContentSize(false);
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, [queueIsVisible, fullPageMode]);

  useLayoutEffect(() => {
    if (contentLayout.width <= 0) return;
    dispatch.appModel.setAppState({
      contentBreakpoint: contentLayout.breakpoint,
      contentWidth: contentLayout.width,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contentLayout.breakpoint, contentLayout.width]);

  return (
    <div
      className="wrap"
      onContextMenu={(event) => {
        if (!event.target?.closest?.('input, textarea, select')) {
          event.preventDefault();
        }
      }}
    >
      <DebugEventWatch />

      {fullPageMode && (
        <Suspense fallback={<Loading forceVisible inline />}>
          <FullPagePlayer />
        </Suspense>
      )}

      {!fullPageMode && (
        <div className="layout">
          <nav className="layout-sidebar" aria-label="Sidebar">
            <SideBar />
          </nav>
          <section className="layout-controls" aria-label="Player">
            <ControlBar />
          </section>
          <main ref={contentRef} id="content" className={clsx('layout-content', contentLayout.containerClass)}>
            <UserMenu />
            <BrowserRouteSwitch />
          </main>
          {queueIsVisible && (
            <aside className="layout-rightbar" aria-label="Queue">
              <Suspense fallback={null}>
                <Queue />
              </Suspense>
            </aside>
          )}
        </div>
      )}

      <Modals />
      <ToastNotification />
      <Blocker />
    </div>
  );
});

export default App;
