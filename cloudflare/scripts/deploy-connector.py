#!/usr/bin/env python3
"""Deploy via Muse Cloudflare connector (no wrangler login, no tokens in chat).
Needs: pip blake3 (PYTHONPATH), bundled worker at /tmp/cf-bundle/worker.js
(wrangler deploy --dry-run --outdir /tmp/cf-bundle). Free tier only."""
import base64, gzip, json, os, subprocess, sys
sys.path.insert(0, '/tmp/pylibs')
from blake3 import blake3

ROOT = os.path.expanduser('~/workspace/ajnabi-chat/cloudflare')
PUB = os.path.join(ROOT, 'public')
SCRIPT = 'stranger-anywhere'

def execute(code):
    args = json.dumps({'code': code})
    r = subprocess.run(['/opt/hatch/bin/cloudflare', 'execute', '--arguments-json', args],
                       capture_output=True, text=True, timeout=300)
    if r.returncode != 0:
        print(r.stdout[-2000:], r.stderr[-2000:]); raise SystemExit('execute failed')
    out = json.loads(r.stdout)
    text = out['content'][0]['text']
    try: return json.loads(text)
    except Exception: return text

# manifest (wrangler hash: blake3(base64(content)+ext)[:32])
manifest, by_hash = {}, {}
for dp, _, files in os.walk(PUB):
    for f in files:
        path = os.path.join(dp, f)
        rel = '/' + os.path.relpath(path, PUB)
        data = open(path, 'rb').read()
        ext = os.path.splitext(f)[1][1:]
        h = blake3(base64.b64encode(data) + ext.encode()).hexdigest()[:32]
        manifest[rel] = {'hash': h, 'size': len(data)}
        by_hash[h] = (rel, data)
print('assets', len(manifest))

session = execute(f"""async () => {{
  const r = await cloudflare.request({{method:'POST',
    path:`/accounts/${{accountId}}/workers/scripts/{SCRIPT}/assets-upload-session`,
    body:{{manifest:{json.dumps(manifest)}}}}});
  return r.result;
}}""")
print('buckets', [len(b) for b in session.get('buckets', [])])
jwt = session.get('jwt')
for bucket in session.get('buckets', []):
    if not bucket: continue
    parts = []
    for h in bucket:
        rel, data = by_hash[h]
        b64 = base64.b64encode(gzip.compress(base64.b64encode(data),9)).decode()
        parts.append(f"form.append('{h}', new Blob([await ungz('{b64}')],{{type:'application/octet-stream'}}), '{h}');")
    code = f"""async () => {{
      const ungz=async b=>{{const bin=atob(b);const bytes=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);return await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text()}};
      const form = new FormData();
      {''.join(parts)}
      const r = await cloudflare.request({{method:'POST',
        path:`/accounts/${{accountId}}/workers/assets/upload?base64=true`,
        headers:{{Authorization:'Bearer {jwt}'}},
        body:form}});
      return r.result;
    }}"""
    res = execute(code)
    print('uploaded bucket', res)
    if isinstance(res, dict) and res.get('jwt'): jwt = res['jwt']

worker = open('/tmp/cf-bundle/worker.js').read()
wb64 = base64.b64encode(gzip.compress(worker.encode(),9)).decode()
metadata = {
    'main_module': 'worker.js',
    'compatibility_date': '2025-09-01',
    'bindings': [
        {'type': 'durable_object_namespace', 'name': 'MATCHMAKER', 'class_name': 'Matchmaker'},
        {'type': 'assets', 'name': 'ASSETS'},
    ],
    'assets': {'jwt': jwt, 'config': {
        'html_handling': 'none',
        'run_worker_first': ['/*'],
    }},
    'observability': {'enabled': True},
    'keep_bindings': ['secret_text'],
}
code = f"""async () => {{
  const bin = atob('{wb64}');
  const gz = new Uint8Array(bin.length);
  for (let i=0;i<bin.length;i++) gz[i]=bin.charCodeAt(i);
  const bytes = new Uint8Array(await new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify({json.dumps(metadata)})],{{type:'application/json'}}));
  form.append('worker.js', new Blob([bytes],{{type:'application/javascript+module'}}), 'worker.js');
  const r = await cloudflare.request({{method:'PUT',
    path:`/accounts/${{accountId}}/workers/scripts/{SCRIPT}`, body:form}});
  return {{id:r.result.id, etag:r.result.etag, modified:r.result.modified_on}};
}}"""
print('deployed', execute(code))
