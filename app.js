import * as L from './logic.js';
import * as DB from './db.js';

const { toPi, toInt, fmtMoney: M, fmtQty, AppError } = L;
const params = new URLSearchParams(location.search);
const DEMO = params.has('demo');
let db, S, ctx;
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nowLocal = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString();
const today = () => L.dayOf(nowLocal());
const fmtDate = s => s ? s.slice(0, 10).split('-').reverse().join('/') : '';
const fmtTime = ts => ts.slice(11, 16);
const V = pi => `${M(pi)} <small style="font-size:12px;font-weight:600">ج.م</small>`;
const money = pi => `<span class="num">${M(pi)}</span>`;
const KIND = { client: 'عميل', breeder: 'مربي' };
const LOCN = { clinic: 'العيادة', bag: 'الشنطة' };

// ---------- actions ----------
// Every write goes through one queue: the next draft is built only after the previous commit is applied to memory,
// so two quick taps can never read the same stale stock.
let txQ = Promise.resolve();
function tx(fn) {
  const run = async () => { const d = L.draft(ctx); const result = fn(d); const ops = d.ops(); await DB.commit(db, ops); L.applyOps(S, ops); return result; };
  const p = txQ.then(run, run); txQ = p.catch(() => {}); return p;
}
async function saveSettings(patch) { S.settings = { ...S.settings, ...patch }; await DB.commit(db, [], S.settings); }
function toast(msg, bad) { const t = $('#toast'); t.textContent = msg; t.className = 'show' + (bad ? ' bad' : ''); clearTimeout(toast.t); toast.t = setTimeout(() => t.className = '', bad ? 4200 : 2200); }
// One action at a time: a second tap while one is running is ignored (no duplicate sale, payment, transfer...).
let busy = false;
async function guard(fn) {
  if (busy) return undefined;
  busy = true; document.body.classList.add('busy');
  try { return await fn(); } catch (e) { if (e instanceof AppError) toast(e.message, true); else { console.error(e); toast('حصل خطأ غير متوقع: ' + (e.message || e), true); } return undefined; }
  finally { busy = false; document.body.classList.remove('busy'); }
}

// ---------- sheet ----------
function sheet(html, onMount) {
  const root = $('#sheet-root'); root.innerHTML = `<div class="back"><div class="sheet">${html}</div></div>`;
  root.firstChild.addEventListener('click', e => { if (e.target === root.firstChild) closeSheet(); });
  onMount && onMount(root.querySelector('.sheet'));
}
const closeSheet = () => { $('#sheet-root').innerHTML = ''; };
const val = (root, name) => root.querySelector(`[name="${name}"]`)?.value ?? '';

