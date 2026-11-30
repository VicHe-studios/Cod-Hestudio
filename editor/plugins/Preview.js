/* =========================================================
   Plugin: Preview (v2.0.0)
   Vista previa flotante dentro del editor. Usa sw.js (raíz del sitio):
   el proyecto se sirve desde /vfs/<id>/..., así los iframes, fetch y
   rutas relativas funcionan como en un servidor real.
   Formatos: 16:9 (YouTube), 9:16 (TikTok/Reels), 1:1 (Instagram).
   ========================================================= */

CodHestudio.register({
  id: 'preview',
  name: 'Preview',
  icon: 'app-window',
  description: 'Vista previa flotante con formatos 16:9, 9:16 y 1:1. Compatible con programas que usan iframes.',
  version: '2.0.0',

  activate(ctx) {
    const EDITOR_DB = 'cod-hestudio';
    const EDITOR_DB_VERSION = 1;
    const EDITOR_STORE = 'projects';

    // Lienzo de diseño de cada formato: la página se renderiza a este tamaño y se escala
    const RATIOS = {
      '16:9': { dw: 1280, dh: 720,  name: 'YouTube (horizontal 16:9)' },
      '9:16': { dw: 720,  dh: 1280, name: 'TikTok / Reels (vertical 9:16)' },
      '1:1':  { dw: 1000, dh: 1000, name: 'Instagram (cuadrado 1:1)' },
    };
    const TITLE_H = 42;
    const MIN_W = 480;
    const MIN_H = 240;

    let panel = null;
    let body = null;
    let frame = null;
    let titleEl = null;
    let backBtn = null;
    const ratioBtns = {};
    let ratio = '16:9';
    let minimized = false;   // true: solo se ve la barra de título, el iframe sigue vivo
    let minBtn = null;
    let minHide = [];        // controles que se ocultan al minimizar
    const MIN_BAR_W = 320;
    let box = { x: 0, y: 0, w: 0, h: 0 };
    let currentProjectId = null;
    let currentPage = null;
    let navStack = [];
    let vfsUrl = null;       // base de los archivos virtuales (lo fija el Service Worker)
    let swReady = null;
    let handles = new Map(); // id -> directorio, leído de la base del editor

    // ---------------- Base de datos del editor (solo lectura) ----------------
    function openEditorDB() {
      return new Promise((res, rej) => {
        const r = indexedDB.open(EDITOR_DB, EDITOR_DB_VERSION);
        r.onupgradeneeded = e => {
          const d = e.target.result;
          if (!d.objectStoreNames.contains(EDITOR_STORE)) d.createObjectStore(EDITOR_STORE, { keyPath: 'id' });
        };
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
    }
    async function readRecords() {
      const db = await openEditorDB();
      try {
        if (!db.objectStoreNames.contains(EDITOR_STORE)) return [];
        return await new Promise((res, rej) => {
          const req = db.transaction(EDITOR_STORE, 'readonly').objectStore(EDITOR_STORE).getAll();
          req.onsuccess = () => res(req.result || []);
          req.onerror = () => rej(req.error);
        });
      } finally { db.close(); }
    }
    async function handleFor(id) {
      if (!handles.has(id)) {
        for (const r of await readRecords()) handles.set(r.id, r.handle);
      }
      return handles.get(id) || null;
    }

    // ---------------- Service Worker: entrega archivos del proyecto ----------------
    async function onSwMessage(e) {
      const d = e.data;
      if (!d || d.type !== 'vfs-read') return;
      const port = e.ports && e.ports[0];
      if (!port) return;
      try {
        const root = await handleFor(d.id);
        if (!root) { port.postMessage({ error: 'proyecto no encontrado' }); return; }
        let dir = root;
        const parts = d.path.split('/').filter(Boolean);
        const name = parts.pop();
        for (const p of parts) dir = await dir.getDirectoryHandle(p);
        const file = await (await dir.getFileHandle(name)).getFile();
        port.postMessage(
          file.lastModified === d.known
            ? { same: true }
            : { blob: file, lastModified: file.lastModified }
        );
      } catch (err) {
        port.postMessage({ error: String((err && err.message) || err) });
      }
    }

    async function ensureServiceWorker() {
      if (!('serviceWorker' in navigator)) throw new Error('Este navegador no permite Service Worker');
      if (!swReady) {
        swReady = (async () => {
          navigator.serviceWorker.addEventListener('message', onSwMessage);
          const reg = await navigator.serviceWorker.register(new URL('../sw.js', location.href).href, {
            scope: new URL('../', location.href).pathname
          });
          await navigator.serviceWorker.ready;
          vfsUrl = new URL('vfs/', reg.scope).href;
        })();
      }
      return swReady;
    }

    function fileUrl(id, path) {
      const segs = path.split('/').map(encodeURIComponent).join('/');
      return new URL(encodeURIComponent(id) + '/' + segs, vfsUrl).href;
    }

    // Ruta actual dentro del proyecto (el iframe es del mismo origen)
    function currentPath() {
      const prefix = new URL(encodeURIComponent(currentProjectId) + '/', vfsUrl).pathname;
      const pathname = frame.contentWindow.location.pathname;
      if (!pathname.startsWith(prefix)) return null;
      return decodeURIComponent(pathname.slice(prefix.length));
    }

    // ---------------- Utilidades ----------------
    function pickPage(project) {
      const tab = ctx.actions.getActiveTab();
      if (tab && /\.html?$/i.test(tab.path)) return tab.path;
      const index = project.tree.find(n => n.kind === 'file' && n.name.toLowerCase() === 'index.html');
      if (index) return index.path;
      const firstHtml = project.tree.find(n => n.kind === 'file' && /\.html?$/i.test(n.name));
      return firstHtml ? firstHtml.path : null;
    }

    function button(html, title, onClick) {
      const b = document.createElement('button');
      b.type = 'button';
      b.title = title;
      b.innerHTML = html;
      b.style.cssText = [
        'min-width:32px', 'height:30px', 'padding:0 9px', 'border-radius:8px', 'flex-shrink:0',
        'border:1px solid #475467', 'background:#1F242F', 'color:#F5F5F6',
        'font:600 13px Inter,system-ui,sans-serif', 'cursor:pointer',
        'display:inline-flex', 'align-items:center', 'justify-content:center'
      ].join(';');
      b.addEventListener('click', onClick);
      return b;
    }

    function markRatio() {
      for (const [key, b] of Object.entries(ratioBtns)) {
        const on = key === ratio;
        b.style.background = on ? '#7F56D9' : '#1F242F';
        b.style.borderColor = on ? '#9B7BEA' : '#475467';
      }
    }

    // Mayor tamaño con la proporción del formato, dentro de un área
    function fit(availW, availH) {
      const r = RATIOS[ratio].dw / RATIOS[ratio].dh;
      let w = Math.max(availW, MIN_W);
      let h = w / r;
      if (h > availH) { h = availH; w = h * r; }
      return { w: Math.floor(w), h: Math.floor(h) };
    }

    function clamp() {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      box.w = Math.max(MIN_W, Math.min(box.w, vw));
      box.h = Math.max(MIN_H, Math.min(box.h, vh));
      box.x = Math.max(0, Math.min(box.x, vw - box.w));
      box.y = Math.max(0, Math.min(box.y, vh - box.h));
    }

    function layout() {
      if (!panel || panel.style.display === 'none') return;
      if (minimized) {
        // Posición fija: esquina inferior derecha, encima de la barra de estado
        const bar = document.querySelector('.statusbar');
        const bottomGap = (bar ? bar.offsetHeight : 0) + 12;
        Object.assign(panel.style, {
          left: (window.innerWidth - MIN_BAR_W - 12) + 'px',
          top: (window.innerHeight - bottomGap - TITLE_H) + 'px',
          width: MIN_BAR_W + 'px', height: TITLE_H + 'px'
        });
        return;
      }
      clamp();
      const f = fit(box.w, box.h - TITLE_H);
      Object.assign(panel.style, {
        left: box.x + 'px', top: box.y + 'px',
        width: f.w + 'px', height: (f.h + TITLE_H) + 'px', borderRadius: '12px'
      });

      // El iframe tiene el tamaño del lienzo del formato y se escala para caber
      const { dw, dh } = RATIOS[ratio];
      const bw = body.clientWidth;
      const bh = body.clientHeight;
      const s = Math.min(bw / dw, bh / dh);
      frame.style.width = dw + 'px';
      frame.style.height = dh + 'px';
      frame.style.transform = `scale(${s})`;
      frame.style.left = ((bw - dw * s) / 2) + 'px';
      frame.style.top = ((bh - dh * s) / 2) + 'px';
      markRatio();
    }

    function ensurePanel() {
      if (panel) return;

      panel = document.createElement('div');
      panel.id = 'preview-panel';
      panel.style.cssText = [
        'position:fixed', 'z-index:2000', 'display:none', 'flex-direction:column',
        'background:#0C111D', 'border:1px solid #475467', 'overflow:hidden',
        'box-shadow:0 12px 40px rgba(0,0,0,0.45)', 'box-sizing:border-box'
      ].join(';');

      const title = document.createElement('div');
      title.style.cssText = [
        'height:' + TITLE_H + 'px', 'flex-shrink:0', 'display:flex', 'align-items:center',
        'gap:6px', 'padding:0 8px', 'background:#161B26', 'border-bottom:1px solid #333741',
        'color:#F5F5F6', 'font:600 13px Inter,system-ui,sans-serif', 'cursor:move',
        'user-select:none', 'touch-action:none', 'min-width:0', 'overflow-x:auto', 'scrollbar-width:none'
      ].join(';');

      titleEl = document.createElement('span');
      titleEl.style.cssText = 'flex:1;min-width:60px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding-left:4px';
      titleEl.textContent = 'Vista previa';

      backBtn = button('←', 'Página anterior', () => {
        try { frame.contentWindow.history.back(); } catch (_) {}
      });

      const ratioGroup = document.createElement('div');
      ratioGroup.style.cssText = 'display:flex;gap:4px;flex-shrink:0';
      for (const key of Object.keys(RATIOS)) {
        const b = button(key, RATIOS[key].name, () => setRatio(key));
        ratioBtns[key] = b;
        ratioGroup.appendChild(b);
      }

      const zoomOut = button('−', 'Ventana más pequeña', () => resizeBy(0.85));
      const zoomIn = button('+', 'Ventana más grande', () => resizeBy(1.15));
      const reload = button('⟳', 'Recargar', () => {
        try { frame.contentWindow.location.reload(); } catch (_) {}
      });
      minBtn = button('⌄', 'Minimizar (se queda abajo a la derecha)', toggleMinimize);
      const close = button('Cerrar', 'Cerrar vista previa', hide);
      minHide = [backBtn, ratioGroup, zoomOut, zoomIn, reload];

      title.append(backBtn, titleEl, ratioGroup, zoomOut, zoomIn, reload, minBtn, close);
      drag(title);

      body = document.createElement('div');
      body.style.cssText = 'flex:1;position:relative;overflow:hidden;background:#0C111D;min-height:0';

      frame = document.createElement('iframe');
      frame.setAttribute('title', 'Vista previa');
      frame.style.cssText = 'position:absolute;top:0;left:0;border:0;background:#fff;transform-origin:0 0';
      frame.addEventListener('load', () => {
        try {
          const p = currentPath();
          if (p) { currentPage = p; if (titleEl) titleEl.textContent = 'Vista previa · ' + p; }
        } catch (_) {}
      });

      const grip = document.createElement('div');
      grip.style.cssText = [
        'position:absolute', 'right:0', 'bottom:0', 'width:22px', 'height:22px',
        'cursor:nwse-resize', 'touch-action:none', 'z-index:3',
        'background:linear-gradient(135deg, transparent 50%, #7F56D9 50%)'
      ].join(';');
      resizeFrom(grip);

      body.append(frame, grip);
      panel.append(title, body);
      document.body.appendChild(panel);

      if (window.ResizeObserver) new ResizeObserver(layout).observe(body);
      window.addEventListener('resize', layout);
    }

    function drag(handle) {
      let sx, sy, ox, oy, active = false;
      handle.addEventListener('pointerdown', e => {
        if (e.target.tagName === 'BUTTON') return;
        if (minimized) { setMinimized(false); return; }
        active = true; sx = e.clientX; sy = e.clientY; ox = box.x; oy = box.y;
        handle.setPointerCapture(e.pointerId);
      });
      handle.addEventListener('pointermove', e => {
        if (!active) return;
        box.x = ox + (e.clientX - sx);
        box.y = oy + (e.clientY - sy);
        layout();
      });
      const end = () => { active = false; };
      handle.addEventListener('pointerup', end);
      handle.addEventListener('pointercancel', end);
    }

    function resizeFrom(grip) {
      let sx, sy, ow, oh, active = false;
      grip.addEventListener('pointerdown', e => {
        active = true; sx = e.clientX; sy = e.clientY;
        ow = panel.offsetWidth; oh = panel.offsetHeight;
        grip.setPointerCapture(e.pointerId);
        e.stopPropagation();
      });
      grip.addEventListener('pointermove', e => {
        if (!active) return;
        box.w = ow + (e.clientX - sx);
        box.h = oh + (e.clientY - sy);
        layout();
      });
      const end = () => { active = false; };
      grip.addEventListener('pointerup', end);
      grip.addEventListener('pointercancel', end);
    }

    function resizeBy(factor) {
      box.w = Math.round(box.w * factor);
      box.h = Math.round(box.h * factor);
      layout();
    }

    // Cambia el formato conservando el área actual
    function setRatio(key) {
      if (key === ratio) return;
      const r = RATIOS[key].dw / RATIOS[key].dh;
      const area = panel.offsetWidth * (panel.offsetHeight - TITLE_H);
      const h = Math.sqrt(area / r);
      ratio = key;
      box.w = Math.round(h * r);
      box.h = Math.round(h) + TITLE_H;
      layout();
    }

    function defaultBox() {
      const h = Math.round(window.innerHeight * 0.75);
      const w = Math.round(h * RATIOS[ratio].dw / RATIOS[ratio].dh);
      box = {
        w, h: h + TITLE_H,
        x: Math.round((window.innerWidth - w) / 2),
        y: Math.round((window.innerHeight - h) / 2),
      };
    }

    // Minimiza o restaura sin destruir el iframe: la página, la sesión y el scroll se conservan
    function setMinimized(on) {
      minimized = on;
      if (!panel) return;
      body.style.display = on ? 'none' : '';
      minHide.forEach(el => { el.style.display = on ? 'none' : ''; });
      minBtn.textContent = on ? '⌃' : '⌄';
      minBtn.title = on ? 'Restaurar' : 'Minimizar (se queda abajo a la derecha)';
      layout();
    }

    function toggleMinimize() {
      setMinimized(!minimized);
    }

    function show() {
      ensurePanel();
      if (!box.w) defaultBox();
      if (minimized) setMinimized(false);
      panel.style.display = 'flex';
      requestAnimationFrame(layout);
    }

    // Cerrar solo oculta la ventana; el iframe no se toca
    function hide() {
      if (panel) panel.style.display = 'none';
    }

    async function open(project, pagePath, remember) {
      await ensureServiceWorker();
      if (remember && currentPage) navStack.push(currentPage);
      currentProjectId = project.id;
      currentPage = pagePath;
      frame.src = fileUrl(project.id, pagePath);
      if (titleEl) titleEl.textContent = 'Vista previa · ' + pagePath;
      backBtn.style.display = navStack.length ? 'inline-flex' : 'none';
    }

    async function openPreview() {
      const project = ctx.actions.getActiveProject();
      if (!project) {
        ctx.actions.setStatus('Abrí un proyecto primero', true);
        return;
      }
      const pagePath = pickPage(project);
      if (!pagePath) {
        ctx.actions.setStatus('No hay ninguna página HTML en el proyecto', true);
        return;
      }

      if (currentProjectId !== project.id) navStack = [];
      handles.set(project.id, project.handle);
      // Si ya está cargada esta misma página, solo se muestra: la sesión y el estado se conservan
      const keep = !!(frame && frame.src && currentProjectId === project.id && currentPage === pagePath);
      show();
      if (keep) { ctx.actions.setStatus(`Vista previa: ${pagePath}`); return; }
      try {
        await open(project, pagePath, false);
        ctx.actions.setStatus(`Vista previa: ${pagePath}`);
      } catch (err) {
        console.error(err);
        ctx.actions.setStatus(`Error en la vista previa: ${err.message}`, true);
      }
    }

    // ---------------- Botón en la barra inferior ----------------
    const actionsBox = document.querySelector('.statusbar-actions');
    const previewBtn = document.createElement('button');
    previewBtn.type = 'button';
    previewBtn.id = 'preview-btn';
    previewBtn.className = 'statusbar-btn';
    previewBtn.title = 'Vista previa del proyecto';
    previewBtn.innerHTML = '<i data-lucide="play"></i><span class="statusbar-btn-label">Preview</span>';
    previewBtn.addEventListener('click', openPreview);
    if (actionsBox) actionsBox.insertBefore(previewBtn, actionsBox.firstChild);
    if (window.lucide) lucide.createIcons();

    // Al guardar, la vista previa se recarga si está abierta
    ctx.on('file:save', () => {
      if (!panel || panel.style.display === 'none' || !frame) return;
      try { frame.contentWindow.location.reload(); } catch (_) {}
    });

    ctx.cleanup(() => {
      previewBtn.remove();
      if (panel) panel.remove();
      navigator.serviceWorker && navigator.serviceWorker.removeEventListener('message', onSwMessage);
      panel = null;
      body = null;
      frame = null;
    });
  },
});
