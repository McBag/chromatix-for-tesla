import { createElement, lazy, useState } from 'react';
import type { ComponentProps, ComponentType } from 'react';

// Route pages, modals and the full-page player are split out of the entry bundle.
// To keep the Tesla browser working in dead zones, every split chunk is fetched in
// the background shortly after start-up (preloadLazyComponents) and failed fetches
// are retried before React.lazy gives up.

type Importer<T> = () => Promise<{ default: T }>;
type PreloadPriority = 'high' | 'normal' | 'low';

interface LazyWithPreloadOptions {
  priority?: PreloadPriority;
}

export type PreloadableComponent<T extends ComponentType<any>> = ComponentType<ComponentProps<T>> & {
  preload: () => Promise<{ default: T }>;
};

const PRIORITY_RANK: Record<PreloadPriority, number> = {
  high: 0,
  normal: 1,
  low: 2,
};

const loaders: Array<{ load: () => Promise<unknown>; isLoaded: () => boolean; priority: PreloadPriority }> = [];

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
  importer: Importer<T>,
  options: LazyWithPreloadOptions = {}
): PreloadableComponent<T> => {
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
  loaders.push({
    load,
    isLoaded: () => loaded !== null,
    priority: options.priority ?? 'normal',
  });
  const LazyComponent = lazy(load);
  const Preloadable = ((props: ComponentProps<T>) => {
    const [Loaded] = useState<T | null>(() => loaded);
    return Loaded ? createElement(Loaded, props) : createElement(LazyComponent, props);
  }) as PreloadableComponent<T>;
  Preloadable.preload = load;
  return Preloadable;
};

/**
 * Fetch every registered lazy chunk in priority order with bounded concurrency
 * (errors are ignored). Using bounded concurrency avoids multi-second sequential
 * waterfalls on high-RTT links (e.g. LTE) while keeping bandwidth contention low.
 */
export const preloadLazyComponents = async (concurrency = 4): Promise<void> => {
  const queue = [...loaders]
    .filter((entry) => !entry.isLoaded())
    .sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]);
  if (queue.length === 0) return;

  let cursor = 0;
  const workerCount = Math.max(1, Math.min(concurrency, queue.length));
  const runWorker = async (): Promise<void> => {
    while (cursor < queue.length) {
      const entry = queue[cursor++];
      if (entry.isLoaded()) continue;
      try {
        await entry.load();
      } catch {
        // retried again when the component is actually rendered
      }
    }
  };
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
};

let preloadScheduled = false;

/** Preload all lazy chunks once the app is idle after start-up. */
export const schedulePreloadLazyComponents = (delayMs = 1200): void => {
  if (preloadScheduled || typeof window === 'undefined') return;
  preloadScheduled = true;
  window.setTimeout(() => {
    const run = (): void => void preloadLazyComponents();
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(run, { timeout: 2000 });
    else run();
  }, delayMs);
};
