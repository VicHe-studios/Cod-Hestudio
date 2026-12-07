/* =========================================================
   Plugin: Carpet (v1.4.0)
   Crea carpetas dentro del proyecto activo, al estilo de
   VS Code: escribes la ruta completa, por ejemplo
   "Album/fotos". La carpeta padre debe existir; si no existe,
   avisa y no crea nada.
   Usa ctx.ui.prompt y ctx.actions.createFolder de la app.
   ========================================================= */

CodHestudio.register({
  id: 'carpet',
  name: 'Carpet',
  icon: 'folder-plus',
  description: 'Crea carpetas nuevas en el proyecto. Admite rutas como carpeta/subcarpeta',
  version: '1.4.0',

  activate(ctx) {
    async function resolveDir(root, parts) {
      let dir = root;
      for (const p of parts) {
        try { dir = await dir.getDirectoryHandle(p); }
        catch (e) { if (e.name === 'NotFoundError') return null; throw e; }
      }
      return dir;
    }

    async function entryExists(dir, name) {
      try { await dir.getDirectoryHandle(name); return true; }
      catch (e) { if (e.name !== 'NotFoundError') return true; }
      try { await dir.getFileHandle(name); return true; }
      catch (e) { return e.name !== 'NotFoundError'; }
    }

    ctx.ui.addToolbarItem({
      id: 'carpet-btn',
      title: 'Crear carpeta',
      icon: 'folder-plus',
      onClick: async () => {
        const project = ctx.actions.getActiveProject();
        if (!project) {
          ctx.actions.setStatus('Abrí un proyecto primero', true);
          return;
        }

        const tab = ctx.actions.getActiveTab();
        const folder = tab && tab.path.includes('/')
          ? tab.path.slice(0, tab.path.lastIndexOf('/')) + '/'
          : '';

        const input = await ctx.ui.prompt({
          title: 'Nueva carpeta',
          desc: 'Escribe la ruta completa, como Album/fotos. La carpeta padre debe existir.',
          placeholder: 'mi-carpeta o carpeta/subcarpeta',
          defaultValue: folder,
        });
        if (!input) return;

        const segs = input.split('/').map(s => s.trim());
        if (input.includes('\\') || segs.some(s => !s || s === '.' || s === '..')) {
          ctx.actions.setStatus('Ruta inválida: no uses \\, partes vacías ni "." / ".."', true);
          return;
        }

        const name = segs.pop();
        const parentPath = segs.join('/');
        const full = [...segs, name].join('/');

        try {
          const dir = await resolveDir(project.handle, segs);
          if (!dir) {
            ctx.actions.setStatus(`La carpeta "${parentPath}" no existe`, true);
            return;
          }
          if (await entryExists(dir, name)) {
            ctx.actions.setStatus(`Ya existe "${full}"`, true);
            return;
          }

          await ctx.actions.createFolder(parentPath, name);
          ctx.actions.setStatus(`Carpeta "${full}" creada`);
        } catch (err) {
          console.error(err);
          ctx.actions.setStatus(`Error: ${err.message}`, true);
        }
      },
    });
  },
});
