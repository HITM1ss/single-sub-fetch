import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { buildService, digest } from './pull.mjs';
const source = 'https://example.org/subscriptions/' + 'b'.repeat(32);
const path = '/api?ua=clash.meta&url=' + encodeURIComponent(source);
const raw = 'proxies:\n  - {name: test, type: ss}\n';
const quota = 'upload=123; download=216; total=4096';
const fake = new Headers({
  'content-type':'text/html', 'subscription-userinfo':quota, 'set-cookie':'fake=1',
  'content-disposition':'attachment; filename=sub.yaml', 'profile-update-interval':'1'
});
async function use(t, upstream) {
  const server = buildService(digest(source), upstream);
  server.listen(0,'127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return (path, init) => fetch('http://127.0.0.1:' + server.address().port + path, init);
}

test('no configuration, no startup', () => {
  assert.throws(() => buildService(''), /SUB_SHA256/);
  assert.throws(() => digest('http://example.org/'));
  assert.throws(() => digest('https://user@example.org/'));
  assert.throws(() => digest('https://example.org/path#fragment'));
});
test('exact URL, single fixed UA, body and accounting preserved', async t => {
  let sent;
  const get = await use(t, async (target,init) => {
    sent = {target,init};
    return new Response(raw, {headers:fake});
  });
  const response = await get(path, {headers:{cookie:'invalid',authorization:'test'}});
  assert.equal(response.status, 200);
  assert.equal(await response.text(),raw);
  assert.equal(response.headers.get('subscription-userinfo'), quota);
  assert.equal(response.headers.get('profile-update-interval'),'1');
  assert.equal(response.headers.get('set-cookie'),null);
  assert.match(response.headers.get('cache-control'),/no-store/);
  assert.equal(sent.target, source);
  assert.deepEqual(sent.init.headers, {'User-Agent':'clash.meta',Accept:'*/*'});
  assert.equal(sent.init.redirect,'manual');
});
test('unrelated or duplicate input is never sent upstream', async t => {
  let calls = 0;
  const get = await use(t, async () => { calls++; throw Error('unexpected'); });
  assert.equal((await get('/healthz')).status,200);
  assert.equal((await get('/api?url='+source.slice(0,-1)+'c')).status,403);
  assert.equal((await get('/api?url=https://example.org')).status,403);
  assert.equal((await get(path+'&url='+source)).status,400);
  assert.equal((await get(path+'&ua=clash.meta')).status,400);
  assert.equal((await get(path.replace('clash.meta','other'))).status,400);
  assert.equal((await get(path,{method:'POST'})).status,405);
  assert.equal(calls,0);
});
test('reject redirects and HTML, preserve 403, no retries or leaked error body',async t=>{
  let calls=0;
  const get=await use(t,async()=>{
    calls++;
    return new Response('<html>private upstream details</html>',{
      status:[302,403,200][calls-1],headers:{location:'https://example.org'}
    });
  });
  for(const code of [502,403,502]){
    const res=await get(path);
    assert.equal(res.status,code);
    assert.equal(res.headers.get('location'),null);
    assert.doesNotMatch(await res.text(),/private/);
  }
  assert.equal(calls,3);
});
test('HEAD response contains headers only',async t=>{
  const get=await use(t,async (url,init)=>{
    assert.equal(init.method,'HEAD');
    return new Response(null,{headers:fake});
  });
  const r=await get(path,{method:'HEAD'});
  assert.equal(r.status,200);
  assert.equal(await r.text(),'');
  assert.equal(r.headers.get('subscription-userinfo'),quota);
});
