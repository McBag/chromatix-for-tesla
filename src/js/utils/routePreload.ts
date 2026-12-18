type RoutePreloader = (pageName: string) => void;

let preloader: RoutePreloader | null = null;

/** Register the route-chunk preloader from BrowserRouteSwitch (avoids circular imports). */
export const registerRoutePreloader = (fn: RoutePreloader): void => {
  preloader = fn;
};

/** Trigger a background chunk preload for a named route page (no-op if unregistered or eager). */
export const preloadRoutePage = (pageName: string): void => {
  preloader?.(pageName);
};
