import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const assetsDir = path.join(projectRoot, 'assets');
const dataDir = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(projectRoot, 'data');
const dbPath = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : path.join(dataDir, 'wedding_rsvps.sqlite');
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';
const adminToken = (process.env.ADMIN_TOKEN || '').trim();

fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode = WAL;');
db.exec(`
  CREATE TABLE IF NOT EXISTS wedding_rsvps (
    receipt_id TEXT PRIMARY KEY NOT NULL,
    guest_name TEXT NOT NULL CHECK(length(guest_name) BETWEEN 1 AND 50),
    party_size INTEGER NOT NULL CHECK(party_size BETWEEN 1 AND 999),
    arrival_date TEXT NOT NULL DEFAULT '',
    submitted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`);
const cols = db.prepare('PRAGMA table_info(wedding_rsvps)').all();
if (!cols.some(c => c.name === 'arrival_date')) {
  db.exec("ALTER TABLE wedding_rsvps ADD COLUMN arrival_date TEXT NOT NULL DEFAULT '';");
}

const upsertStmt = db.prepare(`
  INSERT INTO wedding_rsvps(receipt_id, guest_name, party_size, arrival_date)
  VALUES (?, ?, ?, ?)
  ON CONFLICT(receipt_id) DO UPDATE SET
    guest_name = excluded.guest_name,
    party_size = excluded.party_size,
    arrival_date = excluded.arrival_date,
    updated_at = CURRENT_TIMESTAMP
`);
const listStmt = db.prepare(`
  SELECT receipt_id, guest_name, party_size, arrival_date, submitted_at, updated_at
  FROM wedding_rsvps
  ORDER BY updated_at DESC, submitted_at DESC
`);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.mp4': 'video/mp4',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.css': 'text/css; charset=utf-8',
};

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex',
    ...extraHeaders,
  });
  res.end(body);
}

function constantTimeEqual(a, b) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function getProvidedToken(req, url) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const headerToken = req.headers['x-admin-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) return headerToken.trim();
  return (url.searchParams.get('token') || '').trim();
}

function requireAdmin(req, res, url) {
  if (!adminToken) {
    sendJson(res, 503, { error: 'Admin endpoint disabled. Set ADMIN_TOKEN environment variable.' });
    return false;
  }
  const provided = getProvidedToken(req, url);
  if (!provided || !constantTimeEqual(provided, adminToken)) {
    sendJson(res, 401, { error: 'Unauthorized' });
    return false;
  }
  return true;
}

function readJsonBody(req, maxBytes = 8192) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        resolve(null);
      }
    });
    req.on('error', reject);
  });
}

