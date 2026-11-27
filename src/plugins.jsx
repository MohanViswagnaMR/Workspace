/* =========================================================================
   plugins.jsx — CUSTOM PAGE PLUGINS (lazy chunk)
   -------------------------------------------------------------------------
   A plugin is a folder inside the workspace: plugins/<id>/ containing
     manifest.json   { id, name, version, entry, icon, description }
     <entry>.jsx     default-exports a React component (JSX allowed)
     *.js / *.jsx    extra modules, imported relatively: import x from './lib.js'
     styles.css      optional, injected scoped to the plugin's container

   The component contract:
     export default function MyPage({ data, setData, node, api }) { … }
     data    — the page's saved state (parsed JSON from the page file body)
     setData — persist new state (goes through the normal save pipeline)
     node    — { id, title } of the page instance
     api     — { listPages(), openPage(id), theme }

   JSX is transpiled IN THE BROWSER with sucrase (this file is a lazy chunk,
   so sucrase never loads unless a workspace actually uses plugins).
   `import React from 'react'` resolves to the app's own React.

   SECURITY: plugins run with full app privileges (that is the point — the
   user asked for full control). The mitigation is the consent gate below:
   a plugin only runs after the user explicitly enables it, and consent is
   remembered per CONTENT HASH — if any plugin file changes, the gate asks
   again. Never bypass the gate.
   ========================================================================= */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { transform } from 'sucrase';
import { readLocalPlugins } from './storage/localfs.js';
import { readDrivePlugins } from './storage/cloudstorage.js';
import { PLUGIN_TYPES, SUPPORTED_PLUGIN_TYPES } from './services/plugin.js';
// the REAL source of the IDE-style editor — bundled as text so the built-in
// 'coder-page' plugin can never drift from src/views/coderpage.jsx
import coderPageSrc from './views/coderpage.jsx?raw';
// same trick for the Office viewer — one source of truth per built-in plugin
import officePageSrc from './views/officepage.jsx?raw';

/* ------------------------------------------------------ contract version -- */
/* The plugin API contract is APPEND-ONLY: fields are added, never removed or
   changed in meaning. Bump API_VERSION only on a real break, and keep old
   versions in SUPPORTED_API_VERSIONS for as long as possible. */
export const API_VERSION = 1;
const SUPPORTED_API_VERSIONS = [1];

/* What a plugin IS. The type registry — supported ('page', 'theme') and
   planned types — lives in ./services/plugin.js (imported above); a future
   type is listed there BEFORE it is implemented, so older app versions
   reject it cleanly ("planned, not yet supported") via the compat test
   instead of misrendering it. */

/* Which app LAYOUT a plugin works in: 'home' (the Notion-style layout),
   'code' (the VS Code-style layout) or 'all'. Pages of a plugin scoped to
   another layout show a "switch layout" card instead of rendering. */
const PLUGIN_LAYOUTS = ['home', 'code', 'all'];

/* ----------------------------------------------------------- permissions -- */
/* Every service a plugin can ask for, beyond its own page's data (data/setData
   need no permission — they only touch the plugin's own page file). A plugin
   must DECLARE a permission in manifest.json to get it, the consent screen
   shows the list, and the user can revoke each one later in Settings →
   Plugins. Undeclared/revoked calls throw a clear error.
   THIS REGISTRY IS THE SOURCE OF TRUTH — when adding a permission, also update
   docs/PERMISSIONS.md, the "Plugins & permissions" section in sitepages.jsx,
   the PLUGIN_AI_PROMPT in workspace.jsx, and gate the api in PluginHost. */
export const PERMISSIONS = {
  'pages:read':     { label: 'See your pages',  desc: 'List the titles of pages in this workspace (api.listPages)' },
  'pages:navigate': { label: 'Open pages',      desc: 'Navigate you to another page (api.openPage)' },
  'files:read':     { label: 'Read this page’s attached file', desc: 'Read the bytes of the document attached to THIS page — never any other file (api.readFile)' },
  'files:write':    { label: 'Save changes to this page’s attached file', desc: 'Overwrite the document attached to THIS page — never any other file (api.writeFile)' },
};

/* Per-plugin grants live in localStorage as {perm: bool}. Default: everything
   the manifest declares is granted (the user saw the list when enabling).
   KEY FORMAT SHARED with the Settings UI in workspace.jsx — keep in sync. */
const permsKey = id => 'wsPluginPerms:' + id;
export function getGrantedPerms(p) {
  try {
    const s = JSON.parse(localStorage.getItem(permsKey(p.id)) || 'null');
    if (s && typeof s === 'object' && !Array.isArray(s)) return s;
  } catch (_) {}
  return Object.fromEntries((p.manifest.permissions || []).map(k => [k, true]));
}