// ---------- UI pieces ----------
const ICON = {
  home: '<path d="M3 11l9-8 9 8v9a1 1 0 01-1 1h-5v-6H9v6H4a1 1 0 01-1-1z"/>',
  sell: '<path d="M12 5v14M5 12h14"/>',
  debt: '<path d="M4 7h16v12H4zM4 7l2-3h12l2 3M9 13h6"/>',
  stock: '<path d="M3 8l9-5 9 5v8l-9 5-9-5zM3 8l9 5 9-5M12 13v8"/>',
  more: '<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>',
};
const isDesk = () => typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(min-width: 900px)').matches;
function shell(title, body, { back, actions = '', tab } = {}) {
  const tabs = [['home', '#/home', 'الرئيسية'], ['debt', '#/debts', 'الديون'], ['sell', '#/sell', 'بيع'], ['stock', '#/stock', 'المخزون'], ['more', '#/more', 'المزيد']];
  // Laptop layout: a side rail instead of the bottom bar. Hidden on phones; style.css switches them at 900px.
  const side = [['home', '#/home', 'الرئيسية'], ['sell', '#/sell', 'بيع جديد'], ['stock', '#/stock', 'المخزون'], ['categories', '#/categories', 'الأصناف بالتصنيف'], ['debt', '#/debts', 'الديون'], ['more', '#/more', 'المزيد']];
  return `<header class="top">${back ? `<button class="back" data-a="back" aria-label="رجوع">→</button>` : ''}<h1>${esc(title)}</h1>${actions}</header>
  <div class="wrap"><nav class="side" aria-label="أقسام">${side.map(([k, h, l]) => `<a href="${h}" class="${tab === k ? 'on' : ''}">${l}</a>`).join('')}</nav>
  <main>${body}</main></div>
  <nav class="tabs"><div class="in">${tabs.map(([k, h, l]) => k === 'sell'
    ? `<a href="${h}" class="sell-tab"><span class="c"><svg viewBox="0 0 24 24">${ICON[k]}</svg></span><b>${l}</b></a>`
    : `<a href="${h}" class="${tab === k ? 'on' : ''}"><svg viewBox="0 0 24 24">${ICON[k]}</svg>${l}</a>`).join('')}</div></nav>`;
}
const stockBadges = (p, loc) => {
  const t = today(); let h = '';
  const bs = Object.values(S.batches).filter(b => b.productId === p.id && b.location === loc && b.qty > 0);
  if (bs.some(b => L.batchStatus(p, b, t).sealedExpired)) h += '<span class="badge red">منتهي</span> ';
  else if (bs.some(b => b.expiry && L.daysBetween(t, b.expiry) <= 90)) h += '<span class="badge amb">قرب ينتهي</span> ';
  if (bs.some(b => L.batchStatus(p, b, t).openExpired)) h += '<span class="badge red">مفتوحة منتهية</span> ';
  return h;
};
const productOptions = (sel) => Object.values(S.products).filter(p => !p.archived).sort((a, b) => a.name.localeCompare(b.name, 'ar')).map(p => `<option value="${p.id}" ${p.id === sel ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
const custOptions = (sel, blank = 'اختر العميل') => `<option value="">${blank}</option>` + Object.values(S.customers).sort((a, b) => a.name.localeCompare(b.name, 'ar')).map(c => `<option value="${c.id}" ${c.id === sel ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
const dateStr = d => d ? fmtDate(d) : 'بدون';

// ---------- state for flows ----------
let cart = { location: 'clinic', customerId: '', lines: [], mode: 'cash', paid: '' };
let pcart = { supplier: '', date: '', lines: [], paid: '' };
let stockLoc = 'clinic', stockQ = '', pickQ = '', sellCat = '', catSel = '', period = 'today', takeLoc = 'clinic';
let pendingList = null;

// ---------- bulk product entry ----------
let bulk = { rows: [] };
const bulkEmptyRow = () => ({ name: '', category: '', packUnit: 'علبة', baseUnit: 'وحدة', upp: '1', pricePack: '', priceBase: '', openedDays: '', minPacks: '' });
const BULK_COLS = [
  ['name', 'اسم المنتج', 'name'], ['category', 'التصنيف', 'cat'], ['packUnit', 'العبوة', 'unit'], ['baseUnit', 'الوحدة', 'unit'],
  ['upp', 'وحدات العبوة', 'n'], ['pricePack', 'سعر العبوة', 'n'], ['priceBase', 'سعر الوحدة', 'n'],
  ['openedDays', 'بعد الفتح', 'n'], ['minPacks', 'حد أدنى', 'n'],
];
const bulkRowHtml = i => {
  const r = bulk.rows[i];
  const cells = BULK_COLS.map(([f, , cls]) => `<td class="${cls}"><input data-bf="${f}" data-r="${i}" ${f === 'name' ? 'list="prodnames"' : ''} value="${esc(r[f] ?? '')}" ${cls === 'n' ? 'inputmode="numeric" class="num-in"' : ''}></td>`).join('');
  return `<tr data-tr="${i}">${cells}<td class="st" data-st="${i}"></td><td class="x"><button class="btn sm ghost" data-a="bulk-clear" data-r="${i}" aria-label="مسح الصف">✕</button></td></tr>`;
};
function bulkStatus(i) {
  const td = document.querySelector(`[data-st="${i}"]`); if (!td) return;
  const name = String(bulk.rows[i].name || '').trim();
  td.textContent = ''; td.className = 'st';
  if (!name) return;
  const dup = L.findProductByName(S.products, name);
  if (dup) { td.textContent = 'موجود: ' + dup.name; td.classList.add('dup'); return; }
  const near = L.searchProducts(S.products, name, 1)[0];
  if (near) { td.textContent = 'قريب من: ' + near.name; td.classList.add('near'); }
}
function bulkGrow(n = 1) {
  const tb = $('#bulkRows'); if (!tb) return;
  for (let k = 0; k < n; k++) { bulk.rows.push(bulkEmptyRow()); tb.insertAdjacentHTML('beforeend', bulkRowHtml(bulk.rows.length - 1)); }
}
function renderNameHits(q) {
  const box = $('#namehits'); if (!box) return;
  const hits = L.searchProducts(S.products, q, 5);
  box.innerHTML = hits.length ? `<div class="hint">موجود عندك بالفعل — دوس عليه تعدّله بدل ما تعمل جديد:</div>` + hits.map(x => `<button type="button" data-a="open-product" data-id="${x.id}">${esc(x.name)}<span class="hint"> ${esc(x.packUnit)}${x.unitsPerPack > 1 ? ' = ' + x.unitsPerPack + ' ' + esc(x.baseUnit) : ''}</span></button>`).join('') : '';
}

// ---------- screens ----------
const screens = {};

screens.home = () => {
  const t = today(); const s = L.summary(S, t, L.addDays(t, 1));
  const al = L.alerts(S, t); const nAl = al.expired.length + al.soon.length + al.openExpired.length + al.low.length;
  const debt = L.debtors(S).reduce((a, x) => a + (x.balance > 0 ? x.balance : 0), 0);
  const recent = Object.values(S.sales).filter(x => L.dayOf(x.ts) === t).sort((a, b) => b.ts.localeCompare(a.ts)).slice(0, 8);
  const lastB = S.settings.lastBackup; const bdays = lastB ? L.daysBetween(L.dayOf(lastB), t) : null;
  const hasData = Object.keys(S.products).length;
  return shell('عيادتي', `
    ${DEMO ? '<div class="warn">وضع التجربة: البيانات دي تجريبية ومنفصلة تمامًا عن بيانات شغلك.</div>' : ''}
    ${!hasData ? `<div class="card"><h2>ابدأ من هنا</h2><p class="hint">التطبيق فاضي. ابدأ بتسجيل منتجاتك ثم فاتورة شراء لتدخل أول مخزون.</p><div class="form"><a class="btn" href="#/products-bulk" style="text-decoration:none;text-align:center">+ إضافة كل منتجات الرف دفعة واحدة</a><a class="btn sec" href="#/product-edit/new" style="text-decoration:none;text-align:center">+ إضافة منتج واحد</a><a class="btn sec" href="#/purchase" style="text-decoration:none;text-align:center">تسجيل فاتورة شراء</a></div></div>` : ''}
    ${bdays === null || bdays >= 7 ? `<a href="#/backup" class="warn" style="text-decoration:none;display:block">${bdays === null ? 'لسه ما عملتش نسخة احتياطية. بياناتك على الموبايل بس.' : `آخر نسخة احتياطية من ${bdays} يوم.`} اضغط هنا لعمل نسخة.</a>` : ''}
    <div class="grid2">
      <div class="stat g"><div class="l">مبيعات اليوم (${s.count})</div><div class="v">${V(s.total)}</div></div>
      <div class="stat"><div class="l">نقدية داخلة اليوم</div><div class="v">${V(s.cashDrawer)}</div></div>
      <div class="stat"><div class="l">بيع آجل اليوم</div><div class="v">${V(s.credit)}</div></div>
      <div class="stat"><div class="l">تحصيل اليوم</div><div class="v">${V(s.collections)}</div></div>
    </div>
    <a href="#/debts" class="stat red" style="text-decoration:none;color:inherit"><div class="l">إجمالي الديون عند العملاء</div><div class="v">${V(debt)}</div></a>
    ${nAl ? `<a href="#/alerts" class="card" style="text-decoration:none;color:inherit"><div class="row sp"><div><b>تنبيهات المخزون</b><div class="s hint">${al.expired.length} منتهي · ${al.soon.length} قرب ينتهي · ${al.openExpired.length} مفتوحة منتهية · ${al.low.length} ناقص</div></div><span class="badge red">${nAl}</span></div></a>` : ''}
    <div class="grid2"><a class="btn" href="#/sell" style="text-decoration:none;text-align:center">بيع جديد</a><button class="btn sec" data-a="quick-collect">تحصيل</button></div>
    <div class="card"><h2>آخر عمليات اليوم</h2>${recent.length ? `<div class="list">${recent.map(x => `<button class="item" data-a="sale" data-id="${x.id}"><div class="grow"><div class="t">${x.voided ? '<s>' : ''}${esc(x.customerId ? S.customers[x.customerId]?.name : 'بيع نقدي')}${x.voided ? '</s> <span class="badge red">ملغي</span>' : ''}</div><div class="s">${fmtTime(x.ts)} · ${LOCN[x.location]} · ${x.lines.length} صنف${x.debt ? ` · آجل ${M(x.debt)}` : ''}</div></div>${money(x.total)}</button>`).join('')}</div>` : '<div class="empty">لسه مفيش مبيعات النهارده</div>'}</div>`, { tab: 'home' });
};

screens.sell = () => {
  const loc = cart.location;
  const t = today();
  const qn = pickQ.trim().toLowerCase();
  const prods = Object.values(S.products).filter(p => !p.archived && L.sellableOf(S, p.id, loc, t) > 0 && (!sellCat || (p.category || '') === sellCat) && (!qn || p.name.toLowerCase().includes(qn))).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  const sellCats = L.categoryCounts(Object.values(S.products).filter(p => L.sellableOf(S, p.id, loc, t) > 0)).filter(c => c.category !== 'بدون تصنيف');
  const lines = cart.lines.map((l, i) => {
    const p = S.products[l.productId]; const av = L.sellableOf(S, p.id, loc, t);
    return `<div class="cartline" data-i="${i}"><div class="row sp"><b>${esc(p.name)}</b><button class="btn sm ghost" data-a="rm-line" data-i="${i}">حذف</button></div>
    <div class="hint">المتاح: ${fmtQty(p, av)}</div>
    <div class="row"><div class="seg grow"><button class="${l.unit === 'pack' ? 'on' : ''}" data-a="unit" data-i="${i}" data-u="pack">${esc(p.packUnit)}</button>${p.unitsPerPack > 1 ? `<button class="${l.unit === 'base' ? 'on' : ''}" data-a="unit" data-i="${i}" data-u="base">${esc(p.baseUnit)}</button>` : ''}</div></div>
    <div class="row"><div class="stepper"><button data-a="dec" data-i="${i}">−</button><input inputmode="numeric" class="num-in" data-f="n" data-i="${i}" value="${esc(l.n)}"><button data-a="inc" data-i="${i}">+</button></div>
    <label class="f grow" style="font-size:12px">سعر الوحدة<input inputmode="decimal" class="num-in" data-f="price" data-i="${i}" value="${esc(l.price)}"></label></div>
    <div class="row sp"><span class="hint">إجمالي السطر</span><span class="num" data-line-total="${i}"></span></div></div>`;
  }).join('');
  const body = `
    <div class="seg"><button class="${loc === 'clinic' ? 'on' : ''}" data-a="cart-loc" data-v="clinic">بيع من العيادة</button><button class="${loc === 'bag' ? 'on' : ''}" data-a="cart-loc" data-v="bag">بيع من الشنطة (ميداني)</button></div>
    <div class="card"><h2>السلة</h2>${lines || '<div class="empty">اختر منتجات من القائمة تحت</div>'}</div>
    ${cart.lines.length ? `<div class="card form"><div class="seg"><button class="${cart.mode === 'cash' ? 'on' : ''}" data-a="mode" data-v="cash">نقدي</button><button class="${cart.mode === 'credit' ? 'on' : ''}" data-a="mode" data-v="credit">آجل / جزئي</button></div>
      ${cart.mode === 'credit' || cart.customerId ? `<label class="f">العميل<select data-f="cust">${custOptions(cart.customerId)}</select></label><button class="btn sm sec" data-a="new-cust-sell" style="width:auto">+ عميل جديد</button>` : `<button class="btn sm ghost" data-a="pick-cust" style="width:auto">ربط البيع بعميل (اختياري)</button>`}
      ${cart.mode === 'credit' ? `<label class="f">المدفوع دلوقتي (اتركه فاضي = لا شيء)<input inputmode="decimal" class="num-in" data-f="paid" value="${esc(cart.paid)}" placeholder="0"></label>` : ''}</div>
    <div class="sumbar"><div class="row sp"><span>الإجمالي</span><b class="num" id="tot" style="font-size:22px"></b></div><div class="row sp hint" id="dueRow"></div><button class="btn" data-a="checkout" style="margin-top:8px">تأكيد البيع</button></div>` : ''}
    <div class="card"><h2>المنتجات المتاحة في ${LOCN[loc]}</h2><input data-f="pick" placeholder="ابحث باسم المنتج" value="${esc(pickQ)}" style="margin-bottom:6px">
      ${sellCats.length ? `<div class="chips" style="margin-bottom:8px"><button class="chip ${!sellCat ? 'on' : ''}" data-a="sell-cat" data-v="">الكل</button>${sellCats.map(c => `<button class="chip ${sellCat === c.category ? 'on' : ''}" data-a="sell-cat" data-v="${esc(c.category)}">${esc(c.category)} <span class="cn">${c.count}</span></button>`).join('')}</div>` : ''}
      <div class="list">${prods.map(p => `<button class="item" data-a="add" data-id="${p.id}"><div class="grow"><div class="t">${esc(p.name)}</div><div class="s">${fmtQty(p, L.sellableOf(S, p.id, loc, t))} · ${M(L.unitPrice(p, 'pack'))} / ${esc(p.packUnit)}</div>${p.note ? `<div class="s note">${esc(p.note)}</div>` : ''}</div><span class="badge">+ أضف</span></button>`).join('') || '<div class="empty">مفيش منتجات متاحة للبيع</div>'}</div></div>`;
  return shell('بيع جديد', body, { tab: 'sell' });
};
function cartTotals() {
  let total = 0; const errs = [];
  cart.lines.forEach((l, i) => {
    let lt = 0; try { lt = toInt(l.n) * toPi(l.price); } catch { errs.push(i); }
    total += lt; const el = document.querySelector(`[data-line-total="${i}"]`); if (el) el.textContent = M(lt);
  });
  let paid = 0; if (cart.mode === 'credit') { try { paid = cart.paid === '' ? 0 : toPi(cart.paid); } catch { } } else paid = total;
  const tot = $('#tot'); if (tot) tot.textContent = M(total);
  const due = $('#dueRow'); if (due) due.innerHTML = cart.mode === 'credit' ? `<span>يتسجل على العميل</span><span class="num">${M(Math.max(0, total - paid))}</span>` : '';
  return { total, paid, errs };
}

screens.debts = () => {
  const q = (screens._debtQ || '').trim();
  const bal = {}; Object.values(S.customers).forEach(c => bal[c.id] = L.balanceOf(S, c.id));
  const cs = Object.values(S.customers).filter(c => !q || c.name.includes(q) || (c.phone || '').includes(q)).sort((a, b) => bal[b.id] - bal[a.id] || a.name.localeCompare(b.name, 'ar'));
  const tot = Object.values(bal).reduce((a, v) => a + (v > 0 ? v : 0), 0);
  return shell('الديون والتحصيل', `
    <div class="stat red"><div class="l">إجمالي المستحق على العملاء</div><div class="v">${V(tot)}</div></div>
    <div class="row"><input data-f="debtq" placeholder="ابحث بالاسم أو التليفون" value="${esc(q)}"><button class="btn sm" data-a="new-cust" style="white-space:nowrap">+ عميل</button></div>
    <div class="card"><div class="list">${cs.map(c => `<a class="item" href="#/customer/${c.id}" style="text-decoration:none;color:inherit"><div class="grow"><div class="t">${esc(c.name)}</div><div class="s">${KIND[c.kind] || ''}${c.phone ? ' · ' + esc(c.phone) : ''}</div></div><span class="num" style="color:${bal[c.id] > 0 ? 'var(--red)' : bal[c.id] < 0 ? 'var(--g)' : 'var(--mu)'}">${M(bal[c.id])}</span></a>`).join('') || '<div class="empty">مفيش عملاء. اضغط + عميل</div>'}</div></div>`, { tab: 'debt' });
};
screens.customer = id => {
  const c = S.customers[id]; if (!c) return screens.debts();
  const bal = L.balanceOf(S, id);
  const es = Object.values(S.ledger).filter(e => e.customerId === id).sort((a, b) => b.ts.localeCompare(a.ts));
  const T = { sale_debt: 'بيع آجل', payment: 'تحصيل', adjustment: 'تعديل رصيد', sale_void: 'إلغاء بيع', payment_void: 'إلغاء تحصيل' };
  return shell(c.name, `
    <div class="stat ${bal > 0 ? 'red' : ''}"><div class="l">${bal < 0 ? 'رصيد دائن للعميل' : 'المستحق عليه'} · ${KIND[c.kind] || ''}${c.phone ? ` · <a href="tel:${esc(c.phone)}">${esc(c.phone)}</a>` : ''}</div><div class="v">${V(Math.abs(bal))}</div></div>
    <div class="grid2"><button class="btn" data-a="collect" data-id="${id}" ${bal <= 0 ? 'disabled' : ''}>تحصيل</button><button class="btn sec" data-a="sell-to" data-id="${id}">بيع آجل</button><button class="btn ghost" data-a="adj" data-id="${id}">تعديل الرصيد</button><button class="btn ghost" data-a="edit-cust" data-id="${id}">تعديل البيانات</button></div>
    <div class="card"><h2>سجل الحركات (لا يُمسح)</h2><div class="tl">${es.map(e => `<div><div class="row sp"><b>${T[e.type]}${e.via === 'field' ? ' <span class="badge blue">ميداني</span>' : ''}${e.reversedBy ? ' <span class="badge red">ملغي</span>' : ''}</b><span class="num" style="color:${e.amount > 0 ? 'var(--red)' : 'var(--g)'}">${e.amount > 0 ? '+' : ''}${M(e.amount)}</span></div><div class="s hint">${fmtDate(e.ts)} ${fmtTime(e.ts)}${e.note ? ' · ' + esc(e.note) : ''}</div>${e.saleId ? `<button class="btn sm ghost" data-a="sale" data-id="${e.saleId}" style="margin-top:4px">عرض الفاتورة</button>` : ''}${e.type === 'payment' && !e.reversedBy ? ` <button class="btn sm ghost" data-a="rev-pay" data-id="${e.id}" style="margin-top:4px">إلغاء التحصيل</button>` : ''}</div>`).join('') || '<div class="empty">مفيش حركات</div>'}</div></div>`, { back: true, tab: 'debt' });
};

screens.stock = () => {
  const t = today(); const q = stockQ.trim().toLowerCase();
  const ps = Object.values(S.products).filter(p => !p.archived && (!q || p.name.toLowerCase().includes(q))).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  return shell('المخزون', `
    <div class="seg"><button class="${stockLoc === 'clinic' ? 'on' : ''}" data-a="stock-loc" data-v="clinic">العيادة</button><button class="${stockLoc === 'bag' ? 'on' : ''}" data-a="stock-loc" data-v="bag">الشنطة</button></div>
    <div class="row"><input data-f="stockq" placeholder="ابحث عن منتج" value="${esc(stockQ)}"><a class="btn sm" href="#/product-edit/new" style="text-decoration:none;white-space:nowrap">+ منتج</a><a class="btn sm sec" href="#/products-bulk" style="text-decoration:none;white-space:nowrap">دفعة</a></div>
    ${isDesk() ? `<div class="card"><div class="scrollx"><table class="dtable"><thead><tr><th>المنتج</th><th>التصنيف</th><th>ملاحظة الاستخدام</th><th>الرصيد</th><th>سعر العبوة</th><th>الحالة</th></tr></thead><tbody>${ps.map(p => { const q2 = L.stockOf(S, p.id, stockLoc); const st = p.status === 'hold' ? '<span class="badge red">راجع بياناته</span>' : (p.status === 'ordered' && q2 === 0 ? '<span class="badge amb">عند المورد</span>' : (q2 ? '<span class="badge">متاح</span>' : '<span class="badge">صفر</span>')); return `<tr data-a="open-row" data-id="${p.id}"><td class="nm">${esc(p.name)}</td><td>${esc(p.category || '—')}</td><td class="nt">${esc(p.note || '—')}</td><td class="c">${fmtQty(p, q2)}</td><td class="c">${p.pricePack != null ? M(p.pricePack) : '<span class="badge amb">السعر مش متسجل</span>'}</td><td class="c">${st}</td></tr>`; }).join('') || '<tr><td colspan="6"><div class="empty">مفيش منتجات. اضغط + منتج</div></td></tr>'}</tbody></table></div></div>` : `<div class="card"><div class="list">${ps.map(p => { const q2 = L.stockOf(S, p.id, stockLoc); const ord = p.status === 'ordered' && q2 === 0; const hld = p.status === 'hold'; return `<a class="item" href="#/product/${p.id}" style="text-decoration:none;color:inherit"><div class="grow"><div class="t">${esc(p.name)}${ord ? ' <span class="badge amb">عند المورد</span>' : ''}${hld ? ' <span class="badge red">راجع بياناته</span>' : ''}</div><div class="s">${stockBadges(p, stockLoc)}${p.openedDays ? `بعد الفتح ${p.openedDays} يوم` : ''}${p.category ? ' · ' + esc(p.category) : ''}</div>${p.note ? `<div class="s note">${esc(p.note)}</div>` : ''}</div><span class="num" style="color:${q2 ? 'inherit' : 'var(--mu)'}">${fmtQty(p, q2)}</span></a>`; }).join('') || '<div class="empty">مفيش منتجات. اضغط + منتج</div>'}</div></div>`}`, { tab: 'stock' });
};

// Counter screen: pick a category, see what's in it with stock and the usage note, add straight to the invoice.
screens.categories = () => {
  const t = today();
  const cs = L.categoryCounts(Object.values(S.products));
  if (!cs.length) return shell('الأصناف بالتصنيف', '<div class="card"><div class="empty">مفيش منتجات مسجلة. ابدأ من المخزون أو استورد قائمة الرف.</div></div>', { back: true, tab: 'stock' });
  const cur = cs.some(c => c.category === catSel) ? catSel : cs[0].category;
  const items = L.productsInCategory(Object.values(S.products), cur);
  return shell('الأصناف بالتصنيف', `
    <div class="chips">${cs.map(c => `<button class="chip ${c.category === cur ? 'on' : ''}" data-a="pick-cat" data-v="${esc(c.category)}">${esc(c.category)} <span class="cn">${c.count}</span></button>`).join('')}</div>
    <div class="card"><h2>${esc(cur)} <small class="hint">${items.length} صنف</small></h2><div class="list">${items.map(p => { const av = L.sellableOf(S, p.id, 'clinic', t); return `<div class="item" style="cursor:default"><div class="grow"><div class="t">${esc(p.name)}${p.status === 'ordered' && L.stockOf(S, p.id) === 0 ? ' <span class="badge amb">عند المورد</span>' : ''}</div><div class="s">${av > 0 ? 'متاح ' + fmtQty(p, av) + ' · ' + M(L.unitPrice(p, 'pack')) + ' / ' + esc(p.packUnit) : 'مفيش رصيد في العيادة'}</div>${p.note ? `<div class="s note">${esc(p.note)}</div>` : ''}</div>${av > 0 ? `<button class="btn sm" data-a="cat-add" data-id="${p.id}">أضف للفاتورة</button>` : ''}</div>`; }).join('') || '<div class="empty">مفيش أصناف في التصنيف ده</div>'}</div></div>`, { back: true, tab: 'stock' });
};
screens.product = id => {
  const p = S.products[id]; if (!p) return screens.stock(); const t = today();
  const bs = Object.values(S.batches).filter(b => b.productId === id && (b.qty > 0)).sort((a, b) => a.location.localeCompare(b.location) || (a.expiry || '9').localeCompare(b.expiry || '9'));
  const mv = Object.values(S.moves).filter(m => m.productId === id).sort((a, b) => b.ts.localeCompare(a.ts)).slice(0, 12);
  const MT = { purchase: 'شراء', sale: 'بيع', void_sale: 'إلغاء بيع', transfer_in: 'نقل (دخول)', transfer_out: 'نقل (خروج)', loss: 'شطب/تلف', stocktake: 'جرد', adjust: 'تصحيح رصيد' };
  return shell(p.name, `
    <div class="card"><div class="row sp"><div><div class="hint">العبوة: ${esc(p.packUnit)}${p.unitsPerPack > 1 ? ` = ${p.unitsPerPack} ${esc(p.baseUnit)}` : ''}</div><div class="hint">السعر: ${p.pricePack == null ? '<span class="badge amb">السعر مش متسجل — اضغط تعديل واكتبه</span>' : `${M(L.unitPrice(p, 'pack'))} / ${esc(p.packUnit)}`}${p.unitsPerPack > 1 ? ` · ${M(L.unitPrice(p, 'base'))} / ${esc(p.baseUnit)}` : ''}</div>${p.openedDays ? `<div class="hint">مدة الاستخدام بعد الفتح: ${p.openedDays} يوم</div>` : '<div class="hint">لا توجد مدة بعد الفتح لهذا المنتج</div>'}</div><a class="btn sm sec" href="#/product-edit/${id}" style="text-decoration:none">تعديل</a></div></div>
    <div class="grid2"><div class="stat"><div class="l">العيادة</div><div class="v" style="font-size:16px">${fmtQty(p, L.stockOf(S, id, 'clinic'))}</div></div><div class="stat"><div class="l">الشنطة</div><div class="v" style="font-size:16px">${fmtQty(p, L.stockOf(S, id, 'bag'))}</div></div></div>
    <div class="grid2"><button class="btn" data-a="buy-this" data-id="${id}">شراء / إدخال</button><button class="btn sec" data-a="xfer" data-id="${id}">نقل للشنطة / للعيادة</button></div>
    <button class="btn ghost" data-a="correct-stock" data-id="${id}">تصحيح الرصيد (مع سبب)</button>
    <div class="card"><h2>الدفعات</h2><div class="list">${bs.map(b => { const st = L.batchStatus(p, b, t); return `<div class="item" style="cursor:default"><div class="grow"><div class="t">${LOCN[b.location]} · ${fmtQty(p, b.qty)} ${st.sealedExpired ? '<span class="badge red">منتهية</span>' : b.expiry && L.daysBetween(t, b.expiry) <= 90 ? '<span class="badge amb">قرب تنتهي</span>' : ''}</div><div class="s">صلاحية: ${dateStr(b.expiry)}${b.batchNo ? ' · دفعة ' + esc(b.batchNo) : ''} · تكلفة العبوة ${M(b.costPerPack)}</div>${b.openQty ? `<div class="s">مفتوح: ${b.openQty} ${esc(p.baseUnit)} منذ ${fmtDate(b.openedAt)} ${st.openExpired ? '<span class="badge red">انتهت مدة الاستخدام</span>' : `· حتى ${fmtDate(st.openExpiry)}`}</div>` : ''}</div><button class="btn sm ghost" data-a="adj-batch" data-id="${b.id}">تسوية</button></div>`; }).join('') || '<div class="empty">مفيش رصيد</div>'}</div></div>
    <div class="card"><h2>آخر الحركات</h2><div class="list">${mv.map(m => `<div class="item" style="cursor:default"><div class="grow"><div class="t">${MT[m.type] || m.type} · ${LOCN[m.location]}</div><div class="s">${fmtDate(m.ts)} ${fmtTime(m.ts)}${m.reason ? ' · ' + esc(m.reason) : ''}</div></div><span class="num" style="color:${m.qty > 0 ? 'var(--g)' : 'var(--red)'}">${m.qty > 0 ? '+' : ''}${m.qty} ${esc(p.baseUnit)}</span></div>`).join('') || '<div class="empty">مفيش حركات</div>'}</div></div>`, { back: true, tab: 'stock' });
};
screens['product-edit'] = id => {
  const p = id === 'new' ? { name: '', category: '', packUnit: 'علبة', baseUnit: 'وحدة', unitsPerPack: 1, pricePack: null, priceBase: null, openedDays: null, minPacks: 0 } : S.products[id];
  const hasStock = id !== 'new' && Object.values(S.batches).some(b => b.productId === id);
  const v = x => x == null ? '' : M(x);
  return shell(id === 'new' ? 'منتج جديد' : 'تعديل المنتج', `<form class="form card" id="pf" onsubmit="return false">
    <label class="f">اسم المنتج<input name="name" value="${esc(p.name)}" required autocomplete="off"></label><div class="hits" id="namehits"></div>
    <label class="f">التصنيف<input name="category" value="${esc(p.category)}" list="cats" placeholder="اختر من القايمة أو اكتب"></label>
    <datalist id="cats">${L.CATEGORIES.map(c => `<option value="${esc(c)}"></option>`).join('')}</datalist>
    <div class="chips" style="margin:-4px 0 10px">${L.CATEGORIES.map(c => `<button type="button" class="chip ${p.category === c ? 'on' : ''}" data-a="set-cat" data-v="${esc(c)}">${esc(c)}</button>`).join('')}</div>
    <label class="f">ملاحظة الاستخدام (بتظهر لك وانت بتختار الصنف)<textarea name="note" rows="2" placeholder="مثال: للالتهابات التنفسية — 1 مل لكل 10 كجم">${esc(p.note || '')}</textarea></label>
    <label class="f">حالة الصنف<select name="status"><option value="" ${p.status !== 'ordered' ? 'selected' : ''}>في إيدي</option><option value="ordered" ${p.status === 'ordered' ? 'selected' : ''}>مدفوع عند المورد ولسه مستلمتوش</option><option value="hold" ${p.status === 'hold' ? 'selected' : ''}>عليه علامة مراجعة</option></select></label>
    <div class="grid2"><label class="f">اسم العبوة<input name="packUnit" value="${esc(p.packUnit)}"></label><label class="f">اسم الوحدة الصغرى<input name="baseUnit" value="${esc(p.baseUnit)}"></label></div>
    <label class="f">عدد الوحدات في العبوة<input name="upp" inputmode="numeric" class="num-in" value="${p.unitsPerPack}"></label>
    <div class="hint">مثال: زجاجة 100 مل → 100. علبة 10 أقراص → 10. لو بتبيع العبوة بس اكتب 1.${hasStock ? ' الرصيد محفوظ بالوحدة الصغرى (مل/جرام/وحدة)، فلو غيّرت الرقم الرصيد نفسه ما بيتغيرش، بس عدد العبوات بيتحسب من جديد.' : ''}</div>
    <div class="grid2"><label class="f">سعر بيع العبوة<input name="pricePack" inputmode="decimal" class="num-in" value="${v(p.pricePack)}"></label><label class="f">سعر بيع الوحدة الصغرى<input name="priceBase" inputmode="decimal" class="num-in" value="${v(p.priceBase)}"></label></div>
    <label class="f">مدة الاستخدام بعد فتح العبوة بالأيام (اتركها فاضية لو المنتج مالوش مدة)<input name="openedDays" inputmode="numeric" class="num-in" value="${p.openedDays ?? ''}" placeholder="مثال: 28"></label>
    <label class="f">تنبيه لما رصيد العيادة يقل عن (عبوات)<input name="minPacks" inputmode="numeric" class="num-in" value="${p.minPacks || ''}" placeholder="0 = بدون تنبيه"></label>
    <button class="btn" data-a="save-product" data-id="${id}">حفظ</button>${id !== 'new' ? `<button class="btn ghost" data-a="archive-product" data-id="${id}">${p.archived ? 'استرجاع المنتج' : 'إخفاء المنتج (يفضل في السجل)'}</button>` : ''}</form>`, { back: true, tab: 'stock' });
};

screens['products-bulk'] = () => {
  if (!bulk.rows.length) bulk.rows = Array.from({ length: 8 }, bulkEmptyRow);
  const names = Object.values(S.products).filter(p => !p.archived).map(p => p.name);
  return shell('إضافة منتجات دفعة', `
    <div class="warn"><b>صفوف × أعمدة.</b> اكتب كل منتج في صف. الصفوف الفاضية بتتخطى. لو الاسم موجود عندك، التطبيق بيقوله لك في عمود «الحالة» والصف بيتخطى مش بيتضاف تاني.</div>
    <datalist id="prodnames">${names.map(n => `<option value="${esc(n)}"></option>`).join('')}</datalist>
    <div class="card"><div class="scrollx"><table class="bulk"><thead><tr>${BULK_COLS.map(([, label]) => `<th>${label}</th>`).join('')}<th>الحالة</th><th></th></tr></thead><tbody id="bulkRows">${bulk.rows.map((_, i) => bulkRowHtml(i)).join('')}</tbody></table></div>
      <div class="row" style="margin-top:10px;gap:8px"><button class="btn sm sec" data-a="bulk-add" data-n="5">＋ 5 صفوف</button><span class="hint">عندك ${names.length} منتج مسجّل بالفعل</span></div>
    </div>
    <div class="sumbar"><button class="btn" data-a="bulk-save">حفظ الكل</button><div class="hint" style="margin-top:6px">لو في صف فيه خطأ، مفيش حاجة بتتحفظ خالص لحد ما تصححه.</div></div>`, { back: true, tab: 'stock' });
};
// Import a shelf list (JSON): products plus one opening-stock purchase. Nothing that already exists is overwritten.
screens['import-list'] = () => shell('استيراد قائمة أصناف', `
  <div class="card"><h2>الملف</h2>
    <div class="hint">اختار ملف <b>JSON</b> فيه قائمة الأصناف (اسم، تصنيف، عبوة، وحدة، عدد الوحدات، الكمية، سعر العبوة، ملاحظة). الأسماء اللي عندك بالفعل بتتخطى ومش بتتكتب فوقها، والكميات بتدخل كرصيد افتتاحي بسعر الشراء اللي في الملف.</div>
    <input type="file" id="listFile" accept="application/json,.json"><button class="btn ghost" data-a="pick-list" style="margin-top:8px">اختيار الملف ومراجعته</button></div>
  <div id="listPrev"></div>`, { back: true, tab: 'more' });
screens.more = () => shell('المزيد', `<div class="menu">
  <a href="#/categories">الأصناف بالتصنيف<small>حد جاي شاك في حاجة؟ اختار التصنيف</small></a>
  <a href="#/import-list">استيراد قائمة أصناف<small>من ملف بدل ما تكتبهم بإيدك</small></a>
  <a href="#/products-bulk">إضافة منتجات دفعة<small>صفوف وأعمدة</small></a>
  <a href="#/purchase">شراء من مورد<small>فاتورة وإدخال دفعات</small></a>
  <a href="#/bag">عهدة الشنطة<small>صرف وتسوية ميداني</small></a>
  <a href="#/stocktake">جرد المخزون<small>مطابقة الفعلي بالنظام</small></a>
  <a href="#/alerts">التنبيهات<small>صلاحية ونواقص</small></a>
  <a href="#/reports">التقارير<small>مبيعات وأرباح وديون</small></a>
  <a href="#/sales">سجل المبيعات<small>مراجعة وإلغاء</small></a>
  <a href="#/backup">نسخ احتياطي<small>تصدير واسترجاع</small></a>
  <a href="#/settings">الأمان (PIN)<small>قفل التطبيق</small></a></div>`, { tab: 'more' });

screens.purchase = () => {
  const lines = pcart.lines.map((l, i) => { const p = S.products[l.productId]; return `<div class="cartline"><div class="row sp"><b>${esc(p.name)}</b><button class="btn sm ghost" data-a="p-rm" data-i="${i}">حذف</button></div>
    <div class="grid2"><label class="f">عدد ${esc(p.packUnit)}<input class="num-in" inputmode="numeric" data-pf="packs" data-i="${i}" value="${esc(l.packs)}"></label>
    <label class="f">تكلفة ${esc(p.packUnit)}<input class="num-in" inputmode="decimal" data-pf="cost" data-i="${i}" value="${esc(l.cost)}"></label></div>
    <div class="grid2"><label class="f">تاريخ الصلاحية<input type="date" data-pf="expiry" data-i="${i}" value="${esc(l.expiry)}"></label><label class="f">رقم التشغيلة<input data-pf="batchNo" data-i="${i}" value="${esc(l.batchNo)}"></label></div></div>`; }).join('');
  return shell('فاتورة شراء', `<div class="card form"><label class="f">المورد<input data-pff="supplier" value="${esc(pcart.supplier)}" placeholder="اسم المورد (اختياري)"></label>
    <label class="f">تاريخ الفاتورة<input type="date" data-pff="date" value="${esc(pcart.date || today())}"></label></div>
    <div class="card"><h2>الأصناف</h2>${lines || '<div class="empty">ضيف صنف</div>'}<label class="f" style="margin-top:8px">إضافة منتج<select data-f="padd"><option value="">اختر منتج…</option>${productOptions()}</select></label><a href="#/product-edit/new" class="hint">منتج جديد مش في القايمة؟</a> · <a href="#/products-bulk" class="hint">إضافة دفعة منتجات</a></div>
    ${pcart.lines.length ? `<div class="sumbar"><div class="row sp"><span>إجمالي الفاتورة</span><b class="num" id="ptot"></b></div><label class="f" style="margin-top:8px">المدفوع للمورد الآن<input class="num-in" inputmode="decimal" data-pff="paid" value="${esc(pcart.paid)}" placeholder="اتركه فاضي = لم يُدفع شيء"></label><div class="row sp hint"><span>المتبقي للمورد</span><span class="num" id="pdue"></span></div><button class="btn" data-a="save-purchase" style="margin-top:8px">حفظ وإدخال للمخزون</button></div>` : ''}`, { back: true, tab: 'more' });
};
function purchaseTotals() {
  let tot = 0; pcart.lines.forEach(l => { try { const p = S.products[l.productId]; tot += L.mulDiv(toPi(l.cost), toInt(l.packs) * p.unitsPerPack, p.unitsPerPack); } catch { } });
  let paid = 0; try { paid = pcart.paid === '' ? 0 : toPi(pcart.paid); } catch { }
  const a = $('#ptot'); if (a) a.textContent = M(tot); const b = $('#pdue'); if (b) b.textContent = M(Math.max(0, tot - paid)); return { tot, paid };
}

screens.bag = () => {
  const t = today(); const info = L.bagSince(S);
  const ps = Object.values(S.products).filter(p => L.stockOf(S, p.id, 'bag') > 0);
  const hist = Object.values(S.settlements).sort((a, b) => b.ts.localeCompare(a.ts)).slice(0, 5);
  return shell('عهدة الشنطة', `
    <div class="card"><div class="row sp"><h2 style="margin:0">رصيد الشنطة</h2><button class="btn sm" data-a="xfer" data-id="">صرف / إرجاع</button></div><div class="list" style="margin-top:8px">${ps.map(p => `<div class="item" style="cursor:default"><div class="grow"><div class="t">${esc(p.name)}</div><div class="s">${stockBadges(p, 'bag')}</div></div><span class="num">${fmtQty(p, L.stockOf(S, p.id, 'bag'))}</span></div>`).join('') || '<div class="empty">الشنطة فاضية</div>'}</div><div class="hint" style="margin-top:6px">قيمة الشنطة بالتكلفة: ${M(L.stockValue(S, 'bag'))}</div></div>
    <div class="card form"><h2>تسوية اليوم الميداني</h2>
      <div class="row sp"><span>مبيعات نقدية من الشنطة</span>${money(info.cashSales)}</div><div class="row sp"><span>تحصيلات ميدانية</span>${money(info.collections)}</div><div class="row sp"><span>بيع آجل (مش داخل في الفلوس)</span>${money(info.creditSales)}</div>
      <div class="row sp"><b>المفروض في إيدك</b><b class="num">${M(info.expectedCash)}</b></div>
      <label class="f">الفلوس الفعلية اللي معاك<input class="num-in" inputmode="decimal" id="cashCount" placeholder="${M(info.expectedCash)}"></label><button class="btn" data-a="settle">تسجيل التسوية</button><div class="hint">التسوية بتقفل الفترة دي وتبدأ فترة جديدة. المخزون المتبقي بيفضل في الشنطة لحد ما ترجعه للعيادة.</div></div>
    ${hist.length ? `<div class="card"><h2>آخر التسويات</h2><div class="list">${hist.map(h => `<div class="item" style="cursor:default"><div class="grow"><div class="t">${fmtDate(h.ts)} ${fmtTime(h.ts)}</div><div class="s">متوقع ${M(h.expectedCash)} · فعلي ${M(h.countedCash)}</div></div><span class="num" style="color:${h.diff < 0 ? 'var(--red)' : h.diff > 0 ? 'var(--g)' : 'inherit'}">${h.diff > 0 ? '+' : ''}${M(h.diff)}</span></div>`).join('')}</div></div>` : ''}`, { back: true, tab: 'more' });
};

screens.stocktake = () => {
  const t = today();
  const bs = Object.values(S.batches).filter(b => b.location === takeLoc && b.qty > 0).sort((a, b) => S.products[a.productId].name.localeCompare(S.products[b.productId].name, 'ar'));
  return shell('جرد المخزون', `<div class="seg"><button class="${takeLoc === 'clinic' ? 'on' : ''}" data-a="take-loc" data-v="clinic">العيادة</button><button class="${takeLoc === 'bag' ? 'on' : ''}" data-a="take-loc" data-v="bag">الشنطة</button></div>
    <div class="hint">اكتب الكمية الفعلية بالوحدة الصغرى لكل دفعة. اللي مش هتغيره هيفضل زي ما هو. هتشوف الفروقات قبل الحفظ.</div>
    <div class="card"><div class="list">${bs.map(b => { const p = S.products[b.productId]; return `<div class="item" style="cursor:default"><div class="grow"><div class="t">${esc(p.name)}</div><div class="s">صلاحية ${dateStr(b.expiry)} · بالنظام ${fmtQty(p, b.qty)}</div></div><div class="row" style="width:120px"><input class="num-in" inputmode="numeric" data-count="${b.id}" value="${b.qty}"><span class="hint">${esc(p.baseUnit)}</span></div></div>`; }).join('') || '<div class="empty">مفيش رصيد للجرد</div>'}</div></div>
    ${bs.length ? '<button class="btn" data-a="review-take">مراجعة الفروقات</button>' : ''}`, { back: true, tab: 'more' });
};

screens.alerts = () => {
  const t = today(); const a = L.alerts(S, t);
  const row = (b, extra) => { const p = S.products[b.productId]; return `<a class="item" href="#/product/${p.id}" style="text-decoration:none;color:inherit"><div class="grow"><div class="t">${esc(p.name)}</div><div class="s">${LOCN[b.location]} · ${fmtQty(p, b.qty)}${b.batchNo ? ' · دفعة ' + esc(b.batchNo) : ''}</div></div><span class="badge ${extra.c}">${extra.t}</span></a>`; };
  const sec = (title, arr, f) => arr.length ? `<div class="card"><h2>${title} (${arr.length})</h2><div class="list">${arr.map(f).join('')}</div></div>` : '';
  const none = !(a.expired.length + a.soon.length + a.openExpired.length + a.openSoon.length + a.low.length);
  return shell('التنبيهات', (none ? '<div class="ok">مفيش تنبيهات. كل حاجة تمام.</div>' : '') +
    sec('منتهية الصلاحية (اشطبها بالتسوية)', a.expired, b => row(b, { c: 'red', t: fmtDate(b.expiry) })) +
    sec('عبوات مفتوحة انتهت مدة استخدامها', a.openExpired, b => row(b, { c: 'red', t: `مفتوح ${b.openQty}` })) +
    sec('عبوات مفتوحة تنتهي خلال 7 أيام', a.openSoon, b => row(b, { c: 'amb', t: fmtDate(L.openExpiry(S.products[b.productId], b)) })) +
    sec('صلاحية خلال 90 يوم', a.soon, b => row(b, { c: 'amb', t: fmtDate(b.expiry) })) +
    sec('رصيد أقل من الحد الأدنى', a.low, x => `<a class="item" href="#/product/${x.product.id}" style="text-decoration:none;color:inherit"><div class="grow"><div class="t">${esc(x.product.name)}</div></div><span class="badge amb">${fmtQty(x.product, x.qty)}</span></a>`), { back: true, tab: 'more' });
};

screens.sales = () => {
  const ss = Object.values(S.sales).sort((a, b) => b.ts.localeCompare(a.ts)).slice(0, 60);
  return shell('سجل المبيعات', `<div class="card"><div class="list">${ss.map(x => `<button class="item" data-a="sale" data-id="${x.id}"><div class="grow"><div class="t">${x.voided ? '<s>' : ''}${esc(x.customerId ? S.customers[x.customerId]?.name : 'بيع نقدي')}${x.voided ? '</s> <span class="badge red">ملغي</span>' : ''}</div><div class="s">${fmtDate(x.ts)} ${fmtTime(x.ts)} · ${LOCN[x.location]}${x.debt ? ` · آجل ${M(x.debt)}` : ''}</div></div>${money(x.total)}</button>`).join('') || '<div class="empty">لسه مفيش مبيعات</div>'}</div></div>`, { back: true, tab: 'more' });
};

screens.reports = () => {
  const t = today(); const from = period === 'today' ? t : period === '7' ? L.addDays(t, -6) : period === '30' ? L.addDays(t, -29) : t.slice(0, 8) + '01';
  const s = L.summary(S, from, L.addDays(t, 1));
  const sales = Object.values(S.sales).filter(x => !x.voided && L.dayOf(x.ts) >= from);
  const agg = {}; sales.forEach(x => x.lines.forEach(l => { const a = agg[l.productId] ||= { name: l.name, total: 0, cost: 0 }; a.total += l.lineTotal; a.cost += l.cost; }));
  const top = Object.values(agg).sort((a, b) => b.total - a.total).slice(0, 6);
  const ds = L.debtors(S).filter(x => x.balance > 0);
  const pays = Object.values(S.purchases).filter(p => p.total - p.paid > 0);
  const P = [['today', 'اليوم'], ['7', '7 أيام'], ['30', '30 يوم'], ['month', 'الشهر']];
  return shell('التقارير', `<div class="seg">${P.map(([k, l]) => `<button class="${period === k ? 'on' : ''}" data-a="period" data-v="${k}">${l}</button>`).join('')}</div>
    <div class="grid2"><div class="stat g"><div class="l">إجمالي المبيعات (${s.count} فاتورة)</div><div class="v">${V(s.total)}</div></div><div class="stat"><div class="l">هامش الربح التقديري</div><div class="v">${V(s.profit)}</div></div><div class="stat"><div class="l">نقدي مستلم</div><div class="v">${V(s.cashIn)}</div></div><div class="stat"><div class="l">بيع آجل</div><div class="v">${V(s.credit)}</div></div><div class="stat"><div class="l">تحصيلات</div><div class="v">${V(s.collections)}</div></div><div class="stat"><div class="l">إجمالي النقدية</div><div class="v">${V(s.cashDrawer)}</div></div></div>
    <div class="hint">الربح = سعر البيع − تكلفة الدفعة المباعة فعلًا. بيع الآجل بيتحسب وقت البيع، والتحصيل بيتحسب وقت استلام الفلوس.</div>
    <div class="card"><h2>الأكثر مبيعًا</h2><div class="list">${top.map(a => `<div class="item" style="cursor:default"><div class="grow t">${esc(a.name)}</div>${money(a.total)}</div>`).join('') || '<div class="empty">لا بيانات</div>'}</div></div>
    <div class="grid2"><div class="stat"><div class="l">قيمة مخزون العيادة (تكلفة)</div><div class="v">${V(L.stockValue(S, 'clinic'))}</div></div><div class="stat"><div class="l">قيمة الشنطة (تكلفة)</div><div class="v">${V(L.stockValue(S, 'bag'))}</div></div></div>
    <div class="card"><h2>أعلى المديونيات</h2><div class="list">${ds.slice(0, 8).map(x => `<a class="item" href="#/customer/${x.customer.id}" style="text-decoration:none;color:inherit"><div class="grow t">${esc(x.customer.name)}</div>${money(x.balance)}</a>`).join('') || '<div class="empty">مفيش ديون</div>'}</div></div>
    <div class="card"><h2>مستحقات الموردين</h2><div class="list">${pays.map(p => `<button class="item" data-a="pay-supplier" data-id="${p.id}"><div class="grow"><div class="t">${esc(p.supplier || 'مورد بدون اسم')}</div><div class="s">فاتورة ${fmtDate(p.date)} · إجمالي ${M(p.total)}</div></div><span class="num" style="color:var(--red)">${M(p.total - p.paid)}</span></button>`).join('') || '<div class="empty">مفيش مستحقات</div>'}</div></div>`, { back: true, tab: 'more' });
};

screens.backup = () => {
  const lb = S.settings.lastBackup; const c = Object.fromEntries(L.STORES.map(k => [k, Object.keys(S[k]).length]));
  return shell('نسخ احتياطي', `
    <div class="warn"><b>مهم:</b> بياناتك محفوظة على الموبايل ده بس (مفيش مزامنة ولا سحابة). لو الموبايل ضاع أو اتمسحت بيانات المتصفح، النسخة الاحتياطية هي الوسيلة الوحيدة للاسترجاع. اعمل نسخة كل يوم أو بعد كل شغل مهم، وابعتها لنفسك على واتساب أو إيميل.</div>
    <div class="card form"><div class="hint">آخر نسخة: ${lb ? fmtDate(lb) + ' ' + fmtTime(lb) : 'لم تُعمل بعد'}</div><div class="hint">المسجّل حاليًا: ${c.products} منتج · ${c.batches} دفعة · ${c.customers} عميل · ${c.sales} فاتورة بيع</div>
      <button class="btn" data-a="export">تصدير نسخة (ملف JSON)</button><button class="btn sec" data-a="share-backup">إرسال النسخة (مشاركة)</button></div>
    <div class="card form"><h2>استرجاع من نسخة</h2><div class="hint">الاسترجاع بيستبدل كل البيانات الحالية بمحتوى الملف. قبلها التطبيق بيحتفظ بنسخة من بياناتك الحالية تقدر ترجعلها.</div>
      <input type="file" id="importFile" accept="application/json,.json"><button class="btn ghost" data-a="import">اختيار الملف ومراجعته</button>${'' }<button class="btn ghost" data-a="restore-safety">الرجوع للبيانات قبل آخر استرجاع</button></div>
    <div class="card form"><h2>فحص سلامة البيانات</h2><div class="hint">بيطابق رصيد كل دفعة مع مجموع حركاتها.</div><button class="btn ghost" data-a="integrity">فحص الآن</button><div id="integrityOut"></div></div>
    <div class="card"><div class="hint" id="persistInfo"></div></div>`, { back: true, tab: 'more' });
};

screens.settings = () => shell('الأمان', `<div class="card form"><h2>قفل بالرقم السري (PIN)</h2>
  <div class="warn">الـ PIN بيمنع أي حد من فتح التطبيق وتصفح الأرقام من الشاشة. <b>مش تشفير</b>: البيانات نفسها مخزنة على الموبايل غير مشفرة، وأي حد عنده وصول كامل للجهاز تقنيًا ممكن يوصلها. اقفل الموبايل نفسه برقم أو بصمة كمان.</div>
  <div class="hint">الحالة: ${S.settings.pinOn ? 'مفعّل' : 'غير مفعّل'}</div>
  <label class="f">${S.settings.pinOn ? 'PIN جديد' : 'اختر PIN (4 إلى 8 أرقام)'}<input type="password" inputmode="numeric" class="num-in" id="pin1" maxlength="8"></label><label class="f">تأكيد PIN<input type="password" inputmode="numeric" class="num-in" id="pin2" maxlength="8"></label>
  <button class="btn" data-a="set-pin">${S.settings.pinOn ? 'تغيير PIN' : 'تفعيل PIN'}</button>${S.settings.pinOn ? '<button class="btn ghost" data-a="rm-pin">إلغاء PIN</button>' : ''}
  <div class="hint">لو نسيت الـ PIN ومعاك نسخة احتياطية: امسح بيانات الموقع من إعدادات المتصفح وارجع للنسخة. لو مفيش نسخة، مفيش طريق للاسترجاع، فاعمل نسخة الأول.</div></div>`, { back: true, tab: 'more' });

// ---------- router ----------
function route() {
  const h = location.hash.replace(/^#\/?/, '') || 'home'; const [name, arg] = h.split('/');
  const fn = screens[name] || screens.home;
  $('#app').innerHTML = fn(arg);
  $('#app').classList.toggle('wide', name === 'products-bulk');
  window.scrollTo(0, 0);
  if (name === 'sell') cartTotals();
  if (name === 'purchase') purchaseTotals();
  if (name === 'backup') navigator.storage?.persisted?.().then(p => { const e = $('#persistInfo'); if (e) e.textContent = p ? 'التخزين محمي من المسح التلقائي.' : 'المتصفح ممكن يمسح التخزين لو المساحة قلّت. ثبّت التطبيق على الشاشة الرئيسية وسيب النسخ الاحتياطي منتظم.'; });
}
const rerender = () => { const y = window.scrollY; const f = document.activeElement; route(); window.scrollTo(0, y); };
window.addEventListener('hashchange', route);

// ---------- events ----------
document.addEventListener('input', e => {
  const t = e.target;
  if (t.dataset.f === 'n') { cart.lines[+t.dataset.i].n = t.value; cartTotals(); }
  else if (t.dataset.f === 'price') { cart.lines[+t.dataset.i].price = t.value; cartTotals(); }
  else if (t.dataset.f === 'paid') { cart.paid = t.value; cartTotals(); }
  else if (t.dataset.pf) { pcart.lines[+t.dataset.i][t.dataset.pf] = t.value; purchaseTotals(); }
  else if (t.dataset.pff) { pcart[t.dataset.pff] = t.value; purchaseTotals(); }
  else if (t.dataset.f === 'pick') { pickQ = t.value; keepFocus(t, () => screens.sell && route()); }
  else if (t.dataset.f === 'stockq') { stockQ = t.value; keepFocus(t, route); }
  else if (t.dataset.f === 'debtq') { screens._debtQ = t.value; keepFocus(t, route); }
  else if (t.dataset.bf) { const i = +t.dataset.r; if (!bulk.rows[i]) return; bulk.rows[i][t.dataset.bf] = t.value; if (t.dataset.bf === 'name') { bulkStatus(i); if (i === bulk.rows.length - 1 && t.value.trim()) bulkGrow(1); } }
  else if (t.name === 'name' && t.closest('#pf')) renderNameHits(t.value);
});
function keepFocus(el, fn) { const sel = el.selectionStart, f = el.dataset.f; fn(); const n = document.querySelector(`[data-f="${f}"]`); if (n) { n.focus(); try { n.setSelectionRange(sel, sel); } catch { } } }
document.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.f === 'cust') cart.customerId = t.value;
  if (t.dataset.f === 'padd' && t.value) { pcart.lines.push({ productId: t.value, packs: '1', cost: '', expiry: '', batchNo: '' }); rerender(); }
});

