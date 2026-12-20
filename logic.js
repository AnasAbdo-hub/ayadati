// Pure domain logic. No DOM, no IndexedDB. Money = integer piasters (1 EGP = 100). Quantity = integer base units.
export const LOC = { clinic: 'clinic', bag: 'bag' };
export class AppError extends Error { constructor(code, msg, extra) { super(msg); this.code = code; this.extra = extra || {}; } }

// ---------- money / numbers (integers only) ----------
const AR = '٠١٢٣٤٥٦٧٨٩';
export function normDigits(s) { return String(s ?? '').replace(/[٠-٩]/g, d => AR.indexOf(d)).replace(/[٫,]/g, '.').replace(/[٬\s]/g, ''); }
// "12.5" -> 1250. Rejects more than 2 decimals, negatives, junk.
export function toPi(str) {
  const s = normDigits(str);
  if (!/^\d+(\.\d{0,2})?$/.test(s)) throw new AppError('BAD_MONEY', 'مبلغ غير صحيح');
  const [i, f = ''] = s.split('.');
  return Number(i) * 100 + Number((f + '00').slice(0, 2));
}
export function toInt(str) {
  const s = normDigits(str);
  if (!/^\d+$/.test(s)) throw new AppError('BAD_INT', 'رقم غير صحيح');
  return Number(s);
}
export function fmtMoney(pi) {
  const neg = pi < 0; pi = Math.abs(pi);
  const i = Math.floor(pi / 100), f = pi % 100;
  const is = String(i).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (neg ? '-' : '') + is + (f ? '.' + String(f).padStart(2, '0') : '');
}
// round-half-up of a*b/c for non-negative integers
export function mulDiv(a, b, c) { return Math.floor((2 * a * b + c) / (2 * c)); }

