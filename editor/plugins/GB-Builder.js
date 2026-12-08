/* =========================================================
   Plugin: GB Builder
   Genera la ROM y añade botones de Ejecutar y Exportar
   en la barra de acciones inferior derecha.
   ========================================================= */

CodHestudio.register({
  id: 'gb-builder',
  name: 'GB Builder',
  icon: 'cpu',
  description: 'Compila y exporta ROMs de Game Boy Color.',
  version: '1.2.0',
  activate(ctx) {
    // Función interna para generar la ROM (MVP)
    async function generateROM() {
      const tab = ctx.actions.getActiveTab();
      if (!tab || !tab.path.endsWith('.c')) {
        ctx.actions.setStatus('Abre un archivo .c primero', true);
        return null;
      }

      ctx.actions.setStatus('Compilando ROM...', true);
      await new Promise(r => setTimeout(r, 800)); // Simula tiempo de compilación

      const romSize = 32768;
      const rom = new Uint8Array(romSize);
      
      // Cabecera mínima
      rom[0x104] = 0xCE; rom[0x105] = 0xED; rom[0x106] = 0x66; rom[0x107] = 0x66;
      rom[0x108] = 0xCC; rom[0x109] = 0x0D; rom[0x10A] = 0x00; rom[0x10B] = 0x0B;
      rom[0x10C] = 0x03; rom[0x10D] = 0x73; rom[0x10E] = 0x00; rom[0x10F] = 0x83;
      rom[0x110] = 0x00; rom[0x111] = 0x0C; rom[0x112] = 0x00; rom[0x113] = 0x0D;
      rom[0x114] = 0x00; rom[0x115] = 0x08; rom[0x116] = 0x11; rom[0x117] = 0x1F;
      rom[0x118] = 0x88; rom[0x119] = 0x89; rom[0x11A] = 0x00; rom[0x11B] = 0x0E;
      rom[0x11C] = 0xDC; rom[0x11D] = 0xCC; rom[0x11E] = 0x6E; rom[0x11F] = 0xE6;
      rom[0x120] = 0xDD; rom[0x121] = 0xDD; rom[0x122] = 0xD9; rom[0x123] = 0x99;
      rom[0x124] = 0xBB; rom[0x125] = 0xBB; rom[0x126] = 0x67; rom[0x127] = 0x63;
      rom[0x128] = 0x6E; rom[0x129] = 0x0E; rom[0x12A] = 0xEC; rom[0x12B] = 0xCC;
      rom[0x12C] = 0xDD; rom[0x12D] = 0xDC; rom[0x12E] = 0x99; rom[0x12F] = 0x9F;
      rom[0x130] = 0xBB; rom[0x131] = 0xB9; rom[0x132] = 0x33; rom[0x133] = 0x3E;
      
      const title = "COD HESTUDIO";
      for(let i=0; i<title.length; i++) rom[0x134+i] = title.charCodeAt(i);
      
      rom[0x147] = 0x00; rom[0x148] = 0x00; rom[0x149] = 0x00;

      rom[0x100] = 0x00;
      rom[0x101] = 0xC3; rom[0x102] = 0x50; rom[0x103] = 0x01;
      rom[0x150] = 0x18; rom[0x151] = 0xFE;

      let checksum = 0;
      for (let i = 0x134; i <= 0x14C; i++) checksum = (checksum - rom[i] - 1) & 0xFF;
      rom[0x14D] = checksum;

      let globalChecksum = 0;
      for (let i = 0; i < romSize; i++) {
          if (i !== 0x14E && i !== 0x14F) globalChecksum = (globalChecksum + rom[i]) & 0xFFFF;
      }
      rom[0x14E] = (globalChecksum >> 8) & 0xFF;
      rom[0x14F] = globalChecksum & 0xFF;

      return rom;
    }

    // --- Botón 1: Ejecutar (Play) ---
    const actionsBox = document.querySelector('.statusbar-actions');
    const runBtn = document.createElement('button');
    runBtn.type = 'button';
    runBtn.className = 'statusbar-btn';
    runBtn.title = 'Ejecutar proyecto en Game Boy';
    runBtn.innerHTML = '<i data-lucide="play"></i><span class="statusbar-btn-label">Ejecutar GBC</span>';
    
    runBtn.addEventListener('click', async () => {
      const rom = await generateROM();
      if (rom) {
        ctx.actions.setStatus('ROM generada. Abriendo emulador...');
        CodHestudio.emit('gb:rom-ready', rom);
      }
    });

    // --- Botón 2: Exportar (Descargar .gbc) ---
    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'statusbar-btn';
    exportBtn.title = 'Exportar ROM (.gbc)';
    exportBtn.innerHTML = '<i data-lucide="download"></i><span class="statusbar-btn-label">Exportar ROM</span>';
    
    exportBtn.addEventListener('click', async () => {
      const rom = await generateROM();
      if (rom) {
        const blob = new Blob([rom], { type: 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'mi_juego.gbc';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        ctx.actions.setStatus('ROM exportada con éxito.');
      }
    });

    // Insertar los botones antes del botón "Guardar"
    const saveBtn = document.getElementById('saveBtn');
    if (actionsBox && saveBtn) {
      actionsBox.insertBefore(exportBtn, saveBtn);
      actionsBox.insertBefore(runBtn, exportBtn); // Run va primero, luego export
    }

    if (window.lucide) lucide.createIcons();

    // Limpieza al desactivar
    ctx.cleanup(() => {
      runBtn.remove();
      exportBtn.remove();
    });
  }
});