const A = {};
// Laptop keyboard: / jumps to the search box, Enter on the sell search adds the first match,
// Escape closes any sheet. Phone behaviour is unchanged.
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { if ($('#sheet-root').firstChild) { closeSheet(); e.preventDefault(); } return; }
  const t = document.activeElement;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(t?.tagName || '');
  if (e.key === '/' && !typing) {
    const box = document.querySelector('[data-f="pick"]') || document.querySelector('[data-f="stockq"]');
    if (box) { e.preventDefault(); box.focus(); }
    return;
  }
  if (e.key === 'Enter' && t?.dataset?.f === 'pick') {
    const first = document.querySelector('main button[data-a="add"]');
    if (first) { e.preventDefault(); first.click(); }
  }
});
document.addEventListener('click', e => {
  const el = e.target.closest('[data-a]'); if (!el) return;
  const fn = A[el.dataset.a]; if (fn) { e.preventDefault(); guard(() => fn(el)); }
});

A.back = () => history.length > 1 ? history.back() : (location.hash = '#/home');
A['cart-loc'] = el => { if (cart.location !== el.dataset.v) { cart.location = el.dataset.v; cart.lines = []; } rerender(); };
A.mode = el => { cart.mode = el.dataset.v; rerender(); };
A['pick-cust'] = () => { cart.customerId = Object.keys(S.customers)[0] || ''; if (!cart.customerId) return A['new-cust-sell'](); rerender(); };
A.add = el => {
  const p = S.products[el.dataset.id]; const ex = cart.lines.find(l => l.productId === p.id && l.unit === (L.unitPrice(p, 'pack') ? 'pack' : 'base'));
  if (ex) ex.n = String(toInt(ex.n) + 1); else { const unit = p.pricePack != null || p.priceBase == null ? 'pack' : 'base'; cart.lines.push({ productId: p.id, unit, n: '1', price: M(L.unitPrice(p, unit)) }); }
  rerender();
};
A['rm-line'] = el => { cart.lines.splice(+el.dataset.i, 1); rerender(); };
A.unit = el => { const l = cart.lines[+el.dataset.i], p = S.products[l.productId]; l.unit = el.dataset.u; l.price = M(L.unitPrice(p, l.unit)); rerender(); };
A.inc = el => { const l = cart.lines[+el.dataset.i]; try { l.n = String(toInt(l.n) + 1); } catch { l.n = '1'; } rerender(); };
A.dec = el => { const l = cart.lines[+el.dataset.i]; try { l.n = String(Math.max(1, toInt(l.n) - 1)); } catch { l.n = '1'; } rerender(); };
A['new-cust-sell'] = () => custSheet(null, c => { cart.customerId = c.id; cart.mode = cart.mode; rerender(); });
A.checkout = async () => {
  const { total, paid, errs } = cartTotals(); if (errs.length) return toast('راجع الكمية والسعر: في قيمة غير صحيحة', true);
  if (cart.mode === 'credit' && !cart.customerId) return toast('اختر العميل للبيع الآجل', true);
  const lines = cart.lines.map(l => ({ productId: l.productId, unit: l.unit, n: toInt(l.n), unitPrice: toPi(l.price) }));
  const sale = await tx(d => L.makeSale(d, { customerId: cart.customerId || null, location: cart.location, lines, paid: cart.mode === 'cash' ? undefined : paid }));
  const loc = cart.location; cart = { location: loc, customerId: '', lines: [], mode: 'cash', paid: '' };
  sheet(`<h3>تم البيع بنجاح</h3><div class="row sp"><span>الإجمالي</span><b class="num">${M(sale.total)}</b></div>${sale.debt ? `<div class="row sp"><span>مدفوع</span><b class="num">${M(sale.paid)}</b></div><div class="row sp"><span>اتسجل آجل</span><b class="num" style="color:var(--red)">${M(sale.debt)}</b></div>` : ''}<button class="btn" data-a="close" style="margin-top:14px">تمام</button>`);
};
A.close = () => { closeSheet(); rerender(); };
A.sale = el => {
  const s = S.sales[el.dataset.id]; if (!s) return;
  sheet(`<h3>فاتورة ${fmtDate(s.ts)} ${fmtTime(s.ts)} ${s.voided ? '<span class="badge red">ملغية</span>' : ''}</h3><div class="hint">${LOCN[s.location]}${s.customerId ? ' · ' + esc(S.customers[s.customerId]?.name) : ''}</div>
  <div class="list">${s.lines.map(l => `<div class="item" style="cursor:default"><div class="grow"><div class="t">${esc(l.name)}</div><div class="s">${l.n} ${esc(l.unitName)} × ${M(l.unitPrice)}</div></div>${money(l.lineTotal)}</div>`).join('')}</div>
  <div class="row sp"><b>الإجمالي</b><b class="num">${M(s.total)}</b></div><div class="row sp"><span>مدفوع</span><span class="num">${M(s.paid)}</span></div>${s.debt ? `<div class="row sp"><span>آجل</span><span class="num">${M(s.debt)}</span></div>` : ''}
  ${s.voided ? `<div class="hint">سبب الإلغاء: ${esc(s.voidReason)}</div>` : `<label class="f" style="margin-top:10px">إلغاء الفاتورة (يرجع المخزون ويتعكس الدين)<input name="reason" placeholder="سبب الإلغاء"></label><button class="btn red" data-a="void" data-id="${s.id}" style="margin-top:8px">إلغاء الفاتورة</button>`}
  <button class="btn ghost" data-a="close" style="margin-top:8px">إغلاق</button>`);
};
A.void = async el => { const reason = val($('.sheet'), 'reason'); await tx(d => L.voidSale(d, el.dataset.id, reason)); toast('تم إلغاء الفاتورة'); A.close(); };

