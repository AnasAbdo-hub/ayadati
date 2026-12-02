// Drives headless Chrome over CDP: loads the demo app, exercises flows, takes phone-size screenshots.
import { spawn } from 'node:child_process';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const root = process.env.APP_ROOT || path.resolve(new URL('..', import.meta.url).pathname);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const srv = http.createServer((q, r) => { let p = q.url.split('?')[0]; if (p === '/') p = '/index.html'; const f = path.join(root, p); if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(8778);
const prof = fs.mkdtempSync('/tmp/prof-');
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9334', '--user-data-dir=' + prof, '--window-size=390,844', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let tabs; for (let i = 0; i < 50; i++) { try { tabs = await (await fetch('http://127.0.0.1:9334/json')).json(); if (tabs.length) break; } catch { } await sleep(200); }
const ws = new WebSocket(tabs.find(t => t.type === 'page').webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
let id = 0; const pending = {}; const logs = [];
ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pending[d.id]) { pending[d.id](d); delete pending[d.id]; } else if (d.method === 'Runtime.exceptionThrown') logs.push('EXC ' + JSON.stringify(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text)); else if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') logs.push('ERR ' + d.params.args.map(a => a.value || a.description).join(' ')); };
const send = (method, params = {}) => new Promise(r => { const i = ++id; pending[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception?.description)); return r.result.result.value; };
await send('Runtime.enable'); await send('Page.enable');
const W = Number(process.env.W || 390), H = 844;
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: true });
const go = async hash => { await ev(`location.hash='${hash}'`); await sleep(400); };
const shot0 = async name => { const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); fs.writeFileSync(`/downloads/shots/${name}.png`, Buffer.from(r.result.data, 'base64')); };
const full = async name => { const h = await ev('document.documentElement.scrollHeight'); await send('Emulation.setDeviceMetricsOverride', { width: W, height: Math.min(h, 2400), deviceScaleFactor: 2, mobile: true }); await sleep(200); await shot(name); await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: true }); };
const click = sel => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) throw new Error('no ${sel}'); e.click(); return true})()`);
const setv = (sel, v) => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
const text = sel => ev(`document.querySelector(${JSON.stringify(sel)})?.innerText`);


// Double-tap regression: every money/stock commit button, tapped 3x in the same tick, must write exactly once.
await send('Page.navigate', { url: 'http://localhost:8778/index.html?demo=1' }); await sleep(2500);
const burst = sel => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) throw new Error('no ${sel}'); e.click(); e.click(); e.click(); return true})()`);
const count = store => ev(`Object.keys(__app.S.${store}).length`);
const counts = () => ev(`JSON.stringify(Object.fromEntries(['sales','moves','ledger','purchases','stocktakes','settlements'].map(k=>[k,Object.keys(__app.S[k]).length])))`).then(JSON.parse);
const results = []; let failed = 0;
const check = (name, ok, info) => { results.push((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' ' + JSON.stringify(info))); if (!ok) failed++; };
// After each scenario: memory invariants, reloaded-from-IndexedDB invariants, and memory == persisted counts.
const verify = async name => {
  await sleep(500);
  const mem = JSON.parse(await ev(`JSON.stringify(__app.L.checkInvariants(__app.S))`));
  const disk = JSON.parse(await ev(`(async()=>{const st=await __app.loadFresh(); return JSON.stringify({inv:__app.L.checkInvariants(st), c:Object.fromEntries(['sales','moves','ledger','purchases','stocktakes','settlements'].map(k=>[k,Object.keys(st[k]).length]))})})()`));
  const c = await counts();
  check(name + ': invariants ok in memory', mem.length === 0, mem);
  check(name + ': invariants ok after reload from storage', disk.inv.length === 0, disk.inv);
  check(name + ': storage matches memory', JSON.stringify(disk.c) === JSON.stringify(c), { disk: disk.c, c });
};
const delta = (a, b, k) => b[k] - a[k];
let c0, c1;

// 1. sale
await go('#/sell'); c0 = await counts();
await click('[data-a="add"]'); await sleep(200);
await click('[data-a="unit"][data-u="base"]'); await setv('[data-f="n"]', '10'); await sleep(100);
await burst('[data-a="checkout"]'); await sleep(600); c1 = await counts();
check('sale: one invoice', delta(c0, c1, 'sales') === 1, [c0, c1]); check('sale: one stock movement set', delta(c0, c1, 'moves') >= 1 && delta(c0, c1, 'moves') <= 2, [c0, c1]);
await verify('sale'); await click('[data-a="close"]').catch(() => { });

// 2. collection
const cid = await ev(`Object.values(__app.S.customers).find(c=>__app.L.balanceOf(__app.S,c.id)>0).id`);
await go('#/customer/' + cid); c0 = await counts();
await click(`[data-a="collect"][data-id="${cid}"]`); await sleep(300); await setv('[name=amt]', '5'); await burst('#csave'); await sleep(600); c1 = await counts();
check('collection: one payment', delta(c0, c1, 'ledger') === 1, [c0, c1]); await verify('collection');

