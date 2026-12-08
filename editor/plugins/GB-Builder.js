/* =========================================================
   Plugin: GB Builder
   Compila el código (MVP: genera ROM estática válida).
   ========================================================= */

CodHestudio.register({
  id: 'gb-builder',
  name: 'GB Builder',
  icon: 'cpu',
  description: 'Genera una ROM .gbc válida para probar el flujo de compilación.',
  version: '1.1.0',
  activate(ctx) {
    const buildBtn = ctx.ui.addStatusItem({
      id: 'gb-build-status',
      icon: 'play',
      text: 'Build GBC',
      onClick: async () => {
        const tab = ctx.actions.getActiveTab();
        if (!tab || !tab.path.endsWith('.c')) {
          return ctx.actions.setStatus('Abre un archivo .c primero', true);
        }

        ctx.actions.setStatus('Compilando ROM...', true);
        
        // Simulamos el tiempo de compilación
        await new Promise(r => setTimeout(r, 800));

        // Generamos una ROM de Game Boy válida (32KB)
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
        
        // Título: "COD HESTUDIO"
        const title = "COD HESTUDIO";
        for(let i=0; i<title.length; i++) rom[0x134+i] = title.charCodeAt(i);
        
        rom[0x147] = 0x00; // ROM ONLY
        rom[0x148] = 0x00; // 32KB
        rom[0x149] = 0x00; // No RAM

        // Código en 0x0100: NOP, JP 0x0150
        rom[0x100] = 0x00;
        rom[0x101] = 0xC3; rom[0x102] = 0x50; rom[0x103] = 0x01;
        
        // Bucle infinito en 0x150: JR -2 (salta a sí mismo)
        rom[0x150] = 0x18; rom[0x151] = 0xFE;

        // Checksums
        let checksum = 0;
        for (let i = 0x134; i <= 0x14C; i++) checksum = (checksum - rom[i] - 1) & 0xFF;
        rom[0x14D] = checksum;

        let globalChecksum = 0;
        for (let i = 0; i < romSize; i++) {
            if (i !== 0x14E && i !== 0x14F) globalChecksum = (globalChecksum + rom[i]) & 0xFFFF;
        }
        rom[0x14E] = (globalChecksum >> 8) & 0xFF;
        rom[0x14F] = globalChecksum & 0xFF;

        ctx.actions.setStatus('ROM generada. Abriendo emulador...');
        
        // Enviamos la ROM al Emulador
        CodHestudio.emit('gb:rom-ready', rom);
      }
    });

    ctx.cleanup(() => buildBtn.remove());
  }
});