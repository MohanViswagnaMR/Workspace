# Workspace

**Version 4.1.0**

Open any folder or any file on your computer and read or edit it in place.
Built with **Vite + React 18**. There are no accounts and no backend, and
nothing is copied or converted: your files stay ordinary files where they are.

---

## Highlights

- **Open folder / Open file** — the start screen has two buttons and a
  **Recent** list split into folders and files, with All · Files · Folders
  tabs. Any folder opens as it is; a single file opens on its own.
- **Drag & drop to open** — drop any file or folder from your computer
  anywhere on the window; a full-window "Drop to open" veil shows while you
  drag.
- **Every file is listed** — text, code and Markdown are editable in place;
  PDFs, images, audio and video open read-only in the browser's own viewer;
  Word documents open in an editor that saves back to the real `.docx`;
  Excel and PowerPoint are read-only previews. Anything else shows a clear
  "Not supported" screen with the reason and a **Show as text** fallback.
- **Fast on big folders** — opening a folder only lists it; a file is read
  the first time you open it, so a folder with thousands of files opens at
  once. Renaming a file renames the real file, and a new file never takes a
  name that already exists.
- **One shell** — file tree on the left, open files as tabs, and the file in
  the middle. Add more folders to the sidebar, each saving to itself. The
  collapsed sidebar expands over the page while you hover it.
- **Write / Preview** — one toggle in the top bar. Preview locks every file:
  nothing can be typed, changed or saved, while selecting, copying and links
  still work. Markdown shows its rendered page.
- **Custom CSS** — upload one `.css` file in Settings → Appearance to change
  the colours, the look or the layout of the whole app. A starter file lists
  the colour tokens and the regions of the shell; `?safe` in the address
  skips it.
- **Notes pages** — block pages (headings, to-dos, toggles, callouts, code,
  images, tables) and multi-view databases are file types you can create;
  they are saved as Markdown with YAML frontmatter.
- **Helpful when it can't work** — if the browser can't open local files, a
  card explains why and gives the steps to fix it (for example the Brave
  setting), or says plainly that the browser isn't supported.
- **Google Drive** — existing Drive folders made by Workspace still open.
- **Installable PWA**, dark and light themes, 7 accent colours, Google Fonts,
  instant search, and a Motion on/off switch.

---

## Quick start

```bash
npm install
npm run dev
```

Open http://localhost:5173 and click **Open folder** or **Open file** — or
drag a file or folder from your computer onto the window.
Local folders and files need Chrome or Edge. In Brave, first enable
`brave://flags/#file-system-access-api`. Firefox and Safari can only use
Google Drive.

| Command           | Description                          |
|-------------------|--------------------------------------|
| `npm run dev`     | Start dev server with hot reload     |
| `npm run build`   | Production build into `dist/`        |
| `npm run preview` | Preview the production build         |

---

## Good to know

- **Your files are edited in place.** Saving writes straight to the real
  file; there is no copy and no separate "export".
- **A single open file is just that file.** The browser grants access to that
  one file only, so **New** asks where to save the new file (system Save box)
  and opens it; folders cannot be created until a folder is open.
- **Removing a file from the sidebar does not delete it.** In a plain folder
  it is only hidden and comes back when the folder is reopened.
- **No Trash button.** Since 4.1.0 the Trash page is no longer linked from
  the sidebar, so a page deleted in a Workspace-made folder cannot be
  restored from inside the app — its file is still in that folder's `trash/`
  directory on disk.
- **Drag & drop needs Chromium** (Chrome, Edge, Brave). Dropping several
  items opens the first one.
- **The browser asks for access again** after a restart: pick the entry in
  Recent ("click to allow access") and confirm.

---

## How your data is stored on disk

A plain folder or file you open is left exactly as it is. The layout below
applies only to **Workspace-made folders** (created by the app, or by an
earlier version) and to the notes pages and databases you create.

Each workspace is a self-describing folder tree. Pages with children become
folders holding a `master page.md`; leaf pages are single `.md` files. Ordering
and metadata live in each file's YAML frontmatter.

```
My Workspace/                 (the folder you picked — its name is the workspace title)
├── Upload/                   uploaded images & file attachments
│   └── sunset.jpg
└── Space/                    all top-level pages
    ├── Meeting Notes.md      a page with no children
    ├── Projects/             a directory WITHOUT master page.md → a FOLDER
    │   └── Roadmap.md
    └── Homework/             a page WITH children (has master page.md)
        ├── master page.md    the "Homework" page's own content
        ├── Essay.md
        └── Math/
            ├── master page.md
            ├── Problem set 1.md
            └── Problem set 2.md
```

A page file looks like this — readable on its own, no app required:

