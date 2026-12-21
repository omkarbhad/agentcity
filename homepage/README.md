# Agentcity homepage

The marketing site for Agentcity at <https://codecity.magnova.ai>. It is a static
[Astro](https://astro.build) site: plain `.astro` components, one stylesheet of
design tokens, and no client framework.

## Run it locally

You need Node.js 22 and pnpm 9 (see [Getting Started](../docs/GETTING-STARTED.md)).

### macOS (Terminal)

```bash
cd agentcity/homepage
pnpm install
pnpm dev            # http://localhost:4321
```

### Windows (PowerShell or Command Prompt)

```powershell
cd agentcity\homepage
pnpm install
pnpm dev            # http://localhost:4321
```

From the repository root you can also run `pnpm dev:homepage` (port 3001).

| Command | What it does |
| --- | --- |
| `pnpm dev` | Dev server with hot reload |
| `pnpm build` | Static build into `dist/` |
| `pnpm preview` | Serve the built `dist/` locally |
| `pnpm astro check` | Type-check `.astro` files |

## Structure

```
homepage/
├── public/
│   ├── brand/logo.png          the Agentcity mark (also favicon-32.png)
│   ├── og.png                  1200x630 share image
│   └── assets/
│       ├── art/                section illustrations and the hero cover (hero-city-*.webp)
│       └── screens/            screenshots of the app
└── src/
    ├── pages/                  index, privacy, terms, 404
    ├── layouts/BaseLayout.astro
    ├── components/sections/    one file per page section
    ├── components/ui/          nav, footer, buttons, logo, icons
    ├── lib/                    site facts (site.ts), FAQ copy, icon set
    └── styles/global.css       design tokens and shared classes
```

## Design

Colours, spacing, radii and type sizes are tokens in `src/styles/global.css`. Use
the tokens instead of raw values. Text pairs must pass WCAG AA contrast, and
motion must respect `prefers-reduced-motion`.