function custSheet(c, done) {
  sheet(`<h3>${c ? 'تعديل عميل' : 'عميل جديد'}</h3><div class="form"><label class="f">الاسم<input name="name" value="${esc(c?.name)}"></label><label class="f">التليفون<input name="phone" inputmode="tel" class="num-in" value="${esc(c?.phone)}"></label>
  <label class="f">النوع<select name="kind"><option value="client" ${c?.kind === 'client' ? 'selected' : ''}>عميل</option><option value="breeder" ${c?.kind === 'breeder' ? 'selected' : ''}>مربي</option></select></label>
  <label class="f">ملاحظة<input name="note" value="${esc(c?.note)}"></label><button class="btn" id="csave">حفظ</button></div>`, root => {
    root.querySelector('#csave').onclick = () => guard(async () => { const r = await tx(d => L.saveCustomer(d, { id: c?.id, name: val(root, 'name'), phone: val(root, 'phone'), kind: val(root, 'kind'), note: val(root, 'note') })); closeSheet(); toast('تم الحفظ'); done ? done(r) : rerender(); });
  });
}
A['new-cust'] = () => custSheet(null, c => { location.hash = '#/customer/' + c.id; });
A['edit-cust'] = el => custSheet(S.customers[el.dataset.id]);
A['sell-to'] = el => { cart.customerId = el.dataset.id; cart.mode = 'credit'; location.hash = '#/sell'; };
function collectSheet(cid) {
  const c = S.customers[cid]; const bal = L.balanceOf(S, cid);
  sheet(`<h3>تحصيل من ${esc(c.name)}</h3><div class="hint">المستحق: ${M(bal)}</div><div class="form"><label class="f">المبلغ المحصّل<input name="amt" inputmode="decimal" class="num-in" autofocus></label><button class="btn sec" id="full">كامل المبلغ</button>
  <label class="f">مكان التحصيل<select name="via"><option value="clinic">العيادة</option><option value="field">ميداني (الشنطة)</option></select></label><label class="f">ملاحظة<input name="note"></label><button class="btn" id="csave">تسجيل التحصيل</button></div>`, root => {
    root.querySelector('#full').onclick = () => { root.querySelector('[name=amt]').value = M(bal); };
    root.querySelector('#csave').onclick = () => guard(async () => { await tx(d => L.collectPayment(d, { customerId: cid, amount: toPi(val(root, 'amt')), via: val(root, 'via'), note: val(root, 'note') })); closeSheet(); toast('تم تسجيل التحصيل'); rerender(); });
  });
}
A.collect = el => collectSheet(el.dataset.id);
A['quick-collect'] = () => {
  const ds = L.debtors(S).filter(x => x.balance > 0);
  if (!ds.length) return toast('مفيش ديون للتحصيل');
  sheet(`<h3>تحصيل من مين؟</h3><div class="list">${ds.map(x => `<button class="item" data-a="collect-pick" data-id="${x.customer.id}"><div class="grow t">${esc(x.customer.name)}</div>${money(x.balance)}</button>`).join('')}</div>`);
};
A['collect-pick'] = el => collectSheet(el.dataset.id);
A.adj = el => {
  const cid = el.dataset.id;
  sheet(`<h3>تعديل الرصيد</h3><div class="hint">للتصحيح أو رصيد افتتاحي. بيتسجل كحركة مستقلة ومتتشالش.</div><div class="form"><label class="f">النوع<select name="dir"><option value="1">زيادة على العميل</option><option value="-1">تخفيض من المديونية</option></select></label><label class="f">المبلغ<input name="amt" inputmode="decimal" class="num-in"></label><label class="f">السبب (إجباري)<input name="note"></label><button class="btn" id="asave">حفظ</button></div>`, root => {
    root.querySelector('#asave').onclick = () => guard(async () => { await tx(d => L.adjustDebt(d, { customerId: cid, amount: toPi(val(root, 'amt')) * Number(val(root, 'dir')), note: val(root, 'note') })); closeSheet(); toast('تم'); rerender(); });
  });
};
A['rev-pay'] = el => sheet(`<h3>إلغاء تحصيل</h3><div class="form"><label class="f">السبب<input name="note"></label><button class="btn red" id="rv">إلغاء التحصيل</button></div>`, root => {
  root.querySelector('#rv').onclick = () => guard(async () => { await tx(d => L.reversePayment(d, el.dataset.id, val(root, 'note'))); closeSheet(); toast('تم الإلغاء'); rerender(); });
});

