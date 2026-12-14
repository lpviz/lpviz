// Renders a documentation page: the shared head, nav, pager, footer and JSON-LD
// around the page's body fragment. The output is plain, JavaScript-free HTML;
// vite.config.ts writes it to dist/docs/<slug>.html at build time and serves it
// on request in dev and preview.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DOCS_PAGES, type DocsPage } from "./pages";
import { PROJECTION_DOCS_PAGES } from "./projection/pages";

const ORIGIN = "https://lpviz.net";

/** A set of documentation pages: the LP site's at /docs, /projection's at /projection/docs. */
export interface DocsSite {
  /** the pages, the overview first */
  pages: readonly DocsPage[];
  /** URL prefix of the pages, without the trailing slash */
  base: string;
  /** the app the pages document */
  app: string;
  appDescription: string;
  /** the directory of the body fragments */
  dir: string;
}

const LP_DOCS: DocsSite = {
  pages: DOCS_PAGES,
  base: "/docs",
  app: "/",
  appDescription: "Interactive web app for visualizing linear programming solvers: Simplex, active-set methods, interior point methods, PDHG, the ellipsoid method, and the central path.",
  dir: import.meta.dirname,
};

const PROJECTION_DOCS: DocsSite = {
  pages: PROJECTION_DOCS_PAGES,
  base: "/projection/docs",
  app: "/projection/",
  appDescription:
    "Interactive web app for visualizing projections onto polyhedra: exact Euclidean projection, alternating projections, and the feasibility layers of hard-constrained neural networks.",
  dir: join(import.meta.dirname, "projection"),
};

export const DOCS_SITES: readonly DocsSite[] = [LP_DOCS, PROJECTION_DOCS];

// The page functions below read the site being rendered.
let site: DocsSite = LP_DOCS;
// The table is non-empty by construction (the overview is its first entry).
const overviewOf = () => site.pages[0]!;

const pagePath = (page: DocsPage): string => (page === overviewOf() ? `${site.base}/` : `${site.base}/${page.slug}`);
const pageUrl = (page: DocsPage): string => ORIGIN + pagePath(page);
const text = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
const title = (page: DocsPage): string => page.title ?? `${page.og.title} — lpviz Docs`;
const articlesOf = () => site.pages.slice(1);
// every article opens with its place under the overview
const breadcrumbs = (page: DocsPage): string =>
  page === overviewOf() ? "" : `        <p class="breadcrumbs"><a href="${pagePath(overviewOf())}">${text(overviewOf().nav)}</a> / ${text(page.nav)}</p>\n`;

// The page's schema.org graph: the app and its documentation collection on the overview, the
// article and its breadcrumbs on every other page.
function jsonLdGraph(page: DocsPage): object[] {
  if (page === overviewOf()) {
    return [
      {
        "@type": "WebApplication",
        "@id": `${ORIGIN}${site.app}#app`,
        name: "lpviz",
        url: `${ORIGIN}${site.app}`,
        description: site.appDescription,
        applicationCategory: "EducationalApplication",
        operatingSystem: "Any (web browser)",
      },
      {
        "@type": "CollectionPage",
        "@id": pageUrl(page),
        name: page.schema.name,
        description: page.schema.description,
        isPartOf: { "@id": `${ORIGIN}${site.app}#app` },
        hasPart: articlesOf().map((article) => ({ "@type": "TechArticle", name: article.schema.name, url: pageUrl(article) })),
      },
    ];
  }
  return [
    {
      "@type": "TechArticle",
      headline: page.og.title,
      description: page.schema.description,
      url: pageUrl(page),
      isPartOf: { "@type": "CollectionPage", "@id": pageUrl(overviewOf()) },
    },
    {
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "lpviz", item: `${ORIGIN}/` },
        { "@type": "ListItem", position: 2, name: overviewOf().nav, item: pageUrl(overviewOf()) },
        { "@type": "ListItem", position: 3, name: page.nav, item: pageUrl(page) },
      ],
    },
  ];
}

// JSON-LD as the page's <script> body, indented to sit inside the head.
const jsonLd = (page: DocsPage): string =>
  JSON.stringify({ "@context": "https://schema.org", "@graph": jsonLdGraph(page) }, null, 2)
    .split("\n")
    .map((line) => "      " + line)
    .join("\n");

// The last article's "next" leads back to the overview.
function pager(page: DocsPage): string {
  const i = site.pages.indexOf(page);
  const prev = site.pages[i - 1];
  const next = site.pages[i + 1] ?? overviewOf();
  const nextDir = page === overviewOf() ? "Start with →" : next === overviewOf() ? "Back to" : "Next →";
  const links: string[] = [];
  if (prev) links.push(`          <a href="${pagePath(prev)}"><span class="dir">${prev === overviewOf() ? "← Back to" : "← Previous"}</span>${text(prev.pager)}</a>`);
  links.push(`          <a class="next" href="${pagePath(next)}"><span class="dir">${nextDir}</span>${text(next.pager)}</a>`);
  return links.join("\n");
}

export function renderDocsPage(page: DocsPage, docs: DocsSite = LP_DOCS): string {
  site = docs;
  const body = readFileSync(join(site.dir, `${page.slug}.html`), "utf8");
  const nav = site.pages.map((p) => `        <a href="${pagePath(p)}"${p === page ? ' class="is-active" aria-current="page"' : ""}>${text(p.nav)}</a>`);
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${text(title(page))}</title>
    <meta
      name="description"
      content="${text(page.description)}"
    />
    <link rel="canonical" href="${pageUrl(page)}" />
    <link rel="stylesheet" href="/docs/docs.css" />
    <meta property="og:type" content="${page === overviewOf() ? "website" : "article"}" />
    <meta property="og:site_name" content="lpviz" />
    <meta property="og:title" content="${text(page.og.title)}" />
    <meta property="og:description" content="${text(page.og.description)}" />
    <meta property="og:url" content="${pageUrl(page)}" />
    <meta name="twitter:card" content="summary" />
    <meta name="twitter:title" content="${text(page.twitter.title)}" />
    <meta name="twitter:description" content="${text(page.twitter.description)}" />
    <script type="application/ld+json">
${jsonLd(page)}
    </script>
  </head>
  <body>
    <header class="site-header">
      <nav aria-label="Documentation">
        <a class="brand" href="${site.app}">lpviz${site === PROJECTION_DOCS ? " projection" : ""}</a>
${nav.join("\n")}
      </nav>
    </header>
    <main>
      <article>
${breadcrumbs(page)}${body}
        <nav class="pager" aria-label="Continue reading">
${pager(page)}
        </nav>
      </article>
    </main>
    <footer class="site-footer">
      <div>
        <a href="${ORIGIN}/">lpviz.net</a> · ${site === PROJECTION_DOCS ? `<a href="/docs/">LP solver docs</a>` : `<a href="/projection/docs/">Projection docs</a>`} · <a href="https://github.com/lpviz/lpviz">GitHub</a> · <a href="https://arxiv.org/abs/2604.27518">Paper (arXiv:2604.27518)</a> · Free &amp; open source, MIT licensed. All solvers run in your browser.
      </div>
    </footer>
  </body>
</html>
`;
}
