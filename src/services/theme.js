/* =========================================================================
   theme.js — workspace appearance constants & font helpers
   -------------------------------------------------------------------------
   The accent palette, font choices and font-size scale shared by the
   homepage, the Settings modal and the app shell, plus the Google-Fonts
   stylesheet injector. Pure module — no React.
   ========================================================================= */

export const ACCENT_COLORS=[
  {id:'indigo', label:'Indigo',  light:'#6366f1', dark:'#818cf8'},
  {id:'blue',   label:'Blue',    light:'#3b82f6', dark:'#60a5fa'},
  {id:'ocean',  label:'Ocean',   light:'#0ea5e9', dark:'#38bdf8'},
  {id:'forest', label:'Forest',  light:'#10b981', dark:'#34d399'},
  {id:'rose',   label:'Rose',    light:'#f43f5e', dark:'#fb7185'},
  {id:'sunset', label:'Sunset',  light:'#f59e0b', dark:'#fbbf24'},
  {id:'violet', label:'Violet',  light:'#8b5cf6', dark:'#c084fc'},
];

/* Workspace font choices (applied to page content, saved in info.md).
   Imported Google Fonts are stored as `g:<Family>` values on top of these. */
export const FONT_OPTIONS=[
  {id:'default', label:'Default (Sans)', stack:"-apple-system,BlinkMacSystemFont,'SF Pro Text','Inter','Segoe UI',Helvetica,Arial,sans-serif"},
  {id:'serif',   label:'Serif',          stack:"Georgia,'Iowan Old Style','Times New Roman',serif"},
  {id:'mono',    label:'Monospace',      stack:"'JetBrains Mono','SFMono-Regular',Menlo,Consolas,monospace"},
];
export const fontStack=id=>{
  if(id&&id.startsWith('g:')) return `'${id.slice(2)}','Inter',-apple-system,sans-serif`;
  return (FONT_OPTIONS.find(f=>f.id===id)||FONT_OPTIONS[0]).stack;
};

/* Page-content font size (a scale factor over the default sizes). */
export const FONT_SIZES=[
  {id:'small',   label:'Small',       scale:.9},
  {id:'default', label:'Default',     scale:1},
  {id:'large',   label:'Large',       scale:1.15},
  {id:'xl',      label:'Extra large', scale:1.3},
];
export const fontScale=id=>(FONT_SIZES.find(f=>f.id===id)||FONT_SIZES[1]).scale;

/* Load a Google Font by injecting its stylesheet (regular weight; the browser
   synthesizes bold). Cross-origin, so the service worker never caches it —
   offline it falls back to the default stack. */
export const ensureGoogleFont=name=>{
  const id='gf-'+name.toLowerCase().replace(/[^a-z0-9]+/g,'-');
  if(document.getElementById(id)) return;
  const l=document.createElement('link');
  l.id=id; l.rel='stylesheet';
  l.href=`https://fonts.googleapis.com/css2?family=${name.replace(/ /g,'+')}&display=swap`;
  document.head.appendChild(l);
};

/* =========================================================================
   Custom CSS — the ONE way to restyle or rearrange the app
   -------------------------------------------------------------------------
   One stylesheet, uploaded in Settings → Appearance, kept in this browser
   and added after the app's own styles so it wins. CSS cannot run code, so
   there is nothing to review or consent to.
   Opening the app with ?safe in the address skips it — the way back in if a
   stylesheet hides the interface.
   ========================================================================= */
const CSS_KEY='ws_user_css';
export const getUserCss=()=>{            // { name, css } | null
  try{ return JSON.parse(localStorage.getItem(CSS_KEY)||'null'); }catch(_){ return null; }
};
export function applyUserCss(){
  let el=document.getElementById('ws-user-css');
  const u=getUserCss();
  if(!u||new URLSearchParams(location.search).has('safe')){ el?.remove(); return; }
  if(!el){ el=document.createElement('style'); el.id='ws-user-css'; document.head.appendChild(el); }
  el.textContent=u.css;
}
export function setUserCss(u){           // null removes it
  try{ u?localStorage.setItem(CSS_KEY,JSON.stringify(u)):localStorage.removeItem(CSS_KEY); }
  catch(_){ throw new Error('That file is too large to keep in this browser.'); }
  applyUserCss();
}
/* A commented starting point: the colour tokens and the regions of the shell. */
export const STARTER_CSS=`/* Workspace — custom stylesheet
   Upload this file in Settings → Appearance → Custom CSS.
   If something goes wrong, open the app with ?safe at the end of the address. */

/* 1. COLOURS — change the tokens and the whole app follows.
      Keep the !important: it makes your value win over the built-in themes. */
body, .app {
  /* --accent: #0a84ff !important;      main colour (buttons, highlights)   */
  /* --accent-2: #5e5ce6 !important;    second colour of gradients          */
  /* --bg: #101014 !important;          page background                     */
  /* --bg-side: #0b0b0e !important;     sidebar background                  */
  /* --text: #f5f5f7 !important;        main text                           */
  /* --text-2: #c7c7cc !important;      secondary text                      */
  /* --border: #2c2c2e !important;      hairlines                           */
}

/* 2. REGIONS — the parts of the shell you can restyle or move
   .sidebar    file tree on the left
   .main       everything right of the sidebar
   .tabs       open files across the top      (.tab, .tab.on)
   .topbar     file name, Read / Edit, save state
   .page-scroll  the open file
   .op         the start screen               (.op-card, .op-list, .op-row)   */

/* Example: sidebar on the right */
/* .app { flex-direction: row-reverse; } */

/* Example: tabs at the bottom */
/* .main > .tabs { order: 99; border-bottom: 0; border-top: 1px solid var(--border); } */

/* Example: hide the tab bar */
/* .tabs { display: none; } */
`;
