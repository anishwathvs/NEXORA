# NEXORA — Frontend

React 19 + TypeScript + Vite 8 + Tailwind CSS 4.

```bash
cp .env.example .env.local
npm install
npm run dev               # http://localhost:5173 (proxies /api to the backend)
```

| Script | Purpose |
| --- | --- |
| `dev` | Vite dev server |
| `build` | Type-check (`tsc -b`) and production build to `dist/` |
| `preview` | Serve the production build |
| `lint` / `typecheck` | Oxlint, TypeScript |

## Layout

```
src/
  main.tsx                entry point
  index.css               Tailwind import + design tokens (@theme)
  app/modules.ts          module registry → routes and navigation
  app/router.tsx          React Router configuration
  components/ui/          design-system primitives (Button, Card, Badge, ...)
  components/layout/      AppShell, Sidebar, TopBar
  pages/                  route components
  lib/                    config, API client, hooks
```

Design tokens and component conventions are documented in
[`../docs/design-system.md`](../docs/design-system.md).
