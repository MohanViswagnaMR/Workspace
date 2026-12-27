/* =========================================================================
   localfs.js — local-folder workspace storage (File System Access API)
   =========================================================================
   The workspace is stored as a plain folder tree the user chooses:

     <picked folder>/          ← the workspace (its name = the workspace title)
     ├── Upload/               ← uploaded files
     └── Space/                ← pages as Markdown (.md), nested by folders

   Serialization to/from this tree lives in ./markdown.js — this module only
   does the File-System-Access plumbing: directory handles (persisted in
   IndexedDB, since handles can't live in a cookie), permissions, and reading /
   writing the tree with minimal churn.

   Browser support: Chromium (Chrome, Edge, Brave, Opera). Firefox and Safari
   lack showDirectoryPicker — isLocalFSSupported() returns false and callers
   fall back to Google Drive.
   ========================================================================= */
import { buildFolderPlan, parseFolderTree, slugifyTitle, FILE_PAGE_EXT_RE, markdownToInfo, markdownToNode, nodeToMarkdown } from './markdown.js';

const IDB_DB    = 'workspace-localfs';
const IDB_VER   = 1;
const IDB_STORE = 'handles';
const SPACE_DIR   = 'Space';
const UPLOAD_DIR  = 'Upload';
const TRASH_DIR   = 'trash';
const ARCHIVE_DIR = 'archive';

/* ---------------------------------------------------------------- feature detect */
export const isLocalFSSupported = () =>
  typeof window !== 'undefined' &&
  typeof window.showDirectoryPicker === 'function';

/* Why local folders/files are unavailable here — null when they work.
   { fixable, title, reason, steps?, copy? }: fixable problems come with the
   steps to solve them; the rest say plainly that it is not supported and why.
   `env` is injectable so the branches can be checked without a browser. */
export function localFSProblem(env) {
  const w = typeof window !== 'undefined' ? window : {};
  const e = env || {
    supported: isLocalFSSupported(),
    secure: w.isSecureContext !== false,
    framed: w.self !== w.top,
    brave: !!w.navigator?.brave,
    ua: w.navigator?.userAgent || '',
  };
  if (e.supported) return null;
  if (!e.secure) return { fixable: true,
    title: 'This page is not on a secure address',
    reason: 'Browsers only let a website open your files when the page is on https:// or on localhost.',
    steps: ['Open Workspace from an address that starts with https://',
      'Or, when running it yourself, use http://localhost instead of an IP address'] };
  if (e.framed) return { fixable: true,
    title: 'Workspace is running inside another page',
    reason: 'Browsers block the folder and file pickers for a page that is embedded in a different site.',
    steps: ['Open Workspace in its own browser tab'] };
  if (e.brave) return { fixable: true, copy: 'brave://flags/#file-system-access-api',
    title: 'Brave has file access switched off',
    reason: 'Brave turns off the File System Access feature by default. Workspace needs it to read and save your files where they are.',
    steps: ['Click this address to copy it, then paste it in a new tab: brave://flags/#file-system-access-api',
      'Set “File System Access API” to Enabled',
      'Click Relaunch at the bottom of that page',
      'Come back here — Open folder and Open file will work'] };
  if (/Firefox\//.test(e.ua)) return { fixable: false,
    title: 'Firefox can’t open folders and files in place',
    reason: 'Firefox has not built the File System Access feature and has no setting to turn it on. Use Chrome or Edge for files on your computer; Google Drive works here.' };
  if (/Safari\//.test(e.ua) && !/Chrom(e|ium)|Edg\//.test(e.ua)) return { fixable: false,
    title: 'Safari can’t open folders and files in place',
    reason: 'Safari does not let a website open a folder or save back to a file on your computer, and has no setting for it. Use Chrome or Edge for files on your computer; Google Drive works here.' };
  return { fixable: false,
    title: 'This browser can’t open folders and files in place',
    reason: 'It does not have the File System Access feature (phone and tablet browsers usually don’t). Use Chrome or Edge on a computer; Google Drive works here.' };
}

/* ---------------------------------------------------------------- IndexedDB tiny wrapper */
let _dbPromise = null;
function openIDB() {
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_DB, IDB_VER);
    req.onupgradeneeded = e => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = e => {
      const db = e.target.result;
      // another tab upgrading the DB needs us to let go of the connection
      db.onversionchange = () => { try { db.close(); } catch (_) {} _dbPromise = null; };
      resolve(db);
    };
    req.onerror = e => { _dbPromise = null; reject(e.target.error); };
  });
  return _dbPromise;
}
async function idbGet(id) {
  const db = await openIDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE).get(id);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror   = () => reject(req.error);
  });
}
async function idbPut(record) {
  const db = await openIDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction(IDB_STORE, 'readwrite').objectStore(IDB_STORE).put(record);
    req.onsuccess = () => resolve();
    req.onerror   = () => reject(req.error);
  });
}
async function idbGetAll() {
  const db = await openIDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE).getAll();
    req.onsuccess = () => resolve(req.result ?? []);
    req.onerror   = () => reject(req.error);
  });
}
async function idbDelete(id) {
  const db = await openIDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction(IDB_STORE, 'readwrite').objectStore(IDB_STORE).delete(id);
    req.onsuccess = () => resolve();
    req.onerror   = () => reject(req.error);
  });
}

