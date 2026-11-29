/* =============================================================
   Service Worker · Visualizar Proyectos (Cod-Hestudio)
   Sirve los archivos de cada proyecto desde /Preview/vfs/<id>/...
   Así iframes, fetch, imports y rutas relativas funcionan como en
   un servidor real. Los archivos se piden a la página de Preview,
   que tiene el acceso a la carpeta.
   ============================================================= */

const SCOPE = self.registration.scope;                 // .../Preview/
const VFS = new URL('vfs/', SCOPE).pathname;           // .../Preview/vfs/

const MIME = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg',
  jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon', txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8', xml: 'application/xml; charset=utf-8', csv: 'text/csv; charset=utf-8',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', wasm: 'application/wasm',
  pdf: 'application/pdf'
};

function mimeOf(path) {
  return MIME[(path.split('.').pop() || '').toLowerCase()] || 'application/octet-stream';
}

// Código que se inserta al inicio de cada HTML: aísla localStorage y sessionStorage por proyecto
function shimFor(id) {
  return '<script>(function(){' +
    'var P=' + JSON.stringify('cdh:' + id + ':') + ';' +
    'function wrap(s){return{' +
      'getItem:function(k){return s.getItem(P+k)},' +
      'setItem:function(k,v){s.setItem(P+k,String(v))},' +
      'removeItem:function(k){s.removeItem(P+k)},' +
      'key:function(n){var a=[];for(var i=0;i<s.length;i++){var k=s.key(i);if(k&&k.indexOf(P)===0)a.push(k.slice(P.length))}return a[n]===undefined?null:a[n]},' +
      'clear:function(){var a=[];for(var i=0;i<s.length;i++){var k=s.key(i);if(k&&k.indexOf(P)===0)a.push(k)}a.forEach(function(k){s.removeItem(k)})},' +
      'get length(){var c=0;for(var i=0;i<s.length;i++){var k=s.key(i);if(k&&k.indexOf(P)===0)c++}return c}' +
    '}}' +
    'try{["localStorage","sessionStorage"].forEach(function(n){' +
      'Object.defineProperty(window,n,{value:wrap(window[n]),configurable:true})' +
    '})}catch(e){}' +
  '})();</script>';
}

function injectShim(html, id) {
  const shim = shimFor(id);
  const head = html.match(/<head[^>]*>/i);
  if (head) return html.replace(head[0], head[0] + shim);
  const root = html.match(/<html[^>]*>/i);
  if (root) return html.replace(root[0], root[0] + shim);
  return shim + html;
}

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(VFS)) return;
  event.respondWith(serve(url));
});

// Caché en memoria de los archivos ya leídos (se valida con la fecha de modificación)
const fileCache = new Map();          // "id|ruta" -> { lastModified, buf }
const CACHE_MAX_FILE = 5 * 1024 * 1024;
const CACHE_MAX_TOTAL = 80 * 1024 * 1024;
let cacheBytes = 0;

function cachePut(key, lastModified, buf) {
  if (buf.byteLength > CACHE_MAX_FILE) return;
  const old = fileCache.get(key);
  if (old) cacheBytes -= old.buf.byteLength;
  while (cacheBytes + buf.byteLength > CACHE_MAX_TOTAL && fileCache.size) {
    const first = fileCache.keys().next().value;
    cacheBytes -= fileCache.get(first).buf.byteLength;
    fileCache.delete(first);
  }
  fileCache.set(key, { lastModified, buf });
  cacheBytes += buf.byteLength;
}

async function serve(url) {
  const rest = url.pathname.slice(VFS.length);
  const slash = rest.indexOf('/');
  let id, path;
  try {
    id = decodeURIComponent(slash < 0 ? rest : rest.slice(0, slash));
    path = slash < 0 ? '' : decodeURIComponent(rest.slice(slash + 1));
  } catch (_) {
    return new Response('Ruta no válida', { status: 400 });
  }
  if (!path || path.endsWith('/')) path += 'index.html';

  const key = id + '|' + path;
  const cached = fileCache.get(key);
  const reply = await askPage(id, path, cached ? cached.lastModified : null);
  if (!reply) {
    return new Response('No se pudo leer: ' + path, {
      status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' }
    });
  }

  let buf;
  if (reply.same && cached) {
    buf = cached.buf;                       // sin cambios: se usa la copia en memoria
  } else {
    const blob = reply.blob;
    buf = await blob.arrayBuffer();
    cachePut(key, reply.lastModified, buf);
  }

  const type = mimeOf(path);
  const headers = { 'Content-Type': type, 'Cache-Control': 'no-cache' };
  if (type.startsWith('text/html')) {
    const html = injectShim(new TextDecoder('utf-8').decode(buf), id);
    return new Response(html, { headers });
  }
  return new Response(buf, { headers });
}

// Pregunta a todas las páginas de Preview/editor a la vez; gana la primera que tenga el archivo
function askOne(client, msg) {
  return new Promise(resolve => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(null), 8000);
    channel.port1.onmessage = e => {
      clearTimeout(timer);
      resolve(e.data && (e.data.blob || e.data.same) ? e.data : null);
    };
    client.postMessage(msg, [channel.port2]);
  });
}

async function askPage(id, path, known) {
  const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const pages = all.filter(c => c.url.startsWith(SCOPE));
  if (!pages.length) return null;
  return new Promise(resolve => {
    let pending = pages.length;
    for (const client of pages) {
      askOne(client, { type: 'vfs-read', id, path, known }).then(r => {
        if (r) resolve(r);
        else if (--pending === 0) resolve(null);
      });
    }
  });
}
