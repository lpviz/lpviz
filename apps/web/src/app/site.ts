// Which site the bundle is serving: lpviz.net/ (linear programs) or lpviz.net/projection, where the
// drawn region is projected onto instead of optimized over. No router: the path decides at load,
// as Cloudflare's SPA fallback serves index.html for both. Off the main thread (the worker, tests)
// there is no location and the site is the LP one.
export const IS_PROJECTION_SITE = typeof location !== "undefined" && /^\/projection\/?$/.test(location.pathname);
