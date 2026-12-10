/* =========================================================
   Plugin: YourOwn
   Permite subir, editar, activar, desactivar y eliminar
   plugins propios (archivos .js) sin tocar jsplugins.js
   ni recompilar la app.

   - Código persistido en IndexedDB (store "customPlugins")
   - Prefijo obligatorio "user:" en el id para no chocar
   - Inyección como <script> inline en el editor
   - Editor de código integrado (textarea) con validación
   - Aviso de confianza antes de activar
   ========================================================= */

CodHestudio.register({
  id: 'yourown',
  name: 'YourOwn',
  icon: 'package',
  description: 'Subí y gestioná tus propios plugins .js desde el editor. Sin tocar código ni recompilar.',
  version: '1.0.0',

  activate(ctx) {
    const DB_NAME = 'cod-hestudio';
    const DB_VERSION = 2;                       // subimos versión para crear el store
    const STORE = 'customPlugins';
    const STYLE_ID = 'yourown-style';
    const PREFIX = 'user:';

    // ---------- DB propia (no depende de state.db) ----------
    // Usamos una DB aparte para no chocar con la del editor.
    const CUSTOM_DB = 'cod-hestudio-yourown';
    const CUSTOM_DB_VERSION = 1;

    function openCustomDB() {
      return new Promise((res, rej) => {
        const r = indexedDB.open(CUSTOM_DB, CUSTOM_DB_VERSION);
        r.onupgradeneeded = (e) => {
          const d = e.target.result;
          if (!d.objectStoreNames.contains(STORE)) {
            d.createObjectStore(STORE, { keyPath: 'id' });
          }
        };
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
    }
    async function dbAll() {
      const db = await openCustomDB();
      try {
        return await new Promise((res, rej) => {
          const req = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
          req.onsuccess = () => res(req.result || []);
          req.onerror = () => rej(req.error);
        });
      } finally { db.close(); }
    }
    async function dbPut(rec) {
      const db = await openCustomDB();
      try {
        await new Promise((res, rej) => {
          const tx = db.transaction(STORE, 'readwrite');
          tx.objectStore(STORE).put(rec);
          tx.oncomplete = res;
          tx.onerror = () => rej(tx.error);
        });
      } finally { db.close(); }
    }
    async function dbDelete(id) {
      const db = await openCustomDB();
      try {
        await new Promise((res, rej) => {
          const tx = db.transaction(STORE, 'readwrite');
          tx.objectStore(STORE).delete(id);
          tx.oncomplete = res;
          tx.onerror = () => rej(tx.error);
        });
      } finally { db.close(); }
    }

    // ---------- Scripts inyectados (para poder removerlos) ----------
    const injected = new Map();   // id -> HTMLScriptElement

    function injectScript(id, code) {
      const s = document.createElement('script');
      s.type = 'text/javascript';
      s.dataset.yourown = id;
      s.textContent = code;
      document.head.appendChild(s);
      injected.set(id, s);
    }
    function removeScript(id) {
      const s = injected.get(id);
      if (s) { s.remove(); injected.delete(id); }
    }

    // ---------- Validación sintáctica ----------
    function checkSyntax(code) {
      try {
        // eslint-disable-next-line no-new-func
        new Function(code);
        return null;
      } catch (e) {
        return e.message || String(e);
      }
    }

    // ---------- Detectar el id que el código va a registrar ----------
    // Buscamos el primer "id: 'xxx'" o "id: \"xxx\"" dentro del register({...}).
    function detectPluginId(code) {
      const m = code.match(/CodHestudio\.register\s*\(\s*\{[\s\S]*?id\s*:\s*['"`]([^'"`]+)['"`]/);
      return m ? m[1] : null;
    }
    function detectPluginName(code) {
      const m = code.match(/CodHestudio\.register\s*\(\s*\{[\s\S]*?name\s*:\s*['"`]([^'"`]+)['"`]/);
      return m ? m[1] : null;
    }

    // ---------- Estado ----------
    let records = [];            // cache local de IndexedDB
    let currentEditId = null;    // id en edición (null = nuevo)

    // ---------- Estilos ----------
    const st = document.createElement('style');
    st.id = STYLE_ID;
    st.textContent = `
      .yo-list { list-style: none; margin-top: 12px; max-height: 380px; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; }
      .yo-item {
        display: flex; align-items: center; gap: 10px;
        padding: 10px 12px;
        border: 1px solid var(--border); border-radius: var(--r-sm);
        background: var(--bg-page);
      }
      .yo-item.active { border-color: var(--accent); background: var(--accent-subtle); }
      .yo-item.disabled .yo-name { color: var(--text-tertiary); text-decoration: line-through; }
      .yo-icon { color: var(--text-tertiary); flex-shrink: 0; }
      .yo-main { flex: 1; min-width: 0; }
      .yo-name { font-weight: 500; font-size: 0.88rem; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .yo-meta { font-size: 0.72rem; color: var(--text-tertiary); margin-top: 2px; }
      .yo-actions { display: flex; gap: 4px; flex-shrink: 0; }
      .yo-act {
        width: 30px; height: 30px; flex-shrink: 0;
        display: inline-flex; align-items: center; justify-content: center;
        border: 1px solid var(--border); background: var(--bg-surface);
        border-radius: var(--r-xs); color: var(--text-secondary);
        cursor: pointer; transition: all 0.15s;
      }
      .yo-act:hover { border-color: var(--border-strong); color: var(--text); }
      .yo-act.danger:hover { border-color: var(--danger); color: var(--danger); background: rgba(180,35,24,0.06); }
      .yo-empty { font-size: 0.85rem; color: var(--text-tertiary); font-style: italic; padding: 14px 4px; text-align: center; }
      .yo-add-row { display: flex; gap: 8px; margin-top: 14px; flex-wrap: wrap; }
      .yo-hint { font-size: 0.72rem; color: var(--text-tertiary); margin-top: 6px; line-height: 1.5; }
      .yo-hint code { background: var(--bg-muted); padding: 1px 5px; border-radius: 3px; font-family: var(--font-mono); font-size: 0.72rem; }
      .yo-editor-area {
        width: 100%; min-height: 380px; resize: vertical;
        padding: 12px;
        background: var(--bg-page);
        border: 1px solid var(--border); border-radius: var(--r-sm);
        color: var(--text); font-family: var(--font-mono);
        font-size: 0.82rem; line-height: 1.55; outline: none;
        tab-size: 2;
      }
      .yo-editor-area:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-subtle); background: var(--bg-surface); }
      .yo-editor-err {
        margin-top: 8px; padding: 8px 10px; border-radius: var(--r-xs);
        background: rgba(180,35,24,0.1); color: var(--danger);
        font-family: var(--font-mono); font-size: 0.75rem; white-space: pre-wrap;
      }
      .yo-editor-ok {
        margin-top: 8px; padding: 8px 10px; border-radius: var(--r-xs);
        background: rgba(2,122,72,0.1); color: var(--success);
        font-family: var(--font-mono); font-size: 0.75rem;
      }
      .yo-editor-name { display: flex; gap: 8px; margin-bottom: 10px; align-items: center; }
      .yo-editor-name input {
        flex: 1; padding: 8px 10px;
        background: var(--bg-page); border: 1px solid var(--border);
        border-radius: var(--r-sm); color: var(--text);
        font-family: var(--font); font-size: 0.85rem; outline: none;
      }
      .yo-editor-name input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-subtle); }
      .yo-editor-name .yo-id-preview { font-family: var(--font-mono); font-size: 0.72rem; color: var(--text-tertiary); white-space: nowrap; }
    `;
    document.head.appendChild(st);

    // ---------- Cargar al activar ----------
    (async function bootstrap() {
      records = await dbAll();
      for (const rec of records) {
        if (rec.enabled) {
          try {
            injectScript(rec.id, rec.code);
            // registrar en el manager (el script ya llamó register, así que está en registry)
            if (ctx.state && window.CodHestudio.isPluginActive) {
              // intentamos activarlo si no estaba activo
              if (!CodHestudio.isPluginActive(rec.id)) {
                CodHestudio.activate(rec.id);
              }
            }
          } catch (e) {
            console.error(`[yourown] error cargando ${rec.id}`, e);
          }
        }
      }
    })();

    // ---------- Re-render ----------
    function fmtDate(ts) {
      if (!ts) return '';
      try { return new Date(ts).toLocaleString(); } catch { return ''; }
    }

    function renderList(listEl, countEl) {
      listEl.innerHTML = '';
      if (records.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'yo-empty';
        empty.textContent = 'No tenés plugins propios todavía. Subí uno abajo.';
        listEl.appendChild(empty);
        countEl.textContent = '';
        return;
      }
      for (const rec of records) {
        const isActive = window.CodHestudio.isPluginActive && window.CodHestudio.isPluginActive(rec.id);
        const li = document.createElement('li');
        li.className = 'yo-item' + (isActive ? ' active' : '') + (!rec.enabled ? ' disabled' : '');

        li.innerHTML = `
          <i data-lucide="${isActive ? 'check-circle' : 'circle'}" class="yo-icon"></i>
          <div class="yo-main">
            <div class="yo-name"></div>
            <div class="yo-meta"></div>
          </div>
          <div class="yo-actions">
            <button type="button" class="yo-act" data-act="toggle" title="${isActive ? 'Desactivar' : 'Activar'}">
              <i data-lucide="${isActive ? 'power-off' : 'power'}"></i>
            </button>
            <button type="button" class="yo-act" data-act="edit" title="Editar código">
              <i data-lucide="pencil"></i>
            </button>
            <button type="button" class="yo-act danger" data-act="delete" title="Eliminar">
              <i data-lucide="trash-2"></i>
            </button>
          </div>
        `;
        li.querySelector('.yo-name').textContent = rec.name || rec.id;
        li.querySelector('.yo-meta').textContent =
          `${rec.id} · v${rec.version || '1.0.0'} · ${fmtDate(rec.updatedAt || rec.createdAt)}`;

        li.querySelector('[data-act="toggle"]').addEventListener('click', async () => {
          await toggleRecord(rec);
          renderList(listEl, countEl);
        });
        li.querySelector('[data-act="edit"]').addEventListener('click', () => openEditor(rec, () => renderList(listEl, countEl)));
        li.querySelector('[data-act="delete"]').addEventListener('click', async () => {
          if (!confirm(`¿Eliminar el plugin "${rec.name || rec.id}"?\nEsta acción no se puede deshacer.`)) return;
          await deleteRecord(rec);
          renderList(listEl, countEl);
        });

        listEl.appendChild(li);
      }
      countEl.textContent = `${records.length} plugin${records.length === 1 ? '' : 's'} propio${records.length === 1 ? '' : 's'}`;
      if (window.lucide) lucide.createIcons();
    }

    // ---------- Acciones ----------
    async function toggleRecord(rec) {
      const isActive = window.CodHestudio.isPluginActive && window.CodHestudio.isPluginActive(rec.id);

      if (!isActive) {
        if (!rec.trusted) {
          const ok = confirm(
            `Vas a activar "${rec.name || rec.id}".\n\n` +
            'El código se ejecutará con los mismos permisos que el editor ' +
            '(puede leer y modificar tus proyectos).\n\n' +
            '¿Confías en este plugin y querés activarlo?'
          );
          if (!ok) return;
          rec.trusted = true;
        }
        // inyectar si no está en el DOM
        if (!injected.has(rec.id)) injectScript(rec.id, rec.code);
        // registrar/activar
        if (!CodHestudio.listPlugins().some(p => p.id === rec.id)) {
          ctx.actions.setStatus(`El plugin "${rec.name || rec.id}" no se registró al ejecutarse`, true);
          return;
        }
        CodHestudio.activate(rec.id);
        rec.enabled = true;
      } else {
        CodHestudio.deactivate(rec.id);
        rec.enabled = false;
      }
      rec.updatedAt = Date.now();
      await dbPut(rec);
      ctx.actions.setStatus(`"${rec.name || rec.id}" ${rec.enabled ? 'activado' : 'desactivado'}`, true);
    }

    async function deleteRecord(rec) {
      const isActive = window.CodHestudio.isPluginActive && window.CodHestudio.isPluginActive(rec.id);
      if (isActive) {
        try { CodHestudio.deactivate(rec.id); } catch (_) {}
      }
      try { CodHestudio.unregister(rec.id); } catch (_) {}
      removeScript(rec.id);
      await dbDelete(rec.id);
      records = records.filter(r => r.id !== rec.id);
      ctx.actions.setStatus(`"${rec.name || rec.id}" eliminado`, true);
    }

    // ---------- Editor de código (panel flotante) ----------
    function openEditor(existing, onDone) {
      currentEditId = existing ? existing.id : null;

      const overlay = document.createElement('div');
      overlay.className = 'modal';

      const box = document.createElement('div');
      box.className = 'modal-content';
      box.style.width = '720px';
      box.style.maxWidth = '96vw';
      box.innerHTML = `
        <h2>${existing ? 'Editar plugin' : 'Nuevo plugin'}</h2>
        <p class="modal-desc">${existing ? 'Modificá el código y guardá. Si estaba activo, se recargará.' : 'Pegá el código de tu plugin o subí un archivo .js. Debe llamar a CodHestudio.register({...}).'}</p>
        <div class="yo-editor-name">
          <input type="text" placeholder="Nombre visible (opcional, se detecta del código)" maxlength="80">
          <span class="yo-id-preview"></span>
        </div>
        <textarea class="yo-editor-area" spellcheck="false" placeholder="// Tu plugin acá..."></textarea>
        <div class="yo-editor-status"></div>
        <div class="modal-actions">
          <button type="button" class="btn btn-secondary" data-act="cancel">Cancelar</button>
          <button type="button" class="btn btn-secondary" data-act="upload">Subir .js</button>
          <button type="button" class="btn btn-primary" data-act="save">${existing ? 'Guardar y recargar' : 'Guardar'}</button>
        </div>
        <input type="file" accept=".js,text/javascript,application/javascript" style="display:none">
      `;

      const nameInput = box.querySelector('.yo-editor-name input');
      const idPreview = box.querySelector('.yo-id-preview');
      const area = box.querySelector('.yo-editor-area');
      const statusEl = box.querySelector('.yo-editor-status');
      const fileInput = box.querySelector('input[type="file"]');

      if (existing) {
        nameInput.value = existing.name || '';
        area.value = existing.code || '';
      }
      idPreview.textContent = existing ? existing.id : '';

      function updateIdPreview() {
        const code = area.value;
        const detected = detectPluginId(code);
        const name = nameInput.value.trim() || detectPluginName(code) || (existing ? existing.name : '');
        if (detected) {
          const ok = detected.startsWith(PREFIX);
          idPreview.textContent = ok
            ? `id: ${detected}`
            : `id detectado: ${detected} (se renombrará a ${PREFIX}${detected.replace(/^user:/, '')})`;
          idPreview.style.color = ok ? 'var(--text-tertiary)' : 'var(--warning, #B54708)';
        } else {
          idPreview.textContent = existing ? existing.id : 'id: (se detecta al guardar)';
          idPreview.style.color = 'var(--text-tertiary)';
        }
        nameInput.placeholder = name ? name : 'Nombre visible (opcional)';
      }
      area.addEventListener('input', updateIdPreview);
      nameInput.addEventListener('input', updateIdPreview);

      function showStatus(kind, text) {
        statusEl.innerHTML = '';
        if (!text) return;
        const el = document.createElement('div');
        el.className = kind === 'error' ? 'yo-editor-err' : 'yo-editor-ok';
        el.textContent = text;
        statusEl.appendChild(el);
      }

      async function save() {
        const code = area.value.trim();
        if (!code) { showStatus('error', 'El código está vacío.'); return; }

        const syntaxErr = checkSyntax(code);
        if (syntaxErr) { showStatus('error', 'Error de sintaxis:\n' + syntaxErr); return; }

        const detected = detectPluginId(code);
        if (!detected) {
          showStatus('error', 'No se detectó CodHestudio.register({... id: "..." ...}).\nAsegurate de que tu plugin llame a CodHestudio.register con un id.');
          return;
        }
        if (!/^[a-zA-Z0-9_\-:.]+$/.test(detected)) {
          showStatus('error', 'El id solo puede tener letras, números, _, -, : y .');
          return;
        }

        // prefijo obligatorio
        let finalId = detected.startsWith(PREFIX) ? detected : PREFIX + detected.replace(/^user:/, '');

        // si el id ya existe y no es el que estamos editando, avisar
        const exists = records.find(r => r.id === finalId && r.id !== (existing && existing.id));
        if (exists) {
          showStatus('error', `Ya tenés un plugin con id "${finalId}".`);
          return;
        }

        // si cambió el id, el register original va a usar el viejo. Hay que reescribir.
        if (finalId !== detected) {
          // Reemplazamos id: 'detected' por id: 'finalId'
          const re = /(CodHestudio\.register\s*\(\s*\{[\s\S]*?id\s*:\s*['"`])([^'"`]+)(['"`])/;
          area.value = area.value.replace(re, `$1${finalId}$3`);
        }

        const rec = {
          id: finalId,
          name: nameInput.value.trim() || detectPluginName(area.value) || (existing ? existing.name : finalId),
          version: (area.value.match(/version\s*:\s*['"`]([^'"`]+)['"`]/) || [])[1] || '1.0.0',
          code: area.value,
          enabled: existing ? existing.enabled : false,
          trusted: existing ? existing.trusted : false,
          createdAt: existing ? existing.createdAt : Date.now(),
          updatedAt: Date.now(),
        };

        // si estaba activo, desactivar antes de reemplazar
        const wasActive = window.CodHestudio.isPluginActive && window.CodHestudio.isPluginActive(rec.id);
        if (wasActive) {
          try { CodHestudio.deactivate(rec.id); } catch (_) {}
        }

        // reemplazar script si ya existía con otro id
        if (existing && existing.id !== rec.id) {
          try { CodHestudio.unregister(existing.id); } catch (_) {}
          removeScript(existing.id);
          records = records.filter(r => r.id !== existing.id);
          await dbDelete(existing.id);
        }

        // guardar en IndexedDB
        await dbPut(rec);

        // actualizar cache
        const idx = records.findIndex(r => r.id === rec.id);
        if (idx >= 0) records[idx] = rec;
        else records.push(rec);

        // reinyectar script
        removeScript(rec.id);
        injectScript(rec.id, rec.code);

        // verificar que se registró
        if (!CodHestudio.listPlugins().some(p => p.id === rec.id)) {
          showStatus('error', 'El código se ejecutó pero no llamó a CodHestudio.register({...}) con el id esperado. Revisá que register() esté bien.');
          return;
        }

        // reactivar si estaba activo
        if (wasActive || rec.enabled) {
          try { CodHestudio.activate(rec.id); } catch (e) { console.error(e); }
          rec.enabled = true;
          await dbPut(rec);
        }

        showStatus('ok', `Guardado. id: ${rec.id}`);
        ctx.actions.setStatus(`Plugin "${rec.name}" guardado`, true);

        // si el panel de lista está abierto, refrescarlo
        setTimeout(() => {
          if (typeof onDone === 'function') onDone();
          close();
        }, 500);
      }

      fileInput.addEventListener('change', () => {
        const f = fileInput.files && fileInput.files[0];
        if (!f) return;
        const reader = new FileReader();
        reader.onload = () => {
          area.value = String(reader.result || '');
          if (!nameInput.value) nameInput.value = f.name.replace(/\.js$/i, '');
          updateIdPreview();
        };
        reader.readAsText(f);
      });

      function close() {
        document.removeEventListener('keydown', onKey, true);
        overlay.remove();
      }
      function onKey(e) { if (e.key === 'Escape') close(); }

      box.querySelector('[data-act="cancel"]').addEventListener('click', close);
      box.querySelector('[data-act="upload"]').addEventListener('click', () => fileInput.click());
      box.querySelector('[data-act="save"]').addEventListener('click', save);
      overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
      document.addEventListener('keydown', onKey, true);

      overlay.appendChild(box);
      document.body.appendChild(overlay);
      updateIdPreview();
      setTimeout(() => area.focus(), 80);
    }

    // ---------- Modal principal (gestión) ----------
    function openManager() {
      const overlay = document.createElement('div');
      overlay.className = 'modal';

      const box = document.createElement('div');
      box.className = 'modal-content';
      box.style.width = '640px';
      box.style.maxWidth = '96vw';
      box.innerHTML = `
        <h2>YourOwn</h2>
        <p class="modal-desc">Tus plugins propios. Subí .js, activá, editá o eliminá sin tocar el código del editor.</p>
        <div class="yo-add-row">
          <button type="button" class="btn btn-primary" data-act="new">
            <i data-lucide="plus"></i> Nuevo plugin
          </button>
        </div>
        <div class="yo-hint">
          Los plugins subidos usan el prefijo <code>user:</code> para no chocar con los de la carpeta <code>plugins/</code>.
          Al activarlos, corren con los mismos permisos que el editor: revisá el código antes.
        </div>
        <ul class="yo-list"></ul>
        <div class="yo-hint" data-role="count"></div>
        <div class="modal-actions">
          <button type="button" class="btn btn-primary" data-act="close">Cerrar</button>
        </div>
      `;

      const listEl = box.querySelector('.yo-list');
      const countEl = box.querySelector('[data-role="count"]');

      function refresh() {
        renderList(listEl, countEl);
        if (window.lucide) lucide.createIcons();
      }

      box.querySelector('[data-act="new"]').addEventListener('click', () => {
        openEditor(null, refresh);
      });

      function close() {
        document.removeEventListener('keydown', onKey, true);
        overlay.remove();
      }
      function onKey(e) { if (e.key === 'Escape') close(); }
      box.querySelector('[data-act="close"]').addEventListener('click', close);
      overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
      document.addEventListener('keydown', onKey, true);

      overlay.appendChild(box);
      document.body.appendChild(overlay);
      refresh();
    }

    // ---------- Botón en toolbar ----------
    ctx.ui.addToolbarItem({
      id: 'yourown-btn',
      title: 'YourOwn · tus plugins propios',
      icon: 'package',
      onClick: openManager,
    });

    // ---------- Cleanup ----------
    ctx.cleanup(() => {
      document.getElementById(STYLE_ID)?.remove();
      // No removemos los scripts inyectados: si el usuario desactiva YourOwn,
      // los plugins propios siguen activos hasta que los desactive manualmente.
      // Pero limpiamos el mapa para no retener referencias.
      injected.clear();
    });

    ctx.log('YourOwn listo');
  },
});