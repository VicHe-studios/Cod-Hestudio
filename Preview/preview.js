/* =============================================================
   Visualizar Proyectos · Cod-Hestudio
   - Guarda la lista de proyectos (nombre, logo, página de entrada) en localStorage
   - Guarda el acceso a cada carpeta en IndexedDB (no se puede guardar en localStorage)
   - Abre cada proyecto como una web real; su localStorage/sessionStorage queda
     aislado por proyecto y se conserva entre visitas
   ============================================================= */
(function () {
  'use strict';

  const LS_PROJECTS = 'cod-hestudio-visualizar:projects';
  const LS_THEME = 'cod-hestudio-theme';
  const DB_NAME = 'cod-hestudio-visualizar';
  const DB_STORE = 'handles';
  const MAX_LOGO_BYTES = 150 * 1024;
  const LOGO_CANDIDATES = [
    'logo.png', 'logo.svg', 'logo.webp', 'icon.png', 'icon.svg',
    'favicon.svg', 'favicon.png', 'Sistema/BD_CARGABLE/logo.png'
  ];
  const MIME = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
    svg: 'image/svg+xml', ico: 'image/x-icon', woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf'
  };

  const $ = id => document.getElementById(id);
  const viewList = $('viewList');
  const viewRun = $('viewRun');
  const runFrame = $('runFrame');
  const toastEl = $('toast');

  let projects = loadProjects();
  let run = null;          // { id, name, entry, handle }
  let runPage = null;      // ruta de la página mostrada, p. ej. "Sistema/index.html"
  let navStack = [];       // páginas anteriores para el botón de atrás

  // ---------------- Utilidades ----------------
  function loadProjects() {
    try { return JSON.parse(localStorage.getItem(LS_PROJECTS)) || []; }
    catch (_) { return []; }
  }
  function saveProjects() {
    localStorage.setItem(LS_PROJECTS, JSON.stringify(projects));
  }
  function newId() {
    return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }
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
  function refreshIcons() {
    if (window.lucide) try { lucide.createIcons(); } catch (_) {}
  }
  function toast(msg, isErr) {
    toastEl.textContent = msg;
    toastEl.className = 'v-toast' + (isErr ? ' err' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { toastEl.className = 'v-toast hidden'; }, 3000);
  }
  function mimeOf(path) {
    return MIME[(path.split('.').pop() || '').toLowerCase()] || 'application/octet-stream';
  }
  function showView(name) {
    viewList.classList.toggle('hidden', name !== 'list');
    viewRun.classList.toggle('hidden', name !== 'run');
    $('vTitle').textContent = name === 'run' && run ? run.name : 'Visualizar Proyectos';
    refreshIcons();
  }

  // ---------------- IndexedDB (accesos a carpetas) ----------------
  function openDB() {
    return new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(DB_STORE);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  async function dbRun(mode, fn) {
    const db = await openDB();
    return new Promise((res, rej) => {
      const tx = db.transaction(DB_STORE, mode);
      const req = fn(tx.objectStore(DB_STORE));
      tx.oncomplete = () => { db.close(); res(req ? req.result : undefined); };
      tx.onerror = () => { db.close(); rej(tx.error); };
    });
  }
  const handleSet = (id, h) => dbRun('readwrite', s => s.put(h, id));
  const handleGet = id => dbRun('readonly', s => s.get(id));
  const handleDel = id => dbRun('readwrite', s => s.delete(id));

  // ---------------- Acceso a archivos del proyecto ----------------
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

  // ---------------- Construcción de la página ----------------
  // Incrusta CSS, JS, imágenes e iconos locales para que la página funcione sola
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

  // Añade: (1) localStorage/sessionStorage aislados por proyecto, (2) redirecciones
  // con window.location pasan por el visualizador para cargar la página del proyecto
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

    let out = html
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
      console.error(err);
      toast('No se pudo abrir ' + path + ': ' + err.message, true);
    }
  }

  function goBack() {
    const prev = navStack.pop();
    if (prev) navigate(prev, false);
    syncRunControls();
  }

  // ---------------- Lista de proyectos ----------------
  async function findLogo(root, entry) {
    const candidates = [...LOGO_CANDIDATES];
    try {
      // Si la página de entrada declara un icono o un logo, se prueba primero
      const doc = new DOMParser().parseFromString(await readText(root, entry), 'text/html');
      const decl = doc.querySelector('link[rel~="icon"][href]') || doc.querySelector('img[src*="logo" i]');
      const v = decl && (decl.getAttribute('href') || decl.getAttribute('src'));
      if (isLocal(v)) candidates.unshift(resolvePath(entry, v));
    } catch (_) {}

    for (const p of candidates) {
      try {
        const url = await readDataURL(root, p);
        if (url.length <= MAX_LOGO_BYTES * 1.37) return url;
      } catch (_) {}
    }
    return null;
  }

  function renderList() {
    const grid = $('projectGrid');
    grid.innerHTML = '';
    $('emptyState').classList.toggle('hidden', projects.length > 0);

    for (const p of projects) {
      const card = document.createElement('article');
      card.className = 'v-card';
      card.tabIndex = 0;
      card.setAttribute('role', 'button');

      const logo = document.createElement('div');
      logo.className = 'v-logo';
      if (p.logo) {
        const img = new Image();
        img.src = p.logo;
        img.alt = '';
        logo.appendChild(img);
      } else {
        logo.textContent = (p.name.trim()[0] || '?').toUpperCase();
      }

      const info = document.createElement('div');
      info.className = 'v-card-info';
      const name = document.createElement('h3');
      name.textContent = p.name;
      const sub = document.createElement('small');
      sub.textContent = 'Entrada: ' + p.entry;
      info.append(name, sub);

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'v-icon-btn v-del';
      del.title = 'Quitar proyecto';
      del.innerHTML = '<i data-lucide="trash-2"></i>';
      del.addEventListener('click', ev => { ev.stopPropagation(); removeProject(p); });

      card.append(logo, info, del);
      card.addEventListener('click', () => openProject(p).catch(reportError));
      card.addEventListener('keydown', ev => { if (ev.key === 'Enter') openProject(p).catch(reportError); });
      grid.appendChild(card);
    }
    refreshIcons();
  }

  function reportError(err) {
    console.error(err);
    toast(err && err.message ? err.message : 'Ocurrió un error', true);
  }

  async function addProject() {
    if (!window.showDirectoryPicker) {
      toast('Para añadir proyectos usa Chrome o Edge en escritorio', true);
      return;
    }

    let handle;
    try {
      handle = await window.showDirectoryPicker({ mode: 'readwrite' });
    } catch (e) {
      if (e.name !== 'AbortError') reportError(e);
      return;
    }

    const name = (prompt('Nombre del proyecto', handle.name) || '').trim();
    if (!name) return;

    const pages = await listHtml(handle).catch(() => []);
    const entry = pages.includes('index.html')
      ? 'index.html'
      : (pages.find(p => !p.includes('/')) || pages[0]);
    if (!entry) {
      toast('No encontré ningún archivo .html en esa carpeta', true);
      return;
    }

    const logo = await findLogo(handle, entry);
    const id = newId();
    await handleSet(id, handle);
    projects.push({ id, name, entry, logo, addedAt: Date.now() });
    saveProjects();
    renderList();
    toast('Proyecto añadido');
  }

  async function openProject(p) {
    const handle = await handleGet(p.id);
    if (!handle) {
      toast('Este proyecto ya no tiene acceso. Quítalo y vuelve a añadirlo.', true);
      return;
    }

    let perm = await handle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') perm = await handle.requestPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      toast('Sin permiso para leer la carpeta', true);
      return;
    }

    run = { id: p.id, name: p.name, entry: p.entry, handle };
    runPage = null;
    navStack = [];
    $('runName').textContent = p.name;

    const pages = await listHtml(handle).catch(() => []);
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

  async function removeProject(p) {
    const ok = confirm(
      '¿Quitar "' + p.name + '" de la lista?\n\n' +
      'También se borrarán los datos guardados de este proyecto en este navegador.'
    );
    if (!ok) return;
    projects = projects.filter(x => x.id !== p.id);
    saveProjects();
    await handleDel(p.id).catch(() => {});
    clearProjectStorage(p.id);
    renderList();
    toast('Proyecto quitado');
  }

  function clearProjectStorage(id) {
    const prefix = 'cdh:' + id + ':';
    for (const store of [localStorage, sessionStorage]) {
      const keys = [];
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (k && k.startsWith(prefix)) keys.push(k);
      }
      keys.forEach(k => store.removeItem(k));
    }
  }

  // ---------------- Tema y pantalla completa ----------------
  function toggleTheme() {
    const dark = !document.documentElement.classList.contains('dark');
    document.documentElement.classList.toggle('dark', dark);
    try { localStorage.setItem(LS_THEME, dark ? 'dark' : 'light'); } catch (_) {}
  }

  function toggleFullscreen() {
    if (!document.fullscreenElement) {
      viewRun.requestFullscreen && viewRun.requestFullscreen();
    } else {
      document.exitFullscreen && document.exitFullscreen();
    }
  }

  // ---------------- Inicio ----------------
  function init() {
    $('btnAdd').addEventListener('click', () => addProject().catch(reportError));
    $('btnTheme').addEventListener('click', toggleTheme);
    $('btnBack').addEventListener('click', closeRun);
    $('btnBackPage').addEventListener('click', goBack);
    $('btnReload').addEventListener('click', () => { if (run) navigate(runPage, false); });
    $('pageSelect').addEventListener('change', e => navigate(e.target.value, true));
    $('btnClear').addEventListener('click', () => {
      if (!run) return;
      if (!confirm('¿Borrar los datos guardados de este proyecto?')) return;
      clearProjectStorage(run.id);
      navigate(runPage, false);
      toast('Datos del proyecto borrados');
    });
    $('btnFull').addEventListener('click', toggleFullscreen);

    runFrame.addEventListener('load', attachLinks);
    window.addEventListener('message', onNavMessage);

    if (!window.showDirectoryPicker) {
      $('btnAdd').title = 'Requiere Chrome o Edge en escritorio';
    }

    renderList();
    showView('list');
    window.addEventListener('load', refreshIcons);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