// ---------- dates ----------
export const dayOf = iso => iso.slice(0, 10);
export function addDays(dateStr, n) { const d = new Date(dateStr + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
export function daysBetween(a, b) { return Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 86400000); }

// ---------- state & drafts ----------
export const STORES = ['products', 'batches', 'customers', 'sales', 'moves', 'ledger', 'purchases', 'stocktakes', 'settlements'];
export function emptyState() { const s = { settings: {} }; STORES.forEach(k => s[k] = {}); return s; }

export function draft(ctx) {
  const overlay = {}; const ops = [];
  const d = {
    ctx,
    get(store, id) { const o = overlay[store + '/' + id]; return o ? o : ctx.state[store][id]; },
    put(store, obj) { const c = JSON.parse(JSON.stringify(obj)); overlay[store + '/' + c.id] = c; ops.push([store, c]); return c; },
    list(store) { const m = new Map(Object.entries(ctx.state[store])); for (const k in overlay) { const [s, id] = k.split('/'); if (s === store) m.set(id, overlay[k]); } return [...m.values()]; },
    id(prefix) { return prefix + '_' + ctx.id(); },
    ops() { // last write per object wins
      const m = new Map(); ops.forEach(([s, o]) => m.set(s + '/' + o.id, [s, o])); return [...m.values()];
    },
  };
  return d;
}
export function applyOps(state, ops) { ops.forEach(([s, o]) => { state[s][o.id] = o; }); return state; }
export function makeCtx(state, { now = () => new Date().toISOString(), id } = {}) {
  let n = 0;
  return { state, now, id: id || (() => (globalThis.crypto?.randomUUID ? crypto.randomUUID().replace(/-/g, '').slice(0, 12) : Date.now().toString(36) + (n++) + Math.random().toString(36).slice(2, 6))) };
}
export function run(ctx, fn) { const d = draft(ctx); const result = fn(d); const ops = d.ops(); applyOps(ctx.state, ops); return { ops, result }; }

// ---------- categories ----------
// The list the counter picks from. Free text is still allowed ("أخرى"), so nothing an older record holds breaks.
export const CATEGORIES = ['مضاد حيوي', 'طفيليات داخلية', 'طفيليات دم', 'طفيليات خارجية ومبيدات', 'مضاد كوكسيديا', 'فيتامينات ومعادن', 'الجهاز الهضمي', 'مسكنات وكورتيزون', 'حساسية', 'جلد ومراهم', 'هرمونات وتناسل', 'مستلزمات وأخرى', 'محتاج تصنيف'];
export const OTHER_CATEGORY = 'أخرى';
// Products in one category, alphabetically. Empty category = "بدون تصنيف".
export function productsInCategory(products, category) {
  const list = Array.isArray(products) ? products : Object.values(products || {});
  const want = String(category || '').trim();
  return list.filter(p => !p.archived && String(p.category || '').trim() === want).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
}
// Categories that actually hold products, with their counts, for the counter screen.
export function categoryCounts(products) {
  const list = Array.isArray(products) ? products : Object.values(products || {});
  const m = new Map();
  for (const p of list) { if (p.archived) continue; const c = String(p.category || '').trim() || 'بدون تصنيف'; m.set(c, (m.get(c) || 0) + 1); }
  const known = CATEGORIES.filter(c => m.has(c));
  const rest = [...m.keys()].filter(c => !CATEGORIES.includes(c) && c !== 'بدون تصنيف').sort((a, b) => a.localeCompare(b, 'ar'));
  const out = [...known, ...rest];
  if (m.has('بدون تصنيف')) out.push('بدون تصنيف');
  return out.map(c => ({ category: c, count: m.get(c) }));
}

// ---------- products ----------
export function validateProduct(p) {
  if (!p.name || !p.name.trim()) throw new AppError('NAME', 'اسم المنتج مطلوب');
  if (!Number.isInteger(p.unitsPerPack) || p.unitsPerPack < 1) throw new AppError('UPP', 'عدد الوحدات في العبوة لازم رقم صحيح من 1 فأكثر');
  if (!p.packUnit || !p.baseUnit) throw new AppError('UNIT', 'اكتب اسم العبوة واسم الوحدة');
  for (const k of ['pricePack', 'priceBase']) if (p[k] != null && (!Number.isInteger(p[k]) || p[k] < 0)) throw new AppError('PRICE', 'سعر غير صحيح');
  if (p.openedDays != null && (!Number.isInteger(p.openedDays) || p.openedDays < 1)) throw new AppError('OPEN', 'مدة بعد الفتح لازم عدد أيام صحيح');
}
export function saveProduct(d, input) {
  const existing = input.id ? d.get('products', input.id) : null;
  // Pack size may be corrected even after the product has stock. Stock is stored in base units,
  // so the physical quantity stays exactly what it was and only the pack count is re-read.
  const p = { id: input.id || d.id('p'), name: input.name.trim(), category: (input.category || '').trim(), note: String(input.note ?? existing?.note ?? '').trim(),
    status: ['ordered', 'hold'].includes(input.status ?? existing?.status ?? '') ? (input.status ?? existing?.status) : '',
    packUnit: input.packUnit.trim(), baseUnit: input.baseUnit.trim(),
    unitsPerPack: input.unitsPerPack, pricePack: input.pricePack ?? null, priceBase: input.priceBase ?? null, openedDays: input.openedDays ?? null,
    minPacks: input.minPacks ?? 0, archived: !!input.archived, createdAt: existing?.createdAt || d.ctx.now() };
  validateProduct(p); d.put('products', p); return p;
}
// ---------- product names: duplicates, search, bulk add ----------
// Two names are "the same product" when they match after this: no tashkeel/tatweel, unified alef/ya/ta-marbuta,
// Arabic-Indic digits read as numbers, punctuation and extra spaces dropped, Latin lowercased.
export function normName(s) {
  return String(s ?? '')
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/[ىئ]/g, 'ي').replace(/ؤ/g, 'و')
    .replace(/ة/g, 'ه')
    .replace(/[٠-٩]/g, d => String(AR.indexOf(d)))
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim().toLowerCase();
}
// Existing product whose name is the same product as `name`, or null. Pass excludeId when editing.
export function findProductByName(products, name, excludeId) {
  const k = normName(name); if (!k) return null;
  const list = Array.isArray(products) ? products : Object.values(products || {});
  return list.find(p => p.id !== excludeId && normName(p.name) === k) || null;
}
// Type-ahead: exact first, then starts-with, then contains.
export function searchProducts(products, q, limit = 6) {
  const k = normName(q); if (!k) return [];
  const list = (Array.isArray(products) ? products : Object.values(products || {})).filter(p => !p.archived);
  const out = [];
  for (const p of list) { const n = normName(p.name); if (!n) continue;
    if (n === k) out.push([0, p]); else if (n.startsWith(k)) out.push([1, p]); else if (n.includes(k)) out.push([2, p]); }
  return out.sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name, 'ar')).slice(0, limit).map(x => x[1]);
}
// Save many products from one grid, in one draft (so the caller's transaction saves all or nothing).
// Empty rows are ignored. A row whose name already exists is skipped, not added again.
// Any invalid row throws before anything is saved.
export function saveProductsBulk(d, rows) {
  const created = [], skipped = [], errors = [];
  rows.forEach((r, i) => {
    const rowNo = i + 1;
    const name = String(r.name || '').trim();
    // The unit columns always carry defaults, so they alone do not make a row "filled".
    const touched = ['name', 'category', 'pricePack', 'priceBase', 'openedDays', 'minPacks']
      .some(k => String(r[k] == null ? '' : r[k]).trim() !== '');
    if (!touched) return;
    if (!name) { errors.push({ row: rowNo, msg: 'اكتب اسم المنتج' }); return; }
    const dup = findProductByName(d.list('products'), name);
    if (dup) { skipped.push({ row: rowNo, name, existing: dup.name }); return; }
    try {
      const num = (v, fn) => { const s = String(v == null ? '' : v).trim(); return s === '' ? null : fn(s); };
      let packUnit = String(r.packUnit || '').trim() || 'علبة';
      let baseUnit = String(r.baseUnit || '').trim() || 'وحدة';
      const unitsPerPack = num(r.upp, toInt) ?? 1;
      if (unitsPerPack === 1 && baseUnit === 'وحدة') baseUnit = packUnit;
      created.push(saveProduct(d, {
        name, category: String(r.category || '').trim(), note: String(r.note || '').trim(), status: r.status === 'ordered' ? 'ordered' : '',
        packUnit, baseUnit, unitsPerPack,
        pricePack: num(r.pricePack, toPi), priceBase: num(r.priceBase, toPi),
        openedDays: num(r.openedDays, toInt), minPacks: num(r.minPacks, toInt) || 0,
      }));
    } catch (e) {
      errors.push({ row: rowNo, msg: e instanceof AppError ? e.message : 'قيمة غير صحيحة في الصف' });
    }
  });
  if (errors.length) throw new AppError('BULK', `في ${errors.length} صف محتاج تصحيح`, { errors, skipped });
  return { created, skipped };
}
// ---------- import a shelf list: products + one opening-stock purchase ----------
// Runs in the caller's draft, so the whole list lands or nothing does. A name that already exists is
// skipped and reported, never overwritten. Rows with status 'ordered' (paid, still with the supplier)
// become products with no stock, so they are visible instead of missing.
// list rows: { name, category, note, flag, status, pack, base, upp, qty, price (EGP per pack), latin }
const rawQty = r => { const v = String(r?.qty ?? '').trim(); return v === '' ? 0 : toInt(v); };
const rawPrice = r => { const v = String(r?.price ?? '').trim(); return v === '' ? null : toPi(v); };

