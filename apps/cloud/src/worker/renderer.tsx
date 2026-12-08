import { jsxRenderer } from "hono/jsx-renderer";
import { Link, Script, ViteClient } from "vite-ssr-components/hono";

// The console follows the OS theme. It sets shadcn's `.dark` class here, before the stylesheet paints, and keeps it in sync when the OS setting changes.
const followSystemTheme = `const m=matchMedia("(prefers-color-scheme: dark)");const s=()=>document.documentElement.classList.toggle("dark",m.matches);s();m.addEventListener("change",s);`;

export const renderer = jsxRenderer(({ children }) => (
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>sieve cloud console</title>
      <script dangerouslySetInnerHTML={{ __html: followSystemTheme }} />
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