A['stock-loc'] = el => { stockLoc = el.dataset.v; rerender(); };
A['take-loc'] = el => { takeLoc = el.dataset.v; rerender(); };
A.period = el => { period = el.dataset.v; rerender(); };
A['save-product'] = async el => {
  const f = $('#pf'); const g = n => f.querySelector(`[name="${n}"]`); const opt = (n, fn) => { const v = g(n).value.trim(); return v === '' ? null : fn(v); };
  const id = el.dataset.id; const ex = id !== 'new' ? S.products[id] : null;
  const input = { id: ex?.id, name: g('name').value, category: g('category').value, note: g('note')?.value ?? '', status: g('status')?.value ?? '', packUnit: g('packUnit').value, baseUnit: g('baseUnit').value,
    unitsPerPack: toInt(g('upp').value), pricePack: opt('pricePack', toPi), priceBase: opt('priceBase', toPi), openedDays: opt('openedDays', toInt), minPacks: opt('minPacks', toInt) || 0 };
  if (input.unitsPerPack === 1 && input.baseUnit === 'وحدة') input.baseUnit = input.packUnit;
  const dup = L.findProductByName(S.products, input.name, ex?.id);
  if (dup) return sheet(`<h3>المنتج موجود بالفعل</h3><div class="warn">«${esc(dup.name)}» مسجّل عندك. مش هيتضاف تاني — عدّل الموجود بدل ما تعمل واحد جديد.</div><button class="btn" data-a="open-product" data-id="${dup.id}" style="margin-top:10px">افتح المنتج الموجود</button><button class="btn ghost" data-a="close" style="margin-top:8px">رجوع</button>`);
  const p = await tx(d => L.saveProduct(d, input)); toast('تم حفظ المنتج'); location.hash = '#/product/' + p.id;
};
A['open-row'] = el => { location.hash = '#/product/' + el.dataset.id; };
A['sell-cat'] = el => { sellCat = el.dataset.v || ''; rerender(); };
A['pick-cat'] = el => { catSel = el.dataset.v || ''; rerender(); };
A['cat-add'] = el => { A.add(el); location.hash = '#/sell'; };
A['set-cat'] = el => { const i = document.querySelector('[name="category"]'); if (i) i.value = el.dataset.v; document.querySelectorAll('.chip[data-a="set-cat"]').forEach(b => b.classList.toggle('on', b === el)); };
A['bulk-add'] = el => { bulkGrow(+el.dataset.n || 5); };
A['bulk-clear'] = el => { const i = +el.dataset.r; bulk.rows[i] = bulkEmptyRow(); document.querySelectorAll(`[data-r="${i}"][data-bf]`).forEach(inp => { inp.value = inp.dataset.bf === 'upp' ? '1' : inp.dataset.bf === 'packUnit' ? 'علبة' : inp.dataset.bf === 'baseUnit' ? 'وحدة' : ''; }); bulkStatus(i); };
A['bulk-go'] = () => { closeSheet(); location.hash = '#/stock'; };
A['bulk-save'] = async () => {
  const rows = bulk.rows.map(r => ({ ...r }));
  try {
    const res = await tx(d => L.saveProductsBulk(d, rows));
    bulk.rows = []; route();
    const list = res.created.map(x => `<div class="item" style="cursor:default"><div class="grow"><div class="t">${esc(x.name)}</div><div class="s">${esc(x.packUnit)}${x.unitsPerPack > 1 ? ' = ' + x.unitsPerPack + ' ' + esc(x.baseUnit) : ''}</div></div></div>`).join('');
    const sk = res.skipped.length ? `<div class="warn" style="margin-top:8px">اتخطى ${res.skipped.length} صف لأن الاسم موجود بالفعل: ${res.skipped.map(x => esc(x.existing)).join(' · ')}</div>` : '';
    sheet(`<h3>تمت الإضافة</h3><div class="ok">اتضاف ${res.created.length} منتج${res.skipped.length ? ' · اتخطى ' + res.skipped.length : ''}</div>${sk}<div class="list" style="margin-top:8px">${list || '<div class="empty">مفيش صفوف جديدة</div>'}</div><button class="btn" data-a="bulk-go" style="margin-top:10px">روح للمخزون</button><button class="btn ghost" data-a="close" style="margin-top:8px">إضافة دفعة تانية</button>`);
  } catch (e) {
    if (e.code !== 'BULK') throw e;
    const { errors, skipped } = e.extra || { errors: [], skipped: [] };
    sheet(`<h3>محتاج تصحيح</h3><div class="err">مفيش حاجة اتسجلت. صحّح الصفوف دي وبعدين احفظ تاني.</div>
      <div class="list">${errors.map(x => `<div class="item" style="cursor:default"><div class="grow"><div class="t">صف ${x.row}</div><div class="s">${esc(x.msg)}</div></div></div>`).join('')}</div>
      ${skipped.length ? `<div class="warn" style="margin-top:8px">${skipped.length} صف موجود بالفعل وهيتخطى: ${skipped.map(x => 'صف ' + x.row + ' (' + esc(x.existing) + ')').join(' · ')}</div>` : ''}
      <button class="btn ghost" data-a="close" style="margin-top:10px">رجوع للشبكة</button>`);
  }
};
A['open-product'] = el => { closeSheet(); location.hash = '#/product-edit/' + el.dataset.id; };
A['archive-product'] = async el => { const p = S.products[el.dataset.id]; await tx(d => L.saveProduct(d, { ...p, archived: !p.archived })); toast('تم'); location.hash = '#/stock'; };
A['correct-stock'] = el => {
  const p = S.products[el.dataset.id];
  const cur = L.stockOf(S, p.id, 'clinic');
  sheet(`<h3>تصحيح رصيد «${esc(p.name)}»</h3>
    <div class="hint">الرصيد المسجل في العيادة دلوقتي: ${fmtQty(p, cur)}. اكتب الرصيد الفعلي اللي عدّيته، والفرق هيتسجل في سجل الحركات بسبب مكتوب — مش تغيير صامت.</div>
    <label class="f" style="margin-top:8px">الرصيد الفعلي (${esc(p.baseUnit)})<input name="q" inputmode="numeric" class="num-in" value="${cur}"></label>
    <label class="f">السبب<input name="why" placeholder="مثال: جرد فعلي / عدّيت تاني"></label>
    <button class="btn" id="go" style="margin-top:8px">تسجيل التصحيح</button>`, root => {
    root.querySelector('#go').onclick = () => guard(async () => {
      const res = await tx(d => L.correctStock(d, { productId: p.id, location: 'clinic', newQty: toInt(val(root, 'q')), reason: val(root, 'why') }));
      closeSheet(); toast(`اتصحح: ${res.delta > 0 ? '+' : ''}${res.delta} ${p.baseUnit}`); rerender();
    });
  });
};
A['buy-this'] = el => { pcart.lines.push({ productId: el.dataset.id, packs: '1', cost: '', expiry: '', batchNo: '' }); location.hash = '#/purchase'; };
A['p-rm'] = el => { pcart.lines.splice(+el.dataset.i, 1); rerender(); };
A['save-purchase'] = async () => {
  const { tot, paid } = purchaseTotals();
  const lines = pcart.lines.map(l => ({ productId: l.productId, packs: toInt(l.packs), costPack: toPi(l.cost), expiry: l.expiry || null, batchNo: l.batchNo }));
  if (pcart.lines.some(l => !l.expiry) && !confirm('في أصناف من غير تاريخ صلاحية. تكمل؟')) return;
  await tx(d => L.receivePurchase(d, { supplier: pcart.supplier, date: pcart.date || today(), lines, paid }));
  pcart = { supplier: '', date: '', lines: [], paid: '' }; toast('تم إدخال الفاتورة للمخزون'); location.hash = '#/stock';
};
A['pay-supplier'] = el => { const pu = S.purchases[el.dataset.id]; sheet(`<h3>سداد للمورد</h3><div class="hint">المتبقي ${M(pu.total - pu.paid)}</div><div class="form"><label class="f">المبلغ<input name="amt" class="num-in" inputmode="decimal"></label><button class="btn" id="ps">تسجيل السداد</button></div>`, root => { root.querySelector('#ps').onclick = () => guard(async () => { await tx(d => L.paySupplier(d, pu.id, toPi(val(root, 'amt')))); closeSheet(); toast('تم'); rerender(); }); }); };

