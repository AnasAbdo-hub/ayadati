// Drives headless Chrome over CDP: loads the demo app, exercises flows, takes phone-size screenshots.
import { spawn } from 'node:child_process';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const root = path.resolve(new URL('..', import.meta.url).pathname);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const srv = http.createServer((q, r) => { let p = q.url.split('?')[0]; if (p === '/') p = '/index.html'; const f = path.join(root, p); if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(8777);
const prof = fs.mkdtempSync('/tmp/prof-');
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9333', '--user-data-dir=' + prof, '--window-size=390,844', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let tabs; for (let i = 0; i < 50; i++) { try { tabs = await (await fetch('http://127.0.0.1:9333/json')).json(); if (tabs.length) break; } catch { } await sleep(200); }
const ws = new WebSocket(tabs.find(t => t.type === 'page').webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
let id = 0; const pending = {}; const logs = [];
ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pending[d.id]) { pending[d.id](d); delete pending[d.id]; } else if (d.method === 'Runtime.exceptionThrown') logs.push('EXC ' + JSON.stringify(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text)); else if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') logs.push('ERR ' + d.params.args.map(a => a.value || a.description).join(' ')); };
const send = (method, params = {}) => new Promise(r => { const i = ++id; pending[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception?.description)); return r.result.result.value; };
await send('Runtime.enable'); await send('Page.enable');
const W = Number(process.env.W || 390), H = 844;
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: true });
const go = async hash => { await ev(`location.hash='${hash}'`); await sleep(400); };
const shot = async name => { const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); fs.writeFileSync(`/downloads/shots/${name}.png`, Buffer.from(r.result.data, 'base64')); };
const full = async name => { const h = await ev('document.documentElement.scrollHeight'); await send('Emulation.setDeviceMetricsOverride', { width: W, height: Math.min(h, 2400), deviceScaleFactor: 2, mobile: true }); await sleep(200); await shot(name); await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: true }); };
const click = sel => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) throw new Error('no ${sel}'); e.click(); return true})()`);
const setv = (sel, v) => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
const text = sel => ev(`document.querySelector(${JSON.stringify(sel)})?.innerText`);

await send('Page.navigate', { url: 'http://localhost:8777/index.html?demo=1' }); await sleep(2500);
const out = {};
await go('#/home'); await full('01-home');
await go('#/sell'); await sleep(200); await full('02-sell-empty');
// real sale flow: add product, switch unit to base, 25ml, credit with customer
await click('[data-a="add"]'); await sleep(200);
out.cartHtml = (await text('.cartline')).slice(0, 80);
await click('[data-a="unit"][data-u="base"]'); await sleep(150); await setv('[data-f="n"]', '25'); await sleep(100);
await click('[data-a="mode"][data-v="credit"]'); await sleep(150);
await ev(`(()=>{const s=document.querySelector('[data-f="cust"]'); s.value=s.options[1].value; s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
await setv('[data-f="paid"]', '10'); await sleep(150);
out.total = await text('#tot'); out.due = await text('#dueRow');
await full('03-sell-cart');
await click('[data-a="checkout"]'); await sleep(500); out.receipt = await text('.sheet'); await shot('04-sale-done');
await click('[data-a="close"]'); await sleep(200);
out.afterStock = await ev(`JSON.stringify(Object.values(__app.S.batches).filter(b=>b.openQty>0).map(b=>[b.qty,b.openQty,b.openedAt]))`);
out.invariants = await ev(`JSON.stringify(__app.L.checkInvariants(__app.S))`);
for (const [h, n] of [['#/home', '05-home-after'], ['#/debts', '06-debts'], ['#/stock', '07-stock'], ['#/more', '08-more'], ['#/alerts', '09-alerts'], ['#/reports', '10-reports'], ['#/bag', '11-bag'], ['#/purchase', '12-purchase'], ['#/backup', '13-backup'], ['#/settings', '14-settings'], ['#/stocktake', '15-stocktake'], ['#/product-edit/new', '16-product-new']]) { await go(h); await full(n); }
await go('#/debts'); const cid = await ev(`Object.values(__app.S.customers)[0].id`); await go('#/customer/' + cid); await full('17-customer');
const pid = await ev(`Object.values(__app.S.products)[0].id`); await go('#/product/' + pid); await full('18-product');
// backup export/import round trip in-page
out.roundtrip = await ev(`(()=>{const {L,S}=__app; const j=JSON.parse(JSON.stringify(L.exportData(S,'x'))); const st=L.validateImport(j); return Object.keys(st.sales).length+'/'+Object.keys(S.sales).length})()`);
// PIN
await ev(`(async()=>{const salt='s';const b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(salt+':1234'));const h=[...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join('');await __app.saveSettings({pinOn:true,pinSalt:salt,pinHash:h});})()`);
await send('Page.reload'); await sleep(2000); await shot('19-lock');
await ev(`(()=>{document.querySelector('#lockIn').value='9999';document.querySelector('#lockGo').click()})()`); await sleep(400); out.wrongPin = await text('#lockMsg');
await ev(`(()=>{document.querySelector('#lockIn').value='1234';document.querySelector('#lockGo').click()})()`); await sleep(500); out.unlocked = !(await ev(`!!document.querySelector('.lock')`));
out.logs = logs;
console.log(JSON.stringify(out, null, 1));
chrome.kill(); srv.close(); process.exit(0);