/* ---------------------------------------------------------------- permission helpers */
async function verifyPermission(dirHandle, write = true) {
  const opts = { mode: write ? 'readwrite' : 'read' };
  if ((await dirHandle.queryPermission(opts)) === 'granted') return true;
  if ((await dirHandle.requestPermission(opts)) === 'granted') return true;
  return false;
}

/* Structured variant so the UI can tell "Don't Allow" apart from a thrown error. */
async function verifyPermissionDetailed(dirHandle, write = true) {
  if (!dirHandle) return { granted: false, reason: 'no-handle' };
  const opts = { mode: write ? 'readwrite' : 'read' };
  try {
    if ((await dirHandle.queryPermission(opts)) === 'granted')
      return { granted: true, reason: 'granted' };
    const res = await dirHandle.requestPermission(opts);
    return res === 'granted'
      ? { granted: true, reason: 'granted' }
      : { granted: false, reason: 'denied' };
  } catch (e) {
    console.warn('[localfs] requestPermission threw:', e);
    return { granted: false, reason: e?.name || 'error', error: e };
  }
}

/* ================================================================ directory navigation */
/* Walk (optionally creating) a nested path relative to `root`, returning the
   leaf directory handle. `parts` excludes the final filename. */
async function _dir(root, parts, create) {
  let h = root;
  for (const p of parts) h = await h.getDirectoryHandle(p, { create });
  return h;
}
async function _writeHandle(fh, data) {
  const w = await fh.createWritable();
  await w.write(data);
  await w.close();
}
async function _writeFileAtPath(root, path, text) {
  const parts = path.split('/');
  const name = parts.pop();
  const dir = await _dir(root, parts, true);
  await _writeHandle(await dir.getFileHandle(name, { create: true }), text);
}
async function _deleteFileAtPath(root, path) {
  const parts = path.split('/');
  const name = parts.pop();
  try {
    const dir = await _dir(root, parts, false);
    await dir.removeEntry(name);
  } catch (_) { /* already gone */ }
}
/* Recursively remove empty sub-directories under `root/relDir`. Returns true
   if the directory itself is now empty. */
async function _pruneEmptyDirs(root, relDir) {
  let dir;
  try { dir = await _dir(root, relDir.split('/'), false); } catch { return false; }
  const subdirs = [];
  let count = 0;
  for await (const [name, handle] of dir.entries()) {
    count++;
    if (handle.kind === 'directory') subdirs.push(name);
  }
  for (const name of subdirs) {
    const emptied = await _pruneEmptyDirs(root, relDir + '/' + name);
    if (emptied) { try { await dir.removeEntry(name); count--; } catch (_) {} }
  }
  return count === 0;
}

/* ================================================================ pickers */
/* Does this folder look like a workspace? (has a Space/ sub-folder) */
async function _looksLikeWorkspace(dirHandle) {
  try { await dirHandle.getDirectoryHandle(SPACE_DIR); return true; }
  catch { return false; }
}
/* Return the handle that actually contains a workspace — the picked folder or
   one immediate sub-folder — else null. */
async function _locateWorkspaceDir(dirHandle) {
  if (await _looksLikeWorkspace(dirHandle)) return dirHandle;
  try {
    for await (const entry of dirHandle.values()) {
      if (entry.kind === 'directory' && await _looksLikeWorkspace(entry)) return entry;
    }
  } catch (_) {}
  return null;
}

/* Create a BRAND-NEW workspace folder. The user picks a LOCATION (parent
   folder) and gives a workspace NAME; we create "<name>" inside the chosen
   location and register it. The created folder becomes the workspace root and
   its name is the workspace title. Returns { alreadyExisted } so the caller can
   avoid clobbering a folder of the same name that already has content. */
export async function createLocalWorkspaceFolder(wsId, name) {
  if (!isLocalFSSupported())
    throw new Error('File System Access API is not supported in this browser.');
  const folderName = slugifyTitle(name) || 'Workspace';
  const parent = await window.showDirectoryPicker({ id: 'workspace-parent', mode: 'readwrite', startIn: 'documents' });
  let alreadyExisted = true;
  try { await parent.getDirectoryHandle(folderName); }        // exists?
  catch { alreadyExisted = false; }
  const dirHandle = await parent.getDirectoryHandle(folderName, { create: true });
  const record = { id: wsId, name: dirHandle.name, dirName: dirHandle.name, handle: dirHandle, createdAt: Date.now() };
  await idbPut(record);
  return { ...record, alreadyExisted };
}

/* Re-pick a folder for an existing workspace whose handle was lost on this
   device. `foundFile` reports whether an existing Space/ tree was found. */
