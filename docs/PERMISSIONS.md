# Plugin permissions reference

Workspace custom-page plugins (`plugins/<id>/` inside a workspace folder) must
**declare every app service they use** in their `manifest.json`. The user sees
the requested list when enabling the plugin and can revoke each permission at
any time in **Settings → Plugins**. Undeclared or revoked calls **throw** — so
declare only what you call, and wrap api calls in `try/catch`.

The single source of truth in code is the `PERMISSIONS` registry in
[`src/plugins.jsx`](../src/plugins.jsx). This file, that registry, and the
in-app **Docs → Plugins & permissions** section must be kept in sync.

## Declaring permissions

```json
{
  "id": "my-plugin",
  "name": "My Plugin",
  "version": "1.0.0",
  "type": "page",
  "layout": "all",
  "entry": "page.jsx",
  "icon": "🧩",
  "description": "One line",
  "apiVersion": 1,
  "permissions": ["pages:read"]
}
```

`type` says what the plugin *is*. The type registry lives in
[`src/services/plugin.js`](../src/services/plugin.js) (`PLUGIN_TYPES`) and is
**append-only** — a planned type is listed there *before* it's implemented, so
older app versions reject it with a clear "planned, not yet supported" message
instead of "unknown".

- **Supported**: `page` (the default — a custom page type, optionally a file
  handler via `"handles"`) and `theme` (a CSS-only skin).
- **Planned**: `layout`, `icons`, `syntax`, `components` — declaring one fails
  the compatibility test cleanly today; a truly unknown type fails with the
  supported-types list.

A minimal **theme** plugin is just a manifest plus a css file:

```json
{ "id": "my-theme", "name": "My Theme", "version": "1.0.0",
  "type": "theme", "styles": "theme.css" }
```

Themes are **CSS-only** — the css is injected app-wide (unscoped) while the
theme is enabled in **Settings → Plugins**, and is never executed as code.
They are **not permission-bearing**: a theme gets no `api` access at all (it
has no code to call it with), but still goes through the enable/consent gate
because CSS alone can visually spoof UI. `"styles"` defaults to `theme.css`
when present; themes need no `entry` file.

`layout` says which app layout the plugin's pages render in: `"home"` (the
Notion-style layout), `"code"` (the VS Code-style layout) or `"all"` (the
default). A page whose plugin is scoped to the other layout shows a
"switch layouts" card instead of rendering, and layout-scoped plugins are
offered only in their layout's creation menus.

## Available permissions

| Permission | Grants | Api surface |
| --- | --- | --- |
| `pages:read` | See the id, title and kind of every live page in the workspace | `api.listPages()` → `[{ id, title, kind }]` |
| `pages:navigate` | Navigate the user to another page | `api.openPage(id)` |
| `files:read` | Read the bytes of the binary document attached to **this** page | `api.readFile()` → `Promise<ArrayBuffer>` |
| `files:write` | Overwrite the binary document attached to **this** page | `api.writeFile(bytes)` → `Promise` |

These two are how a plugin edits a **binary** document. Some formats — the
Office ones, for instance — can't be a `file` page, because a `file` page's
content is a text string written straight back to disk, which would corrupt
them. Instead the document is stored byte-for-byte in the workspace's
`Upload/` folder and the page holds a JSON pointer to it in its own `data`:

```json
{ "localName": "1738…_report.docx", "name": "report.docx", "ext": "docx", "size": 41234 }
```

Both calls **take no path argument** — they are bound to the page being
rendered, so a plugin cannot name another page's file. `readFile()` rejects
when the attachment is missing; `writeFile(bytes)` accepts an `ArrayBuffer`,
`Uint8Array` or `Blob` and replaces the stored file in place, keeping its
name so the page's pointer stays valid.

The built-in **Office Viewer** (`office-viewer`) is the reference
implementation — see `src/views/officepage.jsx`. It is also the reference for
how to write a binary format back **without losing data**: it copies every
part of the original ZIP package except the one it edits, re-emits body
elements it cannot model as their exact original XML, and clones the original
formatting properties onto the elements it does rebuild. A plugin that
regenerates a document from scratch will quietly destroy whatever it does not
understand, so don't.

**No permission needed** for:

| Always available | What it is |
| --- | --- |
| `data` / `setData` | Read and write **this page's own content** (a JSON object for custom pages, the raw file text for file handlers) |
| `node` | `{ id, title, ext }` of the page being shown |
| `api.theme` | `'light'` or `'dark'` — style accordingly |

Unknown permission strings are flagged by the compatibility test ("permissions
recognized" check fails) and are never granted.

## How enforcement works

- The `api` object handed to your component is **gated per call**:
  - not declared in `manifest.json` → the call throws
    `Permission "…" is not declared in this plugin's manifest.json.`
  - declared but revoked by the user → the call throws
    `Permission "…" was revoked — re-enable it in Settings → Plugins.`
- Grants are stored per plugin id in the browser (`localStorage`
  `wsPluginPerms:<id>`), defaulting to *granted* for everything declared —
  the user consented to that list when enabling the plugin.
- Changing any plugin file changes its content hash, which re-triggers the
  enable/consent screen (and re-runs the compatibility test).

## API versioning

The plugin contract is **append-only**: fields are added, never removed or
changed in meaning. `manifest.json` may declare `"apiVersion"` (defaults to
`1`); the app checks it against its supported versions at every load and
install. A plugin targeting an unsupported version shows a clear
"needs an update" report instead of running.

## Adding a new permission (app contributors)

1. Add the key to `PERMISSIONS` in `src/plugins.jsx` with a short `label`
   (shown on toggles/consent) and `desc` (one sentence, names the api call).
2. Gate the new api member in `PluginHost` with `gate('<key>', fn)`.
3. Document it in this file, in the in-app Docs section
   (`src/sitepages.jsx` → "Plugins & permissions"), and in the AI prompt
   (`PLUGIN_AI_PROMPT` in `src/workspace.jsx`).
4. Never repurpose or rename an existing key — add a new one.
