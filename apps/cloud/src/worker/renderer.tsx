import { jsxRenderer } from "hono/jsx-renderer";
import { Link, Script, ViteClient } from "vite-ssr-components/hono";

// Sets shadcn's `.dark` class before the stylesheet paints, so there is no flash of the wrong theme. The choice saved by the
// console's theme menu (localStorage "sieve.theme", see src/client/lib/theme.ts) wins; without one the console follows the OS,
// also when the OS setting changes later.
export const themeScript = `const m=matchMedia("(prefers-color-scheme: dark)");const s=()=>{let t=null;try{t=localStorage.getItem("sieve.theme")}catch{}document.documentElement.classList.toggle("dark",t==="dark"||(t!=="light"&&m.matches))};s();m.addEventListener("change",s);`;

export const renderer = jsxRenderer(({ children }) => (
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>sieve cloud console</title>
      <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      <ViteClient />
      <Link href="/src/client/styles/index.css" rel="stylesheet" />
      <Script src="/src/client/main.tsx" />
    </head>
    <body>
      {children}
      <noscript>The sieve console needs JavaScript. The sync API and /mcp work without it.</noscript>
    </body>
  </html>
));