export async function relinkAndRegisterDirectory(wsId) {
  if (!isLocalFSSupported())
    throw new Error('File System Access API is not supported in this browser.');
  const picked = await window.showDirectoryPicker({ id: 'workspace-ws', mode: 'readwrite', startIn: 'documents' });
  const located = await _locateWorkspaceDir(picked);
  const dirHandle = located || picked;
  const record = { id: wsId, name: dirHandle.name, dirName: dirHandle.name, handle: dirHandle, createdAt: Date.now(), raw: !located };
  await idbPut(record);
  return { ...record, foundFile: !!located };
}

/* Open ANY existing folder WITHOUT writing anything. The picked folder itself
   is what opens: with a Space/ sub-folder it is a workspace, otherwise it is a
   plain ("raw") folder whose own files are the pages. The record remembers
   which, so every later read/write of this id goes the right way. */
export async function openExistingDirectory(wsId, dropped) {
  if (!isLocalFSSupported())
    throw new Error('File System Access API is not supported in this browser.');
  // `dropped`: a handle from drag & drop — skips the picker
  const picked = dropped || await window.showDirectoryPicker({ id: 'workspace-ws', mode: 'readwrite', startIn: 'documents' });
  const dirHandle = picked;
  const isWs = await _looksLikeWorkspace(picked);
  await idbPut({ id: wsId, name: dirHandle.name, dirName: dirHandle.name, handle: dirHandle, createdAt: Date.now(), raw: !isWs });

  let data = null;
  try { data = isWs ? await _readTreeFromHandle(wsId, dirHandle) : await readRawProjectTree(wsId); }
  catch (e) { console.warn('[localfs] openExisting read failed:', e); }
  return { dirName: dirHandle.name, name: dirHandle.name, handle: dirHandle, foundFile: isWs, raw: !isWs, data };
}

/* Open ONE file, no folder. It is stored like a plain folder whose handle is
   the file itself (raw readers/writers below branch on handle.kind), so it
   reopens from the workspace list like anything else. Opening the same file
   again reuses its record instead of listing it twice. */
export async function openSingleFile(wsId, dropped) {
  if (!dropped && typeof window.showOpenFilePicker !== 'function')
    throw new Error('Opening files is not supported in this browser.');
  const fh = dropped || (await window.showOpenFilePicker({ id: 'workspace-file' }))[0];
  for (const r of await idbGetAll()) {
    if (r.handle?.kind === 'file' && await r.handle.isSameEntry(fh).catch(() => false)) { wsId = r.id; break; }
  }
  await idbPut({ id: wsId, name: fh.name, dirName: fh.name, handle: fh, createdAt: Date.now(), raw: true });
  return { id: wsId, name: fh.name, data: await readRawProjectTree(wsId) };
}

/* ================================================================ index / records */
export async function loadLocalWorkspaceIndex() {
  try {
    const all = await idbGetAll();
    return await Promise.all(all.map(async rec => {
      let accessible = false;
      try { accessible = (await rec.handle.queryPermission({ mode: 'readwrite' })) === 'granted'; } catch (_) {}
      return { ...rec, accessible };
    }));
  } catch (_) { return []; }
}
export async function getLocalWorkspaceRecord(id) { return idbGet(id); }
export async function removeLocalWorkspaceRecord(id) {
  // Cancel any pending debounced write FIRST so a stale write can never fire
  // for a workspace we're forgetting. Then drop the handle + caches. No file
  // on disk is ever removed here — this only disconnects.
  clearTimeout(_writeTimers[id]); delete _writeTimers[id];
  await idbDelete(id); revokeLocalURLs(id);
  delete _treeCache[id]; delete _uploadNameCache[id]; delete _rawCache[id];
}

export async function requestPermissionForHandleDetailed(handle, write = true) {
  return verifyPermissionDetailed(handle, write);
}

/* ================================================================ blob-URL registry */
const _objURLs = {}; // id -> [blobURL]
function _track(id, url) { (_objURLs[id] || (_objURLs[id] = [])).push(url); }
export function revokeLocalURLs(id) {
  (_objURLs[id] || []).forEach(u => { try { URL.revokeObjectURL(u); } catch (_) {} });
  _objURLs[id] = [];
}

/* ================================================================ read tree */
async function _collectMd(dirHandle, relPath, out, dirs, extraExts) {
  for await (const [name, handle] of dirHandle.entries()) {
    if (handle.kind === 'directory') {
      if (dirs) dirs.push(relPath + '/' + name);
      await _collectMd(handle, relPath + '/' + name, out, dirs, extraExts);
    } else if (name.toLowerCase().endsWith('.md') || FILE_PAGE_EXT_RE.test(name)
        || (extraExts && extraExts.has((name.match(/\.([^./]+)$/) || [, ''])[1]?.toLowerCase()))) {
      // .md pages plus text files (.py/.html/…) that open as 'file' pages —
      // extraExts carries the workspace's CUSTOM types (Settings → File handlers)
      const file = await handle.getFile();
      out.push({ path: relPath + '/' + name, text: await file.text() });
    }
  }
}

