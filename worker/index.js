function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function getProvidedToken(request, url) {
  const auth = request.headers.get('authorization') || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const headerToken = request.headers.get('x-admin-token');
  if (headerToken && headerToken.trim()) return headerToken.trim();
  return (url.searchParams.get('token') || '').trim();
}

function checkAdmin(request, env, url) {
  const expected = typeof env?.ADMIN_TOKEN === 'string' ? env.ADMIN_TOKEN.trim() : '';
  if (!expected) {
    return new Response(JSON.stringify({error: 'Admin endpoint disabled. Set ADMIN_TOKEN secret.'}), {
      status: 503,
      headers: {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'},
    });
  }
  const provided = getProvidedToken(request, url);
  if (!provided || !constantTimeEqual(provided, expected)) {
    return new Response(JSON.stringify({error: 'Unauthorized'}), {
      status: 401,
      headers: {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'},
    });
  }
  return null;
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

function escapeCsv(value) {
  const s = String(value ?? '');
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function escapeHtml(str) {
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

async function querySummary(env) {
  const result = await env.DB.prepare(
    'SELECT receipt_id, guest_name, party_size, arrival_date, submitted_at, updated_at FROM wedding_rsvps ORDER BY updated_at DESC, submitted_at DESC',
  ).all();
  const rows = result?.results || [];
  const totalGuests = rows.reduce((sum, r) => sum + Number(r.party_size || 0), 0);
  return {totalSubmissions: rows.length, totalGuests, rows};
}

async function submit(request, env) {
  if (request.method !== 'POST') return new Response(null, {status:405, headers:{Allow:'POST'}});
  if (!request.headers.get('content-type')?.startsWith('application/json')) return new Response(null,{status:415});
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) return new Response(null,{status:403});
  const body = await request.json().catch(() => null);
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const arrivalDate = typeof body?.arrivalDate === 'string' ? body.arrivalDate.trim() : '';
  if (!name || name.length > 50 || arrivalDate.length > 50 || !Number.isInteger(body.guests) || body.guests < 1 || body.guests > 999 ||
      !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(body.key)) return new Response(null,{status:400});
  const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(body.key));
  const id = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2,'0')).join('');
  await env.DB.prepare('INSERT INTO wedding_rsvps(receipt_id,guest_name,party_size,arrival_date) VALUES (?,?,?,?) ON CONFLICT(receipt_id) DO UPDATE SET guest_name=excluded.guest_name,party_size=excluded.party_size,arrival_date=excluded.arrival_date,updated_at=CURRENT_TIMESTAMP')
    .bind(id,name,body.guests,arrivalDate).run();
  return Response.json({saved:true},{headers:{'Cache-Control':'no-store'}});
}

export default {async fetch(request,env) {
  const url = new URL(request.url);
  const path = url.pathname;
  if(path==='/api/rsvp') return submit(request,env);
  if(path==='/api/admin/rsvps' && request.method==='GET') {
    const denied = checkAdmin(request, env, url);
    if (denied) return denied;
    return Response.json(await querySummary(env), {headers:{'Cache-Control':'no-store','X-Robots-Tag':'noindex'}});
  }
  if(path==='/api/admin/export.csv' && request.method==='GET') {
    const denied = checkAdmin(request, env, url);
    if (denied) return denied;
    const {totalGuests, totalSubmissions, rows} = await querySummary(env);
    const lines = [
      ['序号','姓名','出席人数（含本人）','预计到达日期','首次提交（北京时间）','最后更新（北京时间）','回执ID'].join(','),
      ...rows.map((r,i)=>[i+1,escapeCsv(r.guest_name),Number(r.party_size),escapeCsv(r.arrival_date||''),escapeCsv(formatBeijingTime(r.submitted_at)),escapeCsv(formatBeijingTime(r.updated_at)),escapeCsv(r.receipt_id)].join(',')),
      ['合计',`共 ${totalSubmissions} 份回执`,totalGuests,'','','',''].join(','),
    ];
    return new Response('\uFEFF'+lines.join('\r\n')+'\r\n', {
      headers:{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="wedding-rsvps.csv"','Cache-Control':'no-store','X-Robots-Tag':'noindex'}
    });
  }
  if(path==='/admin' && request.method==='GET') {
    const denied = checkAdmin(request, env, url);
    if (denied) return denied;
    const token = getProvidedToken(request, url);
    const {totalGuests, totalSubmissions, rows} = await querySummary(env);
    const rowsHtml = rows.length
      ? rows.map((r,i)=>`<tr><td>${i+1}</td><td>${escapeHtml(r.guest_name)}</td><td style="text-align:right">${Number(r.party_size)}</td><td>${escapeHtml(r.arrival_date||'—')}</td><td>${escapeHtml(formatBeijingTime(r.submitted_at))}</td><td>${escapeHtml(formatBeijingTime(r.updated_at))}</td></tr>`).join('')
      : '<tr><td colspan="6" style="text-align:center;color:#8b7862;padding:24px">暂无宾客回执</td></tr>';
    const html = `<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>婚礼回执名单后台</title><body style="margin:0;padding:20px 14px;background:#f7f0e4;color:#493b31;font:15px/1.6 -apple-system,PingFang SC,sans-serif"><div style="max-width:760px;margin:0 auto;background:#fffaf2;border:1px solid #d9cbb3;border-radius:12px;padding:22px"><h1 style="margin:0 0 16px;font-size:21px">婚礼出席回执名单</h1><div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:18px"><div style="background:#f7f0e4;border-radius:8px;padding:12px 14px"><div style="font-size:13px;color:#7a6754">总出席人数（含本人）</div><div style="font-size:26px;font-weight:700;color:#495b43">${totalGuests}</div></div><div style="background:#f7f0e4;border-radius:8px;padding:12px 14px"><div style="font-size:13px;color:#7a6754">已提交回执份数</div><div style="font-size:26px;font-weight:700;color:#495b43">${totalSubmissions}</div></div></div><p><a href="/api/admin/export.csv?token=${encodeURIComponent(token)}" style="display:inline-block;padding:8px 16px;border-radius:6px;background:#495b43;color:#fff;text-decoration:none;font-size:14px">导出 CSV 明细</a></p><table style="width:100%;border-collapse:collapse;font-size:14px"><thead><tr><th style="text-align:left;padding:8px;border-bottom:1px solid #eadfcd">#</th><th style="text-align:left;padding:8px;border-bottom:1px solid #eadfcd">姓名</th><th style="text-align:right;padding:8px;border-bottom:1px solid #eadfcd">人数</th><th style="text-align:left;padding:8px;border-bottom:1px solid #eadfcd">预计到达</th><th style="text-align:left;padding:8px;border-bottom:1px solid #eadfcd">首次提交</th><th style="text-align:left;padding:8px;border-bottom:1px solid #eadfcd">最后更新</th></tr></thead><tbody>${rowsHtml}</tbody></table></div></body></html>`;
    return new Response(html, {headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Robots-Tag':'noindex'}});
  }
  if(!['GET','HEAD'].includes(request.method)) return new Response(null,{status:405});
  const asset = assets[path==='/' ? '/index.html' : path];
  if(!asset || !Array.isArray(asset)) return new Response(null,{status:404});
  const [type, encoded] = asset;
  const bytes = Uint8Array.from(atob(encoded), c=>c.charCodeAt(0));
  const headers = {'Content-Type':type,'Accept-Ranges':'bytes','X-Robots-Tag':'noindex','Content-Length':String(bytes.length)};
  if (type === 'font/woff2') headers['Cache-Control'] = 'public, max-age=31536000, immutable';
  const range = request.headers.get('Range');
  if(range && type==='video/mp4') {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if(!m || !(m[1] || m[2])) return new Response(null,{status:416});
    const start = m[1] ? Number(m[1]) : Math.max(0,bytes.length-Number(m[2]));
    const end = m[1] && m[2] ? Math.min(bytes.length-1,Number(m[2])) : bytes.length-1;
    if(start>end) return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+bytes.length}});
    headers['Content-Range']='bytes '+start+'-'+end+'/'+bytes.length;
    headers['Content-Length']=String(end-start+1);
    return new Response(request.method==='HEAD'?null:bytes.slice(start,end+1),{status:206,headers});
  }
  return new Response(request.method==='HEAD'?null:bytes,{headers});
}};
