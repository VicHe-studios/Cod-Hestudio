/* =========================================================
   Plugin: Recargar archivos (v1.0.0)
   Botón que vuelve a leer el proyecto activo sin recargar
   los plugins ni salir al lobby. Detecta:
   - archivos nuevos o eliminados en el árbol
   - pestañas abiertas cuyo contenido cambió en disco
     (si no tienen cambios sin guardar, se recargan)
   - pestañas con cambios sin guardar que cambiaron afuera
     (no se tocan, sólo se avisa)
   ========================================================= */

CodHestudio.register({
  id: 'refresh',
  name: 'Recargar archivos',
  icon: 'refresh-cw',
  description: 'Vuelve a leer el proyecto activo: muestra archivos nuevos y actualiza pestañas modificadas afuera.',
  version: '1.0.0',

  activate(ctx) {
    let busy = false;

    function filePaths(nodes, out = new Set()) {
      for (const n of nodes || []) {
        if (n.kind === 'file') out.add(n.path);
        else if (n.kind === 'directory') filePaths(n.children, out);
      }
      return out;
    }

    async function readDisk(handle) {
      const file = await handle.getFile();
      return file.text();
    }

    async function run() {
      if (busy) return;
      const project = ctx.actions.getActiveProject();
      if (!project) {
        ctx.actions.setStatus('Abrí un proyecto primero', true);
        return;
      }

      busy = true;
      try {
        // 1) Árbol: comparar antes y después
        const before = filePaths(project.tree);
        await ctx.actions.refreshFileTree();
        const after = filePaths(ctx.actions.getActiveProject().tree);
        const added = [...after].filter(p => !before.has(p));
        const removed = [...before].filter(p => !after.has(p));

        // 2) Pestañas abiertas: contenido en disco vs. editor
        const activePath = ctx.actions.getActiveTab()?.path ?? null;
        const toReload = [];
        const conflicts = [];
        const missing = [];

        for (const tab of ctx.actions.getOpenTabs()) {
          let disk;
          try {
            disk = await readDisk(tab.handle);
          } catch (e) {
            if (e.name === 'NotFoundError') missing.push(tab.path);
            continue;
          }
          if (disk === tab.model.getValue()) continue;
          if (tab.dirty) conflicts.push(tab.path);
          else toReload.push(tab.path);
        }

        // Recargar pestañas limpias: cerrar y reabrir sin confirmación.
        // La activa se reabre al final para que quede seleccionada.
        for (const path of toReload.filter(p => p !== activePath)) {
          ctx.actions.closeTab(path);
          const node = ctx.actions.findNodeByPath(path);
          if (node) await ctx.actions.openFile(node);
        }
        if (activePath && toReload.includes(activePath)) {
          ctx.actions.closeTab(activePath);
          const node = ctx.actions.findNodeByPath(activePath);
          if (node) await ctx.actions.openFile(node);
        }

        // 3) Resumen
        const parts = [];
        if (added.length) parts.push(`${added.length} nuevo(s)`);
        if (removed.length) parts.push(`${removed.length} eliminado(s)`);
        if (toReload.length) parts.push(`${toReload.length} pestaña(s) recargada(s)`);
        const summary = parts.length ? parts.join(', ') : 'Sin cambios';

        const warnings = [];
        if (conflicts.length) warnings.push(`cambios afuera en ${conflicts.join(', ')} (tienen cambios sin guardar)`);
        if (missing.length) warnings.push(`ya no existe: ${missing.join(', ')}`);

        if (warnings.length) ctx.actions.setStatus(`${summary}. Atención: ${warnings.join('. ')}`, true);
        else ctx.actions.setStatus(`Recargado: ${summary}`);
      } catch (err) {
        console.error(err);
        ctx.actions.setStatus(`Error al recargar: ${err.message}`, true);
      } finally {
        busy = false;
      }
    }

    ctx.ui.addToolbarItem({
      id: 'refresh-btn',
      title: 'Recargar archivos del proyecto',
      icon: 'refresh-cw',
      onClick: run,
    });
  },
});
