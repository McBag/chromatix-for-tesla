import { createElement, lazy, useState } from 'react';
import type { ComponentProps, ComponentType } from 'react';

// Route pages, modals and the full-page player are split out of the entry bundle.
// To keep the Tesla browser working in dead zones, every split chunk is fetched in
// the background shortly after start-up (preloadLazyComponents) and failed fetches
// are retried before React.lazy gives up.

type Importer<T> = () => Promise<{ default: T }>;

const loaders: Array<() => Promise<unknown>> = [];

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Retry a dynamic import (network hiccup) before rejecting. */
export const retryImport = async <T>(importer: Importer<T>, retries = 3, delayMs = 1500): Promise<{ default: T }> => {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await importer();
    } catch (error) {
      lastError = error;
      if (attempt < retries) await wait(delayMs * (attempt + 1));
    }
  }
  throw lastError;
};

/**
 * React.lazy with a shared, retried, memoised import that can also be preloaded.
 * Once the chunk is loaded, new instances render the component directly (no Suspense
 * fallback flash). The choice is made once per mounted instance, so a page that was
 * mounted through React.lazy is never remounted when the preload finishes.
 */
export const lazyWithPreload = <T extends ComponentType<any>>(
  importer: Importer<T>
): ComponentType<ComponentProps<T>> => {
  let promise: Promise<{ default: T }> | null = null;
  let loaded: T | null = null;
  const load = (): Promise<{ default: T }> => {
    if (!promise) {
      promise = retryImport(importer).then(
        (module) => {
          loaded = module.default;
          return module;
        },
        (error) => {
          promise = null; // allow a later attempt
          throw error;
        }
      );
    }
    return promise;
  };
  loaders.push(load);
  const LazyComponent = lazy(load);
  const Preloadable = (props: ComponentProps<T>) => {
    const [Loaded] = useState<T | null>(() => loaded);
    return Loaded ? createElement(Loaded, props) : createElement(LazyComponent, props);
  };
  return Preloadable;
};

/** Fetch every registered lazy chunk one after another (errors are ignored). */
export const preloadLazyComponents = async (): Promise<void> => {
  for (const load of [...loaders]) {
    try {
      await load();
    } catch {
      // retried again when the component is actually rendered
    }
  }
};

let preloadScheduled = false;

/** Preload all lazy chunks once the app is idle after start-up. */
export const schedulePreloadLazyComponents = (delayMs = 2500): void => {
  if (preloadScheduled || typeof window === 'undefined') return;
  preloadScheduled = true;
  window.setTimeout(() => {
    const run = (): void => void preloadLazyComponents();
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(run, { timeout: 3000 });
    else run();
  }, delayMs);
};
