# UI reference

Mockup of the main screens. Live version: https://claude.ai/artifact/5xuo5bALhbwCArJp3yLh6S

Files are Design Component pages (`.dc.html`): plain HTML with inline styles, rendered in the canvas editor. Use them as the reference for layout, density, colors and copy, not as code to ship. `{{name}}` holes are placeholders filled from the script at the bottom of each file.

The Tomator branding, loading and empty states in [§6 of the spec](../spec.md#6-sections-and-ui-flows) supplement these mockups. Keep the existing spacing and status colors in the working views.

| File | Screen | Route |
|---|---|---|
| Map.dc.html | Screen map with transitions | — |
| Home.dc.html | Landing (signed out) | `/` |
| Auth.dc.html | Signing in / sign-in error / session expired | `/auth/callback`, `/?error=…` |
| Install.dc.html | App not installed | `/install` |
| Repos.dc.html | Repositories, grouped: personal first, then orgs | `/repos` |
| Main.dc.html | Actions: workflows, runs, dispatch form | `/:o/:r/actions/:workflow?` |
| Run.dc.html | Run card | `/:o/:r/runs/:id` |
| Editor.dc.html | CI editor graph | `/:o/:r/editor` |
| Publish.dc.html | Publish: diff, validation, commit/PR | `/:o/:r/editor/publish` |

Design tokens used: background `#0d1117`, surface `#161b22`, header `#010409`, border `#30363d`/`#21262d`, text `#e6edf3`, muted `#8b949e`, accent `#4493f8`, success `#3fb950`, warning `#d29922`, danger `#f85149`, primary button `#238636`. Fonts: Inter, JetBrains Mono. Dark theme is the default; light theme is a toggle.
