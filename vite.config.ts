import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, type Connect, type Plugin } from "vite";
import { DOCS_SITES, renderDocsPage } from "./apps/web/docs/render";

const { version } = JSON.parse(readFileSync(new URL("./apps/web/package.json", import.meta.url), "utf8")) as { version: string };

// The sitemap, from the same table as the pages: the app, then the overview and the articles.
const SITE = "https://lpviz.net";
const DOCS_LASTMOD = "2026-12-13";
const sitemapEntry = (loc: string, priority: string, lastmod?: string) =>
  `  <url>\n    <loc>${loc}</loc>\n${lastmod ? `    <lastmod>${lastmod}</lastmod>\n` : ""}    <changefreq>monthly</changefreq>\n    <priority>${priority}</priority>\n  </url>\n`;
const sitemap = () =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  sitemapEntry(`${SITE}/`, "1.0") +
  sitemapEntry(`${SITE}/projection/`, "0.9") +
  DOCS_SITES.flatMap(({ base, pages }) =>
    pages.map((page) => (page.slug === "index" ? sitemapEntry(`${SITE}${base}/`, "0.9", DOCS_LASTMOD) : sitemapEntry(`${SITE}${base}/${page.slug}`, "0.8", DOCS_LASTMOD))),
  ).join("") +
  `</urlset>\n`;

// The documentation pages are rendered from apps/web/docs into docs/<slug>.html
// at build time. In production, Cloudflare's asset server maps clean URLs onto
// them (html_handling: auto-trailing-slash): /docs and /docs/ serve
// docs/index.html, /docs/simplex serves docs/simplex.html. Vite's dev and
// preview servers render the same pages, and the sitemap, on request under the same URLs.
function docsPages(): Plugin {
  const middleware: Connect.NextHandleFunction = (req, res, next) => {
    const url = req.url ?? "";
    const queryIndex = url.search(/[?#]/);
    const pathname = queryIndex === -1 ? url : url.slice(0, queryIndex);
    if (pathname === "/sitemap.xml") {
      res.setHeader("Content-Type", "application/xml; charset=utf-8");
      res.end(sitemap());
      return;
    }
    for (const docs of DOCS_SITES) {
      if (!pathname.startsWith(docs.base)) continue;
      const rest = pathname.slice(docs.base.length);
      const slug = rest === "" || rest === "/" ? "index" : rest.match(/^\/([\w-]+)\/?$/)?.[1];
      const page = docs.pages.find((p) => p.slug === slug);
      if (!page) continue;
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(renderDocsPage(page, docs));
      return;
    }
    next();
  };

  return {
    name: "docs-pages",
    generateBundle() {
      for (const docs of DOCS_SITES) for (const page of docs.pages) this.emitFile({ type: "asset", fileName: `${docs.base.slice(1)}/${page.slug}.html`, source: renderDocsPage(page, docs) });
      this.emitFile({ type: "asset", fileName: "sitemap.xml", source: sitemap() });
    },
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}

// The solver worker's chunk is only requested once the bundle has run, a round trip the first
// solve of a cold shared link then waits for; a prefetch in the head lets it download alongside
// the bundle at idle priority, and the worker's own request finds it in the cache.
function prefetchWorker(): Plugin {
  return {
    name: "prefetch-worker",
    transformIndexHtml: {
      order: "post",
      handler(_html, { bundle }) {
        const worker = Object.keys(bundle ?? {}).find((file) => /^assets\/solverWorker-[\w-]+\.js$/.test(file));
        return worker ? [{ tag: "link", attrs: { rel: "prefetch", href: `/${worker}`, as: "script" }, injectTo: "head" }] : [];
      },
    },
  };
}

// /projection is the same bundle under its own URL: the app tells the two apart by the path
// (apps/web/src/app/site.ts). The asset server has no SPA fallback, so the build writes a copy of
// the page at projection/index.html, with its own title, description and canonical URL for
// search engines and link previews, which never run the script that retitles the page.
const PROJECTION_DESCRIPTION =
  "Drag a point and watch 28 ways of mapping it into a polygon: the exact Euclidean projection, Dykstra, ADMM, alternating projections, and the feasibility layers of hard-constrained neural networks — live in your browser.";
function projectionPage(html: string): string {
  const replaced = html
    .replace(/<title>[^<]*<\/title>/, "<title>lpviz: Visualize projections onto polyhedra</title>")
    .replace(/(<meta\s+name="description"\s+content=")[^"]*"/, `$1${PROJECTION_DESCRIPTION}"`)
    .replace(
      /(<meta\s+name="keywords"\s+content=")[^"]*"/,
      '$1lpviz, projection, Euclidean projection, Dykstra, alternating projections, Kaczmarz, ADMM, hard constraints, neural networks, DC3, RAYEN, visualize"',
    )
    .replace('<link rel="canonical" href="https://lpviz.net/" />', '<link rel="canonical" href="https://lpviz.net/projection/" />')
    .replace(/(<meta property="og:title" content=")[^"]*"/, '$1lpviz: Visualize projections onto polyhedra"')
    .replace(/(<meta\s+property="og:description"\s+content=")[^"]*"/, `$1${PROJECTION_DESCRIPTION}"`)
    .replace('<meta property="og:url" content="https://lpviz.net/" />', '<meta property="og:url" content="https://lpviz.net/projection/" />')
    .replace(/(<meta name="twitter:title" content=")[^"]*"/, '$1lpviz projection"')
    .replace(/(<meta\s+name="twitter:description"\s+content=")[^"]*"/, `$1${PROJECTION_DESCRIPTION}"`)
    .replace('"url": "https://lpviz.net/"', '"url": "https://lpviz.net/projection/"')
    .replace(
      /("description": ")Interactive web app for visualizing linear programming solvers[^"]*"/,
      '$1Interactive web app for visualizing projections onto polyhedra and the feasibility layers of hard-constrained neural networks."',
    )
    .replace(/<nav>[\s\S]*?<\/nav>/, '<nav><a href="/projection/docs/">lpviz projection documentation</a></nav>');
  if (replaced.includes('https://lpviz.net/" />') || !replaced.includes("projection/docs/")) throw new Error("projectionPage: index.html changed shape; update the rewrites");
  return replaced;
}
function projectionIndex(): Plugin {
  let outDir = "dist";
  return {
    name: "projection-index",
    apply: "build",
    configResolved(config) {
      outDir = config.build.outDir;
    },
    writeBundle() {
      mkdirSync(join(outDir, "projection"), { recursive: true });
      writeFileSync(join(outDir, "projection", "index.html"), projectionPage(readFileSync(join(outDir, "index.html"), "utf8")));
    },
  };
}

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(version) },
  resolve: {
    tsconfigPaths: true,
  },
  plugins: [docsPages(), prefetchWorker(), projectionIndex()],
  build: {
    outDir: "dist",
    sourcemap: true,
    rollupOptions: {
      input: "index.html",
    },
    chunkSizeWarningLimit: 1000,
    emptyOutDir: true,
  },
});