/* ------------------------------------------------------------ discovery -- */
function parseManifest(raw) {
  let m = {};
  try { m = JSON.parse(raw.files['manifest.json'] || '{}'); } catch (_) {}
  return {
    id: raw.id,
    name: typeof m.name === 'string' && m.name ? m.name : raw.id,
    version: typeof m.version === 'string' ? m.version : '0.0.0',
    entry: typeof m.entry === 'string' && raw.files[m.entry] ? m.entry
      : ['page.jsx', 'page.js', 'index.jsx', 'index.js'].find(f => raw.files[f]) || null,
    icon: typeof m.icon === 'string' ? m.icon : '🧩',
    description: typeof m.description === 'string' ? m.description : '',
    // file extensions this plugin can open as a FILE HANDLER — ".py"/"py" both ok
    handles: Array.isArray(m.handles)
      ? m.handles.filter(h => typeof h === 'string')
          .map(h => h.replace(/^\./, '').toLowerCase()).filter(Boolean)
      : [],
    apiVersion: typeof m.apiVersion === 'number' ? m.apiVersion : 1,
    // plugin type — 'page' is the default; see PLUGIN_TYPES in services/plugin.js
    type: typeof m.type === 'string' && m.type ? m.type.toLowerCase() : 'page',
    // theme css file — explicit "styles" field, else theme.css if present.
    // (for type 'theme', `entry` may stay null — themes have no code at all)
    styles: typeof m.styles === 'string' && raw.files[m.styles] ? m.styles
      : (raw.files['theme.css'] ? 'theme.css' : null),
    // which layout the plugin is for — 'home' | 'code' | 'all' (default)
    layout: typeof m.layout === 'string' && m.layout ? m.layout.toLowerCase() : 'all',
    permissions: Array.isArray(m.permissions)
      ? m.permissions.filter(p => typeof p === 'string') : [],
  };
}

/* -------------------------------------------------- compatibility test -- */
/* Runs on install AND every discovery (each app load / workspace switch), so
   a plugin that stopped being compatible is caught before it renders. */
export function testPluginCompat(entry) {
  const checks = [];
  const add = (label, pass, detail = '') => checks.push({ label, pass, detail });
  const m = entry.manifest;
  const isTheme = m.type === 'theme';   // css-only — no entry file, no compile
  add('manifest.json valid', !!entry.files['manifest.json'] && (isTheme || !!m.entry),
    !entry.files['manifest.json'] ? 'file missing'
      : !isTheme && !m.entry ? 'no entry file (need page.jsx or an "entry" field pointing at an existing file)' : '');
  add(`API version ${m.apiVersion} supported`, SUPPORTED_API_VERSIONS.includes(m.apiVersion),
    SUPPORTED_API_VERSIONS.includes(m.apiVersion) ? ''
      : `this app supports API version${SUPPORTED_API_VERSIONS.length > 1 ? 's' : ''} ${SUPPORTED_API_VERSIONS.join(', ')} — the plugin needs an update`);
  add(`plugin type "${m.type}" supported`, SUPPORTED_PLUGIN_TYPES.includes(m.type),
    SUPPORTED_PLUGIN_TYPES.includes(m.type) ? ''
      : PLUGIN_TYPES[m.type] ? `"${m.type}" plugins are planned but not yet supported by this app version`
      : `this app supports: ${SUPPORTED_PLUGIN_TYPES.join(', ')}`);
  add(`layout "${m.layout}" recognized`, PLUGIN_LAYOUTS.includes(m.layout),
    PLUGIN_LAYOUTS.includes(m.layout) ? '' : `must be one of: ${PLUGIN_LAYOUTS.join(', ')}`);
  const unknown = (m.permissions || []).filter(p => !PERMISSIONS[p]);
  add('permissions recognized', unknown.length === 0,
    unknown.length ? `unknown: ${unknown.join(', ')} — this app cannot grant them` : '');
  if (isTheme) {
    add('theme.css present', !!m.styles && !!entry.files[m.styles],
      m.styles && entry.files[m.styles] ? '' : 'a theme needs a css file — a "styles" field pointing at one, or theme.css');
  } else if (m.entry && entry.files[m.entry]) {
    try { compilePlugin(entry.files, m.entry); add('code compiles & exports a component', true); }
    catch (e) { add('code compiles & exports a component', false, String(e.message || e)); }
  }
  return { ok: checks.every(c => c.pass), checks };
}