A['adj-batch'] = el => {
  const b = S.batches[el.dataset.id], p = S.products[b.productId];
  sheet(`<h3>تسوية دفعة: ${esc(p.name)}</h3><div class="hint">الرصيد ${fmtQty(p, b.qty)} (${b.qty} ${esc(p.baseUnit)})</div><div class="form"><label class="f">النوع<select name="dir"><option value="-1">نقص (تلف / انتهاء / فقد)</option><option value="1">زيادة (تصحيح)</option></select></label><label class="f">الكمية بـ ${esc(p.baseUnit)}<input name="q" class="num-in" inputmode="numeric"></label><label class="f">السبب (إجباري)<input name="note"></label><button class="btn" id="ab">حفظ</button>${b.openQty ? '<button class="btn ghost" id="wo">شطب العبوة المفتوحة</button>' : ''}</div>`, root => {
    root.querySelector('#ab').onclick = () => guard(async () => { await tx(d => L.adjustBatch(d, { batchId: b.id, delta: toInt(val(root, 'q')) * Number(val(root, 'dir')), reason: val(root, 'note') })); closeSheet(); toast('تم'); rerender(); });
    const wo = root.querySelector('#wo'); if (wo) wo.onclick = () => guard(async () => { await tx(d => L.writeOffOpen(d, b.id)); closeSheet(); toast('تم الشطب'); rerender(); });
  });
};
A.xfer = el => {
  const pid = el.dataset.id;
  sheet(`<h3>صرف / إرجاع عهدة</h3><div class="form"><label class="f">الاتجاه<select name="dir"><option value="clinic>bag">من العيادة إلى الشنطة</option><option value="bag>clinic">من الشنطة إلى العيادة</option></select></label><label class="f">المنتج<select name="p">${productOptions(pid)}</select></label><label class="f">عدد العبوات المقفولة<input name="packs" class="num-in" inputmode="numeric" value="1"></label><label class="row" style="gap:8px"><input type="checkbox" name="open" style="width:22px;min-height:22px"> نقل العبوة المفتوحة كمان</label><div class="hint">النقل بالعبوات الكاملة. اللي بيتنقل بيخرج من مكان ويدخل مكان بنفس الدفعة والتكلفة والصلاحية.</div><button class="btn" id="xf">تنفيذ النقل</button></div>`, root => {
    root.querySelector('#xf').onclick = () => guard(async () => { const [from, to] = val(root, 'dir').split('>'); const r = await tx(d => L.transferStock(d, { productId: val(root, 'p'), from, to, packs: toInt(val(root, 'packs')), moveOpen: root.querySelector('[name=open]').checked })); closeSheet(); toast('تم النقل'); rerender(); });
  });
};
A.settle = async () => { const v = $('#cashCount').value.trim(); const info = L.bagSince(S); const counted = v === '' ? info.expectedCash : toPi(v); const s = await tx(d => L.settleBag(d, { countedCash: counted })); toast(s.diff === 0 ? 'تمت التسوية. الحساب مظبوط' : `تمت التسوية. الفرق ${M(s.diff)}`); rerender(); };
A['review-take'] = () => {
  const counts = {}; const diffs = [];
  document.querySelectorAll('[data-count]').forEach(i => { const b = S.batches[i.dataset.count]; const v = toInt(i.value); if (v !== b.qty) { counts[b.id] = v; diffs.push({ b, v }); } });
  if (!diffs.length) return toast('مفيش فروقات. الجرد مطابق');
  sheet(`<h3>مراجعة فروقات الجرد</h3><div class="list">${diffs.map(({ b, v }) => { const p = S.products[b.productId]; return `<div class="item" style="cursor:default"><div class="grow"><div class="t">${esc(p.name)}</div><div class="s">النظام ${b.qty} · الفعلي ${v} ${esc(p.baseUnit)}</div></div><span class="num" style="color:${v < b.qty ? 'var(--red)' : 'var(--g)'}">${v - b.qty > 0 ? '+' : ''}${v - b.qty}</span></div>`; }).join('')}</div><button class="btn" id="ts" style="margin-top:10px">اعتماد الجرد وتعديل الأرصدة</button><button class="btn ghost" data-a="close" style="margin-top:8px">رجوع</button>`, root => {
    root.querySelector('#ts').onclick = () => guard(async () => { await tx(d => L.doStocktake(d, { location: takeLoc, counts })); closeSheet(); toast('تم اعتماد الجرد'); rerender(); });
  });
};

