const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = 8081;
const ROOT = path.resolve(__dirname);

const MIME_TYPES = {
  '.html': 'text/html; charset=UTF-8',
  '.js': 'application/javascript; charset=UTF-8',
  '.css': 'text/css; charset=UTF-8',
  '.json': 'application/json; charset=UTF-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.eot': 'application/vnd.ms-fontobject'
};

const BLOCKED_PATTERNS = [
  /^\./,
  /node_modules/i,
  /\.(env|sql|bak|ps1|sh|ts)$/i,
  // [SEC-FIX] Blokir file database sekolah
  /^data-cache\.json$/i,
  // [SEC-FIX] Blokir folder kode native, backend supabase, dan build tools
  /^android\//i,
  /^supabase\//i,
  /^build-.*\.js$/i,
  /^package(-lock)?\.json$/i,
  /\.keystore$/i
];

function isBlocked(relPath) {
  const normalized = relPath.replace(/\\/g, '/');
  return BLOCKED_PATTERNS.some(regex => regex.test(normalized));
}

const server = http.createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  // [SEC-FIX] Batasi CORS hanya dari origin yang sama, bukan wildcard
  const allowedOrigin = req.headers.origin || '';
  if (!allowedOrigin || allowedOrigin === `http://localhost:${PORT}` || allowedOrigin === `http://127.0.0.1:${PORT}`) {
    res.setHeader('Access-Control-Allow-Origin', allowedOrigin || `http://localhost:${PORT}`);
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  // [SEC-FIX] Tambahan header keamanan
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(self)');

  const rawUrl = req.url.split('?')[0];
  let safePath = path.normalize(decodeURIComponent(rawUrl)).replace(/^(\.\.[\/\\])+/, '');
  if (safePath === '/' || safePath === '\\') safePath = '/index.html';

  const fullPath = path.resolve(ROOT, '.' + path.sep + safePath.replace(/^[/\\]+/, ''));
  if (!fullPath.startsWith(ROOT) || isBlocked(path.relative(ROOT, fullPath))) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=UTF-8' });
    res.end('403 Forbidden');
    return;
  }

  fs.stat(fullPath, (err, stats) => {
    let targetPath = fullPath;
    let targetStats = stats;

    if (err || !stats.isFile()) {
      const htmlFallback = fullPath + '.html';
      const relFallback = path.relative(ROOT, htmlFallback);
      if (
        !path.extname(fullPath) &&
        htmlFallback.startsWith(ROOT) &&
        !isBlocked(relFallback) &&
        fs.existsSync(htmlFallback) &&
        fs.statSync(htmlFallback).isFile()
      ) {
        targetPath = htmlFallback;
        targetStats = fs.statSync(htmlFallback);
      } else {
        targetPath = path.join(ROOT, 'index.html');
        try {
          targetStats = fs.statSync(targetPath);
        } catch (e) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=UTF-8' });
          res.end('404 Not Found');
          return;
        }
      }
    }

    const ext = path.extname(targetPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const headers = { 'Content-Type': contentType };

    if (targetStats && targetStats.size) {
      headers['Content-Length'] = targetStats.size;
    }

    res.writeHead(200, headers);
    fs.createReadStream(targetPath).pipe(res);
  });
});

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`====================================================`);
    console.log(` SAKU SISWA (Portal Siswa & Orang Tua) Running`);
    console.log(` Akses Lokal : http://localhost:${PORT}`);
    console.log(` Keamanan    : 100% Read-Only Mode (Terproteksi dari Guru)`);
    console.log(`====================================================`);
  });
}

module.exports = server;

