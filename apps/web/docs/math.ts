// LaTeX in the docs, typeset at build time with KaTeX so the pages stay JavaScript-free.
// Write \( ... \) for inline math and \[ ... \] for display math in a page's body fragment;
// a malformed formula fails the build. The stylesheet and its woff2 fonts are served
// under /docs/katex/.

import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import katex from "katex";

const KATEX_DIST = dirname(createRequire(import.meta.url).resolve("katex/dist/katex.min.css"));
export const KATEX_CSS_PATH = "/docs/katex/katex.css";

// The body fragments are HTML, so `<`, `>` and `&` inside a formula arrive escaped.
const unescape = (s: string): string => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

export const hasMath = (html: string): boolean => /\\\(|\\\[/.test(html);

export function renderMath(html: string): string {
  return html.replace(/\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)/g, (_, display: string | undefined, inline: string | undefined) =>
    katex.renderToString(unescape(display ?? inline ?? ""), { displayMode: display !== undefined, throwOnError: true, output: "htmlAndMathml" }),
  );
}

// The stylesheet with only its woff2 sources (every browser lpviz supports reads woff2), and those fonts.
export function katexAssets(): { fileName: string; source: string | Uint8Array }[] {
  const css = readFileSync(join(KATEX_DIST, "katex-swap.min.css"), "utf8").replace(/src:url\((fonts\/[\w-]+\.woff2)\) format\("woff2"\)[^;}]*/g, 'src:url($1) format("woff2")');
  const fonts = readdirSync(join(KATEX_DIST, "fonts")).filter((f) => f.endsWith(".woff2"));
  return [{ fileName: "docs/katex/katex.css", source: css }, ...fonts.map((f) => ({ fileName: `docs/katex/fonts/${f}`, source: new Uint8Array(readFileSync(join(KATEX_DIST, "fonts", f))) }))];
}
