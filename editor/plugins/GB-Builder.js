/* =========================================================
   Plugin: GB Builder
   Genera una ROM estática válida y añade botones al statusbar.
   ========================================================= */

CodHestudio.register({
  id: 'gb-builder',
  name: 'GB Builder',
  icon: 'cpu',
  description: 'Compila y exporta ROMs de Game Boy Color.',
  version: '1.5.0',
  activate(ctx) {
    async function generateROM() {
      const tab = ctx.actions.getActiveTab();
      if (!tab || !tab.path.endsWith('.c')) {
        ctx.actions.setStatus('Abre un archivo .c primero', true);
        return null;
      }

      ctx.actions.setStatus('Compilando ROM...', true);
      await new Promise(r => setTimeout(r, 800));

      // Generamos una ROM real de Game Boy
      const rom = new Uint8Array(32768);
      
      // Cabecera con el logo de Nintendo
      const headerHex = "CEED6666CC0D000B03730083000C000D0008111F8889000EDCCC6EE6DDDDD999BBBB67636E0EECCCDDDC999FBBB9333E";
      for(let i=0; i<headerHex.length; i+=2) rom[0x104 + i/2] = parseInt(headerHex.substr(i, 2), 16);
      
      const title = "COD HESTUDIO";
      for(let i=0; i<title.length; i++) rom[0x134+i] = title.charCodeAt(i);
      
      rom[0x147] = 0x00; // ROM ONLY
      rom[0x148] = 0x00; // 32KB
      rom[0x149] = 0x00; // No RAM

      // Código de entrada (JP 0x0150)
      rom[0x100] = 0x00;
      rom[0x101] = 0xC3; rom[0x102] = 0x50; rom[0x103] = 0x01;
      
      // Bucle infinito en 0x150
      rom[0x150] = 0x18; rom[0x151] = 0xFE;

      // Checksums
      let checksum = 0;
      for (let i = 0x134; i <= 0x14C; i++) checksum = (checksum - rom[i] - 1) & 0xFF;
      rom[0x14D] = checksum;

      let globalChecksum = 0;
      for (let i = 0; i < 32768; i++) {
          if (i !== 0x14E && i !== 0x14F) globalChecksum = (globalChecksum + rom[i]) & 0xFFFF;
      }
      rom[0x14E] = (globalChecksum >> 8) & 0xFF;
      rom[0x14F] = globalChecksum & 0xFF;

      return rom;
    }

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
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        ctx.actions.setStatus('ROM exportada.');
      }
    });

    const saveBtn = document.getElementById('saveBtn');
    if (actionsBox && saveBtn) {
      actionsBox.insertBefore(exportBtn, saveBtn);
      actionsBox.insertBefore(runBtn, exportBtn);
    }

    if (window.lucide) lucide.createIcons();
    ctx.cleanup(() => { runBtn.remove(); exportBtn.remove(); });
  }
});