// 3. transfer to bag
const pid = await ev(`Object.values(__app.S.products).find(p=>Object.values(__app.S.batches).some(b=>b.productId===p.id&&b.location==='clinic'&&b.qty>p.unitsPerPack*2)).id`);
await go('#/stock'); c0 = await counts(); const q0 = await ev(`Object.values(__app.S.batches).filter(b=>b.productId==='${pid}').reduce((a,b)=>a+b.qty,0)`);
await ev(`document.querySelector('#sheet-root').innerHTML=''`);
await ev(`(()=>{const a=document.createElement('button');a.dataset.a='xfer';a.dataset.id='${pid}';document.body.appendChild(a);a.click();a.remove()})()`); await sleep(300);
await setv('[name=packs]', '1'); await burst('#xf'); await sleep(600); c1 = await counts();
const q1 = await ev(`Object.values(__app.S.batches).filter(b=>b.productId==='${pid}').reduce((a,b)=>a+b.qty,0)`);
check('transfer: moved once (total stock unchanged, 2 movement rows)', delta(c0, c1, 'moves') === 2 && q0 === q1, [c0, c1, q0, q1]); await verify('transfer');

// 4. batch adjustment
const bid = await ev(`Object.values(__app.S.batches).find(b=>b.qty>50).id`); const bq0 = await ev(`__app.S.batches['${bid}'].qty`); c0 = await counts();
await ev(`(()=>{const a=document.createElement('button');a.dataset.a='adj-batch';a.dataset.id='${bid}';document.body.appendChild(a);a.click();a.remove()})()`); await sleep(300);
await setv('[name=q]', '3'); await setv('[name=note]', 'test'); await burst('#ab'); await sleep(600); c1 = await counts(); const bq1 = await ev(`__app.S.batches['${bid}'].qty`);
check('adjustment: deducted once', bq0 - bq1 === 3 && delta(c0, c1, 'moves') === 1, [bq0, bq1, c0, c1]); await verify('adjustment');

// 5. purchase
await ev(`(()=>{const a=document.createElement('button');a.dataset.a='buy-this';a.dataset.id='${pid}';document.body.appendChild(a);a.click();a.remove()})()`); await sleep(500);
await setv('[data-pf="cost"]', '100'); await setv('[data-pf="expiry"]', '2030-01-01'); await sleep(200); c0 = await counts(); const pq0 = await ev(`Object.values(__app.S.batches).filter(b=>b.productId==='${pid}').reduce((a,b)=>a+b.qty,0)`);
await burst('[data-a="save-purchase"]'); await sleep(700); c1 = await counts(); const pq1 = await ev(`Object.values(__app.S.batches).filter(b=>b.productId==='${pid}').reduce((a,b)=>a+b.qty,0)`);
const unitsPer = await ev(`__app.S.products['${pid}'].unitsPerPack`);
check('purchase: received once', delta(c0, c1, 'purchases') === 1 && pq1 - pq0 === unitsPer, [c0, c1, pq0, pq1, unitsPer]); await verify('purchase');

// 6. supplier payment
const puid = await ev(`(Object.values(__app.S.purchases).find(p=>p.total>p.paid)||{}).id||''`);
if (puid) { const paid0 = await ev(`__app.S.purchases['${puid}'].paid`);
  await ev(`(()=>{const a=document.createElement('button');a.dataset.a='pay-supplier';a.dataset.id='${puid}';document.body.appendChild(a);a.click();a.remove()})()`); await sleep(300);
  await setv('[name=amt]', '1'); await burst('#ps'); await sleep(600); const paid1 = await ev(`__app.S.purchases['${puid}'].paid`);
  check('supplier payment: applied once', paid1 - paid0 === 100, [paid0, paid1]); await verify('supplier payment'); } else results.push('SKIP supplier payment (no unpaid purchase in demo)');

// 7. stocktake approval
await go('#/stocktake'); await sleep(300); c0 = await counts();
await ev(`(()=>{const i=document.querySelector('[data-count]'); i.value=String(Number(i.value)+7); i.dispatchEvent(new Event('input',{bubbles:true}))})()`);
await click('[data-a="review-take"]'); await sleep(300); await burst('#ts'); await sleep(700); c1 = await counts();
check('stocktake: approved once', delta(c0, c1, 'stocktakes') === 1 && delta(c0, c1, 'moves') === 1, [c0, c1]); await verify('stocktake');

// 8. bag settlement
await go('#/bag'); await sleep(300); c0 = await counts();
await burst('[data-a="settle"]'); await sleep(700); c1 = await counts();
check('settlement: once', delta(c0, c1, 'settlements') === 1, [c0, c1]); await verify('settlement');

// 9. raw concurrency: 5 simultaneous tx calls on the same batch must serialize, never lose updates
const bq2 = await ev(`__app.S.batches['${bid}'].qty`);
await ev(`Promise.allSettled([1,2,3,4,5].map(()=>__app.tx(d=>__app.L.adjustBatch(d,{batchId:'${bid}',delta:-1,reason:'race'}))))`);
const bq3 = await ev(`__app.S.batches['${bid}'].qty`);
check('queue: 5 concurrent adjustments all counted', bq2 - bq3 === 5, [bq2, bq3]); await verify('queue');

check('no console errors', logs.length === 0, logs);
console.log(results.join('\n')); console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
chrome.kill(); srv.close(); process.exit(failed ? 1 : 0);