// One file row, validated and normalised. Throws AppError with a readable message.
function parseImportRow(r, rowNo) {
  const raw = v => String(v ?? '').trim();
  const name = raw(r?.name);
  if (!name) throw new AppError('NAME', 'صف من غير اسم منتج');
  const upp = raw(r.upp) === '' ? 1 : toInt(raw(r.upp));
  const qty = raw(r.qty) === '' ? 0 : toInt(raw(r.qty));
  let price = raw(r.price) === '' ? null : toPi(raw(r.price));
  if (price === 0) price = null; // a zero in a list means "not recorded", not free
  if (upp < 1) throw new AppError('UPP', 'عدد الوحدات في العبوة لازم 1 فأكثر');
  if (qty < 0) throw new AppError('QTY', 'الكمية بالسالب');
  return {
    rowNo, name,
    alias: raw(r.alias),
    category: raw(r.category), latin: raw(r.latin),
    note: [raw(r.note), raw(r.flag)].filter(Boolean).join(' — '),
    status: r.status === 'ordered' ? 'ordered' : (r.hold === true || r.status === 'hold' || r.mark === true ? 'hold' : ''),
    packUnit: raw(r.pack) || 'علبة', baseUnit: raw(r.base) || 'وحدة',
    upp, qty, price,
  };
}
// What importing this row would change on a product that already exists, in plain Arabic.
function importRowChanges(cur, row) {
  const ch = [];
  if (row.upp !== cur.unitsPerPack) ch.push({ field: 'upp', text: `المقاس من ${cur.unitsPerPack} إلى ${row.upp}` });
  if (row.price != null && row.price !== cur.pricePack) ch.push({ field: 'price', text: `السعر من ${fmtMoney(cur.pricePack ?? 0)} إلى ${fmtMoney(row.price)}` });
  if (row.packUnit !== cur.packUnit) ch.push({ field: 'pack', text: `العبوة من ${cur.packUnit} إلى ${row.packUnit}` });
  if (row.baseUnit !== cur.baseUnit) ch.push({ field: 'base', text: `الوحدة من ${cur.baseUnit} إلى ${row.baseUnit}` });
  if (row.name !== cur.name) ch.push({ field: 'name', text: `الاسم من «${cur.name}» إلى «${row.name}»` });
  if ((row.category || '') !== (cur.category || '')) ch.push({ field: 'category', text: `التصنيف من «${cur.category || 'بدون'}» إلى «${row.category || 'بدون'}»` });
  return ch;
}
// Read-only preview for the import screen: existing products with no batch history that the file
// would fill and correct, with exactly what will change.
export function importFillPreview(products, batches, list) {
  const plist = Array.isArray(products) ? products : Object.values(products || {});
  const blist = Array.isArray(batches) ? batches : Object.values(batches || {});
  const out = [];
  for (const r of (Array.isArray(list) ? list : [])) {
    let row; try { row = parseImportRow(r, 0); } catch { continue; }
    const dup = findProductByName(plist, row.name) || (row.alias ? findProductByName(plist, row.alias) : null); if (!dup) continue;
    if (blist.some(b => b.productId === dup.id)) continue;   // has history: never rewritten
    if (!(row.qty > 0 && row.price != null)) continue;
    out.push({ name: row.name, changes: importRowChanges(dup, row), qty: row.qty, price: row.price });
  }
  return out;
}

