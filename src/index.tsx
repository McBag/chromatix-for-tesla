// ======================================================================
// IMPORTS
// ======================================================================

// Opt-in debug overlay (?debug=1): must load first so audio elements and API calls can be instrumented.
import { registerActiveElementGetter, watchStore } from 'js/debug/audioDebug';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { BrowserRouter } from 'react-router-dom';

import App from 'js/app/App';
import { getRouterBasename } from 'js/utils/basePath';
import getEnvironment from 'js/utils/getEnvironment';
import store from 'js/store/store';
import * as playerX from 'js/services/player';

import './css/styles.scss';

// ======================================================================
// INIT
// ======================================================================

const envData = getEnvironment();

watchStore(store);
registerActiveElementGetter(playerX.getCurrentPlayerElement);

// Driven by VITE_BASE_PATH (default `/` with legacy `/debug` fallback).
const routerBasename = getRouterBasename();

console.log(
  '%c*************** INIT - ' +
    envData.webEnvName +
    ' - v' +
    envData.webVersion +
    ' - ' +
    envData.webBuildDate +
    ' ' +
    envData.webBuildTime +
    ' ***************',
  'font-weight:bold;color:#c70284;'
);
console.log(envData);

// ======================================================================
// APP
// ======================================================================

const container = document.getElementById('root');
if (!container) {
  throw new Error('Root container not found');
}

const root = createRoot(container);

root.render(
  <Provider store={store}>
    <BrowserRouter basename={routerBasename}>
      <App />
    </BrowserRouter>
  </Provider>
);