async function hashPlugin(files) {
  const text = Object.keys(files).sort().map(k => k + ' ' + files[k]).join('');
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/* Discover the active workspace's plugins → [{ id, manifest, files, hash }].
   The sample plugins ship BUILT-IN and work in every workspace type (so e.g.
   the Coder Page opens local .py/.js files out of the box) — a workspace
   plugin with the same id overrides its built-in. Built-ins stay LAST so a
   workspace handler claiming the same extension wins resolveHandler's
   first-match. */
export async function discoverPlugins(activeWorkspace) {
  let raw = [];
  try {
    if (activeWorkspace?.type === 'local') raw = await readLocalPlugins(activeWorkspace.id);
    else if (activeWorkspace?.type === 'gdrive') raw = await readDrivePlugins(activeWorkspace.folderId || activeWorkspace.id);
  } catch (_) { raw = []; }
  const list = await Promise.all(raw.map(buildPluginEntry));
  for (const b of [SAMPLE_PLUGIN, CODER_PLUGIN, OFFICE_PLUGIN, SAMPLE_THEME]) {
    if (list.some(p => p.id === b.id)) continue;
    list.push({ ...await buildPluginEntry(b), builtin: true });
  }
  return list;
}

/* Build one plugins-list entry from raw {id, files}: manifest + content hash +
   compatibility report + permission info (labels resolved for the Settings UI,
   which cannot import this chunk). Used by discovery and runtime installs. */
export async function buildPluginEntry(raw) {
  const entry = { id: raw.id, files: raw.files, manifest: parseManifest(raw), hash: await hashPlugin(raw.files) };
  entry.compat = testPluginCompat(entry);
  entry.enabled = isEnabled(entry);   // consent SNAPSHOT for the UI (ThemeStyles, Settings)
  entry.permInfo = (entry.manifest.permissions || []).map(k => ({
    key: k,
    label: PERMISSIONS[k]?.label || k,
    desc: PERMISSIONS[k]?.desc || 'Unknown permission — this app cannot grant it.',
    known: !!PERMISSIONS[k],
  }));
  return entry;
}

/* ------------------------------------------------------ GitHub install -- */
/* Accepts "github.com/owner/repo" (plugin at the repo root) or a folder link
   "github.com/owner/repo/tree/<branch>/<path>". Returns { id, files } after
   downloading the folder's text files via the GitHub contents API. */
export function parseGithubPluginUrl(u) {
  const m = String(u || '').trim().match(
    /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^\/\s]+)\/([^\/\s]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^\/\s]+)(?:\/(.*?))?)?\/?$/);
  if (!m) return null;
  return { owner: m[1], repo: m[2], ref: m[3] || '', path: (m[4] || '').replace(/\/+$/, '') };
}