export function importProductList(d, list, { supplier = 'رصيد افتتاحي', date = null, note = 'رصيد افتتاحي — قائمة الرف' } = {}) {
  if (!Array.isArray(list) || !list.length) throw new AppError('LIST', 'القائمة فاضية');
  const skipped = [], errors = [], rows = [], filled = [];
  list.forEach((r, i) => {
    const rowNo = i + 1;
    let row;
    try { row = parseImportRow(r, rowNo); }
    catch (e) { errors.push({ row: rowNo, msg: e instanceof AppError ? e.message : 'قيمة غير صحيحة' }); return; }
    // a row that was renamed in the list carries its old spelling, so the existing product is found
    // and renamed rather than added a second time
    const dup = findProductByName(d.list('products'), row.name) || (row.alias ? findProductByName(d.list('products'), row.alias) : null);
    if (dup) {
      if (row.alias && dup.name !== row.name && findProductByName(d.list('products'), row.name) == null) {
        d.put('products', { ...d.get('products', dup.id), name: row.name });
        dup.name = row.name;
      }
      // An existing product that has never had a batch (an earlier import that wrote no stock) is filled
      // from this file, and corrected with this file's details. A product with any batch history is
      // never touched, so this can neither double-count nor rewrite anything that already moved.
      const hasHistory = d.list('batches').some(b => b.productId === dup.id);
      if (!hasHistory && row.qty > 0 && row.price != null) {
        filled.push({ ...row, productId: dup.id, existing: dup.name, changes: importRowChanges(dup, row) });
      } else skipped.push({ row: rowNo, name: row.name, existing: dup.name });
      return;
    }
    rows.push(row);
  });
  if (errors.length) throw new AppError('LIST', `في ${errors.length} صف محتاج تصحيح`, { errors, skipped });
  const created = [], lines = [];
  for (const r of rows) {
    const p = saveProduct(d, { name: r.name, category: r.category, note: r.note, status: r.status, packUnit: r.packUnit, baseUnit: r.baseUnit, unitsPerPack: r.upp, pricePack: r.price });
    created.push(p);
    // every row gets its stock at his cost; a review or ordered badge never keeps it out of stock or the total.
    // A row with no recorded price still gets its stock, with the cost left at zero and said so in the note.
    if (r.qty > 0) {
      if (r.price != null) lines.push({ productId: p.id, packs: r.qty, costPack: r.price });
      else {
        lines.push({ productId: p.id, packs: r.qty, costPack: 0 });
        const cur = d.get('products', p.id);
        if (!/السعر/.test(cur.note || '')) d.put('products', { ...cur, note: [cur.note, 'السعر مش متسجل — اكتبه'].filter(Boolean).join(' — ') });
      }
    }
  }
  for (const f of filled) {
    const cur = d.get('products', f.productId);
    saveProduct(d, { ...cur, name: f.name, category: f.category, note: f.note, status: f.status, packUnit: f.packUnit, baseUnit: f.baseUnit, unitsPerPack: f.upp, pricePack: f.price });
    lines.push({ productId: f.productId, packs: f.qty, costPack: f.price });
  }
  let purchaseId = null, total = 0;
  if (lines.length) {
    total = lines.reduce((a, l) => a + l.costPack * l.packs, 0); // same arithmetic receivePurchase uses: costPack per pack x packs
    purchaseId = receivePurchase(d, { supplier, date, lines, paid: total, note });
  }
  return { created, skipped, filled, purchaseId, total, orderedCount: created.filter(p => p.status === 'ordered').length, heldCount: created.filter(p => p.status === 'hold').length };
}

// Correct the stock of one product from the product screen, in one step, with a written reason.
// It is not a silent overwrite: the difference lands in the movement ledger like any other change.
export function correctStock(d, { productId, location = 'clinic', newQty, reason, today = null }) {
  const p = d.get('products', productId);
  if (!p) throw new AppError('NOPROD', 'منتج غير موجود');
  if (!Number.isInteger(newQty) || newQty < 0) throw new AppError('QTY', 'الرصيد الجديد لازم رقم صحيح من صفر فأكثر');
  if (!String(reason ?? '').trim()) throw new AppError('NOTE', 'اكتب سبب التصحيح');
  const bs = d.list('batches').filter(b => b.productId === productId && b.location === location);
  const current = bs.reduce((a, b) => a + b.qty, 0);
  let delta = newQty - current;
  if (delta === 0) throw new AppError('SAME', 'الرصيد زي ما هو، مفيش حاجة تتغير');
  const touched = [];
  if (delta > 0) {
    // add to the newest batch of this location; if there is none, open one at the last known cost
    const newest = bs.slice().sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0];
    if (newest) { touched.push(adjustBatch(d, { batchId: newest.id, delta, reason, type: 'adjust' }).id); }
    else {
      const cost = p.pricePack ?? 0;
      const bid = d.id('b');
      const b = d.put('batches', { id: bid, lotId: bid, productId, location, batchNo: '', expiry: null, qty: delta, openQty: 0, openedAt: null, costPerPack: cost, purchaseId: null, createdAt: d.ctx.now() });
      move(d, 'adjust', b, delta, null, { reason });
      touched.push(bid);
    }
  } else {
    let need = -delta;
    const order = bs.filter(b => b.qty > 0).sort((a, b) => String(a.expiry || '9999').localeCompare(String(b.expiry || '9999')) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    for (const b of order) {
      if (!need) break;
      const take = Math.min(need, b.qty);
      adjustBatch(d, { batchId: b.id, delta: -take, reason, type: 'adjust' });
      need -= take; touched.push(b.id);
    }
    if (need) throw new AppError('NEG', 'مينفعش الرصيد يبقى بالسالب');
  }
  return { from: current, to: newQty, delta, batches: touched };
}

export function unitPrice(p, unit) { // piasters per chosen unit
  if (unit === 'pack') return p.pricePack ?? (p.priceBase != null ? p.priceBase * p.unitsPerPack : 0);
  return p.priceBase ?? (p.pricePack != null ? mulDiv(p.pricePack, 1, p.unitsPerPack) : 0);
}

