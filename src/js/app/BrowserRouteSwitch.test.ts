// Tests generated using AI

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Provider as ReduxProvider } from 'react-redux';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import store from 'js/store/store';
import BrowserRouteSwitch from './BrowserRouteSwitch';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const Provider = ReduxProvider as unknown as React.ComponentType<any>;
const appDir = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(appDir, 'BrowserRouteSwitch.jsx'), 'utf8');

describe('BrowserRouteSwitch eager landing routes', () => {
  test.each([
    'Home',
    'ArtistArray',
    'ArtistDetail',
    'AlbumArray',
    'RecentlyAdded',
    'RandomAlbums',
    'FolderItems',
    'PlaylistArray',
  ])('%s is imported eagerly and not wrapped in lazyWithPreload', (pageName) => {
    expect(source).toMatch(new RegExp(`import\\s+${pageName}\\s+from\\s+['"]js/pages/${pageName}['"];`));
    expect(source).not.toMatch(new RegExp(`\\b${pageName}:\\s*lazyWithPreload\\(`));
    expect(source).toMatch(new RegExp(`\\b${pageName},`));
  });

  test('secondary routes stay lazy-loaded via lazyWithPreload', () => {
    expect(source).toMatch(/Settings:\s*lazyWithPreload\(/);
    expect(source).toMatch(/AlbumDetail:\s*lazyWithPreload\(/);
    expect(source).toMatch(/PlaylistDetail:\s*lazyWithPreload\(/);
  });
});

describe('Route config reload and 404 safety', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  test('defaultRoutes redirects deep authenticated app links to / while keeping unknown paths on 404', async () => {
    const { defaultRoutes, authRoutes } = await import('js/_config/routes');

    const redirectRule = defaultRoutes.find((r) => 'redirect' in r && r.redirect === '/');
    expect(redirectRule).toBeDefined();
    expect(redirectRule?.path).toEqual(expect.arrayContaining(['/libraries', '/settings', '/users', '/servers']));

    const fallbackDefault = defaultRoutes[defaultRoutes.length - 1];
    expect(fallbackDefault?.component).toBe('Error404Default');

    // Core deep-link routes exist in authRoutes
    const authPaths = authRoutes.map((r) => r.path).filter(Boolean);
    expect(authPaths).toContain('/libraries/:libraryId/artists');
    expect(authPaths).toContain('/libraries/:libraryId/artists/:artistId');
    expect(authPaths).toContain('/libraries/:libraryId/albums');
    expect(authPaths).toContain('/settings');

    // Removed settings sub-pages redirect to /settings instead of 404
    const removedSettingsRedirect = authRoutes.find((r) => 'redirect' in r && r.redirect === '/settings');
    expect(removedSettingsRedirect?.path).toEqual(
      expect.arrayContaining(['/settings/changelog', '/settings/downloads', '/settings/tag-images'])
    );
  });

  test('Reloading /libraries/3/artists while logged out redirects cleanly to / instead of 404', async () => {
    store.dispatch.appModel.setAppState({ loggedIn: false, inited: true });
    let currentPath = '';
    const LocationSpy = () => {
      currentPath = useLocation().pathname;
      return null;
    };

    await act(async () => {
      root.render(
        React.createElement(
          Provider,
          { store },
          React.createElement(
            MemoryRouter,
            { initialEntries: ['/libraries/3/artists'] },
            React.createElement(LocationSpy),
            React.createElement(BrowserRouteSwitch)
          )
        )
      );
    });

    expect(currentPath).toBe('/');
    expect(container.textContent).not.toContain('404 Not Found');
  });

  test('Reloading removed /settings/downloads while logged in redirects to /settings instead of 404', async () => {
    store.dispatch.appModel.setAppState({ loggedIn: true, inited: true, currentService: 'plex' });
    store.dispatch.sessionModel.setSessionState({
      currentUser: { userId: 1, displayName: 'Test' },
      currentServer: { serverId: 's1', name: 'Server' },
      currentLibrary: { libraryId: '3', title: 'Music' },
    });
    let currentPath = '';
    const LocationSpy = () => {
      currentPath = useLocation().pathname;
      return null;
    };

    await act(async () => {
      root.render(
        React.createElement(
          Provider,
          { store },
          React.createElement(
            MemoryRouter,
            { initialEntries: ['/settings/downloads'] },
            React.createElement(LocationSpy),
            React.createElement(BrowserRouteSwitch)
          )
        )
      );
    });

    expect(currentPath).toBe('/settings');
    expect(container.textContent).not.toContain('404 Not Found');
  });
});
