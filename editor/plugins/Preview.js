/* =========================================================
   Plugin: Preview
   Muestra la página HTML del proyecto en una capa dentro de
   la misma app (sin popups, funciona en la APK y en el navegador).
   CSS, JS e imágenes locales se incrustan para que se vea
   completa. Se actualiza sola cada vez que guardas.
   ========================================================= */

const __pvTagRe = /<script\b[^>]*\ssrc=["'][^"']+["'][^>]*>\s*<\/script>|<link\b[^>]*>|<img\b[^>]*>/gi;

function __pvIsLocal(url) {
  return !/^(https?:|data:|blob:|\/\/|#|mailto:|javascript:)/i.test(url);
}

function __pvJoin(baseDir, rel) {
  const parts = [...(baseDir ? baseDir.split('/') : []), ...rel.split('/')];
  const out = [];
  for (const p of parts) {
    if (!p || p === '.') continue;
    if (p === '..') out.pop();
    else out.push(p);
  }
  return out.join('/');
}

function __pvDir(path) {
  return path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
}

async function __pvResolveFile(root, path) {
  const parts = path.split('/').filter(Boolean);
  if (parts.length === 0) return null;
  let dir = root;
  for (let i = 0; i < parts.length - 1; i++) {
    try { dir = await dir.getDirectoryHandle(parts[i]); }
    catch { return null; }
  }
  try { return await dir.getFileHandle(parts[parts.length - 1]); }
  catch { return null; }
}

function __pvReadDataURL(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

async function __pvBuild(root, html, pagePath) {
  const baseDir = __pvDir(pagePath);
  let out = '';
  let last = 0;

  for (const m of html.matchAll(__pvTagRe)) {
    const full = m[0];
    out += html.slice(last, m.index);
    last = m.index + full.length;

    const attr = full.match(/\s(href|src)=["']([^"']+)["']/i);
    const rawUrl = attr ? attr[2] : '';
    const cleanUrl = rawUrl.split(/[?#]/)[0];

    if (!cleanUrl || !__pvIsLocal(cleanUrl)) { out += full; continue; }

    const isRoot = cleanUrl.startsWith('/');
    const path = __pvJoin(isRoot ? '' : baseDir, cleanUrl.replace(/^\/+/, ''));
    const handle = await __pvResolveFile(root, path);
    if (!handle) { out += full; continue; }

    const file = await handle.getFile();

    if (full.startsWith('<script')) {
      const type = full.match(/\stype=["']([^"']+)["']/i);
      out += `<script${type ? ` type="${type[1]}"` : ''}>\n${await file.text()}\n</script>`;
    } else if (full.startsWith('<link')) {
      if (/rel=["']?stylesheet/i.test(full)) {
        out += `<style>\n${await file.text()}\n</style>`;
      } else {
        out += full;
      }
    } else {
      const dataUrl = await __pvReadDataURL(file);
      out += full.replace(rawUrl, dataUrl);
    }
  }

  out += html.slice(last);
  return out;
}

CodHestudio.register({
  id: 'preview',
  name: 'Preview',
  icon: 'app-window',
  description: 'Vista previa flotante: se mueve, se redimensiona y el contenido se escala para verse completo.',
  version: '1.2.0',

  activate(ctx) {
    // Lienzo de diseño: la página se renderiza a este tamaño y luego se escala
    // para que quepa en la ventana (como un contra-zoom).
    const DW = 1280;
    const DH = 800;
    const TITLE_H = 42;
    const MIN_W = 320;
    const MIN_H = 240;

    let panel = null;
    let body = null;
    let frame = null;
    let titleEl = null;
    let currentPage = null;
    let fullscreen = false;
    let box = { x: 0, y: 0, w: 0, h: 0 };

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
        'min-width:32px', 'height:30px', 'padding:0 10px', 'border-radius:8px',
        'border:1px solid #475467', 'background:#1F242F', 'color:#F5F5F6',
        'font:600 13px Inter,system-ui,sans-serif', 'cursor:pointer',
        'display:inline-flex', 'align-items:center', 'justify-content:center'
      ].join(';');
      b.addEventListener('click', onClick);
      return b;
    }

    function clamp() {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      box.w = Math.max(MIN_W, Math.min(box.w, vw));
      box.h = Math.max(MIN_H, Math.min(box.h, vh));
      box.x = Math.max(0, Math.min(box.x, vw - box.w));
      box.y = Math.max(0, Math.min(box.y, vh - box.h));
    }

    // Escala el contenido para que siempre quepa completo en el cuerpo de la ventana
    function layout() {
      if (!panel || panel.style.display === 'none') return;

      if (fullscreen) {
        Object.assign(panel.style, { left: '0px', top: '0px', width: '100%', height: '100%', borderRadius: '0' });
      } else {
        clamp();
        Object.assign(panel.style, {
          left: box.x + 'px', top: box.y + 'px',
          width: box.w + 'px', height: box.h + 'px', borderRadius: '12px'
        });
      }

      const bw = body.clientWidth;
      const bh = body.clientHeight;
      const s = Math.min(bw / DW, bh / DH);
      frame.style.transform = `scale(${s})`;
      frame.style.left = ((bw - DW * s) / 2) + 'px';
      frame.style.top = ((bh - DH * s) / 2) + 'px';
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

      // Barra de título: arrastrar para mover
      const title = document.createElement('div');
      title.style.cssText = [
        'height:' + TITLE_H + 'px', 'flex-shrink:0', 'display:flex', 'align-items:center',
        'gap:8px', 'padding:0 10px', 'background:#161B26', 'border-bottom:1px solid #333741',
        'color:#F5F5F6', 'font:600 13px Inter,system-ui,sans-serif', 'cursor:move',
        'user-select:none', 'touch-action:none'
      ].join(';');

      titleEl = document.createElement('span');
      titleEl.style.cssText = 'flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
      titleEl.textContent = 'Vista previa';

      const zoomOut = button('−', 'Ventana más pequeña', () => resizeBy(0.85));
      const zoomIn = button('+', 'Ventana más grande', () => resizeBy(1.15));
      const full = button('⛶', 'Pantalla completa', () => { fullscreen = !fullscreen; layout(); });
      const close = button('Cerrar', 'Cerrar vista previa', hide);

      title.append(titleEl, zoomOut, zoomIn, full, close);
      drag(title);

      body = document.createElement('div');
      body.style.cssText = 'flex:1;position:relative;overflow:hidden;background:#EDEDED';

      frame = document.createElement('iframe');
      frame.setAttribute('title', 'Vista previa');
      frame.style.cssText = [
        'position:absolute', 'top:0', 'left:0', 'border:0', 'background:#fff',
        'width:' + DW + 'px', 'height:' + DH + 'px', 'transform-origin:0 0'
      ].join(';');

      // Esquina inferior derecha: redimensionar
      const grip = document.createElement('div');
      grip.style.cssText = [
        'position:absolute', 'right:0', 'bottom:0', 'width:22px', 'height:22px',
        'cursor:nwse-resize', 'touch-action:none', 'z-index:3',
        'background:linear-gradient(135deg, transparent 50%, #7F56D9 50%)'
      ].join(';');
      resizeFrom(grip);

      body.append(frame);
      panel.append(title, body, grip);
      document.body.appendChild(panel);

      if (window.ResizeObserver) new ResizeObserver(layout).observe(body);
      window.addEventListener('resize', layout);
    }

    function drag(handle) {
      let sx, sy, ox, oy, active = false;
      handle.addEventListener('pointerdown', e => {
        if (e.target.tagName === 'BUTTON' || fullscreen) return;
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
        if (fullscreen) return;
        active = true; sx = e.clientX; sy = e.clientY; ow = box.w; oh = box.h;
        grip.setPointerCapture(e.pointerId);
        e.stopPropagation();
      });
      grip.addEventListener('pointermove', e => {
        if (!active) return;
        box.w = Math.max(MIN_W, ow + (e.clientX - sx));
        box.h = Math.max(MIN_H, oh + (e.clientY - sy));
        layout();
      });
      const end = () => { active = false; };
      grip.addEventListener('pointerup', end);
      grip.addEventListener('pointercancel', end);
    }

    function resizeBy(factor) {
      if (fullscreen) fullscreen = false;
      box.w = Math.round(box.w * factor);
      box.h = Math.round(box.h * factor);
      layout();
    }

    function defaultBox() {
      const w = Math.round(window.innerWidth * 0.6);
      const h = Math.round(window.innerHeight * 0.75);
      box = {
        w, h,
        x: Math.round((window.innerWidth - w) / 2),
        y: Math.round((window.innerHeight - h) / 2),
      };
    }

    function show() {
      ensurePanel();
      if (!box.w) defaultBox();
      panel.style.display = 'flex';
      requestAnimationFrame(layout);
    }

    function hide() {
      if (panel) panel.style.display = 'none';
    }

    async function render(project, pagePath) {
      const handle = await __pvResolveFile(project.handle, pagePath);
      if (!handle) throw new Error(`No se encuentra ${pagePath}`);
      const html = await (await handle.getFile()).text();
      const built = await __pvBuild(project.handle, html, pagePath);
      frame.srcdoc = built;
      if (titleEl) titleEl.textContent = `Vista previa · ${pagePath}`;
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

      currentPage = pagePath;
      show();
      try {
        await render(project, pagePath);
        ctx.actions.setStatus(`Vista previa: ${pagePath}`);
      } catch (err) {
        console.error(err);
        ctx.actions.setStatus(`Error en la vista previa: ${err.message}`, true);
      }
    }

    // Botón de vista previa, primero en el grupo de la barra inferior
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

    // Al guardar, se refresca solo si la vista previa está abierta
    ctx.on('file:save', async () => {
      if (!panel || panel.style.display === 'none' || !currentPage) return;
      const project = ctx.actions.getActiveProject();
      if (!project) return;
      try { await render(project, currentPage); }
      catch (err) { console.error(err); }
    });

    ctx.cleanup(() => {
      previewBtn.remove();
      if (panel) panel.remove();
      panel = null;
      body = null;
      frame = null;
    });
  },
});