// ---------- batches ----------
export function effExpiry(p, b) { // earliest date by which the batch must go (sealed expiry)
  return b.expiry || '9999-12-31';
}
export function openExpiry(p, b) { return b.openQty > 0 && b.openedAt && p.openedDays ? addDays(b.openedAt, p.openedDays) : null; }
export function batchStatus(p, b, today) {
  const sealedExpired = !!b.expiry && b.expiry < today;
  const oe = openExpiry(p, b);
  const openExpired = !!oe && oe < today;
  return { sealedExpired, openExpired, openExpiry: oe };
}
export function sellable(p, b, today) { // base units that can be sold/moved now (non-expired)
  const s = batchStatus(p, b, today);
  if (s.sealedExpired) return 0;
  const sealed = b.qty - b.openQty;
  if (s.openExpired) return Math.floor(sealed / p.unitsPerPack) * p.unitsPerPack;
  return b.qty;
}
export function stockOf(state, productId, loc) {
  return Object.values(state.batches).reduce((a, b) => a + (b.productId === productId && (!loc || b.location === loc) ? b.qty : 0), 0);
}
export function sellableOf(state, productId, loc, today) {
  return Object.values(state.batches).reduce((a, b) => a + (b.productId === productId && b.location === loc ? sellable(state.products[productId], b, today) : 0), 0);
}
function move(d, type, b, qtyDelta, ref, extra) {
  const m = { id: d.id('m'), ts: d.ctx.now(), type, productId: b.productId, batchId: b.id, location: b.location, qty: qtyDelta, ref: ref || null, ...(extra || {}) };
  d.put('moves', m); return m;
}
function fefo(d, productId, loc, today) {
  return d.list('batches').filter(b => b.productId === productId && b.location === loc && b.qty > 0)
    .sort((a, b) => (a.expiry || '9999').localeCompare(b.expiry || '9999') || a.createdAt.localeCompare(b.createdAt));
}
// take n base units for a sale: open remainder first, then sealed. Returns allocations.
function takeForSale(d, p, productId, loc, n, today, ref) {
  const allocs = []; let need = n;
  for (const b0 of fefo(d, productId, loc, today)) {
    if (need <= 0) break;
    const st = batchStatus(p, b0, today);
    if (st.sealedExpired) continue;
    const b = JSON.parse(JSON.stringify(b0));
    let avail = sellable(p, b, today); if (avail <= 0) continue;
    let take = Math.min(need, avail);
    if (st.openExpired) take = Math.floor(take / p.unitsPerPack) * p.unitsPerPack; // only whole sealed packs
    if (take <= 0) continue;
    let rest = take;
    if (!st.openExpired && b.openQty > 0) { const u = Math.min(rest, b.openQty); b.openQty -= u; rest -= u; }
    if (rest > 0 && p.openedDays) {
      const part = rest % p.unitsPerPack;
      if (part) { b.openQty = p.unitsPerPack - part; b.openedAt = today; }
    }
    if (b.openQty === 0) b.openedAt = null;
    b.qty -= take;
    d.put('batches', b);
    const cost = mulDiv(b.costPerPack, take, p.unitsPerPack);
    move(d, 'sale', b, -take, ref);
    allocs.push({ batchId: b.id, qty: take, cost });
    need -= take;
  }
  if (need > 0) throw new AppError('INSUFFICIENT', `الكمية المتاحة (غير المنتهية) أقل من المطلوب بـ ${need}`, { short: need });
  return allocs;
}

// ---------- purchases ----------
export function receivePurchase(d, { supplier = '', date, lines, paid = 0, note = '' }) {
  if (!lines?.length) throw new AppError('EMPTY', 'ضيف صنف واحد على الأقل');
  const id = d.id('pu'); let total = 0; const outLines = [];
  for (const l of lines) {
    const p = d.get('products', l.productId); if (!p) throw new AppError('NOPROD', 'منتج غير موجود');
    if (!Number.isInteger(l.packs) || l.packs < 0 || !Number.isInteger(l.extraBase || 0)) throw new AppError('QTY', 'كمية غير صحيحة');
    const qty = l.packs * p.unitsPerPack + (l.extraBase || 0);
    if (qty <= 0) throw new AppError('QTY', 'الكمية لازم أكبر من صفر');
    if (!Number.isInteger(l.costPack) || l.costPack < 0) throw new AppError('COST', 'تكلفة غير صحيحة');
    const lineTotal = mulDiv(l.costPack, qty, p.unitsPerPack);
    const bid = d.id('b'); const b = d.put('batches', { id: bid, lotId: bid, productId: p.id, location: LOC.clinic, batchNo: l.batchNo || '', expiry: l.expiry || null,
      qty, openQty: 0, openedAt: null, costPerPack: l.costPack, purchaseId: id, createdAt: d.ctx.now() });
    move(d, 'purchase', b, qty, id);
    total += lineTotal; outLines.push({ productId: p.id, batchId: b.id, qty, costPack: l.costPack, lineTotal });
  }
  if (paid < 0 || paid > total) throw new AppError('PAID', 'المدفوع لازم يكون بين صفر وإجمالي الفاتورة');
  d.put('purchases', { id, ts: d.ctx.now(), date: date || dayOf(d.ctx.now()), supplier, lines: outLines, total, paid, payments: [], note });
  return id;
}
export function paySupplier(d, purchaseId, amount) {
  const pu = JSON.parse(JSON.stringify(d.get('purchases', purchaseId)));
  if (!Number.isInteger(amount) || amount <= 0 || pu.paid + amount > pu.total) throw new AppError('PAID', 'مبلغ السداد أكبر من المتبقي');
  pu.paid += amount; pu.payments.push({ ts: d.ctx.now(), amount }); d.put('purchases', pu); return pu;
}

