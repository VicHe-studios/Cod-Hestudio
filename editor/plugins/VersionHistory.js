/* =========================================================
   Plugin: Historial de versiones (v1.0.0)
   Guarda una copia cada vez que guardas un archivo (sólo si
   cambió respecto a la última versión). Desde el panel puedes
   ver, restaurar (sin guardar en disco) o borrar versiones
   por archivo, por proyecto o todo.
   Historial propio en IndexedDB: no toca la lógica de la app.
   ========================================================= */

CodHestudio.register({
  id: 'versionhistory',
  name: 'Historial de versiones',
  icon: 'history',
  description: 'Guarda una copia en cada guardado. Restaura o borra versiones por archivo, proyecto o todo.',
  version: '1.0.0',

  activate(ctx) {
    const DB_NAME = 'cod-hestudio-history';
    const STORE = 'versions';
    const STYLE_ID = 'vh-style';
    const DEFAULT_MAX = 50;

    // ---------- IndexedDB propia ----------
    let dbPromise = null;
    function getDB() {
      if (!dbPromise) {
        dbPromise = new Promise((res, rej) => {
          const r = indexedDB.open(DB_NAME, 1);
          r.onupgradeneeded = (e) => {
            const s = e.target.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
            s.createIndex('byFile', 'fileKey');
            s.createIndex('byProject', 'projectId');
          };
          r.onsuccess = () => res(r.result);
          r.onerror = () => { dbPromise = null; rej(r.error); };
        });
      }
      return dbPromise;
    }
    async function store(mode) {
      const db = await getDB();
      return db.transaction(STORE, mode).objectStore(STORE);
    }
    const toPromise = (req) => new Promise((res, rej) => {
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });

    const fileKey = (pid, path) => pid + '\u0001' + path;
    const getMax = () => Number(ctx.storage.get('max', DEFAULT_MAX)) || DEFAULT_MAX;

    async function listFile(pid, path) {
      const s = await store('readonly');
      const rows = await toPromise(s.index('byFile').getAll(fileKey(pid, path)));
      return rows.sort((a, b) => b.ts - a.ts);
    }
    async function listProject(pid) {
      const s = await store('readonly');
      const rows = await toPromise(s.index('byProject').getAll(pid));
      return rows.sort((a, b) => b.ts - a.ts);
    }
    async function listAll() {
      const s = await store('readonly');
      return toPromise(s.getAll());
    }

    async function deleteIds(ids) {
      if (!ids.length) return;
      const s = await store('readwrite');
      await Promise.all(ids.map(id => toPromise(s.delete(id))));
    }
    async function deleteByIndex(index, value) {
      const s = await store('readonly');
      const keys = await toPromise(s.index(index).getAllKeys(value));
      await deleteIds(keys);
      return keys.length;
    }
    async function clearAll() {
      const s = await store('readwrite');
      await toPromise(s.clear());
    }

    // Guarda una versión si cambió; recorta a MAX por archivo
    async function saveVersion(project, path, content) {
      const prev = await listFile(project.id, path);
      if (prev[0] && prev[0].content === content) return false;

      const s = await store('readwrite');
      await toPromise(s.add({
        fileKey: fileKey(project.id, path),
        projectId: project.id,
        projectName: project.name,
        path,
        content,
        size: content.length,
        ts: Date.now(),
      }));

      // prev está ordenado de más nuevo a más viejo; con la nueva quedan MAX
      await deleteIds(prev.slice(getMax() - 1).map(r => r.id));
      return true;
    }

    // ---------- Captura ----------
    ctx.on('file:save', async (tab) => {
      const project = ctx.actions.getActiveProject();
      if (!project || !tab) return;
      try {
        await saveVersion(project, tab.path, tab.model.getValue());
      } catch (err) {
        console.error('[versionhistory] no se pudo guardar la versión', err);
      }
    });

    // ---------- Estilos ----------
    function ensureStyle() {
      if (document.getElementById(STYLE_ID)) return;
      const st = document.createElement('style');
      st.id = STYLE_ID;
      st.textContent = `
        .vh-box { width: min(680px, 94vw); }
        .vh-controls { display: flex; gap: 8px; margin-bottom: 12px; }
        .vh-control, .vh-select {
          height: 40px; box-sizing: border-box; padding: 0 40px 0 14px;
          background-color: var(--bg-page);
          background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8'%3E%3Cpath d='M1 1.5l5 5 5-5' fill='none' stroke='%239CA3AF' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
          background-repeat: no-repeat;
          background-position: right 16px center;
          background-size: 12px 8px;
          -webkit-appearance: none; appearance: none;
          border: 1px solid var(--border);
          border-radius: var(--r-sm); color: var(--text);
          font-family: var(--font); font-size: 0.88rem;
          cursor: pointer;
        }
        .vh-control { flex: 1; min-width: 0; }
        .vh-list {
          min-height: 220px; max-height: 50vh; overflow-y: auto;
          display: flex; flex-direction: column; gap: 8px; margin-bottom: 12px;
        }
        .vh-item {
          padding: 12px 14px; background: var(--bg-page);
          border: 1px solid var(--border); border-radius: var(--r);
        }
        .vh-path {
          font-size: 0.92rem; font-weight: 600; color: var(--text);
          word-break: break-all;
        }
        .vh-date {
          margin-top: 2px; font-size: 0.78rem; color: var(--text-secondary);
          display: flex; justify-content: space-between; gap: 8px;
        }
        .vh-btns { display: flex; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
        .vh-btns button {
          min-height: 36px; padding: 0 14px; font-size: 0.84rem; font-weight: 500;
          border-radius: var(--r-sm); cursor: pointer;
          background: var(--bg-surface); border: 1px solid var(--border); color: var(--text);
        }
        .vh-btns button:hover { border-color: var(--border-strong, var(--border)); }
        .vh-btns button.danger { color: var(--danger); border-color: var(--danger); background: transparent; }
        .vh-preview {
          margin-top: 10px; max-height: 220px; overflow: auto; padding: 10px;
          font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 0.78rem;
          line-height: 1.5; background: var(--bg-surface); border: 1px solid var(--border);
          border-radius: var(--r-sm); white-space: pre;
        }
        .vh-preview[hidden] { display: none; }
        .vh-empty {
          min-height: 180px; display: flex; align-items: center; justify-content: center;
          text-align: center; font-size: 0.9rem; color: var(--text-secondary);
        }
        .vh-footer {
          display: flex; align-items: center; gap: 10px; margin-bottom: 14px;
          font-size: 0.85rem; color: var(--text-secondary);
        }
        .vh-footer .vh-select { height: 36px; }
        .vh-footer-actions {
          display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap;
        }
        .vh-destructive { display: flex; gap: 8px; flex-wrap: wrap; }
        .vh-destructive button {
          min-height: 40px; padding: 0 14px; font-size: 0.85rem; border-radius: var(--r-sm);
          background: transparent; border: 1px solid var(--border); color: var(--danger); cursor: pointer;
        }
      `;
      document.head.appendChild(st);
    }

    // ---------- Panel ----------
    let panel = null;
    let onKey = null;
    const view = { pid: null, path: '' };
    let rowsById = new Map();

    const q = (role) => panel.querySelector(`[data-role="${role}"]`);
    const fmtDate = (ts) => {
      const d = new Date(ts);
      const now = new Date();
      const sameDay = d.toDateString() === now.toDateString();
      const hour = d.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' });
      return sameDay
        ? `Hoy, ${hour}`
        : d.toLocaleDateString('es', { day: 'numeric', month: 'short' }) + `, ${hour}`;
    };
    const fileName = (p) => p.split('/').pop();
    const fmtSize = (n) => n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`;

    function renderRow(r, showPath) {
      const item = document.createElement('div');
      item.className = 'vh-item';
      item.innerHTML = `
        <div class="vh-path"></div>
        <div class="vh-date"><span></span><span></span></div>
        <div class="vh-btns">
          <button type="button" data-act="view" data-id="${r.id}">Ver</button>
          <button type="button" data-act="restore" data-id="${r.id}">Restaurar</button>
          <button type="button" class="danger" data-act="delete" data-id="${r.id}">Borrar</button>
        </div>
        <div class="vh-preview" hidden></div>`;
      item.querySelector('.vh-path').textContent = showPath ? r.path : fileName(r.path);
      const [when, size] = item.querySelectorAll('.vh-date span');
      when.textContent = fmtDate(r.ts);
      size.textContent = fmtSize(r.size);
      item.querySelector('.vh-preview').textContent = r.content;
      return item;
    }

    async function refresh() {
      if (!panel) return;
      const all = await listAll();
      const projects = new Map();
      for (const r of all) if (!projects.has(r.projectId)) projects.set(r.projectId, r.projectName);

      const liveIds = new Set(ctx.state.projects.map(p => p.id));
      if (!view.pid || !projects.has(view.pid)) {
        const active = ctx.actions.getActiveProject();
        view.pid = active && projects.has(active.id) ? active.id : (projects.keys().next().value ?? null);
      }

      const projSel = q('project');
      projSel.innerHTML = '';
      for (const [id, name] of projects) {
        const o = document.createElement('option');
        o.value = id;
        o.textContent = liveIds.has(id) ? name : `${name} (eliminado)`;
        projSel.appendChild(o);
      }
      projSel.value = view.pid ?? '';

      const list = q('list');
      const fileSel = q('file');
      list.innerHTML = '';
      rowsById = new Map();

      if (!view.pid) {
        fileSel.innerHTML = '';
        list.innerHTML = '<div class="vh-empty">Todavía no hay versiones guardadas.</div>';
        return;
      }

      const rows = await listProject(view.pid);
      const paths = [...new Set(rows.map(r => r.path))].sort((a, b) => a.localeCompare(b));
      fileSel.innerHTML = '<option value="">Todos los archivos</option>';
      for (const p of paths) {
        const o = document.createElement('option');
        o.value = p; o.textContent = p;
        fileSel.appendChild(o);
      }
      if (view.path && !paths.includes(view.path)) view.path = '';
      fileSel.value = view.path;

      const shown = view.path ? rows.filter(r => r.path === view.path) : rows;
      if (shown.length === 0) {
        list.innerHTML = '<div class="vh-empty">Sin versiones para esta selección.</div>';
        return;
      }
      for (const r of shown) {
        rowsById.set(String(r.id), r);
        list.appendChild(renderRow(r, !view.path));
      }
    }

    async function restore(row) {
      const project = ctx.actions.getActiveProject();
      if (!project || project.id !== row.projectId) {
        ctx.actions.setStatus('Abre el proyecto de esta versión para restaurarla', true);
        return;
      }
      const node = ctx.actions.findNodeByPath(row.path);
      if (!node) {
        ctx.actions.setStatus(`"${row.path}" ya no existe en el proyecto`, true);
        return;
      }

      let tab = ctx.actions.getOpenTabs().find(t => t.path === row.path);
      if (!tab) {
        await ctx.actions.openFile(node);
        tab = ctx.actions.getOpenTabs().find(t => t.path === row.path);
      }
      if (!tab) return;

      if (tab.dirty && !window.confirm(`"${tab.name}" tiene cambios sin guardar. ¿Reemplazarlos con la versión de ${fmtDate(row.ts)}?`)) return;

      tab.model.setValue(row.content);
      ctx.actions.setStatus('Versión cargada en el editor. Guarda para aplicarla en disco');
    }

    async function onAction(e) {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;

      try {
        if (act === 'close') return closePanel();
        if (act === 'view') {
          const pre = btn.closest('.vh-item').querySelector('.vh-preview');
          pre.hidden = !pre.hidden;
          return;
        }
        if (act === 'restore') return restore(rowsById.get(btn.dataset.id));
        if (act === 'delete') {
          if (!window.confirm('¿Borrar esta versión?')) return;
          await deleteIds([Number(btn.dataset.id)]);
          return refresh();
        }
        if (act === 'file') {
          if (!view.path) return ctx.actions.setStatus('Elige un archivo para borrar su historial', true);
          if (!window.confirm(`¿Borrar todo el historial de "${view.path}"?`)) return;
          await deleteByIndex('byFile', fileKey(view.pid, view.path));
          ctx.actions.setStatus('Historial del archivo borrado');
          return refresh();
        }
        if (act === 'project') {
          if (!view.pid) return;
          if (!window.confirm('¿Borrar el historial de todo este proyecto?')) return;
          await deleteByIndex('byProject', view.pid);
          view.path = '';
          ctx.actions.setStatus('Historial del proyecto borrado');
          return refresh();
        }
        if (act === 'all') {
          if (!window.confirm('¿Borrar el historial de TODOS los proyectos? No se puede deshacer.')) return;
          await clearAll();
          view.pid = null; view.path = '';
          ctx.actions.setStatus('Historial completo borrado');
          return refresh();
        }
      } catch (err) {
        console.error(err);
        ctx.actions.setStatus(`Error: ${err.message}`, true);
      }
    }

    function openPanel() {
      if (panel) return;
      ensureStyle();
      panel = document.createElement('div');
      panel.className = 'modal';
      panel.innerHTML = `
        <div class="modal-content vh-box">
          <h2>Historial de versiones</h2>
          <p class="modal-desc">Cada guardado crea una copia. Restaurar carga la versión en el editor sin guardarla en disco.</p>
          <div class="vh-controls">
            <select class="vh-control" data-role="project"></select>
            <select class="vh-control" data-role="file"></select>
          </div>
          <div class="vh-list" data-role="list"></div>
          <div class="vh-footer">
            <span>Máximo por archivo:</span>
            <select class="vh-select" data-role="max">
              <option value="20">20</option><option value="50">50</option>
              <option value="100">100</option><option value="200">200</option>
            </select>
          </div>
          <div class="vh-footer-actions">
            <div class="vh-destructive">
              <button type="button" data-act="file">Borrar archivo</button>
              <button type="button" data-act="project">Borrar proyecto</button>
              <button type="button" data-act="all">Borrar todo</button>
            </div>
            <button type="button" class="btn btn-primary" data-act="close">Cerrar</button>
          </div>
        </div>`;
      document.body.appendChild(panel);

      const active = ctx.actions.getActiveProject();
      view.pid = active ? active.id : null;
      view.path = '';
      q('max').value = String(getMax());

      panel.addEventListener('click', (e) => {
        if (e.target === panel) return closePanel();
        onAction(e);
      });
      q('project').addEventListener('change', (e) => { view.pid = e.target.value; view.path = ''; refresh(); });
      q('file').addEventListener('change', (e) => { view.path = e.target.value; refresh(); });
      q('max').addEventListener('change', (e) => {
        ctx.storage.set('max', Number(e.target.value));
        ctx.actions.setStatus(`Máximo por archivo: ${e.target.value}`);
      });

      onKey = (e) => { if (e.key === 'Escape') closePanel(); };
      document.addEventListener('keydown', onKey, true);
      refresh();
    }

    function closePanel() {
      if (!panel) return;
      document.removeEventListener('keydown', onKey, true);
      panel.remove();
      panel = null;
      onKey = null;
    }

    ctx.ui.addToolbarItem({
      id: 'versionhistory-btn',
      title: 'Historial de versiones',
      icon: 'history',
      onClick: openPanel,
    });

    ctx.cleanup(() => {
      closePanel();
      document.getElementById(STYLE_ID)?.remove();
    });
  },
});