const PLUGIN_INSTALL_FILE_RE = /\.(json|jsx?|css|md)$/i;
export async function fetchGithubPlugin(url) {
  const ref = parseGithubPluginUrl(url);
  if (!ref) throw new Error('Enter a GitHub link — e.g. github.com/user/my-plugin or …/tree/main/plugins/my-plugin');
  const api = `https://api.github.com/repos/${ref.owner}/${ref.repo}/contents/${ref.path}` +
    (ref.ref ? `?ref=${encodeURIComponent(ref.ref)}` : '');
  const res = await fetch(api);
  if (res.status === 404) throw new Error('Not found — check the URL (private repositories are not supported).');
  if (res.status === 403) throw new Error('GitHub rate limit reached — try again in a few minutes.');
  if (!res.ok) throw new Error(`GitHub error ${res.status}`);
  const listing = await res.json();
  if (!Array.isArray(listing)) throw new Error('That link points to a file — link to the plugin FOLDER (or the repository root).');
  const files = {};
  await Promise.all(listing.map(async it => {
    if (it.type !== 'file' || !PLUGIN_INSTALL_FILE_RE.test(it.name) || it.size > 512 * 1024) return;
    const r = await fetch(it.download_url);
    if (r.ok) files[it.name] = await r.text();
  }));
  if (!files['manifest.json'])
    throw new Error('No manifest.json in that folder — a plugin needs manifest.json + an entry .jsx file.');
  let manifest = {};
  try { manifest = JSON.parse(files['manifest.json']); } catch (_) {
    throw new Error('manifest.json is not valid JSON.');
  }
  const id = String(manifest.id || ref.path.split('/').pop() || ref.repo)
    .replace(/[^\w.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '') || 'plugin';
  return { id, files };
}

/* -------------------------------------------------------------- consent -- */
const consentKey = id => 'wsPluginOK:' + id;
/* Forget a plugin's browser-local state (consent + permission grants) —
   used by uninstall so a later reinstall starts from a clean slate. */
export function clearPluginState(id) {
  try { localStorage.removeItem(consentKey(id)); localStorage.removeItem('wsPluginPerms:' + id); } catch (_) {}
}
const isEnabled = p => { try { return localStorage.getItem(consentKey(p.id)) === p.hash; } catch (_) { return false; } };
const setEnabled = p => { try { localStorage.setItem(consentKey(p.id), p.hash); } catch (_) {} };

/* Consent read/write for the Settings UI (workspace.jsx dynamic-imports these
   — same key + hash semantics as the page consent gate above). Disabling
   removes the consent record entirely, so the plugin asks again next time. */
export const isPluginEnabled = p => isEnabled(p);
export function setPluginEnabled(p, on) {
  if (on) setEnabled(p);
  else { try { localStorage.removeItem(consentKey(p.id)); } catch (_) {} }
}

/* --------------------------------------------------------------- loader -- */
/* Tiny CommonJS-style module loader over the plugin's in-memory files.
   require('react') → the app's React; './x' / './x.js(x)' resolve within the
   plugin folder. Each file transpiles once (jsx + imports → CJS). */
function compilePlugin(files, entry) {
  const cache = {};
  const resolve = spec => {
    const base = spec.replace(/^\.\//, '');
    for (const cand of [base, base + '.jsx', base + '.js']) if (files[cand] != null) return cand;
    throw new Error(`Plugin import not found: "${spec}"`);
  };
  const load = path => {
    if (cache[path]) return cache[path].exports;
    const mod = { exports: {} };
    cache[path] = mod;
    let js;
    try {
      js = transform(files[path], { transforms: ['jsx', 'imports'], production: true }).code;
    } catch (e) { throw new Error(`${path}: ${e.message}`); }
    const req = spec => {
      if (spec === 'react') return React;
      if (!/^\.\.?\//.test(spec)) throw new Error(`Only 'react' and relative imports are available (got "${spec}")`);
      return load(resolve(spec));
    };
    const fn = new Function('require', 'module', 'exports', 'React', js);
    fn(req, mod, mod.exports, React);
    return mod.exports;
  };
  const exp = load(entry);
  const Comp = exp && (exp.default || exp);
  if (typeof Comp !== 'function') throw new Error(`${entry} must default-export a React component`);
  return Comp;
}

/* Scope the plugin's styles.css by prefixing every top-level selector with
   the plugin container. Naive (no @media recursion) but keeps plugin CSS
   from restyling the app by accident. */
function scopeCss(css, id) {
  const scope = `[data-plugin="${id}"]`;
  return css.replace(/(^|\})\s*([^@}{]+)\{/g, (_, brace, sel) =>
    `${brace}\n${sel.split(',').map(s => scope + ' ' + s.trim()).join(', ')}{`);
}

/* ------------------------------------------------------------ theme type -- */
/* Injects every enabled 'theme' plugin's css into <head>, RAW and UNSCOPED —
   themes are meant to restyle the whole app (unlike page styles.css, which is
   scoped to its host). Themes are CSS-only — the file is never executed as
   JS — but they stay consent-gated anyway, because CSS alone can visually
   spoof UI (hide warnings, mimic buttons). Enablement comes from the
   `enabled` SNAPSHOT on each entry (set by buildPluginEntry), not from
   localStorage, so a Settings toggle re-renders this via fresh plugin data. */
export function ThemeStyles({ plugins }) {
  useEffect(() => {
    const els = [];
    for (const p of plugins || []) {
      if (p.manifest?.type !== 'theme' || p.enabled !== true || !p.compat?.ok) continue;
      const css = p.manifest.styles && p.files[p.manifest.styles];
      if (!css) continue;
      const el = document.createElement('style');
      el.setAttribute('data-plugin-theme', p.id);
      el.textContent = css;
      document.head.appendChild(el);
      els.push(el);
    }
    return () => els.forEach(el => el.remove());
  }, [plugins]);
  return null;
}

/* --------------------------------------------------------- error border -- */
class PluginBoundary extends React.Component {
  constructor(p) { super(p); this.state = { err: null }; }
  static getDerivedStateFromError(err) { return { err }; }
  componentDidCatch(err) { console.error('[plugin]', err); }
  render() {
    if (this.state.err) return <div className="plugin-error">
      <b>Plugin crashed</b>
      <pre>{String(this.state.err?.message || this.state.err)}</pre>
      <button onClick={() => this.setState({ err: null })}>Try again</button>
    </div>;
    return this.props.children;
  }
}

/* ------------------------------------------------- built-in file editor -- */
/* Fallback for 'file' pages no handler plugin claims: a plain text editor.
   Content stays verbatim; the topbar shows the on-disk name. */
function BuiltinFileEditor({ node, update }) {
  const text = node.data || '';
  const lines = text === '' ? 0 : text.split('\n').length;
  return <div className="scroll page-scroll md-page">
    <div className="page-wrap" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      {/* no autoFocus: freshly created files start in the topbar rename input,
          which this editor (in a lazy chunk) would otherwise steal focus from */}
      <textarea className="md-editor" spellCheck={false}
        style={{ flex: 1, minHeight: 0, height: '100%' }}
        value={text}
        onChange={e => update(node.id, { data: e.target.value })}/>
    </div>
    <div className="page-stats">{node.title} · {lines} line{lines === 1 ? '' : 's'} ·
      built-in text editor (no handler plugin for “.{node.ext}” — set one in Settings → File handlers)</div>
  </div>;
}

/* ----------------------------------------------------------------- host -- */
/* Hosts BOTH plugin kinds:
   - kind 'plugin' (md plugin page)  → data is parsed JSON, plugin required
   - kind 'file'   (.py/.html/… page) → data is the RAW text; when no handler
     plugin applies, the built-in text editor above takes over. */
export function PluginHost({ node, plugin, update, api, layout, devMode }) {
  const isFile = node.kind === 'file';
  /* built-ins are the app's own bundled code — no consent gate for them */
  const okNow = p => !!p && (p.builtin || isEnabled(p));
  const [enabled, setEnabledState] = useState(okNow(plugin));
  const [compiled, setCompiled] = useState(null);   // { Comp } | { error }

  /* plugins load async — re-derive consent when the resolved plugin changes
     (e.g. null on first paint, then the discovered handler arrives) */
  useEffect(() => { setEnabledState(okNow(plugin)); }, [plugin?.hash]);

  useEffect(() => {
    setCompiled(null);
    if (!plugin || !enabled) return;
    try {
      if (!plugin.manifest.entry) throw new Error('manifest.json has no usable entry file');
      const Comp = compilePlugin(plugin.files, plugin.manifest.entry);
      setCompiled({ Comp });
    } catch (e) { setCompiled({ error: String(e.message || e) }); }
  }, [plugin?.hash, enabled]);

  /* plugin styles.css — injected while the page is open, scoped to the host */
  useEffect(() => {
    if (!plugin || !enabled || !plugin.files['styles.css']) return;
    const el = document.createElement('style');
    el.textContent = scopeCss(plugin.files['styles.css'], plugin.id);
    document.head.appendChild(el);
    return () => el.remove();
  }, [plugin?.hash, enabled]);

  const data = useMemo(() => {
    if (isFile) return node.data || '';                        // raw text, verbatim
    try { return JSON.parse(node.data || '{}'); } catch (_) { return {}; }
  }, [node.data, isFile]);
  const setData = next => update(node.id, {
    data: isFile ? String(next) : JSON.stringify(next, null, 2) });

  // file page with no applicable handler → built-in text editor, no consent
  if (isFile && !plugin && !node.plugin)
    return <BuiltinFileEditor node={node} update={update}/>;

  if (!plugin) return <div className="scroll page-scroll"><div className="page-wrap">
    <div className="plugin-error" style={{ marginTop: 40 }}>
      <b>Plugin not found</b>
      <pre>{`This page needs the plugin "${node.plugin}".\nPut its folder at plugins/${node.plugin}/ inside this workspace, then reload.`}</pre>
    </div></div></div>;

  // layout scope — a plugin made for the other layout points there instead
  const wantLayout = plugin.manifest.layout || 'all';
  if (layout && wantLayout !== 'all' && wantLayout !== layout)
    return <div className="scroll page-scroll"><div className="page-wrap">
      <div className="plugin-consent" style={{ marginTop: '12vh' }}>
        <div className="plugin-consent-icon">{plugin.manifest.icon}</div>
        <h2>“{plugin.manifest.name}” is a {wantLayout}-layout plugin</h2>
        <p>{wantLayout === 'code' && devMode === false
          ? <>This page renders in the <b>code</b> layout, which needs
            <b> Developer mode</b> — turn it on in Settings → General, then
            switch to the Code layout (top of the sidebar).</>
          : <>This page renders in the <b>{wantLayout}</b> layout — switch layouts
            (top of the sidebar, or the status bar in Code) to use it.</>}</p>
      </div></div></div>;

  // compatibility gate — a plugin that fails its checks never runs
  if (plugin.compat && !plugin.compat.ok)
    return <div className="scroll page-scroll"><div className="page-wrap">
      <div className="plugin-error" style={{ marginTop: 40 }}>
        <b>“{plugin.manifest.name}” is not compatible with this version of Workspace</b>
        <div className="plugin-checks">
          {plugin.compat.checks.map((c, i) => <div key={i} className={'plugin-check ' + (c.pass ? 'pass' : 'fail')}>
            <span>{c.pass ? '✓' : '✕'}</span> {c.label}{c.detail ? <small> — {c.detail}</small> : null}
          </div>)}
        </div>
        <pre>The plugin's files need an update. Your page content is untouched.</pre>
      </div></div></div>;

  if (!enabled) return <div className="scroll page-scroll"><div className="page-wrap">
    <div className="plugin-consent">
      <div className="plugin-consent-icon">{plugin.manifest.icon}</div>
      <h2>Enable “{plugin.manifest.name}”?</h2>
      <p>{plugin.manifest.description || 'A custom page plugin from this workspace.'}</p>
      <div className="plugin-consent-perms">
        <b>This plugin asks for:</b>
        {(plugin.permInfo || []).length === 0
          ? <div className="plugin-perm"><span>·</span> No special permissions — it can only
              read and write this page's own content.</div>
          : plugin.permInfo.map(p => <div key={p.key} className="plugin-perm">
              <span>{p.known ? '•' : '⚠'}</span> <b>{p.label}</b> — {p.desc}
            </div>)}
      </div>
      <p className="plugin-consent-warn">Plugin code runs inside the app — only enable
        plugins whose source you trust. Version {plugin.manifest.version} · you'll be
        asked again if its files change · permissions can be revoked any time in
        Settings → Plugins.</p>
      <button className="plugin-consent-btn" onClick={() => { setEnabled(plugin); setEnabledState(true); }}>
        Enable plugin</button>
    </div></div></div>;

  if (!compiled) return <div className="scroll page-scroll"><div className="page-wrap">
    <div className="plugin-loading">Loading plugin…</div></div></div>;

  if (compiled.error) return <div className="scroll page-scroll"><div className="page-wrap">
    <div className="plugin-error" style={{ marginTop: 40 }}>
      <b>Plugin failed to load</b><pre>{compiled.error}</pre>
    </div></div></div>;

  /* The api the component actually receives is GATED by declared + granted
     permissions: an undeclared or revoked service throws a clear error. */
  const declared = plugin.manifest.permissions || [];
  const granted = getGrantedPerms(plugin);
  const gate = (perm, fn) => (declared.includes(perm) && granted[perm] !== false)
    ? fn
    : () => { throw new Error(declared.includes(perm)
        ? `Permission "${perm}" was revoked — re-enable it in Settings → Plugins.`
        : `Permission "${perm}" is not declared in this plugin's manifest.json.`); };
  /* readFile is bound to THIS node and takes no arguments, so a plugin cannot
     name another page's file — the closure, not trust, is the boundary. */
  const gatedApi = {
    theme: api?.theme,
    listPages: gate('pages:read', api?.listPages || (() => [])),
    openPage: gate('pages:navigate', api?.openPage || (() => {})),
    readFile: gate('files:read', () => api?.readAttachment
      ? api.readAttachment(node)
      : Promise.reject(new Error('This app version cannot read attached files.'))),
    writeFile: gate('files:write', bytes => api?.writeAttachment
      ? api.writeAttachment(node, bytes)
      : Promise.reject(new Error('This app version cannot save attached files.'))),
  };

  const Comp = compiled.Comp;
  return <div className="scroll page-scroll">
    <div className="page-wrap plugin-wrap" data-plugin={plugin.id}>
      <PluginBoundary key={node.id + plugin.hash}>
        <Comp data={data} setData={setData}
          node={{ id: node.id, title: node.title, ext: node.ext || '' }} api={gatedApi}/>
      </PluginBoundary>
    </div>
  </div>;
}

/* ========================================================= sample plugin ==
   BUILT-IN: available in every workspace (see discoverPlugins) — it doubles
   as the reference example plugin authors can copy as plugins/habit-tracker/. */
const SAMPLE_MANIFEST = `{
  "id": "habit-tracker",
  "name": "Habit Tracker",
  "version": "1.0.0",
  "type": "page",
  "layout": "all",
  "entry": "page.jsx",
  "icon": "✅",
  "description": "Track daily habits — a sample plugin showing the data/setData contract."
}`;

const SAMPLE_LIB = `// Plain helper module — imported relatively by page.jsx.
export function todayKey() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') +
    '-' + String(d.getDate()).padStart(2, '0');
}
export function streak(days) {
  let n = 0; const one = 86400000;
  for (let t = Date.now(); ; t -= one) {
    const d = new Date(t);
    const k = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') +
      '-' + String(d.getDate()).padStart(2, '0');
    if (days.includes(k)) n++;
    else if (n > 0 || k !== todayKey()) break;
  }
  return n;
}`;

const SAMPLE_PAGE = `import React, { useState } from 'react';
import { todayKey, streak } from './lib.js';

export default function HabitTracker({ data, setData, node, api }) {
  const habits = data.habits || [];
  const [name, setName] = useState('');
  const today = todayKey();

  const add = () => {
    const t = name.trim();
    if (!t) return;
    setData({ ...data, habits: [...habits, { name: t, days: [] }] });
    setName('');
  };
  const toggle = i => {
    const h = habits[i];
    const days = h.days.includes(today) ? h.days.filter(d => d !== today) : [...h.days, today];
    setData({ ...data, habits: habits.map((x, xi) => xi === i ? { ...x, days } : x) });
  };
  const remove = i => setData({ ...data, habits: habits.filter((_, xi) => xi !== i) });

  return <div className="ht">
    <h1>✅ {node.title || 'Habit Tracker'}</h1>
    <p className="ht-sub">A sample plugin page — its state lives in this page's file.</p>
    <div className="ht-add">
      <input value={name} placeholder="New habit…" onChange={e => setName(e.target.value)}
        onKeyDown={e => e.key === 'Enter' && add()}/>
      <button onClick={add}>Add</button>
    </div>
    {habits.map((h, i) => <div className="ht-row" key={i}>
      <label>
        <input type="checkbox" checked={h.days.includes(today)} onChange={() => toggle(i)}/>
        <span className={h.days.includes(today) ? 'done' : ''}>{h.name}</span>
      </label>
      <span className="ht-streak">{streak(h.days)}🔥</span>
      <button className="ht-x" onClick={() => remove(i)}>×</button>
    </div>)}
    {!habits.length && <p className="ht-empty">No habits yet — add one above.</p>}
  </div>;
}`;

const SAMPLE_CSS = `.ht { max-width: 560px; margin: 40px auto 0; }
.ht h1 { font-size: 1.6em; margin: 0 0 4px; }
.ht-sub { color: var(--text-3); margin: 0 0 20px; }
.ht-add { display: flex; gap: 8px; margin-bottom: 18px; }
.ht-add input { flex: 1; padding: 8px 12px; border-radius: 9px;
  border: 1px solid var(--border); background: var(--bg-input); color: var(--text); }
.ht-add button { padding: 8px 16px; border-radius: 9px; border: none;
  background: var(--accent); color: #fff; font-weight: 600; cursor: pointer; }
.ht-row { display: flex; align-items: center; gap: 10px; padding: 9px 12px;
  border: 1px solid var(--border); border-radius: 10px; margin-bottom: 8px;
  background: var(--bg-card); }
.ht-row label { flex: 1; display: flex; align-items: center; gap: 10px; cursor: pointer; }
.ht-row .done { text-decoration: line-through; color: var(--text-3); }
.ht-streak { color: var(--text-2); font-size: 13px; }
.ht-x { background: none; border: none; color: var(--text-3); cursor: pointer; font-size: 16px; }
.ht-x:hover { color: var(--text); }
.ht-empty { color: var(--text-3); }`;

export const SAMPLE_PLUGIN = {
  id: 'habit-tracker',
  files: {
    'manifest.json': SAMPLE_MANIFEST,
    'page.jsx': SAMPLE_PAGE,
    'lib.js': SAMPLE_LIB,
    'styles.css': SAMPLE_CSS,
  },
};

/* Built-in IDE editor (all layouts) — its page.jsx is the real
   src/views/coderpage.jsx, imported ?raw above. It injects its own CSS, so
   no styles.css here. It is THE built-in code-file handler for both layouts
   (the old home-layout "Code Viewer" sample was retired in its favour). */
const CODER_MANIFEST = `{
  "id": "coder-page",
  "name": "Coder Page",
  "version": "1.0.0",
  "type": "page",
  "layout": "all",
  "entry": "page.jsx",
  "icon": "⌨️",
  "description": "IDE-style editor — line numbers, syntax colours and a status bar, like VS Code. The default editor for code files.",
  "handles": [".py", ".js", ".jsx", ".ts", ".tsx", ".html", ".css", ".json",
    ".sh", ".yaml", ".yml", ".xml", ".sql", ".csv", ".txt", ".c", ".h", ".cpp",
    ".java", ".go", ".rs", ".rb", ".toml", ".ini", ".conf", ".log", ".svg"]
}`;

export const CODER_PLUGIN = {
  id: 'coder-page',
  files: {
    'manifest.json': CODER_MANIFEST,
    'page.jsx': coderPageSrc,
  },
};

/* Built-in OFFICE VIEWER (all layouts) — its page.jsx is the real
   src/views/officepage.jsx, imported ?raw above. It renders .docx / .xlsx /
   .pptx pages created by Import, reading the document's bytes out of the
   workspace's Upload/ folder via the "files:read" permission.

   NOT a file handler: `handles` is only consulted for 'file' pages, which
   hold TEXT written straight back to disk — that would corrupt a ZIP-based
   Office format. Import binds these pages to this plugin by id instead, and
   the original bytes are never rewritten. */
const OFFICE_MANIFEST = `{
  "id": "office-viewer",
  "name": "Office Viewer",
  "version": "1.0.0",
  "type": "page",
  "layout": "all",
  "entry": "page.jsx",
  "icon": "📘",
  "description": "Edits Word documents (.docx) on a page-style canvas, and reads Excel and PowerPoint files. Saves back to the real file.",
  "permissions": ["files:read", "files:write"]
}`;

export const OFFICE_PLUGIN = {
  id: 'office-viewer',
  files: {
    'manifest.json': OFFICE_MANIFEST,
    'page.jsx': officePageSrc,
  },
};

/* Built-in sample THEME plugin — the reference theme authors can copy as
   plugins/sample-theme/. CSS-only: no entry file, just a manifest + theme.css
   overriding the design tokens from src/styles.css. NOTE: built-in PAGE
   plugins skip the consent gate, but themes apply only while explicitly
   enabled — ThemeStyles checks `enabled` (false until the user turns it on
   in Settings → Plugins), never `builtin`. */
const THEME_MANIFEST = `{
  "id": "sample-theme",
  "name": "Sepia Theme",
  "version": "1.0.0",
  "type": "theme",
  "layout": "all",
  "icon": "🎨",
  "styles": "theme.css",
  "description": "A warm paper-and-ink skin for the whole app — the reference theme plugin."
}`;

const THEME_CSS = `/* Sepia Theme — reference theme plugin. A theme is plain CSS injected
   app-wide while enabled: override the design tokens from src/styles.css
   (surfaces, text, borders, accent) for both light (:root) and .dark. */
:root {
  --font: 'Iowan Old Style', 'Palatino Linotype', Palatino, Georgia, serif;
  --bg: #f7f1e3; --bg-side: #2b2118; --bg-hover: #efe6d0; --bg-active: #eadec2;
  --bg-input: #f2ead6; --bg-card: #fbf6ea; --bg-elev: #fbf6ea;
  --text: #3b2f20; --text-2: #6b5942; --text-3: #a18a68;
  --border: #e2d5b8; --border-strong: #cdbb95;
  --accent: #a0622d; --accent-soft: #f0e2c8; --accent-2: #c08245;
  --accent-grad: linear-gradient(135deg, #a0622d 0%, #c08245 100%);
  --shadow-accent: 0 4px 20px -4px rgba(160, 98, 45, .3);
  --c-default: #e9dec4; --c-gray: #e2d5b8; --c-yellow: #f3e3ae; --c-green: #dbe6c4;
}
.dark {
  --bg: #211a12; --bg-side: #171009; --bg-hover: #2f261a; --bg-active: #3a2d1c;
  --bg-input: #2f261a; --bg-card: #2b2216; --bg-elev: #2b2216;
  --text: #efe4cf; --text-2: #cdbb98; --text-3: #8f7c60;
  --border: #3a2f1f; --border-strong: #55462e;
  --accent: #d09a5b; --accent-soft: #3a2d1c; --accent-2: #e0b478;
  --accent-grad: linear-gradient(135deg, #d09a5b 0%, #e0b478 100%);
  --shadow-accent: 0 4px 20px -4px rgba(208, 154, 91, .25);
  --c-default: #2f261a; --c-gray: #3a2f1f; --c-yellow: #4a3a12; --c-green: #33401f;
}`;

export const SAMPLE_THEME = {
  id: 'sample-theme',
  files: {
    'manifest.json': THEME_MANIFEST,
    'theme.css': THEME_CSS,
  },
};
