/* =============================================================
   Visualizar Proyectos · Cod-Hestudio
   - Lee automáticamente los proyectos del editor (IndexedDB "cod-hestudio", tienda "projects")
   - Logo: favicon/logo (png, svg, jpg, webp) de la carpeta; si no hay, el icono del editor
   - Cada proyecto guarda su localStorage/sessionStorage aparte, de forma persistente
   ============================================================= */
(function () {
  'use strict';

  // Mismos nombres que usa el editor (script.js)
  const EDITOR_DB = 'cod-hestudio';
  const EDITOR_DB_VERSION = 1;
  const EDITOR_STORE = 'projects';
  const LS_THEME = 'cod-hestudio-theme';
  const LS_LOGOS = 'cod-hestudio-visualizar:logos';
  const MAX_LOGO_BYTES = 200 * 1024;
  const LOGO_NAME = /^(logo|favicon|icon)\.(png|svg|jpe?g|webp)$/i;
  const MIME = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
    svg: 'image/svg+xml', ico: 'image/x-icon', woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf'
  };

  const $ = id => document.getElementById(id);
  const viewList = $('viewList');
  const viewRun = $('viewRun');
  const runFrame = $('runFrame');
  const toastEl = $('toast');

  let projects = [];       // { id, name, icon, handle, logo }
  let logoCache = loadLogoCache();
  let run = null;          // { id, name, entry, handle }
  let runPage = null;
  let navStack = [];

  // ---------------- Utilidades ----------------
  function isLocal(u) {
    return !!u && !/^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(u.trim());
  }
  function resolvePath(fromFile, href) {
    const clean = href.split('#')[0].split('?')[0];
    const parts = clean.startsWith('/') ? [] : fromFile.split('/').slice(0, -1);
    for (const seg of clean.replace(/^\/+/, '').split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') parts.pop();
      else parts.push(seg);
    }
    try { return decodeURIComponent(parts.join('/')); }
    catch (_) { return parts.join('/'); }
  }
  function mimeOf(path) {
    return MIME[(path.split('.').pop() || '').toLowerCase()] || 'application/octet-stream';
  }
  function refreshIcons() {
    if (window.lucide) try { lucide.createIcons(); } catch (_) {}
  }
  function toast(msg, isErr) {
    toastEl.textContent = msg;
    toastEl.className = 'v-toast' + (isErr ? ' err' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { toastEl.className = 'v-toast hidden'; }, 3000);
  }
  function reportError(err) {
    console.error(err);
    toast(err && err.message ? err.message : 'Ocurrió un error', true);
  }

  function setThemeColor() {
    const meta = $('themeColorMeta');
    if (!meta) return;
    const color = getComputedStyle(document.documentElement).getPropertyValue('--surface').trim();
    if (color) meta.setAttribute('content', color);
  }

  function showView(name) {
    viewList.classList.toggle('hidden', name !== 'list');
    viewRun.classList.toggle('hidden', name !== 'run');
    $('vTitle').textContent = name === 'run' && run ? run.name : 'Visualizar Proyectos';
    refreshIcons();
    setThemeColor();
  }

  // ---------------- Lectura de proyectos del editor ----------------
  function openEditorDB() {
    return new Promise((res, rej) => {
      // Misma versión y mismo esquema que el editor, para no romper su base de datos
      const r = indexedDB.open(EDITOR_DB, EDITOR_DB_VERSION);
      r.onupgradeneeded = e => {
        const d = e.target.result;
        if (!d.objectStoreNames.contains(EDITOR_STORE)) {
          d.createObjectStore(EDITOR_STORE, { keyPath: 'id' });
        }
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }

  async function readEditorProjects() {
    const db = await openEditorDB();
    try {
      if (!db.objectStoreNames.contains(EDITOR_STORE)) return [];
      return await new Promise((res, rej) => {
        const req = db.transaction(EDITOR_STORE, 'readonly').objectStore(EDITOR_STORE).getAll();
        req.onsuccess = () => res(req.result || []);
        req.onerror = () => rej(req.error);
      });
    } finally {
      db.close();
    }
  }

  // ---------------- Acceso a archivos ----------------
  async function getFileHandle(root, path) {
    const parts = path.split('/').filter(Boolean);
    const name = parts.pop();
    let dir = root;
    for (const p of parts) dir = await dir.getDirectoryHandle(p);
    return dir.getFileHandle(name);
  }
  async function readText(root, path) {
    return (await (await getFileHandle(root, path)).getFile()).text();
  }
  async function readDataURL(root, path) {
    const file = await (await getFileHandle(root, path)).getFile();
    const blob = new Blob([await file.arrayBuffer()], { type: mimeOf(path) });
    return new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = () => rej(r.error);
      r.readAsDataURL(blob);
    });
  }
  async function listHtml(root, prefix = '', depth = 0, out = []) {
    if (depth > 4 || out.length >= 300) return out;
    for await (const [name, h] of root.entries()) {
      if (name.startsWith('.') || name === 'node_modules') continue;
      const rel = prefix + name;
      if (h.kind === 'directory') await listHtml(h, rel + '/', depth + 1, out);
      else if (/\.html?$/i.test(name)) out.push(rel);
    }
    return out.sort((a, b) => a.localeCompare(b));
  }
  // Busca logo.png, favicon.svg, etc. (raíz y hasta 2 niveles)
  async function findLogoPath(root, prefix = '', depth = 0, out = []) {
    if (depth > 2 || out.length > 200) return out;
    for await (const [name, h] of root.entries()) {
      if (name.startsWith('.') || name === 'node_modules') continue;
      if (h.kind === 'directory') await findLogoPath(h, prefix + name + '/', depth + 1, out);
      else if (LOGO_NAME.test(name)) out.push(prefix + name);
    }
    return out;
  }
  function rankLogo(path) {
    const name = path.split('/').pop().toLowerCase();
    const kind = name.startsWith('logo') ? 0 : name.startsWith('favicon') ? 1 : 2;
    return kind * 100 + path.split('/').length;
  }
  async function getLogo(project) {
    if (project.id in logoCache) return logoCache[project.id];
    let logo = '';
    try {
      const paths = (await findLogoPath(project.handle)).sort((a, b) => rankLogo(a) - rankLogo(b));
      for (const p of paths) {
        const url = await readDataURL(project.handle, p);
        if (url.length <= MAX_LOGO_BYTES * 1.37) { logo = url; break; }
      }
    } catch (_) {}
    logoCache[project.id] = logo;
    saveLogoCache();
    return logo;
  }
  function loadLogoCache() {
    try { return JSON.parse(localStorage.getItem(LS_LOGOS)) || {}; }
    catch (_) { return {}; }
  }
  function saveLogoCache() {
    try { localStorage.setItem(LS_LOGOS, JSON.stringify(logoCache)); } catch (_) {}
  }

  // ---------------- Construcción de la página ----------------
  async function inlineCssUrls(css, cssPath, root) {
    const re = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;
    let out = css;
    for (const m of [...css.matchAll(re)]) {
      if (!isLocal(m[2])) continue;
      try {
        const data = await readDataURL(root, resolvePath(cssPath, m[2]));
        out = out.replace(m[0], `url("${data}")`);
      } catch (_) {}
    }
    return out;
  }

  async function buildPage(root, path) {
    const doc = new DOMParser().parseFromString(await readText(root, path), 'text/html');

    for (const link of [...doc.querySelectorAll('link[rel~="stylesheet"][href]')]) {
      const href = link.getAttribute('href');
      if (!isLocal(href)) continue;
      const p = resolvePath(path, href);
      try {
        const css = await inlineCssUrls(await readText(root, p), p, root);
        const style = doc.createElement('style');
        style.textContent = css;
        link.replaceWith(style);
      } catch (_) {}
    }

    for (const s of [...doc.querySelectorAll('script[src]')]) {
      const src = s.getAttribute('src');
      if (!isLocal(src)) continue;
      try {
        const code = await readText(root, resolvePath(path, src));
        const inline = doc.createElement('script');
        if (s.type) inline.type = s.type;
        inline.textContent = code.replace(/<\/script/gi, '<\\/script');
        s.replaceWith(inline);
      } catch (_) {}
    }

    for (const el of [...doc.querySelectorAll('img[src], link[rel~="icon"][href]')]) {
      const attr = el.tagName === 'IMG' ? 'src' : 'href';
      const v = el.getAttribute(attr);
      if (!isLocal(v)) continue;
      try { el.setAttribute(attr, await readDataURL(root, resolvePath(path, v))); }
      catch (_) {}
    }

    return '<!DOCTYPE html>\n' + doc.documentElement.outerHTML;
  }

  // (1) localStorage/sessionStorage aislados por proyecto; (2) window.location pasa por el visor
  function instrument(html, projectId) {
    const prefix = JSON.stringify('cdh:' + projectId + ':');
    const shim = '<script>(function(){' +
      'var P=' + prefix + ';' +
      'function wrap(s){return{' +
        'getItem:function(k){return s.getItem(P+k)},' +
        'setItem:function(k,v){s.setItem(P+k,String(v))},' +
        'removeItem:function(k){s.removeItem(P+k)},' +
        'key:function(n){var a=[];for(var i=0;i<s.length;i++){var k=s.key(i);if(k&&k.indexOf(P)===0)a.push(k.slice(P.length))}return a[n]===undefined?null:a[n]},' +
        'clear:function(){var a=[];for(var i=0;i<s.length;i++){var k=s.key(i);if(k&&k.indexOf(P)===0)a.push(k)}a.forEach(function(k){s.removeItem(k)})},' +
        'get length(){var c=0;for(var i=0;i<s.length;i++){var k=s.key(i);if(k&&k.indexOf(P)===0)c++}return c}' +
      '}}' +
      'try{["localStorage","sessionStorage"].forEach(function(n){' +
        'Object.defineProperty(window,n,{value:wrap(window[n]),configurable:true})' +
      '})}catch(e){}' +
      'window.__pvGo=function(u){parent.postMessage({cdhNav:String(u)},"*")};' +
    '})();</script>';

    const out = html
      .replace(/(?:window\.)?location(?:\.href)?\s*=(?!=)\s*([^;\n]+)/g, 'window.__pvGo($1)')
      .replace(/(?:window\.)?location\.(?:replace|assign)\(([^)]*)\)/g, 'window.__pvGo($1)');

    return /<head[^>]*>/i.test(out)
      ? out.replace(/<head[^>]*>/i, m => m + shim)
      : shim + out;
  }

  // ---------------- Navegación dentro del proyecto ----------------
  function attachLinks() {
    const doc = runFrame.contentDocument;
    if (!doc || doc.__cdh) return;
    doc.__cdh = true;
    doc.addEventListener('click', e => {
      const a = e.target.closest && e.target.closest('a[href]');
      if (!a) return;
      const href = a.getAttribute('href');
      if (!href || href.startsWith('#')) return;
      e.preventDefault();
      if (!isLocal(href)) {
        toast('Los enlaces externos no se abren aquí', true);
        return;
      }
      navigate(resolvePath(runPage, href), true);
    }, true);
  }

  function onNavMessage(e) {
    if (!run || e.source !== runFrame.contentWindow || !e.data || !e.data.cdhNav) return;
    const raw = String(e.data.cdhNav).replace(/^["']|["']$/g, '');
    if (!isLocal(raw)) {
      toast('Los enlaces externos no se abren aquí', true);
      return;
    }
    navigate(resolvePath(runPage, raw), true);
  }

  function syncRunControls() {
    $('btnBackPage').disabled = navStack.length === 0;
    const sel = $('pageSelect');
    if (runPage && ![...sel.options].some(o => o.value === runPage)) {
      sel.add(new Option(runPage, runPage));
    }
    sel.value = runPage || '';
    $('footText').textContent = runPage ? 'Viendo: ' + runPage : '';
  }

  async function navigate(path, remember) {
    if (!run) return;
    try {
      const html = instrument(await buildPage(run.handle, path), run.id);
      if (remember && runPage) navStack.push(runPage);
      runPage = path;
      runFrame.srcdoc = html;
      syncRunControls();
    } catch (err) {
      reportError(new Error('No se pudo abrir ' + path + ': ' + err.message));
    }
  }

  function goBack() {
    const prev = navStack.pop();
    if (prev) navigate(prev, false);
    syncRunControls();
  }

  // ---------------- Lista ----------------
  function renderList() {
    const grid = $('projectGrid');
    grid.innerHTML = '';
    $('emptyState').classList.toggle('hidden', projects.length > 0);
    $('countText').textContent = projects.length
      ? projects.length + (projects.length === 1 ? ' proyecto' : ' proyectos')
      : '';

    for (const p of projects) {
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = 'v-tile';
      tile.title = p.name;

      const art = document.createElement('div');
      art.className = 'v-tile-art';
      art.innerHTML = `<i data-lucide="${p.icon || 'folder'}"></i>`;
      tile.appendChild(art);

      if (p.logo) {
        const img = new Image();
        img.alt = '';
        img.src = p.logo;
        tile.appendChild(img);
      }

      const cap = document.createElement('div');
      cap.className = 'v-tile-caption';
      const h = document.createElement('h3');
      h.textContent = p.name;
      const small = document.createElement('small');
      small.textContent = p.entry || 'index.html';
      cap.append(h, small);
      tile.appendChild(cap);

      tile.addEventListener('click', () => openProject(p).catch(reportError));
      grid.appendChild(tile);
    }
    refreshIcons();
  }

  async function loadProjects() {
    let records = [];
    try { records = await readEditorProjects(); }
    catch (err) { console.error(err); }

    projects = records.map(r => ({
      id: r.id, name: r.name || 'Proyecto', icon: r.icon || 'folder', handle: r.handle, logo: '', entry: null
    }));
    renderList();

    // Logos y página de entrada se completan en segundo plano
    for (const p of projects) {
      const [logo, pages] = await Promise.all([
        getLogo(p),
        listHtml(p.handle).catch(() => [])
      ]);
      p.logo = logo;
      p.entry = pages.includes('index.html') ? 'index.html' : (pages.find(x => !x.includes('/')) || pages[0] || 'index.html');
      renderList();
    }
  }

  // ---------------- Abrir proyecto ----------------
  async function openProject(p) {
    let perm = await p.handle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') perm = await p.handle.requestPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      toast('Sin permiso para leer la carpeta. Ábrela en el editor y vuelve a intentar.', true);
      return;
    }

    run = { id: p.id, name: p.name, entry: p.entry, handle: p.handle };
    runPage = null;
    navStack = [];
    $('runName').textContent = p.name;

    const pages = await listHtml(p.handle).catch(() => []);
    const sel = $('pageSelect');
    sel.innerHTML = '';
    for (const page of (pages.length ? pages : [p.entry])) sel.add(new Option(page, page));

    showView('run');
    await navigate(p.entry, false);
  }

  function closeRun() {
    run = null;
    runPage = null;
    navStack = [];
    runFrame.srcdoc = '';
    showView('list');
  }

  // ---------------- Tema y pantalla completa ----------------
  function toggleTheme() {
    const dark = !document.documentElement.classList.contains('dark');
    document.documentElement.classList.toggle('dark', dark);
    try { localStorage.setItem(LS_THEME, dark ? 'dark' : 'light'); } catch (_) {}
    setThemeColor();
  }

  function toggleFullscreen() {
    if (!document.fullscreenElement) {
      if (viewRun.requestFullscreen) viewRun.requestFullscreen();
    } else if (document.exitFullscreen) {
      document.exitFullscreen();
    }
  }

  // ---------------- Inicio ----------------
  function init() {
    $('btnTheme').addEventListener('click', toggleTheme);
    $('btnBack').addEventListener('click', closeRun);
    $('btnBackPage').addEventListener('click', goBack);
    $('btnReload').addEventListener('click', () => { if (run) navigate(runPage, false); });
    $('pageSelect').addEventListener('change', e => navigate(e.target.value, true));
    $('btnFull').addEventListener('click', toggleFullscreen);

    runFrame.addEventListener('load', attachLinks);
    window.addEventListener('message', onNavMessage);
    window.addEventListener('load', refreshIcons);

    showView('list');
    loadProjects();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