function escapeCsv(value) {
  const s = String(value ?? '');
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function formatBeijingTime(utcStr) {
  if (!utcStr) return '';
  const iso = utcStr.includes('T') ? utcStr : utcStr.replace(' ', 'T') + 'Z';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return utcStr;
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(d);
}

function getSummary() {
  const rows = listStmt.all();
  const totalGuests = rows.reduce((sum, r) => sum + Number(r.party_size || 0), 0);
  return {
    totalSubmissions: rows.length,
    totalGuests,
    rows,
  };
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderAdminHtml(token) {
  const { totalSubmissions, totalGuests, rows } = getSummary();
  const exportUrl = `/api/admin/export.csv?token=${encodeURIComponent(token)}`;
  const rowsHtml = rows.length
    ? rows
        .map(
          (r, i) => `<tr>
            <td>${i + 1}</td>
            <td>${escapeHtml(r.guest_name)}</td>
            <td class="num">${Number(r.party_size)}</td>
            <td>${escapeHtml(r.arrival_date || '—')}</td>
            <td>${escapeHtml(formatBeijingTime(r.submitted_at))}</td>
            <td>${escapeHtml(formatBeijingTime(r.updated_at))}</td>
          </tr>`,
        )
        .join('')
    : `<tr><td colspan="6" class="empty">暂无宾客回执</td></tr>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>婚礼回执名单后台</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;padding:24px 16px;background:#f7f0e4;color:#493b31;font:15px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}
  .wrap{max-width:760px;margin:0 auto;background:#fffaf2;border:1px solid #d9cbb3;border-radius:12px;padding:24px}
  h1{margin:0 0 16px;font-size:22px}
  .stats{display:grid;grid-template-columns:repeat(2,1fr);gap:12px;margin-bottom:20px}
  .card{background:#f7f0e4;border-radius:8px;padding:14px 16px}
  .card .label{font-size:13px;color:#7a6754}
  .card .val{font-size:28px;font-weight:700;color:#495b43;margin-top:4px}
  .actions{display:flex;gap:10px;margin-bottom:16px;flex-wrap:wrap}
  .btn{display:inline-block;padding:8px 16px;border-radius:6px;background:#495b43;color:#fff;text-decoration:none;font-size:14px}
  .btn.secondary{background:#8b7862}
  table{width:100%;border-collapse:collapse;font-size:14px}
  th,td{padding:10px 8px;border-bottom:1px solid #eadfcd;text-align:left}
  th{color:#7a6754;font-weight:600;background:#fbf5ea}
  td.num,th.num{text-align:right}
  .empty{text-align:center;color:#8b7862;padding:28px 8px}
</style>
</head>
<body>
  <div class="wrap">
    <h1>婚礼出席回执名单</h1>
    <div class="stats">
      <div class="card"><div class="label">总出席人数（含本人）</div><div class="val">${totalGuests}</div></div>
      <div class="card"><div class="label">已提交回执份数</div><div class="val">${totalSubmissions}</div></div>
    </div>
    <div class="actions">
      <a class="btn" href="${exportUrl}">导出 CSV 明细</a>
      <a class="btn secondary" href="javascript:location.reload()">刷新列表</a>
    </div>
    <table>
      <thead>
        <tr><th>#</th><th>姓名</th><th class="num">人数</th><th>预计到达</th><th>首次提交（北京时间）</th><th>最后更新</th></tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  </div>
</body>
</html>`;
}

async function handleRsvpPost(req, res) {
  if (!(req.headers['content-type'] || '').startsWith('application/json')) {
    res.writeHead(415);
    res.end();
    return;
  }
  const origin = req.headers.origin;
  const hostHeader = req.headers.host;
  if (origin && hostHeader) {
    try {
      const originHost = new URL(origin).host;
      if (originHost !== hostHeader) {
        res.writeHead(403);
        res.end();
        return;
      }
    } catch {
      res.writeHead(403);
      res.end();
      return;
    }
  }
  let body;
  try {
    body = await readJsonBody(req);
  } catch {
    res.writeHead(413);
    res.end();
    return;
  }
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const arrivalDate = typeof body?.arrivalDate === 'string' ? body.arrivalDate.trim() : '';
  if (
    !name ||
    name.length > 50 ||
    arrivalDate.length > 50 ||
    !Number.isInteger(body?.guests) ||
    body.guests < 1 ||
    body.guests > 999 ||
    typeof body?.key !== 'string' ||
    !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(body.key)
  ) {
    res.writeHead(400);
    res.end();
    return;
  }
  const id = crypto.createHash('sha256').update(body.key, 'utf8').digest('hex');
  upsertStmt.run(id, name, body.guests, arrivalDate);
  sendJson(res, 200, { saved: true });
}

function serveStatic(req, res, pathname) {
  const relPath = pathname === '/' ? '/index.html' : pathname;
  const resolved = path.resolve(assetsDir, '.' + relPath);
  if (!resolved.startsWith(assetsDir + path.sep) && resolved !== assetsDir) {
    res.writeHead(403);
    res.end();
    return;
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    res.writeHead(404);
    res.end();
    return;
  }
  const stat = fs.statSync(resolved);
  const ext = path.extname(resolved).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const cacheControl =
    ext === '.woff2' || ext === '.woff'
      ? 'public, max-age=31536000, immutable'
      : ext === '.mp4' || ext === '.jpg'
        ? 'public, max-age=86400'
        : 'no-cache';

  const baseHeaders = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': cacheControl,
    'X-Robots-Tag': 'noindex',
  };

  const range = req.headers.range;
  if (range && ext === '.mp4') {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!m || !(m[1] || m[2])) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
    const start = m[1] ? Number(m[1]) : Math.max(0, stat.size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(stat.size - 1, Number(m[2])) : stat.size - 1;
    if (start > end || start >= stat.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      ...baseHeaders,
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Content-Length': String(end - start + 1),
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(resolved, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    ...baseHeaders,
    'Content-Length': String(stat.size),
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(resolved).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  if (pathname === '/api/health' && req.method === 'GET') {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === '/api/rsvp') {
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' });
      res.end();
      return;
    }
    await handleRsvpPost(req, res);
    return;
  }

  if (pathname === '/api/admin/rsvps' && req.method === 'GET') {
    if (!requireAdmin(req, res, url)) return;
    sendJson(res, 200, getSummary());
    return;
  }

  if (pathname === '/api/admin/export.csv' && req.method === 'GET') {
    if (!requireAdmin(req, res, url)) return;
    const { totalGuests, totalSubmissions, rows } = getSummary();
    const lines = [
      ['序号', '姓名', '出席人数（含本人）', '预计到达日期', '首次提交（北京时间）', '最后更新（北京时间）', '回执ID'].join(','),
      ...rows.map((r, i) =>
        [
          i + 1,
          escapeCsv(r.guest_name),
          Number(r.party_size),
          escapeCsv(r.arrival_date || ''),
          escapeCsv(formatBeijingTime(r.submitted_at)),
          escapeCsv(formatBeijingTime(r.updated_at)),
          escapeCsv(r.receipt_id),
        ].join(','),
      ),
      ['合计', `共 ${totalSubmissions} 份回执`, totalGuests, '', '', '', ''].join(','),
    ];
    const csv = '\uFEFF' + lines.join('\r\n') + '\r\n';
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="wedding-rsvps.csv"',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
    });
    res.end(csv);
    return;
  }

  if (pathname === '/admin' && req.method === 'GET') {
    if (!requireAdmin(req, res, url)) return;
    const token = getProvidedToken(req, url);
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
    });
    res.end(renderAdminHtml(token));
    return;
  }

  if (!['GET', 'HEAD'].includes(req.method || '')) {
    res.writeHead(405);
    res.end();
    return;
  }

  serveStatic(req, res, pathname);
});

server.listen(port, host, () => {
  console.log(`Wedding RSVP server listening on http://${host}:${port}`);
  console.log(`SQLite DB: ${dbPath}`);
  console.log(`Admin panel: ${adminToken ? 'enabled (/admin?token=...)' : 'disabled (set ADMIN_TOKEN)'}`);
});
