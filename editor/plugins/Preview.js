/* =========================================================
   Plugin: Preview (v2.2.0)
   Vista previa flotante multi-ventana dentro del editor.
   - Varias ventanas simultáneas, cada una con su propio iframe.
   - Cerrar destruye el iframe (detiene la página).
   - Minimizar sólo oculta (mantiene la sesión/scroll).
   - Formatos: 16:9 (YouTube), 9:16 (TikTok/Reels), 1:1 (Instagram).
   - ── NUEVO ── Intercepta window.print() y ofrece Descargar PDF /
                Ver en pantalla / Imprimir del sistema. Funciona
                incluso en APK/WebView Android donde el print nativo
                no abre diálogo.
   ========================================================= */

CodHestudio.register({
  id: 'preview',
  name: 'Preview',
  icon: 'app-window',
  description: 'Vista previa flotante de Proyectos. Permite varias ventanas a la vez.',
  version: '2.2.0',

  activate(ctx) {
    const EDITOR_DB = 'cod-hestudio';
    const EDITOR_DB_VERSION = 1;
    const EDITOR_STORE = 'projects';

    const RATIOS = {
      '16:9': { dw: 1280, dh: 720,  name: 'YouTube (horizontal 16:9)' },
      '9:16': { dw: 720,  dh: 1280, name: 'TikTok / Reels (vertical 9:16)' },
      '1:1':  { dw: 1000, dh: 1000, name: 'Instagram (cuadrado 1:1)' },
    };
    const TITLE_H = 42;
    const MIN_W = 480;
    const MIN_H = 240;
    const MIN_BAR_W = 320;

    // ---------- Estado compartido ----------
    let vfsUrl = null;
    let swReady = null;
    const handles = new Map();
    const instances = new Set();
    let topZ = 2000;

    // ── NUEVO ── ruta del bundle html2pdf servido por el mismo origen
    const HTML2PDF_URL = new URL('vendor/html2pdf.bundle.min.js', location.href).href;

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
        // ── NUEVO ── comparar también size para invalidar caché
        port.postMessage(
          (file.lastModified === d.known && file.size === d.knownSize)
            ? { same: true }
            : { blob: file, lastModified: file.lastModified, size: file.size }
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
      // ── NUEVO ── sanitizar path
      const clean = String(path).replace(/^\/+/, '');
      const segs = clean.split('/').map(encodeURIComponent).join('/');
      return new URL(encodeURIComponent(id) + '/' + segs, vfsUrl).href;
    }

    function pickPage(project) {
      const tab = ctx.actions.getActiveTab();
      // ── NUEVO ── verificar que el tab sea del proyecto
      if (tab && /\.html?$/i.test(tab.path) && (!tab.projectId || tab.projectId === project.id)) {
        return tab.path;
      }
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

    function layoutAll() {
      for (const inst of instances) inst.layout();
    }
    window.addEventListener('resize', layoutAll);

    // ── NUEVO ── helpers de impresión / PDF ────────────────────
    function ensureHtml2Pdf(win) {
      return new Promise((resolve, reject) => {
        if (win.html2pdf) return resolve(win.html2pdf);
        if (win.__cdh_html2pdf_loading) {
          win.__cdh_html2pdf_loading.push({ resolve, reject });
          return;
        }
        win.__cdh_html2pdf_loading = [{ resolve, reject }];
        const s = win.document.createElement('script');
        s.src = HTML2PDF_URL;
        s.onload = () => {
          const q = win.__cdh_html2pdf_loading || [];
          win.__cdh_html2pdf_loading = null;
          q.forEach(p => p.resolve(win.html2pdf));
        };
        s.onerror = () => {
          const q = win.__cdh_html2pdf_loading || [];
          win.__cdh_html2pdf_loading = null;
          q.forEach(p => p.reject(new Error('No se pudo cargar html2pdf')));
        };
        win.document.head.appendChild(s);
      });
    }

    function blobToBase64(blob) {
      return new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onloadend = () => resolve(String(r.result).split(',')[1] || '');
        r.onerror = () => reject(r.error);
        r.readAsDataURL(blob);
      });
    }

    async function downloadBlob(blob, name) {
      // 1) puente nativo (APK Android)
      if (window.AndroidBridge && typeof window.AndroidBridge.downloadPDF === 'function') {
        try {
          const b64 = await blobToBase64(blob);
          window.AndroidBridge.downloadPDF(b64, name);
          return;
        } catch (err) {
          console.warn('[preview] puente nativo falló, usando fallback', err);
        }
      }
      // 2) fallback navegador
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    }

    async function viewBlob(blob, name) {
      // 1) puente nativo (visor PDF Android)
      if (window.AndroidBridge && typeof window.AndroidBridge.openPdfInViewer === 'function') {
        try {
          const b64 = await blobToBase64(blob);
          window.AndroidBridge.openPdfInViewer(b64, name);
          return;
        } catch (err) {
          console.warn('[preview] visor nativo falló, usando fallback', err);
        }
      }
      // 2) fallback navegador
      const url = URL.createObjectURL(blob);
      const w = window.open(url, '_blank');
      if (!w) {
        // popup bloqueado: forzar descarga como último recurso
        downloadBlob(blob, name);
      }
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }

    async function generatePdf(inst) {
      const win = inst.st.frame && inst.st.frame.contentWindow;
      const doc = inst.st.frame && inst.st.frame.contentDocument;
      if (!win || !doc || !doc.body) throw new Error('El iframe no está listo');
      await ensureHtml2Pdf(win);
      const blob = await win.html2pdf()
        .from(doc.body)
        .set({
          margin: 10,
          filename: (inst.st.currentPage || 'preview').replace(/[\/\\]/g, '_') + '.pdf',
          image: { type: 'jpeg', quality: 0.95 },
          html2canvas: { useCORS: true, scale: 2, backgroundColor: '#ffffff', logging: false },
          jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
        })
        .outputPdf('blob');
      return blob;
    }

    async function runPrintAction(inst, mode) {
      try {
        if (mode === 'system') {
          const w = inst.st.frame && inst.st.frame.contentWindow;
          if (w && typeof w.__cdh_print === 'function') w.__cdh_print();
          return;
        }
        const blob = await generatePdf(inst);
        const name = ((inst.st.currentPage || 'preview').replace(/[\/\\]/g, '_')) + '.pdf';
        if (mode === 'download') await downloadBlob(blob, name);
        else await viewBlob(blob, name);
      } catch (err) {
        console.error('[preview] print action falló', err);
        ctx.actions.setStatus('No se pudo generar el PDF: ' + (err && err.message || err), true);
      }
    }

    // ================================================================
    //  Ventana individual (cada click en Preview crea una)
    // ================================================================
    function createWindow(staggerIndex) {
      let api;

      const st = {
        panel: null, body: null, frame: null, titleEl: null, backBtn: null,
        ratioBtns: {}, ratio: '16:9', minimized: false, minBtn: null, minHide: [],
        box: { x: 0, y: 0, w: 0, h: 0 },
        currentProjectId: null, currentPage: null, navStack: [],
        closed: false,
      };

      // ── NUEVO ── listener de mensajes para print shim
      function onWindowMessage(e) {
        if (e.origin !== location.origin) return;
        const d = e.data;
        if (!d || d.type !== 'cdh:print-request') return;
        if (!st.frame || e.source !== st.frame.contentWindow) return;
        openPrintFallback();
      }
      window.addEventListener('message', onWindowMessage);
      // remover el listener cuando se cierre
      const offPrintMessage = () => window.removeEventListener('message', onWindowMessage);

      // -------- utilidades por ventana --------
      function currentPath() {
        if (!st.frame || !st.currentProjectId) return null;
        const prefix = new URL(encodeURIComponent(st.currentProjectId) + '/', vfsUrl).pathname;
        const pathname = st.frame.contentWindow.location.pathname;
        if (!pathname.startsWith(prefix)) return null;
        return decodeURIComponent(pathname.slice(prefix.length));
      }

      function markRatio() {
        for (const [key, b] of Object.entries(st.ratioBtns)) {
          const on = key === st.ratio;
          b.style.background = on ? '#7F56D9' : '#1F242F';
          b.style.borderColor = on ? '#9B7BEA' : '#475467';
        }
      }

      function fit(availW, availH) {
        const r = RATIOS[st.ratio].dw / RATIOS[st.ratio].dh;
        let w = Math.max(availW, MIN_W);
        let h = w / r;
        if (h > availH) { h = availH; w = h * r; }
        return { w: Math.floor(w), h: Math.floor(h) };
      }

      function clamp() {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        st.box.w = Math.max(MIN_W, Math.min(st.box.w, vw));
        st.box.h = Math.max(MIN_H, Math.min(st.box.h, vh));
        st.box.x = Math.max(0, Math.min(st.box.x, vw - st.box.w));
        st.box.y = Math.max(0, Math.min(st.box.y, vh - st.box.h));
      }

      function layout() {
        if (!st.panel || !st.body || st.panel.style.display === 'none' || st.closed) return;

        if (st.minimized) {
          const bar = document.querySelector('.statusbar');
          const bottomGap = (bar ? bar.offsetHeight : 0) + 12;
          let minCount = 0;
          for (const other of instances) {
            if (other === api) break;
            if (other.st.minimized) minCount++;
          }
          const rightOffset = 12 + minCount * (MIN_BAR_W + 8);
          Object.assign(st.panel.style, {
            left: Math.max(0, window.innerWidth - MIN_BAR_W - rightOffset) + 'px',
            top: (window.innerHeight - bottomGap - TITLE_H) + 'px',
            width: MIN_BAR_W + 'px', height: TITLE_H + 'px'
          });
          return;
        }

        clamp();
        const f = fit(st.box.w, st.box.h - TITLE_H);
        Object.assign(st.panel.style, {
          left: st.box.x + 'px', top: st.box.y + 'px',
          width: f.w + 'px', height: (f.h + TITLE_H) + 'px', borderRadius: '12px'
        });

        const { dw, dh } = RATIOS[st.ratio];
        const bw = st.body.clientWidth;
        const bh = st.body.clientHeight;
        const s = Math.min(bw / dw, bh / dh);
        st.frame.style.width = dw + 'px';
        st.frame.style.height = dh + 'px';
        st.frame.style.transform = `scale(${s})`;
        st.frame.style.left = ((bw - dw * s) / 2) + 'px';
        st.frame.style.top = ((bh - dh * s) / 2) + 'px';
        markRatio();
      }

      function setRatio(key) {
        if (key === st.ratio) return;
        const r = RATIOS[key].dw / RATIOS[key].dh;
        const area = st.panel.offsetWidth * (st.panel.offsetHeight - TITLE_H);
        const h = Math.sqrt(area / r);
        st.ratio = key;
        st.box.w = Math.round(h * r);
        st.box.h = Math.round(h) + TITLE_H;
        layout();
      }

      function resizeBy(factor) {
        st.box.w = Math.round(st.box.w * factor);
        st.box.h = Math.round(st.box.h * factor);
        layout();
      }

      function defaultBox() {
        const h = Math.round(window.innerHeight * 0.75);
        const w = Math.round(h * RATIOS[st.ratio].dw / RATIOS[st.ratio].dh);
        const off = staggerIndex * 24;
        st.box = {
          w, h: h + TITLE_H,
          x: Math.round((window.innerWidth - w) / 2) + off,
          y: Math.round((window.innerHeight - h) / 2) + off,
        };
      }

      function drag(handle) {
        let sx, sy, ox, oy, active = false;
        handle.addEventListener('pointerdown', e => {
          if (e.target.tagName === 'BUTTON') return;
          if (st.minimized) { setMinimized(false); return; }
          active = true; sx = e.clientX; sy = e.clientY; ox = st.box.x; oy = st.box.y;
          handle.setPointerCapture(e.pointerId);
        });
        handle.addEventListener('pointermove', e => {
          if (!active) return;
          st.box.x = ox + (e.clientX - sx);
          st.box.y = oy + (e.clientY - sy);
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
          ow = st.panel.offsetWidth; oh = st.panel.offsetHeight;
          grip.setPointerCapture(e.pointerId);
          e.stopPropagation();
        });
        grip.addEventListener('pointermove', e => {
          if (!active) return;
          st.box.w = ow + (e.clientX - sx);
          st.box.h = oh + (e.clientY - sy);
          layout();
        });
        const end = () => { active = false; };
        grip.addEventListener('pointerup', end);
        grip.addEventListener('pointercancel', end);
      }

      function setMinimized(on) {
        st.minimized = on;
        if (!st.panel) return;
        st.body.style.display = on ? 'none' : '';
        st.minHide.forEach(({ el, disp }) => { el.style.display = on ? 'none' : disp; });
        if (st.backBtn) st.backBtn.style.display = on ? 'none' : (st.navStack.length ? 'inline-flex' : 'none');
        st.minBtn.textContent = on ? '⌃' : '⌄';
        st.minBtn.title = on ? 'Restaurar' : 'Minimizar (se queda abajo a la derecha)';
        layoutAll();
      }

      function toggleMinimize() { setMinimized(!st.minimized); }

      // ── NUEVO ── barra de acciones que aparece al interceptar print()
      let printBar = null;
      function closePrintBar() {
        if (printBar && printBar.parentNode) printBar.parentNode.removeChild(printBar);
        printBar = null;
      }
      function openPrintFallback() {
        if (!st.body || st.closed) return;
        closePrintBar();
        if (st.minimized) setMinimized(false);

        printBar = document.createElement('div');
        printBar.style.cssText = [
          'position:absolute', 'top:8px', 'left:50%', 'transform:translateX(-50%)',
          'background:#161B26', 'border:1px solid #475467', 'border-radius:10px',
          'padding:8px 10px', 'display:flex', 'gap:6px', 'z-index:20',
          'box-shadow:0 8px 24px rgba(0,0,0,.5)', 'align-items:center',
          'font:600 12px Inter,system-ui,sans-serif', 'color:#F5F5F6', 'max-width:calc(100% - 20px)',
          'flex-wrap:wrap', 'justify-content:center'
        ].join(';');

        const label = document.createElement('span');
        label.textContent = 'Imprimir:';
        label.style.cssText = 'padding:0 6px 0 2px;color:#98A2B3;flex-shrink:0';

        const pdfBtn = button('Descargar PDF', 'Generar y descargar el PDF', async () => {
          closePrintBar();
          await runPrintAction(api, 'download');
        });
        const viewBtn = button('Ver en pantalla', 'Abrir el PDF en una pestaña nueva', async () => {
          closePrintBar();
          await runPrintAction(api, 'view');
        });
        const sysBtn = button('Imprimir del sistema', 'Intentar window.print() nativo', () => {
          closePrintBar();
          runPrintAction(api, 'system');
        });
        const cancel = button('×', 'Cancelar', closePrintBar);

        printBar.append(label, pdfBtn, viewBtn, sysBtn, cancel);
        st.body.appendChild(printBar);

        // auto-cerrar en 20s
        clearTimeout(printBar.__timer);
        printBar.__timer = setTimeout(closePrintBar, 20000);
      }

      function ensurePanel() {
        if (st.panel) return;

        st.panel = document.createElement('div');
        st.panel.className = 'preview-panel';
        st.panel.style.cssText = [
          'position:fixed', 'z-index:' + (++topZ), 'display:none', 'flex-direction:column',
          'background:#0C111D', 'border:1px solid #475467', 'overflow:hidden',
          'box-shadow:0 12px 40px rgba(0,0,0,0.45)', 'box-sizing:border-box'
        ].join(';');
        st.panel.addEventListener('pointerdown', () => {
          st.panel.style.zIndex = ++topZ;
        }, true);

        const title = document.createElement('div');
        title.style.cssText = [
          'height:' + TITLE_H + 'px', 'flex-shrink:0', 'display:flex', 'align-items:center',
          'gap:6px', 'padding:0 8px', 'background:#161B26', 'border-bottom:1px solid #333741',
          'color:#F5F5F6', 'font:600 13px Inter,system-ui,sans-serif', 'cursor:move',
          'user-select:none', 'touch-action:none', 'min-width:0', 'overflow-x:auto', 'scrollbar-width:none'
        ].join(';');

        st.titleEl = document.createElement('span');
        st.titleEl.style.cssText = 'flex:1;min-width:60px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding-left:4px';
        st.titleEl.textContent = 'Vista previa';

        st.backBtn = button('←', 'Página anterior', () => {
          try { st.frame.contentWindow.history.back(); } catch (_) {}
        });

        const ratioGroup = document.createElement('div');
        ratioGroup.style.cssText = 'display:flex;gap:4px;flex-shrink:0';
        for (const key of Object.keys(RATIOS)) {
          const b = button(key, RATIOS[key].name, () => setRatio(key));
          st.ratioBtns[key] = b;
          ratioGroup.appendChild(b);
        }

        const zoomOut = button('−', 'Ventana más pequeña', () => resizeBy(0.85));
        const zoomIn = button('+', 'Ventana más grande', () => resizeBy(1.15));
        const reload = button('⟳', 'Recargar', () => {
          try { st.frame.contentWindow.location.reload(); } catch (_) {}
        });
        st.minBtn = button('⌄', 'Minimizar (se queda abajo a la derecha)', toggleMinimize);
        const close = button('Cerrar', 'Cerrar vista previa (detiene la página)', closeWindow);

        st.minHide = [
          { el: ratioGroup, disp: 'flex' },
          { el: zoomOut, disp: 'inline-flex' },
          { el: zoomIn, disp: 'inline-flex' },
          { el: reload, disp: 'inline-flex' },
        ];

        title.append(st.backBtn, st.titleEl, ratioGroup, zoomOut, zoomIn, reload, st.minBtn, close);
        drag(title);

        st.body = document.createElement('div');
        st.body.style.cssText = 'flex:1;position:relative;overflow:hidden;background:#0C111D;min-height:0';

        st.frame = document.createElement('iframe');
        st.frame.setAttribute('title', 'Vista previa');
        st.frame.style.cssText = 'position:absolute;top:0;left:0;border:0;background:#fff;transform-origin:0 0';
        st.frame.addEventListener('load', () => {
          if (st.closed) return;
          try {
            const p = currentPath();
            if (p) { st.currentPage = p; if (st.titleEl) st.titleEl.textContent = 'Vista previa · ' + p; }
          } catch (_) {}
          // al navegar, cerrar la barra de print si quedó abierta
          closePrintBar();
        });

        const grip = document.createElement('div');
        grip.style.cssText = [
          'position:absolute', 'right:0', 'bottom:0', 'width:22px', 'height:22px',
          'cursor:nwse-resize', 'touch-action:none', 'z-index:3',
          'background:linear-gradient(135deg, transparent 50%, #7F56D9 50%)'
        ].join(';');
        resizeFrom(grip);

        st.body.append(st.frame, grip);
        st.panel.append(title, st.body);
        document.body.appendChild(st.panel);
      }

      // -------- ciclo de vida --------
      function show() {
        ensurePanel();
        if (!st.box.w) defaultBox();
        if (st.minimized) setMinimized(false);
        st.panel.style.display = 'flex';
        st.panel.style.zIndex = ++topZ;
        requestAnimationFrame(layout);
      }

      // Cerrar de verdad: navega a about:blank (corta timers/sockets) y remueve el nodo
      function closeWindow() {
        if (st.closed) return;
        st.closed = true;
        closePrintBar();
        offPrintMessage();
        if (st.frame) {
          try { st.frame.src = 'about:blank'; } catch (_) {}
        }
        if (st.panel) st.panel.remove();
        st.panel = null; st.body = null; st.frame = null;
        instances.delete(api);
        layoutAll();
      }

      async function open(project, pagePath, remember) {
        if (st.closed) return;
        await ensureServiceWorker();
        if (st.closed) return;
        if (remember && st.currentPage) {
          st.navStack.push(st.currentPage);
          if (st.navStack.length > 50) st.navStack.shift(); // ── NUEVO ── cap
        }
        st.currentProjectId = project.id;
        st.currentPage = pagePath;
        st.frame.src = fileUrl(project.id, pagePath);
        if (st.titleEl) st.titleEl.textContent = 'Vista previa · ' + pagePath;
        st.backBtn.style.display = st.navStack.length ? 'inline-flex' : 'none';
      }

      api = { st, show, open, close: closeWindow, layout };
      return api;
    }

    // ================================================================
    //  Abrir una ventana nueva (cada click en el botón)
    // ================================================================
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
      handles.set(project.id, project.handle);

      const win = createWindow(instances.size);
      instances.add(win);
      win.show();
      try {
        await win.open(project, pagePath, false);
        ctx.actions.setStatus(`Vista previa: ${pagePath}`);
      } catch (err) {
        console.error(err);
        ctx.actions.setStatus(`Error en la vista previa: ${err.message}`, true);
        win.close();
      }
    }

    // ---------- Botón de la barra inferior ----------
    const actionsBox = document.querySelector('.statusbar-actions');
    const previewBtn = document.createElement('button');
    previewBtn.type = 'button';
    previewBtn.id = 'preview-btn';
    previewBtn.className = 'statusbar-btn';
    previewBtn.title = 'Nueva vista previa (podés abrir varias)';
    previewBtn.innerHTML = '<i data-lucide="play"></i><span class="statusbar-btn-label">Preview</span>';
    previewBtn.addEventListener('click', openPreview);
    if (actionsBox) actionsBox.insertBefore(previewBtn, actionsBox.firstChild);
    if (window.lucide) lucide.createIcons();

    // Al guardar, recargar las ventanas del proyecto guardado (incluye minimizadas)
    ctx.on('file:save', payload => {
      const savedId = payload && payload.projectId;
      for (const inst of instances) {
        if (inst.st.closed || !inst.st.panel || !inst.st.frame) continue;
        // ── NUEVO ── filtrar por proyecto si el evento trae el id
        if (savedId && inst.st.currentProjectId && savedId !== inst.st.currentProjectId) continue;
        try { inst.st.frame.contentWindow.location.reload(); } catch (_) {}
      }
    });

    ctx.cleanup(() => {
      previewBtn.remove();
      window.removeEventListener('resize', layoutAll);
      for (const inst of [...instances]) inst.close();
      handles.clear(); // ── NUEVO ── liberar handles
      navigator.serviceWorker && navigator.serviceWorker.removeEventListener('message', onSwMessage);
    });
  },
});