// ---------- customers & debts ----------
export function saveCustomer(d, c) {
  if (!c.name?.trim()) throw new AppError('NAME', 'اسم العميل مطلوب');
  const ex = c.id ? d.get('customers', c.id) : null;
  return d.put('customers', { id: c.id || d.id('c'), name: c.name.trim(), phone: c.phone || '', kind: c.kind || 'client', note: c.note || '', createdAt: ex?.createdAt || d.ctx.now() });
}
export function balanceOf(state, customerId) { return Object.values(state.ledger).reduce((a, e) => a + (e.customerId === customerId ? e.amount : 0), 0); }
function ledger(d, customerId, type, amount, extra) {
  const e = { id: d.id('l'), ts: d.ctx.now(), customerId, type, amount, ...(extra || {}) }; d.put('ledger', e); return e;
}
export function collectPayment(d, { customerId, amount, via = 'clinic', note = '', allowAdvance = false }) {
  if (!d.get('customers', customerId)) throw new AppError('NOCUST', 'عميل غير موجود');
  if (!Number.isInteger(amount) || amount <= 0) throw new AppError('AMOUNT', 'المبلغ لازم أكبر من صفر');
  const bal = d.list('ledger').reduce((a, e) => a + (e.customerId === customerId ? e.amount : 0), 0);
  if (!allowAdvance && amount > bal) throw new AppError('OVERPAY', 'المبلغ أكبر من المديونية', { balance: bal });
  return ledger(d, customerId, 'payment', -amount, { via, note });
}
export function adjustDebt(d, { customerId, amount, note }) { // signed
  if (!Number.isInteger(amount) || amount === 0) throw new AppError('AMOUNT', 'مبلغ غير صحيح');
  if (!note?.trim()) throw new AppError('NOTE', 'اكتب سبب التعديل');
  return ledger(d, customerId, 'adjustment', amount, { note });
}
export function reversePayment(d, ledgerId, reason) {
  const e = d.get('ledger', ledgerId);
  if (!e || e.type !== 'payment' || e.reversedBy) throw new AppError('NOREV', 'مينفعش تلغي الحركة دي');
  const r = ledger(d, e.customerId, 'payment_void', -e.amount, { ref: e.id, note: reason || '' });
  d.put('ledger', { ...e, reversedBy: r.id }); return r;
}

// ---------- sales ----------
// lines: [{productId, unit:'pack'|'base', n, unitPrice}] ; paid = cash received now
export function makeSale(d, { customerId = null, location = LOC.clinic, lines, paid, via, note = '' }) {
  if (!lines?.length) throw new AppError('EMPTY', 'السلة فاضية');
  const today = dayOf(d.ctx.now()); const id = d.id('s');
  // merge needed qty per product (same product in 2 lines must see combined availability)
  let total = 0; const outLines = [];
  for (const l of lines) {
    const p = d.get('products', l.productId); if (!p) throw new AppError('NOPROD', 'منتج غير موجود');
    if (!Number.isInteger(l.n) || l.n <= 0) throw new AppError('QTY', 'الكمية لازم رقم صحيح أكبر من صفر');
    if (!Number.isInteger(l.unitPrice) || l.unitPrice < 0) throw new AppError('PRICE', 'سعر غير صحيح');
    const qty = l.unit === 'pack' ? l.n * p.unitsPerPack : l.n;
    const lineTotal = l.n * l.unitPrice;
    let allocs;
    try { allocs = takeForSale(d, p, p.id, location, qty, today, id); }
    catch (e) { if (e.code === 'INSUFFICIENT') throw new AppError('INSUFFICIENT', `${p.name}: المتاح مش كفاية`, { productId: p.id, short: e.extra.short }); throw e; }
    outLines.push({ productId: p.id, name: p.name, unit: l.unit, n: l.n, unitName: l.unit === 'pack' ? p.packUnit : p.baseUnit, qty, unitPrice: l.unitPrice, lineTotal, allocs, cost: allocs.reduce((a, x) => a + x.cost, 0) });
    total += lineTotal;
  }
  if (paid == null) paid = total;
  if (!Number.isInteger(paid) || paid < 0 || paid > total) throw new AppError('PAID', 'المدفوع لازم يكون بين صفر والإجمالي');
  const debt = total - paid;
  if (debt > 0 && !customerId) throw new AppError('NOCUST', 'البيع الآجل محتاج اختيار عميل');
  if (customerId && !d.get('customers', customerId)) throw new AppError('NOCUST', 'عميل غير موجود');
  const sale = { id, ts: d.ctx.now(), customerId, location, lines: outLines, total, paid, debt, cost: outLines.reduce((a, l) => a + l.cost, 0), via: via || (location === LOC.bag ? 'field' : 'clinic'), note, voided: false };
  d.put('sales', sale);
  if (debt > 0) ledger(d, customerId, 'sale_debt', debt, { saleId: id, via: sale.via });
  return sale;
}
export function voidSale(d, saleId, reason) {
  const s0 = d.get('sales', saleId);
  if (!s0 || s0.voided) throw new AppError('NOVOID', 'العملية دي ملغية بالفعل أو غير موجودة');
  if (!reason?.trim()) throw new AppError('NOTE', 'اكتب سبب الإلغاء');
  const s = JSON.parse(JSON.stringify(s0));
  for (const l of s.lines) for (const a of l.allocs) {
    const b = JSON.parse(JSON.stringify(d.get('batches', a.batchId)));
    b.qty += a.qty; d.put('batches', b); move(d, 'void_sale', b, a.qty, saleId);
  }
  if (s.debt > 0) ledger(d, s.customerId, 'sale_void', -s.debt, { saleId, note: reason });
  s.voided = true; s.voidReason = reason; s.voidedAt = d.ctx.now(); d.put('sales', s); return s;
}