// ---------- backup ----------
function backupBlob() { const data = L.exportData(S, nowLocal()); return { data, blob: new Blob([JSON.stringify(data)], { type: 'application/json' }), name: `ayadati-backup-${today()}-${nowLocal().slice(11, 16).replace(':', '')}.json` }; }
A.export = async () => {
  const { blob, name } = backupBlob(); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  await saveSettings({ lastBackup: nowLocal() }); toast('تم تجهيز الملف. اتأكد إنه اتحفظ في التنزيلات'); rerender();
};
A['share-backup'] = async () => {
  const { blob, name } = backupBlob(); const file = new File([blob], name, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: 'نسخة احتياطية عيادتي' }); await saveSettings({ lastBackup: nowLocal() }); rerender(); }
  else toast('المشاركة غير مدعومة هنا. استخدم زر التصدير', true);
};
A['pick-list'] = async () => {
  const f = $('#listFile').files[0]; if (!f) return toast('اختار الملف الأول', true);
  let obj; try { obj = JSON.parse(await f.text()); } catch { return toast('الملف مش JSON سليم', true); }
  const list = Array.isArray(obj) ? obj : obj.products;
  if (!Array.isArray(list) || !list.length) return toast('الملف مافيهوش قائمة منتجات', true);
  const isDup = r => !!L.findProductByName(S.products, String(r.name || '').trim());
  const fresh = list.filter(r => !isDup(r)); const dups = list.filter(isDup);
  const ordered = fresh.filter(r => r.status === 'ordered');
  const held = fresh.filter(r => r.hold === true || r.status === 'hold' || r.mark === true);
  const withQty = fresh.filter(r => Number(r.qty) > 0);
  const noPrice = withQty.filter(r => r.price == null || String(r.price).trim() === '');
  const flagged = fresh.filter(r => String(r.flag || '').trim() !== '');
  // Existing products with no batch history: the file fills their stock AND corrects their details.
  const fills = L.importFillPreview(Object.values(S.products), Object.values(S.batches), list);
  const changed = fills.filter(f => f.changes.length > 0);
  pendingList = list;
  $('#listPrev').innerHTML = `<div class="card"><h2>المراجعة</h2>
    <div class="ok">${fresh.length} صنف جديد هيتضاف · ${withQty.length - noPrice.length} منهم برصيد افتتاحي${ordered.length ? ` · ${ordered.length} عليهم علامة «عند المورد»` : ''}${held.length ? ` · ${held.length} عليهم علامة مراجعة` : ''}</div>
    ${changed.length ? `<div class="card" style="margin-top:8px;background:var(--ambl);border-color:#eadfbf"><b>${changed.length} صنف بياناته هتتغير من الملف (اتأكد إن ده صح قبل التأكيد):</b><div class="list" style="margin-top:6px">${changed.slice(0, 25).map(f => `<div class="item" style="cursor:default"><div class="grow"><div class="t">${esc(f.name)}</div><div class="s">${f.changes.map(c => esc(c.text)).join(' · ')}</div></div></div>`).join('')}${changed.length > 25 ? `<div class="hint">و ${changed.length - 25} كمان</div>` : ''}</div></div>` : ''}
    ${fills.length ? `<div class="hint">${fills.length} صنف موجود عندك من غير رصيد، هيتحط له رصيد${changed.length ? ` (${fills.length - changed.length} منهم بياناتهم زي ما هي)` : ' وبياناته زي ما هي'}.</div>` : ''}
    ${dups.length - fills.length > 0 ? `<div class="warn" style="margin-top:8px">${dups.length - fills.length} اسم موجود وعليه رصيد أو حركات وهيتخطى: ${dups.slice(0, 6).map(r => esc(r.name)).join(' · ')}${dups.length > 6 ? ' …' : ''}</div>` : ''}
    ${noPrice.length ? `<div class="warn" style="margin-top:8px">${noPrice.length} صنف كميته مكتوبة ومفيش له سعر: هيتضاف من غير رصيد.</div>` : ''}
    ${flagged.length ? `<div class="warn" style="margin-top:8px">${flagged.length} صنف عليهم ملاحظة مراجعة (الرصيد بيتحط عادي): ${flagged.slice(0, 8).map(r => esc(r.name)).join(' · ')}${flagged.length > 8 ? ' …' : ''}</div>` : ''}
    <button class="btn" data-a="do-import" style="margin-top:10px">تأكيد الاستيراد</button>
    <div class="hint" style="margin-top:6px">لو في صف فيه مشكلة، مفيش حاجة بتتسجل خالص.</div></div>`;
};
A['do-import'] = async () => {
  if (!pendingList) return toast('اختار الملف الأول', true);
  const list = pendingList;
  const res = await tx(d => L.importProductList(d, list));
  pendingList = null;
  const ordered = res.created.filter(p => p.status === 'ordered');
  const heldCreated = res.created.filter(p => p.status === 'hold');
  sheet(`<h3>تم الاستيراد</h3><div class="ok">${res.created.length} صنف اتضاف${res.filled?.length ? ` · ${res.filled.length} صنف كان موجود من غير رصيد واتحط له رصيد${res.filled.some(f => f.changes?.length) ? ' واتصلحت بياناته' : ''}` : ''}${res.skipped.length ? ` · ${res.skipped.length} اتخطى لأنهم موجودين وعليهم رصيد` : ''}${res.purchaseId ? ` · رصيد افتتاحي ${M(res.total)} ج` : ''}${ordered.length ? ` · ${ordered.length} مسجل عند المورد` : ''}${heldCreated.length ? ` · ${heldCreated.length} عليهم علامة مراجعة` : ''}</div>
    <div class="list" style="margin-top:8px">${res.created.slice(0, 8).map(p => `<div class="item" style="cursor:default"><div class="grow"><div class="t">${esc(p.name)}</div><div class="s">${esc(p.category || 'بدون تصنيف')}</div></div></div>`).join('')}${res.created.length > 8 ? `<div class="hint">و ${res.created.length - 8} كمان</div>` : ''}</div>
    <button class="btn" data-a="bulk-go" style="margin-top:10px">روح للمخزون</button>`);
  rerender();
};
A.import = async () => {
  const f = $('#importFile').files[0]; if (!f) return toast('اختر الملف الأول', true);
  let obj; try { obj = JSON.parse(await f.text()); } catch { return toast('الملف مش JSON سليم', true); }
  const st = L.validateImport(obj);
  const c = k => Object.keys(st[k]).length;
  sheet(`<h3>مراجعة النسخة</h3><div class="ok">نسخة سليمة بتاريخ ${fmtDate(obj.exportedAt)}: ${c('products')} منتج · ${c('batches')} دفعة · ${c('customers')} عميل · ${c('sales')} فاتورة</div><div class="warn" style="margin-top:10px">هيتم استبدال كل البيانات الحالية (${Object.keys(S.products).length} منتج · ${Object.keys(S.sales).length} فاتورة). هيتحفظ نسخة من الحالي تقدر ترجعلها. اكتب كلمة <b>استرجاع</b> للتأكيد.</div><input name="c" style="margin:10px 0"><button class="btn red" id="go">استرجاع</button>`, root => {
    root.querySelector('#go').onclick = () => guard(async () => {
      if (val(root, 'c').trim() !== 'استرجاع') return toast('اكتب كلمة استرجاع للتأكيد', true);
      st.settings = { ...st.settings, pinOn: S.settings.pinOn, pinHash: S.settings.pinHash, pinSalt: S.settings.pinSalt };
      await DB.replaceAll(db, st, JSON.stringify(L.exportData(S, nowLocal()))); S = st; ctx.state = S; closeSheet(); toast('تم الاسترجاع'); rerender();
    });
  });
};
A['restore-safety'] = async () => {
  const s = await DB.getSafety(db); if (!s) return toast('مفيش نسخة سابقة محفوظة', true);
  const st = L.validateImport(JSON.parse(s.json));
  sheet(`<h3>الرجوع للبيانات السابقة</h3><div class="hint">نسخة بتاريخ ${fmtDate(s.ts)} ${fmtTime(s.ts)} (${Object.keys(st.sales).length} فاتورة). هتستبدل الحالي.</div><button class="btn red" id="go" style="margin-top:10px">رجوع للنسخة دي</button>`, root => {
    root.querySelector('#go').onclick = () => guard(async () => { st.settings = { ...st.settings, pinOn: S.settings.pinOn, pinHash: S.settings.pinHash, pinSalt: S.settings.pinSalt }; await DB.replaceAll(db, st, JSON.stringify(L.exportData(S, nowLocal()))); S = st; ctx.state = S; closeSheet(); toast('تم'); rerender(); });
  });
};
A.integrity = () => { const errs = L.checkInvariants(S); $('#integrityOut').innerHTML = errs.length ? `<div class="err">${errs.length} مشكلة: ${esc(errs.slice(0, 3).join(' | '))}</div>` : '<div class="ok">كل الأرصدة مطابقة لحركاتها</div>'; };