async function _readUploads(root, id) {
  const uploads = [];
  const map = {}; // localName -> blobURL
  let dir;
  try { dir = await root.getDirectoryHandle(UPLOAD_DIR); } catch { return { uploads, map }; }
  for await (const [name, handle] of dir.entries()) {
    if (handle.kind !== 'file') continue;
    try {
      const file = await handle.getFile();
      const url = URL.createObjectURL(file);
      _track(id, url);
      map[name] = url;
      uploads.push({ id: 'up_' + name, name, type: file.type || '', size: file.size,
        uploadedAt: file.lastModified || Date.now(), localName: name, wsId: id, dataUrl: url });
    } catch (_) {}
  }
  return { uploads, map };
}

/* Fill block.url from the localName→blobURL map (recursing into toggles). */
function _hydrateBlocks(blocks, map) {
  return (blocks || []).map(b => {
    let nb = b;
    if (b.localName && map[b.localName]) nb = { ...b, url: map[b.localName] };
    if (nb.children) nb = { ...nb, children: _hydrateBlocks(nb.children, map) };
    return nb;
  });
}

async function _readTreeFromHandle(id, root) {
  revokeLocalURLs(id);
  const files = [];
  const spaceDirs = [];   // every directory under Space/ (folders may be empty)
  // info.md FIRST — its fileHandlers map registers custom file extensions that
  // the Space/ walk below must also collect (e.g. .ipynb).
  let extraExts = null;
  try {
    const fh = await root.getFileHandle('info.md');
    const text = await (await fh.getFile()).text();
    files.push({ path: 'info.md', text });
    const inf = markdownToInfo(text);
    extraExts = new Set([...Object.keys(inf.fileHandlers || {}),
      ...Object.keys(inf.fileHandlersCode || {})].map(e => e.toLowerCase()));
  } catch (_) { /* no info.md yet */ }
  try {
    const space = await root.getDirectoryHandle(SPACE_DIR);
    await _collectMd(space, SPACE_DIR, files, spaceDirs, extraExts);
  } catch (_) { /* no Space/ yet */ }
  try {
    const trash = await root.getDirectoryHandle(TRASH_DIR);
    await _collectMd(trash, TRASH_DIR, files);
  } catch (_) { /* no trash/ yet */ }
  try {
    const archive = await root.getDirectoryHandle(ARCHIVE_DIR);
    await _collectMd(archive, ARCHIVE_DIR, files);
  } catch (_) { /* no archive/ yet */ }

  const { nodes, favorites, currentId, info } = parseFolderTree(files, spaceDirs);
  const { uploads, map } = await _readUploads(root, id);

  for (const n of Object.values(nodes)) {
    if (n.blocks) n.blocks = _hydrateBlocks(n.blocks, map);
  }
  // Resolve the page-background image to a displayable blob URL.
  if (info && info.pageBg && map[info.pageBg]) info.pageBgUrl = map[info.pageBg];

  // Prime the write cache with the ACTUAL on-disk files, so the first save only
  // writes real differences — and still creates files that don't exist yet (e.g.
  // info.md in an older workspace).
  _treeCache[id] = new Map(files.map(f => [f.path, f.text]));
  const masterDirs = new Set(files.filter(f => f.path.toLowerCase().endsWith('/master page.md'))
    .map(f => f.path.split('/').slice(0, -1).join('/')));
  _dirCache[id] = new Set(spaceDirs.filter(d => !masterDirs.has(d)));

  return { nodes, favorites, currentId, uploads, info };
}

/* Read a local workspace's full tree → { nodes, favorites, currentId, uploads }.
   Returns null if the folder has no Space/ yet (brand-new). Throws on denied. */
export async function readWorkspaceTree(id) {
  const rec = await idbGet(id);
  if (!rec) throw new Error('Local workspace record not found in IndexedDB');
  if (rec.raw) return readRawProjectTree(id);   // a plain folder opened as-is
  if (!(await verifyPermission(rec.handle, false))) throw new Error('Permission denied');
  return _readTreeFromHandle(id, rec.handle);
}

/* ============================================================ raw projects */
/* A RAW project is any ordinary folder attached to a workspace (VS Code
   style) — no Space/ layout, no info.md, the folder's own files ARE the
   pages. Reading maps the real tree 1:1: directories → folder nodes, .md
   files → pages (frontmatter written by this app restores its true kind;
   everything else stays verbatim markdown), other text files → file pages.
   Opening a folder only LISTS it: every file starts as a { lazy:true } node
   with no content, so a folder of 15,000 files opens at once. loadRawNode()
   reads one file the first time it is opened. Binary and oversized files
   become { binary:true } nodes with no data, shown through readRawFile().
   writeRawProject() never writes a lazy or binary node.

   Writing back NEVER restructures the folder: each node remembers the disk
   path it came from and only changed content is rewritten. Renaming a file
   in the app renames the real file (folders keep their name). A file created
   in the app gets a path under its parent folder on first save, never one
   that is already taken. Nothing on disk is ever deleted: trashing a file
   only hides it, so it reappears on the next load. */