// ---------- bag (field) custody ----------
export function transferStock(d, { productId, from, to, packs = 0, moveOpen = false }) {
  const p = d.get('products', productId); if (!p) throw new AppError('NOPROD', 'منتج غير موجود');
  if (from === to) throw new AppError('SAME', 'المصدر والوجهة نفس المكان');
  const today = dayOf(d.ctx.now()); const ref = d.id('t');
  let need = packs * p.unitsPerPack; let moved = 0;
  const dest = (src, qty, openQty, openedAt) => {
    let t = d.list('batches').find(x => x.lotId === (src.lotId || src.id) && x.location === to);
    t = t ? JSON.parse(JSON.stringify(t)) : { id: d.id('b'), lotId: src.lotId || src.id, productId, location: to, batchNo: src.batchNo, expiry: src.expiry, qty: 0, openQty: 0, openedAt: null, costPerPack: src.costPerPack, purchaseId: src.purchaseId, createdAt: src.createdAt };
    if (openQty && t.openQty) throw new AppError('OPENCONF', 'الوجهة فيها عبوة مفتوحة من نفس الدفعة');
    t.qty += qty; if (openQty) { t.openQty = openQty; t.openedAt = openedAt; }
    d.put('batches', t); move(d, 'transfer_in', t, qty, ref);
  };
  if (moveOpen) {
    for (const b0 of d.list('batches').filter(b => b.productId === productId && b.location === from && b.openQty > 0)) {
      const b = JSON.parse(JSON.stringify(b0)); const oq = b.openQty, oa = b.openedAt;
      b.qty -= oq; b.openQty = 0; b.openedAt = null; d.put('batches', b); move(d, 'transfer_out', b, -oq, ref); dest(b, oq, oq, oa); moved += oq;
    }
  }
  for (const b0 of fefo(d, productId, from, today)) {
    if (need <= 0) break;
    const st = batchStatus(p, b0, today); if (st.sealedExpired) continue;
    const sealed = Math.floor((b0.qty - b0.openQty) / p.unitsPerPack) * p.unitsPerPack;
    const take = Math.min(need, sealed); if (take <= 0) continue;
    const b = JSON.parse(JSON.stringify(b0)); b.qty -= take; d.put('batches', b); move(d, 'transfer_out', b, -take, ref); dest(b, take, 0, null);
    need -= take; moved += take;
  }
  if (need > 0) throw new AppError('INSUFFICIENT', `العبوات المقفولة المتاحة أقل من المطلوب`, { short: need });
  if (moved === 0) throw new AppError('QTY', 'مفيش حاجة تتنقل');
  return { ref, moved };
}
export function adjustBatch(d, { batchId, delta, reason, type = 'loss' }) {
  const b = JSON.parse(JSON.stringify(d.get('batches', batchId)));
  if (!reason?.trim()) throw new AppError('NOTE', 'اكتب السبب');
  if (!Number.isInteger(delta) || delta === 0) throw new AppError('QTY', 'كمية غير صحيحة');
  if (b.qty + delta < 0) throw new AppError('NEG', 'مينفعش الرصيد يبقى بالسالب');
  b.qty += delta; if (b.openQty > b.qty) b.openQty = b.qty; if (!b.openQty) b.openedAt = null;
  d.put('batches', b); move(d, type, b, delta, null, { reason }); return b;
}
export function writeOffOpen(d, batchId, reason = 'انتهاء مدة الاستخدام بعد الفتح') {
  const b = d.get('batches', batchId); if (!b || !b.openQty) throw new AppError('NOOPEN', 'مفيش عبوة مفتوحة');
  return adjustBatch(d, { batchId, delta: -b.openQty, reason, type: 'loss' });
}
export function doStocktake(d, { location, counts, note = '' }) {
  const id = d.id('st'); const diffs = [];
  for (const [batchId, counted] of Object.entries(counts)) {
    if (!Number.isInteger(counted) || counted < 0) throw new AppError('QTY', 'كمية غير صحيحة في الجرد');
    const b0 = d.get('batches', batchId); if (!b0 || b0.location !== location) continue;
    const delta = counted - b0.qty; if (delta === 0) continue;
    const b = JSON.parse(JSON.stringify(b0)); b.qty = counted; if (b.openQty > b.qty) b.openQty = b.qty; if (!b.openQty) b.openedAt = null;
    d.put('batches', b); move(d, 'stocktake', b, delta, id);
    const p = d.get('products', b.productId);
    diffs.push({ batchId, productId: b.productId, before: b0.qty, counted, delta, costValue: mulDiv(b.costPerPack, Math.abs(delta), p.unitsPerPack) * Math.sign(delta) });
  }
  d.put('stocktakes', { id, ts: d.ctx.now(), location, diffs, note }); return { id, diffs };
}
export function bagSince(state) { // activity since last settlement
  const last = Object.values(state.settlements).sort((a, b) => a.ts.localeCompare(b.ts)).pop();
  const since = last ? last.ts : '';
  const sales = Object.values(state.sales).filter(s => s.location === LOC.bag && !s.voided && s.ts > since);
  const pays = Object.values(state.ledger).filter(e => e.type === 'payment' && e.via === 'field' && !e.reversedBy && e.ts > since);
  const cashSales = sales.reduce((a, s) => a + s.paid, 0), collections = pays.reduce((a, e) => a - e.amount, 0);
  return { since, sales, pays, cashSales, collections, expectedCash: cashSales + collections, creditSales: sales.reduce((a, s) => a + s.debt, 0) };
}
export function settleBag(d, { countedCash, note = '' }) {
  const info = bagSince(d.ctx.state);
  if (!Number.isInteger(countedCash) || countedCash < 0) throw new AppError('AMOUNT', 'مبلغ غير صحيح');
  const s = { id: d.id('se'), ts: d.ctx.now(), expectedCash: info.expectedCash, countedCash, diff: countedCash - info.expectedCash, cashSales: info.cashSales, collections: info.collections, creditSales: info.creditSales, note };
  d.put('settlements', s); return s;
}

