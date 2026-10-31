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
  /\.(env|sql|bak|ps1|sh)$/i
];

function isBlocked(relPath) {
  const normalized = relPath.replace(/\\/g, '/');
  return BLOCKED_PATTERNS.some(regex => regex.test(normalized));
}

const server = http.createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');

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
      targetPath = path.join(ROOT, 'index.html');
      try {
        targetStats = fs.statSync(targetPath);
      } catch (e) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=UTF-8' });
        res.end('404 Not Found');
        return;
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

server.listen(PORT, '0.0.0.0', () => {
  console.log(`====================================================`);
  console.log(` SAKU SISWA (Portal Siswa & Orang Tua) Running`);
  console.log(` Akses Lokal : http://localhost:${PORT}`);
  console.log(` Keamanan    : 100% Read-Only Mode (Terproteksi dari Guru)`);
  console.log(`====================================================`);
});
