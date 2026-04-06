const CACHE_NAME = 'bcn-guide-v1';
const TILE_CACHE = 'bcn-tiles-v1';

// App shell files to cache immediately on install
const APP_SHELL = [
  '/',
  '/index.html',
  '/phrases.json',
  '/manifest.json',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
  'https://fonts.googleapis.com/css2?family=DM+Serif+Display:ital@0;1&family=DM+Sans:opsz,wght@9..40,300;9..40,400;9..40,500&display=swap'
];

// Install: cache app shell
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

// Activate: clean old caches
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys.filter(k => k !== CACHE_NAME && k !== TILE_CACHE)
            .map(k => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

// Fetch: serve from cache, fall back to network
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);

  // Map tiles — cache first, then network
  if (url.hostname.includes('tile.openstreetmap.org')) {
    event.respondWith(
      caches.open(TILE_CACHE).then(cache =>
        cache.match(event.request).then(cached => {
          if (cached) return cached;
          return fetch(event.request).then(response => {
            if (response.ok) cache.put(event.request, response.clone());
            return response;
          }).catch(() => new Response('', { status: 404 }));
        })
      )
    );
    return;
  }

  // Everything else — cache first, fall back to network
  event.respondWith(
    caches.match(event.request).then(cached => {
      if (cached) return cached;
      return fetch(event.request).then(response => {
        if (response.ok) {
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, response.clone()));
        }
        return response;
      }).catch(() => caches.match('/index.html'));
    })
  );
});

// Message handler: bulk tile download
self.addEventListener('message', event => {
  if (event.data.type === 'DOWNLOAD_TILES') {
    downloadBarcelonaTiles(event.source);
  }
  if (event.data.type === 'CLEAR_TILES') {
    caches.delete(TILE_CACHE).then(() => {
      event.source.postMessage({ type: 'TILES_CLEARED' });
    });
  }
  if (event.data.type === 'CHECK_TILES') {
    caches.open(TILE_CACHE).then(cache =>
      cache.keys().then(keys => {
        event.source.postMessage({ type: 'TILE_COUNT', count: keys.length });
      })
    );
  }
});

// Barcelona tile bounds
// Covers: Gothic Quarter, Eixample, El Born, Barceloneta, Gràcia, Poblenou, Park Güell, Sagrada Família
const BCN_BOUNDS = {
  minLat: 41.340,
  maxLat: 41.440,
  minLng: 2.100,
  maxLng: 2.230
};

function latToTileY(lat, zoom) {
  return Math.floor((1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2 * Math.pow(2, zoom));
}

function lngToTileX(lng, zoom) {
  return Math.floor((lng + 180) / 360 * Math.pow(2, zoom));
}

function countTiles() {
  let total = 0;
  for (let z = 13; z <= 17; z++) {
    const x1 = lngToTileX(BCN_BOUNDS.minLng, z);
    const x2 = lngToTileX(BCN_BOUNDS.maxLng, z);
    const y1 = latToTileY(BCN_BOUNDS.maxLat, z);
    const y2 = latToTileY(BCN_BOUNDS.minLat, z);
    total += (x2 - x1 + 1) * (y2 - y1 + 1);
  }
  return total;
}

async function downloadBarcelonaTiles(client) {
  const cache = await caches.open(TILE_CACHE);
  const subdomains = ['a', 'b', 'c'];
  const total = countTiles();
  let downloaded = 0;
  let failed = 0;

  for (let z = 13; z <= 17; z++) {
    const x1 = lngToTileX(BCN_BOUNDS.minLng, z);
    const x2 = lngToTileX(BCN_BOUNDS.maxLng, z);
    const y1 = latToTileY(BCN_BOUNDS.maxLat, z);
    const y2 = latToTileY(BCN_BOUNDS.minLat, z);

    for (let x = x1; x <= x2; x++) {
      for (let y = y1; y <= y2; y++) {
        const sub = subdomains[(x + y) % 3];
        const url = `https://${sub}.tile.openstreetmap.org/${z}/${x}/${y}.png`;

        try {
          const cached = await cache.match(url);
          if (!cached) {
            const response = await fetch(url, { mode: 'cors' });
            if (response.ok) await cache.put(url, response);
            else failed++;
          }
        } catch {
          failed++;
        }

        downloaded++;

        // Send progress every 10 tiles
        if (downloaded % 10 === 0 || downloaded === total) {
          client.postMessage({
            type: 'TILE_PROGRESS',
            downloaded,
            total,
            failed,
            percent: Math.round((downloaded / total) * 100)
          });
        }

        // Small delay to avoid hammering OSM servers
        if (downloaded % 50 === 0) await new Promise(r => setTimeout(r, 80));
      }
    }
  }

  client.postMessage({
    type: 'TILE_DOWNLOAD_COMPLETE',
    downloaded,
    total,
    failed
  });
}