// ---------- reports ----------
export function summary(state, fromTs, toTs) {
  const inR = ts => ts >= fromTs && ts < toTs;
  const sales = Object.values(state.sales).filter(s => !s.voided && inR(s.ts));
  const pays = Object.values(state.ledger).filter(e => e.type === 'payment' && !e.reversedBy && inR(e.ts));
  const total = sales.reduce((a, s) => a + s.total, 0), cashIn = sales.reduce((a, s) => a + s.paid, 0), credit = sales.reduce((a, s) => a + s.debt, 0);
  const cost = sales.reduce((a, s) => a + s.cost, 0), collections = pays.reduce((a, e) => a - e.amount, 0);
  return { count: sales.length, total, cashIn, credit, cost, profit: total - cost, collections, cashDrawer: cashIn + collections };
}
export function debtors(state) {
  const m = {}; Object.values(state.ledger).forEach(e => { m[e.customerId] = (m[e.customerId] || 0) + e.amount; });
  return Object.entries(m).filter(([, v]) => v !== 0).map(([id, v]) => ({ customer: state.customers[id], balance: v })).sort((a, b) => b.balance - a.balance);
}
export function alerts(state, today, soonDays = 90) {
  const out = { expired: [], soon: [], openExpired: [], openSoon: [], low: [] };
  for (const b of Object.values(state.batches)) {
    if (b.qty <= 0) continue; const p = state.products[b.productId]; const st = batchStatus(p, b, today);
    if (st.sealedExpired) out.expired.push(b);
    else if (b.expiry && daysBetween(today, b.expiry) <= soonDays) out.soon.push(b);
    if (st.openExpired) out.openExpired.push(b);
    else if (st.openExpiry && daysBetween(today, st.openExpiry) <= 7) out.openSoon.push(b);
  }
  for (const p of Object.values(state.products)) {
    if (p.archived || !p.minPacks) continue;
    const q = stockOf(state, p.id, LOC.clinic); if (q < p.minPacks * p.unitsPerPack) out.low.push({ product: p, qty: q });
  }
  out.soon.sort((a, b) => a.expiry.localeCompare(b.expiry));
  return out;
}
export function stockValue(state, loc) {
  return Object.values(state.batches).reduce((a, b) => a + (!loc || b.location === loc ? mulDiv(b.costPerPack, b.qty, state.products[b.productId].unitsPerPack) : 0), 0);
}
export function fmtQty(p, base) {
  const u = p.unitsPerPack; if (u === 1) return `${base} ${p.packUnit}`;
  const packs = Math.floor(base / u), rem = base % u; const parts = [];
  if (packs) parts.push(`${packs} ${p.packUnit}`); if (rem || !packs) parts.push(`${rem} ${p.baseUnit}`); return parts.join(' + ');
}

// ---------- invariants (used by tests and the integrity check screen) ----------
export function checkInvariants(state) {
  const errs = []; const sums = {};
  Object.values(state.moves).forEach(m => { sums[m.batchId] = (sums[m.batchId] || 0) + m.qty; });
  for (const b of Object.values(state.batches)) {
    const p = state.products[b.productId];
    if (!p) errs.push(`batch ${b.id}: no product`);
    if (b.qty < 0) errs.push(`batch ${b.id}: negative qty`);
    if (!Number.isInteger(b.qty)) errs.push(`batch ${b.id}: non-integer qty`);
    if (b.openQty < 0 || (p && b.openQty >= p.unitsPerPack && b.openQty > 0 && p.unitsPerPack > 0 && b.openQty >= p.unitsPerPack)) errs.push(`batch ${b.id}: bad openQty`);
    if ((sums[b.id] || 0) !== b.qty) errs.push(`batch ${b.id}: qty ${b.qty} != movements ${sums[b.id] || 0}`);
  }
  return errs;
}

// ---------- backup ----------
export const SCHEMA_VERSION = 1;
export function exportData(state, now) {
  const data = { app: 'vet-pocket', schema: SCHEMA_VERSION, exportedAt: now, settings: { ...state.settings, pinHash: undefined, pinSalt: undefined } };
  STORES.forEach(k => data[k] = Object.values(state[k]));
  data.counts = Object.fromEntries(STORES.map(k => [k, data[k].length]));
  return data;
}
export function validateImport(obj) {
  if (!obj || obj.app !== 'vet-pocket') throw new AppError('IMPORT', 'الملف ده مش نسخة احتياطية من التطبيق');
  if (obj.schema > SCHEMA_VERSION) throw new AppError('IMPORT', 'النسخة دي من إصدار أحدث من التطبيق');
  const st = emptyState();
  for (const k of STORES) { if (!Array.isArray(obj[k])) throw new AppError('IMPORT', `الملف ناقص: ${k}`); obj[k].forEach(o => { if (!o || !o.id) throw new AppError('IMPORT', `سجل بدون رقم في ${k}`); st[k][o.id] = o; }); }
  st.settings = { ...(obj.settings || {}) };
  const errs = checkInvariants(st); if (errs.length) throw new AppError('IMPORT', 'الملف فيه تعارض في أرصدة المخزون: ' + errs[0]);
  return st;
}
