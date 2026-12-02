// Drives headless Chrome over CDP: loads the demo app, exercises flows, takes phone-size screenshots.
import { spawn } from 'node:child_process';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
let root = process.env.OLD_ROOT; const NEW_ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const srv = http.createServer((q, r) => { let p = q.url.split('?')[0]; if (p === '/') p = '/index.html'; const f = path.join(root, p); if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(8779);
const prof = fs.mkdtempSync('/tmp/prof-');
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9335', '--user-data-dir=' + prof, '--window-size=390,844', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let tabs; for (let i = 0; i < 50; i++) { try { tabs = await (await fetch('http://127.0.0.1:9335/json')).json(); if (tabs.length) break; } catch { } await sleep(200); }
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



// Service worker update: a phone that already cached the OLD version must pick up the NEW one.
const jsOf = f => ev(`fetch('${f}').then(r=>r.text())`);
const nav = async u => { await send('Page.navigate', { url: u }); await sleep(3000); };
await nav('http://localhost:8779/index.html');
await ev(`navigator.serviceWorker.ready.then(()=>1)`); await sleep(500);
const before = { keys: await ev(`caches.keys().then(k=>JSON.stringify(k))`), hasLock: (await jsOf('app.js')).includes('let busy') };
root = NEW_ROOT;                                   // "deploy" the fix
await nav('http://localhost:8779/index.html');     // phone opens the app: old code runs, new SW installs in background
await sleep(1500);
const mid = { keys: await ev(`caches.keys().then(k=>JSON.stringify(k))`) };
await nav('http://localhost:8779/index.html');     // next open: new code
const after = { keys: await ev(`caches.keys().then(k=>JSON.stringify(k))`), hasLock: (await jsOf('app.js')).includes('let busy'), running: await ev(`typeof __app!=='undefined' && !!document.querySelector('script[src*=app]')`) };
const ok = before.keys === '["v1"]' && !before.hasLock && after.keys === '["v2"]' && after.hasLock;
console.log(JSON.stringify({ before, mid, after }), ok ? 'SW UPDATE OK' : 'SW UPDATE FAILED', JSON.stringify(logs));
chrome.kill(); srv.close(); process.exit(ok ? 0 : 1);