```markdown
---
id: n_start
title: Getting Started
icon: 📓
order: 0
type: page
favorite: true
---

# 📓 Getting Started

Welcome to your **connected workspace**.

> 💡 Callouts are blockquotes with a leading emoji.

- [x] To-dos are GitHub-style checkboxes
```

Databases keep their structure (properties, rows and views) in the frontmatter
`db:` block and render a readable Markdown table in the body.

There is **no JSON** anywhere in your data.

---

## Persistence & local state

- The **active workspace** (its type, name, and Drive folder id) plus your
  **theme** are remembered in small browser **cookies**, so the app reconnects to
  the same workspace on your next visit.
- For a Local workspace, the folder **handle** is kept in the browser's IndexedDB
  (it can't live in a cookie). Chromium asks you to re-grant access once per
  session — pick the entry under **Recent** on the start screen ("click to
  allow access").
- For Google Drive, the OAuth token lives in `sessionStorage`; sign in again if
  it has expired.

---

## Project structure

```
index.html          Boot screen, root mount point, PWA manifest + meta tags
vite.config.js      Vite config (vendor chunk splitting)
public/             Static assets copied to the site root
  manifest.webmanifest  PWA web app manifest (name, icons, colors, display)
  sw.js                 Service worker (offline app-shell cache)
  icon.svg / icon-*.png App icons (any + maskable) + apple-touch-icon
src/
  main.jsx          Entry point + service-worker registration
  App.jsx           Restores theme, renders the workspace
  workspace.jsx     App shell: modals, connection & persistence, page ops
  styles.css        Theme tokens, components, dark mode
  layouts/
    layout.jsx      BootScreen (the loading screen)
    homelayout.jsx  The shell: sidebar tree, tabs, topbar, Home/Trash pages
  pages/
    open.jsx        Start screen: Open folder · Open file · Recent
    start.jsx       The connect / create dialog used inside the app
  components/
    Navbar.jsx      Shared site navbar + footer (welcome/start pages)
    FsHelp.jsx      Why files can't be opened here + how to fix it
    SlashMenu.jsx   The "/" command menu
    ContextMenu.jsx Generic right-click menu primitive
    RightClickMenu.jsx  Block right-click menu + format toolbar
    ui/             Small UI primitives (button, icons, popup, select,
                    save pill, brand)
  views/
    smart.jsx       Block editor (smart pages) + databases
    markdown.jsx    Simple raw-markdown page editor
    coderpage.jsx   Code / text file editor
    officepage.jsx  Word editor + Excel/PowerPoint viewer (reads OOXML with
                    no dependencies)
    fileview.jsx    Read-only viewer for images, audio and video + the
                    "Not supported" screen
    pdfview.jsx     PDF viewer (pdf.js)
  services/
    spellcheck.js   Offline spell-check dictionary + suggestions
    theme.js        Accent colors, fonts, Google Fonts loading, custom CSS
  storage/
    markdown.js     Workspace ⇄ folder-of-Markdown serialization (pure)
    localfs.js      Local folder storage (File System Access API + IndexedDB)
    cloudstorage.js Google Drive folder-tree mirror
    cookies.js      Tiny cookie helpers (active-workspace pointer + theme)
  lib/
    utils.js        Tiny shared helpers (ids, class join, formatting)
```

---

## Progressive Web App

Workspace is an installable PWA. In a supported browser you'll get an **Install**
option (address-bar icon or menu) to add it to your desktop or phone; it then
launches in its own standalone window.

- **Offline** — a hand-rolled service worker (`public/sw.js`) precaches the app
  shell and serves Vite's hashed assets stale-while-revalidate, so the app opens
  with no network. Your notes are already local Markdown files (or Google Drive),
  so editing works offline for Local workspaces.
- **Network stays untouched for auth/sync** — the service worker never intercepts
  cross-origin requests, so Google sign-in (`accounts.google.com`) and the Google
  Drive API always talk to the network directly.
- **Updates** — the worker uses the classic lifecycle (no forced reloads); a new
  version activates once all tabs are closed. Bump the `CACHE` constant in
  `sw.js` on each release to refresh the shell.
- The worker registers in **production builds only**, so it never interferes with
  the dev server's hot reload. Test it with `npm run build && npm run preview`.

> Deploying under a sub-path? The manifest and service worker assume the site is
> served from the origin root (`/`). If you set a Vite `base`, adjust the paths in
> `manifest.webmanifest`, `sw.js`, and the registration in `main.jsx` to match.

---

## Tech stack

| Layer      | Technology                                    |
|------------|-----------------------------------------------|
| Build tool | Vite 6                                        |
| UI         | React 18                                      |
| Storage    | File System Access API · Google Drive API     |
| Frontmatter| js-yaml                                        |
| Icons      | lucide-react                                   |
| PDFs       | pdfjs-dist                                     |
| Office files| none — OOXML unzipped with `DecompressionStream`, parsed with `DOMParser` |

---

## Deployment

The built `dist/` folder is a static site — host it anywhere (Vercel, Netlify,
GitHub Pages, any static host). To use Google Drive on a deployed site, add the
site's origin as an **Authorised JavaScript origin** on the Google Cloud OAuth
client, and ensure the Google Drive API is enabled.

---

## Versions

Current release: **4.1.0**. Full release notes live in the [`versions/`](./versions)
folder.

| Version | Date       | Highlights                                                        |
|---------|------------|-------------------------------------------------------------------|
| [4.1.0](./versions/v4.1.0.md) | 2026-12-27 | Drag & drop release — drop any **file or folder** on the window to open it (animated full-window veil); **Recent** split into folders and files with All · Files · Folders tabs; **New** in a single-file workspace asks where to save; collapsed sidebar **expands on hover**; Import and Trash buttons removed from the sidebar footer |
| [4.0.0](./versions/v4.0.0.md) | 2026-12-27 | Open anything — **any folder or single file** opens in place (nothing copied or converted); file, **PDF** and **Office** views (`.docx` editable); Write / Preview toggle; custom CSS; new start screen; plugins, plugin registry, Code layout and welcome pages **removed** |
| [3.0.0](./versions/v3.0.0.md) | 2026-07-19 | Plugins & the Code layout — **typed plugin system** (pages, file handlers, CSS **themes**) with per-hash consent, permissions & uninstall; the community **plugin registry** (auto-tested, pinned-SHA index) + in-app **Plugin Store**; VS Code-style **Code layout** (menus, extensions view, trash, real terminal, raw-`.md` switch); guided **create-workspace wizard** (layout/theme/plugins/starter pages); simple `.md` pages, name-first creation, redesigned welcome page, rose default accent, `src/` restructure |
| [2.4.0](./versions/v2.4.0.md) | 2026-07-11 | Folders, tables & customization — **folders** (bare directories, no master page), **simple tables** (GFM) + **smart tables** (multi-view, rows are pages), per-page **table of contents**, custom templates + **GitHub template repositories**, sectioned Settings with font size & **Google Fonts**, md-mark default icons, icon+title header row, word/paragraph/block counts, sidebar collapse button & icon rail, multi-block turn-into fix |
| [2.3.0](./versions/v2.3.0.md) | 2026-07-11 | Performance release — typing re-renders only the edited block (memoized editor), O(n) sidebar tree, database views keep state across edits (calendar/board fix), **Google Drive opens ~5–10× faster** (parallel I/O), lighter saves, lazy-loaded Docs/About pages (−30 KB main bundle), deferred spell-check dictionary, text-preview & upload-memory fixes |
| [2.2.1](./versions/v2.2.1.md) | 2026-07-11 | Editor polish release — selection-aware backspace/delete, backspace merges text up (caret at the junction), slash only opens after whitespace and converts the block in place, combined right-click menu with a format toolbar on top, inline-code styling + toggle-off, **offline spell-check with inline suggestions**, undo/redo merge-duplication fix, click-empty-space adds a block, and **/bold · /italic · /red · /yellow-highlight** slash formatting commands |
| [2.2.0](./versions/v2.2.0.md) | 2026-07-08 | First-impression release — **Welcome page** for first-time visitors (with About & Self-hosting pages) vs the classic **Start page** for returning users; one-click in-memory **demo workspace** with "Keep this workspace" conversion; version badge; empty new workspaces; subpage-only sidebar chevrons |
| [2.1.1](./versions/v2.1.1.md) | 2026-07-08 | Editor bug-fix release — phantom empty blocks fixed, Enter splits paragraphs, clickable links, right-click format menu (colour/highlight), multi-block selection, forward-delete merge, menus stay on screen |
| [2.1.0](./versions/v2.1.0.md) | 2026-07-04 | Progressive Web App — installable, offline app shell, service worker, web manifest & icons; app renamed to just **Workspace** |
| [2.0.1](./versions/v2.0.1.md) | 2026-07-04 | Google Drive fixes (open/browse/reconnect); homepage navbar; in-app Docs page; Manage workspaces (rename/description/delete); save-state indicator; dark+violet default; `Alt+N` / `Ctrl+Enter` shortcuts |
| [2.0.0](./versions/v2.0.0.md) | 2026-07-03 | Firebase/accounts removed; plain-Markdown storage (Local + Google Drive); `info.md`, `trash/` & `archive/` folders; homepage; Trash/Archive/Templates as full pages |
| [1.2.0](./versions/v1.2.0.md) | 2026-05-29 | File attachment, storage icons, code-block redesign               |
| 1.1.0   | 2026-05-28 | Feature-complete initial release                                  |
| 1.0.0   | —          | Initial commit / project scaffold                                 |
