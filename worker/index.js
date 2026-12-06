async function submit(request, env) {
  if (request.method !== 'POST') return new Response(null, {status:405, headers:{Allow:'POST'}});
  if (!request.headers.get('content-type')?.startsWith('application/json')) return new Response(null,{status:415});
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) return new Response(null,{status:403});
  const body = await request.json().catch(() => null);
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 50 || !Number.isInteger(body.guests) || body.guests < 1 || body.guests > 999 ||
      !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(body.key)) return new Response(null,{status:400});
  const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(body.key));
  const id = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2,'0')).join('');
  await env.DB.prepare('INSERT INTO wedding_rsvps(receipt_id,guest_name,party_size) VALUES (?,?,?) ON CONFLICT(receipt_id) DO UPDATE SET guest_name=excluded.guest_name,party_size=excluded.party_size,updated_at=CURRENT_TIMESTAMP')
    .bind(id,name,body.guests).run();
  return Response.json({saved:true},{headers:{'Cache-Control':'no-store'}});
}

export default {async fetch(request,env) {
  const path = new URL(request.url).pathname;
  if(path==='/api/rsvp') return submit(request,env);
  if(!['GET','HEAD'].includes(request.method)) return new Response(null,{status:405});
  const asset = assets[path==='/' ? '/index.html' : path];
  if(!asset || !Array.isArray(asset)) return new Response(null,{status:404});
  const [type, encoded] = asset;
  const bytes = Uint8Array.from(atob(encoded), c=>c.charCodeAt(0));
  const headers = {'Content-Type':type,'Accept-Ranges':'bytes','X-Robots-Tag':'noindex','Content-Length':String(bytes.length)};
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
