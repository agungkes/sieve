## Styling

Stack: Tailwind CSS v4 + shadcn/ui. Styles live in `className`; no separate CSS file per component.

- Tailwind is v4 and is configured in CSS, not JS. Design tokens (colors, fonts, radius, spacing) live in `@theme` and CSS variables in `src/client/styles/index.css`. There is no `tailwind.config.js`: do not create one, and do not write `@tailwind base`.
- Use theme tokens (`bg-primary`, `text-muted-foreground`, `p-4`). Arbitrary values like `bg-[#3b82f6]` or `p-[13px]` need a reason. If a value repeats, add it to `@theme` instead.
- v4 renamed some utilities. Write the v4 name: `shadow-xs` (was `shadow-sm`), `shadow-sm` (was `shadow`), `rounded-xs` (was `rounded-sm`), `rounded-sm` (was `rounded`), `outline-hidden` (was `outline-none`), `ring-3` (was `ring`), `bg-black/50` (not `bg-opacity-50`), `shrink-0` and `grow` (not `flex-shrink-0` and `flex-grow`).
- UI components come from shadcn/ui in `src/client/components/ui/`. Before building a dialog, dropdown, select, tabs, tooltip, and so on, check that folder first, then add the missing one with `bunx --bun shadcn@latest add <name>` (run from `apps/cloud`). Never hand-write a component shadcn already provides.
- Files in `src/client/components/ui/` are our code. When a new variant is needed, add it there with `cva` instead of overriding classes at every call site.
- Merge classes with `cn()` from `@/lib/utils`, never with string concatenation. `@/` maps to `src/client/`.
- No inline `style={{}}` except for values computed at runtime (for example a width from data). No CSS-in-JS.
- Never remove focus styles. If you use `outline-hidden`, add a `focus-visible:` ring.
- If dark mode is enabled, it uses the `.dark` class and the CSS variables shadcn generated. Check new UI in both themes.
- The signed-in console renders inside the app shell in `src/client/components/app-shell/` (shadcn `sidebar-07`, adapted): workspace switcher, a link to the workspace's projects and members, project, owner and platform admin links, a footer with the theme menu (`src/client/lib/theme.ts`, applied before paint by the inline script in `src/worker/renderer.tsx`), the profile link and Sign out, and a breadcrumb built from `title` and `parent` in `src/client/routes.ts`. A route joins the shell through its `layout`.

## Imports

- `@/*` is `src/client/*` (browser code). `@worker/*` is `src/worker/*` (Worker code). Tests import `scripts/` through `@scripts/*`, and the Worker reads its version through `@cloud/package.json`. `@agungkes/sieve-core` stays a package import.
- No parent-relative imports (`../`) in `src/`, `test/` or `scripts/`. Same-directory `./` imports are fine, for example a page-local component next to its page.
- Boundaries: Worker, test and script code never imports `@/`; browser code never imports `@worker/`, `@scripts/` or `@cloud/` (it would pull server code into the browser bundle).
- The aliases are declared in `tsconfig.json` (Worker, tests, scripts; Bun reads it for `bun test` and `bun run scripts/...`), `src/client/tsconfig.json` (`@/` only) and `vite.config.ts` `resolve.alias` (Vite bundles both the console and the Worker). `test/imports.test.ts` fails on any `../` import or boundary violation.