const _rawCache = {};   // id -> { contentByPath: {path: lastText}, pathById: {nodeId: path}, nameById: {nodeId: name on disk} }
const _safe = s => (s || 'Untitled').replace(/[\/\\:*?"<>|]/g, ' ').trim() || 'Untitled';
/* the file name a node has on disk: files and folders are named as shown,
   notes/markdown pages get .md */
const _rawName = n => n.kind === 'file' || n.kind === 'folder' ? _safe(n.title) : _safe(n.title) + '.md';
/* hidden files plus the dependency/cache folders that hold tens of thousands of
   machine-made files — everything else in the folder is listed */
const RAW_SKIP = /^(\.|node_modules$|__pycache__$|venv$)/;
const RAW_MAX_FILE = 1024 * 1024;   // 1 MB — bigger files are view-only
/* Never treat these as text, even when their first bytes happen to hold no
   NUL (a small PDF often doesn't) — editing one as text would corrupt it. */
const RAW_BINARY_EXT = /^(pdf|png|jpe?g|gif|webp|bmp|ico|avif|heic|tiff?|mp3|wav|ogg|m4a|flac|aac|mp4|m4v|mov|webm|mkv|avi|zip|gz|tgz|bz2|xz|tar|7z|rar|docx?|xlsx?|pptx?|odt|ods|odp|epub|woff2?|ttf|otf|exe|dll|dmg|bin|iso|sqlite|db|class|jar|wasm|pyc)$/;
const _rid = () => 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

/* One real file → its node. `text` is null for a binary/oversized file (the
   node is then { binary:true } with no data). Returns null if unreadable. */
async function _rawFileNode(fh, parentId, sort) {
  const ext = (fh.name.match(/\.([^.]+)$/)?.[1] || '').toLowerCase();
  let text = null, size = 0;
  try {
    const f = await fh.getFile();
    size = f.size;
    // sniff the head first, so a binary is never read into memory whole
    if (size <= RAW_MAX_FILE && !RAW_BINARY_EXT.test(ext)
        && !(await f.slice(0, 2048).text()).includes('\u0000')) text = await f.text();
  } catch (_) { return null; }
  let node;
  if (text === null) {
    node = { id: _rid(), kind: 'file', title: fh.name, ext, plugin: '',
      icon: '', cover: '', parentId, sort, binary: true, size };
  } else if (ext === 'md' || ext === 'markdown') {
    // markdownToNode restores pages this app wrote (frontmatter) as their
    // true kind with a STABLE id; plain markdown stays verbatim 'md'
    node = markdownToNode(text, { fallbackTitle: fh.name.replace(/\.[^.]+$/, '') }).node;
    node.parentId = parentId;   // structure comes from the real folders
    node.sort = sort;
  } else {
    node = { id: _rid(), kind: 'file', title: fh.name, ext, plugin: '',
      icon: '', cover: '', parentId, sort, data: text };
  }
  return { node, text };
}

export async function readRawProjectTree(id, { eager = false } = {}) {
  const rec = await idbGet(id);
  if (!rec) throw new Error('Project folder record not found in IndexedDB');
  if (rec.handle.kind === 'file') {   // a single file opened on its own
    if (!(await verifyPermission(rec.handle, false))) throw new Error('Permission denied');
    const r = await _rawFileNode(rec.handle, null, 0);
    if (!r) throw new Error('Could not read the file.');
    // ask for write access now, while the click is still fresh — but only for
    // files that can actually be edited (text, and Word via the Office Viewer)
    if ((r.text !== null || r.node.ext === 'docx') && !(await verifyPermission(rec.handle, true)))
      throw new Error('Permission denied');
    _rawCache[id] = { contentByPath: r.text === null ? {} : { [rec.handle.name]: r.text },
      pathById: { [r.node.id]: rec.handle.name }, nameById: { [r.node.id]: _rawName(r.node) } };
    return { nodes: { [r.node.id]: r.node }, currentId: r.node.id, favorites: [], uploads: [], info: {}, raw: true };
  }
  if (!(await verifyPermission(rec.handle, true))) throw new Error('Permission denied');
  const nodes = {};
  const contentByPath = {}, pathById = {}, nameById = {};
  const walk = async (dir, rel, parentId) => {
    const entries = [];
    try { for await (const e of dir.values()) entries.push(e); } catch (_) { return; }
    entries.sort((a, b) => a.kind === b.kind
      ? a.name.localeCompare(b.name) : (a.kind === 'directory' ? -1 : 1));
    let sort = 0;
    for (const e of entries) {
      if (RAW_SKIP.test(e.name)) continue;
      const p = rel ? rel + '/' + e.name : e.name;
      let node;
      if (e.kind === 'directory') {
        node = { id: _rid(), kind: 'folder', title: e.name, icon: '', cover: '',
          parentId, sort: sort++, blocks: [] };
      } else if (eager) {           // import: the content is needed right now
        const r = await _rawFileNode(e, parentId, sort);
        if (!r) continue;
        sort++;
        node = r.node;
        if (r.text !== null) contentByPath[p] = r.text;
      } else {                      // listing only — loadRawNode() fills it in on open
        const ext = (e.name.match(/\.([^.]+)$/)?.[1] || '').toLowerCase();
        node = ext === 'md' || ext === 'markdown'
          ? { id: _rid(), kind: 'md', title: e.name.replace(/\.[^.]+$/, ''), md: '',
              icon: '', cover: '', parentId, sort: sort++, lazy: true }
          : { id: _rid(), kind: 'file', title: e.name, ext, plugin: '',
              icon: '', cover: '', parentId, sort: sort++, lazy: true };
      }
      nodes[node.id] = node;
      pathById[node.id] = p;
      nameById[node.id] = _rawName(node);
      if (e.kind === 'directory') await walk(e, p, node.id);
    }
  };
  await walk(rec.handle, '', null);
  _rawCache[id] = { contentByPath, pathById, nameById };
  return { nodes, favorites: [], uploads: [], info: {}, raw: true };
}

/* Read ONE listed file the first time it is opened → the fields to merge into
   its node. The node keeps its id and place in the tree; it stops being lazy. */
export async function loadRawNode(id, node) {
  const cache = _rawCache[id];
  const fh = await _rawFileHandle(id, node.id);
  const r = await _rawFileNode(fh, node.parentId, node.sort);
  if (!r) throw new Error('This file could not be read.');
  if (r.text !== null) cache.contentByPath[cache.pathById[node.id]] = r.text;
  const patch = { ...r.node, id: node.id, parentId: node.parentId, sort: node.sort, lazy: false };
  // images/attachments on a notes page live in the folder's Upload/ — give
  // each block a fresh blob URL (the saved file only holds the file name)
  if (patch.blocks) {
    const map = {};
    const collect = bs => (bs || []).forEach(b => { if (b.localName) map[b.localName] = ''; collect(b.children); });
    collect(patch.blocks);
    for (const name of Object.keys(map)) map[name] = (await readLocalUploadURL(id, name))?.url;
    patch.blocks = _hydrateBlocks(patch.blocks, map);
  }
  cache.nameById[node.id] = _rawName(patch);   // a title from the file's own frontmatter is not a rename
  return patch;
}

/* The real file behind a raw-folder node — how binary files (never held in
   the store) are viewed, and how an edited document is saved back in place. */
async function _rawFileHandle(id, nodeId) {
  const rec = await idbGet(id);
  const p = _rawCache[id]?.pathById[nodeId];
  if (!rec || !p) throw new Error('This file is no longer available in the folder.');
  if (rec.handle.kind === 'file') return rec.handle;
  const parts = p.split('/');
  const name = parts.pop();
  return (await _dir(rec.handle, parts, false)).getFileHandle(name);
}
export async function readRawFile(id, nodeId) {
  return (await _rawFileHandle(id, nodeId)).getFile();
}
export async function writeRawFile(id, nodeId, blob) {
  await _writeHandle(await _rawFileHandle(id, nodeId), blob);
}

/* When the store merge re-keys colliding node ids, the sticky paths must
   follow — otherwise the re-keyed node would look new and its file would be
   written again under a duplicate name. */
export function remapRawProjectIds(id, idMap) {
  const c = _rawCache[id];
  if (!c) return;
  for (const [oldId, newId] of Object.entries(idMap)) {
    if (c.pathById[oldId] !== undefined) {
      c.pathById[newId] = c.pathById[oldId];
      delete c.pathById[oldId];
    }
  }
}

/* Rename a file in place. move() where the browser has it; otherwise copy the
   bytes to the new name and remove the old one. */
async function _renameFile(root, from, to) {
  const parts = from.split('/');
  const name = parts.pop();
  const dir = await _dir(root, parts, false);
  const fh = await dir.getFileHandle(name);
  const toName = to.split('/').pop();
  if (typeof fh.move === 'function') {
    try { await fh.move(toName); return; } catch (_) { /* fall through to copy */ }
  }
  await _writeHandle(await dir.getFileHandle(toName, { create: true }), await fh.getFile());
  await dir.removeEntry(name);
}

/* Write ONLY what changed back into a raw project's real files. One write at a
   time per folder: two overlapping saves could otherwise hand the same new
   path to two different files. */
const _rawQueue = {};
export function writeRawProject(id, nodesMap) {
  const run = () => _writeRawProject(id, nodesMap);
  return (_rawQueue[id] = (_rawQueue[id] || Promise.resolve()).then(run, run));
}
async function _writeRawProject(id, nodesMap) {
  try {
    const rec = await idbGet(id);
    if (!rec) return false;
    const root = rec.handle;
    const single = root.kind === 'file';
    // write access is checked only when there IS something to write, so a
    // view-only file (a PDF opened on its own) never triggers a prompt
    let ok;
    const allowed = async () => ok ??= await verifyPermission(root, true);
    const cache = _rawCache[id] || (_rawCache[id] = { contentByPath: {}, pathById: {}, nameById: {} });
    cache.nameById = cache.nameById || {};
    const contentOf = n => n.kind === 'md' ? (n.md || '')
      : n.kind === 'file' ? (n.data || '')
      : n.kind === 'folder' ? null
      : nodeToMarkdown(n);   // smart pages round-trip via their frontmatter

    if (single) {   // a file opened on its own: only that file, only its content
      for (const n of Object.values(nodesMap)) {
        if (n.trashed || n.binary || n.lazy || !cache.pathById[n.id]) continue;
        const content = contentOf(n);
        if (content == null || cache.contentByPath[root.name] === content) continue;
        if (!(await allowed())) return false;
        await _writeHandle(root, content);
        cache.contentByPath[root.name] = content;
      }
      return true;
    }

    const onDisk = async p => {
      const parts = p.split('/');
      const name = parts.pop();
      let dir;
      try { dir = await _dir(root, parts, false); } catch (_) { return false; }
      try { await dir.getFileHandle(name); return true; }
      catch (e) { if (e.name === 'TypeMismatchError') return true; }
      try { await dir.getDirectoryHandle(name); return true; }
      catch (e) { return e.name === 'TypeMismatchError'; }
    };
    /* a path nothing else uses: "notes.txt" → "notes (2).txt". Checked against
       the files this app knows AND the disk, so nothing is ever overwritten. */
    const taken = new Set(Object.values(cache.pathById));
    const unique = async want => {
      const m = want.match(/^(.*?)(\.[^./]+)?$/);
      let p = want;
      for (let i = 2; taken.has(p) || await onDisk(p); i++) p = `${m[1]} (${i})${m[2] || ''}`;
      taken.add(p);
      return p;
    };
    /* a node's path — assigned (and, for a folder, created) on its first save */
    const ensure = async n => {
      if (cache.pathById[n.id]) return cache.pathById[n.id];
      const par = n.parentId ? nodesMap[n.parentId] : null;
      const pp = par ? await ensure(par) : '';
      // a file cannot hold files: a child of one lands beside it
      const dir = !par ? '' : par.kind === 'folder' ? pp : pp.split('/').slice(0, -1).join('/');
      const p = await unique((dir ? dir + '/' : '') + _rawName(n));
      cache.pathById[n.id] = p;
      cache.nameById[n.id] = _rawName(n);
      if (n.kind === 'folder') await _dir(root, p.split('/'), true);
      return p;
    };

    for (const n of Object.values(nodesMap)) {
      if (n.trashed || n.archived) continue;
      let p = cache.pathById[n.id];
      // renamed in the app → rename the real file (folders keep their name)
      if (p && n.kind !== 'folder' && cache.nameById[n.id] && _rawName(n) !== cache.nameById[n.id]) {
        if (!(await allowed())) return false;
        const dir = p.split('/').slice(0, -1).join('/');
        taken.delete(p);
        const np = await unique((dir ? dir + '/' : '') + _rawName(n));
        await _renameFile(root, p, np);
        cache.pathById[n.id] = np;
        cache.nameById[n.id] = _rawName(n);
        if (p in cache.contentByPath) { cache.contentByPath[np] = cache.contentByPath[p]; delete cache.contentByPath[p]; }
        p = np;
      }
      if (n.lazy || n.binary) continue;   // never loaded → never rewritten (data is empty)
      if (!p) {
        // just created and still nameless + empty: wait, so naming it does not
        // leave a stray "Untitled" file behind
        const empty = n.kind === 'md' ? !n.md : n.kind === 'file' ? !n.data
          : n.kind === 'folder' ? false
          : !(n.blocks || []).some(b => b.type !== 'text' || (b.html || '').replace(/<[^>]*>/g, '').trim());
        if (n.unnamed && empty) continue;
        if (!(await allowed())) return false;
        p = await ensure(n);
      }
      if (n.kind === 'folder') continue;
      const content = contentOf(n);
      if (content == null || cache.contentByPath[p] === content) continue;
      if (!(await allowed())) return false;
      await _writeFileAtPath(root, p, content);
      cache.contentByPath[p] = content;
    }
    return true;
  } catch (e) {
    console.warn('[localfs] raw project write failed:', e.message);
    return false;
  }
}

/* ================================================================ write tree */
const _treeCache = {};        // id -> Map(path -> lastWrittenText)
const _dirCache = {};         // id -> Set(folder-node dir paths at last save)
const _uploadNameCache = {};  // id -> Set(upload names at last reconcile)
const _writeTimers = {};

async function _doWriteTree(id, store) {
  try {
    const rec = await idbGet(id);
    if (!rec) return;
    // a plain folder is never given the Space/ layout — content-only writes
    if (rec.raw) { await writeRawProject(id, store.nodes); return; }
    if (!(await verifyPermission(rec.handle, true))) return;
    const root = rec.handle;

    const plan = buildFolderPlan(store);
    const desired = new Map(plan.files.map(f => [f.path, f.text]));
    const prev = _treeCache[id] || new Map();

    // 1) delete files no longer present
    let deletedAny = false;
    for (const path of prev.keys()) {
      if (!desired.has(path)) { await _deleteFileAtPath(root, path); deletedAny = true; }
    }
    // 2) write new / changed files
    for (const [path, text] of desired) {
      if (prev.get(path) === text) continue;
      try { await _writeFileAtPath(root, path, text); }
      catch (e) { console.warn('[localfs] write failed:', path, e.message); }
    }
    // 3) remove directories that became empty — a file deletion or a removed
    //    folder-node can empty one; skip the full-tree walk on ordinary saves
    const planDirs = new Set(plan.dirs || []);
    const prevDirs = _dirCache[id] || new Set();
    const dirsGone = [...prevDirs].some(d => !planDirs.has(d));
    if (deletedAny || dirsGone) await _pruneEmptyDirs(root, SPACE_DIR).catch(() => {});
    // 3b) (re)create folder-node directories — folders have no master page.md,
    //     so an empty one exists on disk only as a bare directory
    for (const d of plan.dirs || []) {
      try { await _dir(root, d.split('/'), true); }
      catch (e) { console.warn('[localfs] mkdir failed:', d, e.message); }
    }
    _dirCache[id] = planDirs;
    // 4) reconcile uploads (delete files no longer referenced) — only when the
    //    referenced set changed since the last save; it walks Upload/ each time
    const uploadNames = new Set((plan.uploads || []).map(u => u.name));
    const prevUploads = _uploadNameCache[id];
    const sameUploads = prevUploads && prevUploads.size === uploadNames.size
      && [...uploadNames].every(n => prevUploads.has(n));
    if (!sameUploads) {
      await _reconcileUploads(root, plan.uploads).catch(() => {});
      _uploadNameCache[id] = uploadNames;
    }

    _treeCache[id] = desired;
  } catch (e) {
    console.warn('[localfs] writeTree failed:', e.message);
  }
}

async function _reconcileUploads(root, wantedUploads) {
  const wanted = new Set((wantedUploads || []).map(u => u.name));
  let dir;
  try { dir = await root.getDirectoryHandle(UPLOAD_DIR); } catch { return; }
  const names = [];
  for await (const [name, handle] of dir.entries()) if (handle.kind === 'file') names.push(name);
  for (const name of names) if (!wanted.has(name)) { try { await dir.removeEntry(name); } catch (_) {} }
}

export function writeWorkspaceTreeDebounced(id, store, delayMs = 800) {
  clearTimeout(_writeTimers[id]);
  _writeTimers[id] = setTimeout(() => _doWriteTree(id, store), delayMs);
}
export async function writeWorkspaceTreeNow(id, store) {
  clearTimeout(_writeTimers[id]);
  return _doWriteTree(id, store);
}

/* ================================================================ uploads */
/* Write an uploaded file into Upload/. Accepts a Blob/File directly (no
   base64 round trip) or a data-URL string. Returns the on-disk filename.
   `asName` overwrites that exact file instead of minting a new timestamped
   name — used when saving edits back to a document already in the folder. */
export async function writeLocalUploadFile(wsId, originalName, fileOrDataUrl, asName) {
  try {
    const rec = await idbGet(wsId);
    if (!rec) return null;
    if (!(await verifyPermission(rec.handle, true))) return null;
    const dir = await rec.handle.getDirectoryHandle(UPLOAD_DIR, { create: true });
    const safe = asName || Date.now() + '_' + slugifyTitle(originalName).replace(/\s+/g, '_');
    const fh = await dir.getFileHandle(safe, { create: true });
    const w = await fh.createWritable();
    const blob = fileOrDataUrl instanceof Blob
      ? fileOrDataUrl
      : await (await fetch(fileOrDataUrl)).blob();
    await w.write(blob);
    await w.close();
    return safe;
  } catch (e) {
    console.warn('[localfs] writeLocalUploadFile failed:', e.message);
    return null;
  }
}

/* Read one upload from Upload/ as a blob URL. Caller revokes via revokeLocalURLs. */
export async function readLocalUploadURL(wsId, localName) {
  if (!localName) return null;
  try {
    const rec = await idbGet(wsId);
    if (!rec) return null;
    if (!(await verifyPermission(rec.handle, false))) return null;
    const dir = await rec.handle.getDirectoryHandle(UPLOAD_DIR, { create: false });
    const fh = await dir.getFileHandle(localName, { create: false });
    const file = await fh.getFile();
    const url = URL.createObjectURL(file);
    _track(wsId, url);
    return { url, type: file.type };
  } catch (e) {
    if (e.name !== 'NotFoundError') console.warn('[localfs] readLocalUploadURL failed:', e.message);
    return null;
  }
}

export async function deleteLocalUploadFile(wsId, localName) {
  if (!localName) return;
  try {
    const rec = await idbGet(wsId);
    if (!rec) return;
    if (!(await verifyPermission(rec.handle, true))) return;
    const dir = await rec.handle.getDirectoryHandle(UPLOAD_DIR, { create: false });
    await dir.removeEntry(localName);
  } catch (e) {
    if (e.name !== 'NotFoundError') console.warn('[localfs] deleteLocalUploadFile failed:', e.message);
  }
}