// ---------- PIN ----------
async function hashPin(pin, salt) { const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + ':' + pin)); return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join(''); }
A['set-pin'] = async () => {
  const a = $('#pin1').value, b = $('#pin2').value; if (!/^\d{4,8}$/.test(L.normDigits(a))) return toast('PIN لازم 4 إلى 8 أرقام', true); if (a !== b) return toast('التأكيد مش مطابق', true);
  const salt = crypto.randomUUID(); await saveSettings({ pinOn: true, pinSalt: salt, pinHash: await hashPin(L.normDigits(a), salt) }); toast('تم تفعيل PIN'); rerender();
};
A['rm-pin'] = async () => { await saveSettings({ pinOn: false, pinSalt: null, pinHash: null }); toast('تم إلغاء PIN'); rerender(); };
let failedPins = 0;
function showLock() {
  if (!S.settings.pinOn || $('.lock')) return;
  const d = document.createElement('div'); d.className = 'lock';
  d.innerHTML = `<div style="font-size:20px;font-weight:700">عيادتي</div><input type="password" inputmode="numeric" maxlength="8" id="lockIn" autocomplete="off"><button class="btn" id="lockGo">فتح</button><div id="lockMsg" style="min-height:22px"></div>`;
  document.body.appendChild(d);
  const go = async () => {
    if (failedPins >= 5) { $('#lockMsg').textContent = 'محاولات كتير. استنى 30 ثانية'; return; }
    const h = await hashPin(L.normDigits($('#lockIn').value), S.settings.pinSalt);
    if (h === S.settings.pinHash) { failedPins = 0; d.remove(); } else { failedPins++; $('#lockIn').value = ''; $('#lockMsg').textContent = 'رقم غلط'; if (failedPins >= 5) setTimeout(() => failedPins = 0, 30000); }
  };
  $('#lockGo').onclick = go; $('#lockIn').addEventListener('keydown', e => e.key === 'Enter' && go()); $('#lockIn').focus();
}
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => { if (document.hidden) hiddenAt = Date.now(); else if (hiddenAt && Date.now() - hiddenAt > 60000) showLock(); });

// ---------- demo seed (only in ?demo mode, separate database) ----------
async function seedDemo() {
  if (Object.keys(S.products).length) return;
  const mk = (o) => tx(d => L.saveProduct(d, o));
  const oxy = await mk({ name: 'أوكسي تتراسيكلين 20%', category: 'مضاد حيوي', packUnit: 'زجاجة', baseUnit: 'مل', unitsPerPack: 100, pricePack: 18000, priceBase: 200, openedDays: 28, minPacks: 3 });
  const iver = await mk({ name: 'ايفرمكتين حقن', category: 'طفيليات', packUnit: 'زجاجة', baseUnit: 'مل', unitsPerPack: 50, pricePack: 9500, priceBase: 220, openedDays: 28, minPacks: 2 });
  const vit = await mk({ name: 'فيتامين AD3E', category: 'فيتامينات', packUnit: 'زجاجة', baseUnit: 'مل', unitsPerPack: 100, pricePack: 14000, priceBase: null, openedDays: null, minPacks: 2 });
  const tab = await mk({ name: 'أقراص ألبندازول', category: 'طفيليات', packUnit: 'علبة', baseUnit: 'قرص', unitsPerPack: 20, pricePack: 6000, priceBase: 350, minPacks: 5 });
  const syr = await mk({ name: 'سرنجة 10 مل', category: 'مستلزمات', packUnit: 'علبة', baseUnit: 'سرنجة', unitsPerPack: 100, pricePack: 9000, priceBase: 100, minPacks: 1 });
  const vac = await mk({ name: 'لقاح الحمى القلاعية', category: 'لقاحات', packUnit: 'زجاجة', baseUnit: 'جرعة', unitsPerPack: 10, pricePack: 25000, priceBase: 2800, openedDays: 1, minPacks: 1 });
  await tx(d => L.receivePurchase(d, { supplier: 'شركة النيل للأدوية', lines: [
    { productId: oxy.id, packs: 8, costPack: 13000, expiry: '2027-08-15', batchNo: 'OX-221' }, { productId: oxy.id, packs: 2, costPack: 12500, expiry: '2027-01-20', batchNo: 'OX-198' },
    { productId: iver.id, packs: 6, costPack: 6800, expiry: '2027-05-10', batchNo: 'IV-77' }, { productId: vit.id, packs: 1, costPack: 10500, expiry: '2027-03-01', batchNo: 'AD-12' },
    { productId: tab.id, packs: 12, costPack: 4200, expiry: '2028-02-01' }, { productId: syr.id, packs: 4, costPack: 6500, expiry: '2029-01-01' }, { productId: vac.id, packs: 3, costPack: 19000, expiry: '2027-02-10', batchNo: 'FM-5' }], paid: 90000 }));
  const c1 = await tx(d => L.saveCustomer(d, { name: 'الحاج محمود عبد الله', phone: '01001234567', kind: 'breeder', note: 'مزرعة مواشي' }));
  const c2 = await tx(d => L.saveCustomer(d, { name: 'أ. سعيد فؤاد', phone: '01112223344', kind: 'breeder' }));
  await tx(d => L.saveCustomer(d, { name: 'عيادة الأمل', phone: '01255566677', kind: 'client' }));
  await tx(d => L.transferStock(d, { productId: oxy.id, from: 'clinic', to: 'bag', packs: 2 }));
  await tx(d => L.transferStock(d, { productId: iver.id, from: 'clinic', to: 'bag', packs: 2 }));
  await tx(d => L.transferStock(d, { productId: syr.id, from: 'clinic', to: 'bag', packs: 1 }));
  await tx(d => L.makeSale(d, { customerId: c1.id, lines: [{ productId: oxy.id, unit: 'base', n: 40, unitPrice: 200 }, { productId: syr.id, unit: 'base', n: 5, unitPrice: 100 }], paid: 3000 }));
  await tx(d => L.makeSale(d, { lines: [{ productId: tab.id, unit: 'pack', n: 1, unitPrice: 6000 }] }));
  await tx(d => L.makeSale(d, { customerId: c2.id, location: 'bag', lines: [{ productId: iver.id, unit: 'base', n: 30, unitPrice: 220 }], paid: 2000, via: 'field' }));
  await tx(d => L.collectPayment(d, { customerId: c1.id, amount: 2000, via: 'field', note: 'تحصيل من المزرعة' }));
}

// ---------- boot ----------
(async function boot() {
  try {
    db = await DB.openDb(DEMO ? 'ayadati-demo' : 'ayadati-main');
    S = await DB.loadState(db); ctx = L.makeCtx(S, { now: nowLocal });
    if (DEMO) await seedDemo();
    navigator.storage?.persist?.();
    if (!location.hash) location.hash = '#/home';
    route(); showLock();
    if (params.has('lock') && S.settings.pinOn) showLock();
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      const hadCtl = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.register('sw.js').then(r => r.update().catch(() => { })).catch(() => { });
      // New version took over: reload once, unless he is in the middle of a cart or a form (then just tell him).
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!hadCtl) return;
        const mid = busy || $('#sheet-root').firstChild || /^#\/(sell|purchase)/.test(location.hash);
        if (mid) toast('في نسخة جديدة. اقفل التطبيق وافتحه تاني لتحديثه'); else location.reload();
      });
    }
    window.__app = { get S() { return S; }, L, tx, saveSettings, loadFresh: () => DB.loadState(db) };
  } catch (e) {
    console.error(e);
    $('#app').innerHTML = `<div class="boot"><div class="err">تعذر فتح قاعدة البيانات على المتصفح ده: ${esc(e.message || e)}</div><p>لو بتفتح من واجهة معاينة داخل تطبيق (زي واتساب)، افتح الرابط في Chrome أو Safari.</p></div>`;
  }
})();
