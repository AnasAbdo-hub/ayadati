import assert from 'node:assert/strict';
import * as L from '../logic.js';

let clock = '2026-12-01T10:00:00.000Z', n = 0;
const mk = () => { const state = L.emptyState(); return L.makeCtx(state, { now: () => clock, id: () => String(++n).padStart(5, '0') }); };
let passed = 0, failed = 0;
const t = (name, fn) => { try { fn(); passed++; console.log('ok  ', name); } catch (e) { failed++; console.log('FAIL', name, '\n', e); process.exitCode = 1; } };
const setup = () => {
  clock = '2026-12-01T10:00:00.000Z';
  const ctx = mk();
  const { result: p } = L.run(ctx, d => L.saveProduct(d, { name: 'أوكسي 20%', packUnit: 'زجاجة', baseUnit: 'مل', unitsPerPack: 100, pricePack: 12000, priceBase: 130, openedDays: 28 }));
  const { result: q } = L.run(ctx, d => L.saveProduct(d, { name: 'قرص ديود', packUnit: 'علبة', baseUnit: 'قرص', unitsPerPack: 10, pricePack: 5000 }));
  return { ctx, p, q };
};
const buy = (ctx, lines, extra) => L.run(ctx, d => L.receivePurchase(d, { lines, ...(extra || {}) }));
const sell = (ctx, o) => L.run(ctx, d => L.makeSale(d, o)).result;

t('money parsing is exact', () => {
  assert.equal(L.toPi('0.1'), 10); assert.equal(L.toPi('0.29'), 29); assert.equal(L.toPi('١٢٫٥'), 1250); assert.equal(L.toPi('19.99'), 1999);
  assert.throws(() => L.toPi('1.234')); assert.throws(() => L.toPi('-5')); assert.throws(() => L.toPi('abc'));
  assert.equal(L.fmtMoney(123456), '1,234.56'); assert.equal(L.fmtMoney(5000), '50'); assert.equal(L.fmtMoney(-250), '-2.50');
});
t('0.1 added ten times is exactly 1 (integer piasters)', () => { let s = 0; for (let i = 0; i < 10; i++) s += L.toPi('0.1'); assert.equal(s, 100); });
t('mulDiv rounds half up', () => { assert.equal(L.mulDiv(1000, 1, 3), 333); assert.equal(L.mulDiv(1001, 1, 2), 501); assert.equal(L.mulDiv(10000, 25, 100), 2500); });

t('purchase creates batch + movement; invariants hold', () => {
  const { ctx, p } = setup();
  buy(ctx, [{ productId: p.id, packs: 5, costPack: 8000, expiry: '2027-06-01', batchNo: 'A1' }], { supplier: 'مورد', paid: 20000 });
  assert.equal(L.stockOf(ctx.state, p.id, 'clinic'), 500);
  const pu = Object.values(ctx.state.purchases)[0]; assert.equal(pu.total, 40000); assert.equal(pu.paid, 20000);
  assert.deepEqual(L.checkInvariants(ctx.state), []);
});

t('FEFO: earlier expiry sold first, costs per batch not mixed', () => {
  const { ctx, q } = setup();
  buy(ctx, [{ productId: q.id, packs: 2, costPack: 3000, expiry: '2027-09-01' }, { productId: q.id, packs: 2, costPack: 3500, expiry: '2027-03-01' }]);
  const s = sell(ctx, { lines: [{ productId: q.id, unit: 'pack', n: 3, unitPrice: 5000 }] });
  assert.equal(s.total, 15000); assert.equal(s.lines[0].allocs.length, 2);
  assert.equal(s.lines[0].allocs[0].qty, 20); assert.equal(s.lines[0].allocs[0].cost, 7000);
  assert.equal(s.lines[0].allocs[1].qty, 10); assert.equal(s.lines[0].allocs[1].cost, 3000);
  assert.equal(s.cost, 10000); assert.deepEqual(L.checkInvariants(ctx.state), []);
});

t('expired batch never sold; failed sale changes nothing', () => {
  const { ctx, q } = setup();
  buy(ctx, [{ productId: q.id, packs: 1, costPack: 3000, expiry: '2026-11-01' }, { productId: q.id, packs: 1, costPack: 3000, expiry: '2027-11-01' }]);
  const before = JSON.stringify(ctx.state);
  assert.throws(() => L.run(ctx, d => L.makeSale(d, { lines: [{ productId: q.id, unit: 'pack', n: 2, unitPrice: 5000 }] })), e => e.code === 'INSUFFICIENT');
  assert.equal(JSON.stringify(ctx.state), before);
  sell(ctx, { lines: [{ productId: q.id, unit: 'pack', n: 1, unitPrice: 5000 }] });
  assert.deepEqual(L.checkInvariants(ctx.state), []);
});

t('two lines of the same product cannot oversell', () => {
  const { ctx, q } = setup();
  buy(ctx, [{ productId: q.id, packs: 1, costPack: 3000, expiry: '2028-01-01' }]);
  assert.throws(() => L.run(ctx, d => L.makeSale(d, { lines: [{ productId: q.id, unit: 'pack', n: 1, unitPrice: 5000 }, { productId: q.id, unit: 'base', n: 1, unitPrice: 500 }] })));
  assert.equal(L.stockOf(ctx.state, q.id, 'clinic'), 10);
});

t('unit splitting; 28-day rule only for products that define it', () => {
  const { ctx, p, q } = setup();
  buy(ctx, [{ productId: p.id, packs: 2, costPack: 8000, expiry: '2027-06-01' }, { productId: q.id, packs: 1, costPack: 3000, expiry: '2027-06-01' }]);
  sell(ctx, { lines: [{ productId: p.id, unit: 'base', n: 30, unitPrice: 130 }, { productId: q.id, unit: 'base', n: 3, unitPrice: 500 }] });
  const bp = Object.values(ctx.state.batches).find(b => b.productId === p.id), bq = Object.values(ctx.state.batches).find(b => b.productId === q.id);
  assert.equal(bp.qty, 170); assert.equal(bp.openQty, 70); assert.equal(bp.openedAt, '2026-12-01');
  assert.equal(bq.qty, 7); assert.equal(bq.openQty, 0); assert.equal(bq.openedAt, null);
  assert.deepEqual(L.checkInvariants(ctx.state), []);
});

t('open remainder expires after the product window; sealed packs stay sellable', () => {
  const { ctx, p } = setup();
  buy(ctx, [{ productId: p.id, packs: 2, costPack: 8000, expiry: '2028-01-01' }]);
  sell(ctx, { lines: [{ productId: p.id, unit: 'base', n: 30, unitPrice: 130 }] });
  clock = '2027-01-05T10:00:00.000Z';
  const b = Object.values(ctx.state.batches)[0];
  assert.equal(L.batchStatus(p, b, '2027-01-05').openExpired, true);
  assert.equal(L.sellable(p, b, '2027-01-05'), 100);
  assert.throws(() => L.run(ctx, d => L.makeSale(d, { lines: [{ productId: p.id, unit: 'base', n: 50, unitPrice: 130 }] })));
  sell(ctx, { lines: [{ productId: p.id, unit: 'pack', n: 1, unitPrice: 12000 }] });
  assert.equal(L.alerts(ctx.state, '2027-01-05').openExpired.length, 1);
  L.run(ctx, d => L.writeOffOpen(d, b.id));
  assert.equal(ctx.state.batches[b.id].qty, 0); assert.deepEqual(L.checkInvariants(ctx.state), []);
});

t('credit sale, partial payments, history preserved, overpay blocked, reversal', () => {
  const { ctx, q } = setup();
  buy(ctx, [{ productId: q.id, packs: 10, costPack: 3000, expiry: '2028-01-01' }]);
  const { result: c } = L.run(ctx, d => L.saveCustomer(d, { name: 'الحاج محمود', kind: 'breeder' }));
  assert.throws(() => L.run(ctx, d => L.makeSale(d, { lines: [{ productId: q.id, unit: 'pack', n: 1, unitPrice: 5000 }], paid: 0 })), e => e.code === 'NOCUST');
  const s = sell(ctx, { customerId: c.id, lines: [{ productId: q.id, unit: 'pack', n: 4, unitPrice: 5000 }], paid: 5000 });
  assert.equal(s.debt, 15000); assert.equal(L.balanceOf(ctx.state, c.id), 15000);
  L.run(ctx, d => L.collectPayment(d, { customerId: c.id, amount: 10000, via: 'field' }));
  assert.equal(L.balanceOf(ctx.state, c.id), 5000);
  assert.throws(() => L.run(ctx, d => L.collectPayment(d, { customerId: c.id, amount: 5001 })), e => e.code === 'OVERPAY');
  assert.equal(ctx.state.sales[s.id].debt, 15000);
  const pay = Object.values(ctx.state.ledger).find(e => e.type === 'payment');
  L.run(ctx, d => L.reversePayment(d, pay.id, 'خطأ'));
  assert.equal(L.balanceOf(ctx.state, c.id), 15000); assert.equal(Object.keys(ctx.state.ledger).length, 3);
});

t('void sale restores same batches and reverses debt', () => {
  const { ctx, q } = setup();
  buy(ctx, [{ productId: q.id, packs: 3, costPack: 3000, expiry: '2028-01-01' }]);
  const { result: c } = L.run(ctx, d => L.saveCustomer(d, { name: 'س' }));
  const s = sell(ctx, { customerId: c.id, lines: [{ productId: q.id, unit: 'pack', n: 2, unitPrice: 5000 }], paid: 0 });
  L.run(ctx, d => L.voidSale(d, s.id, 'غلط'));
  assert.equal(L.stockOf(ctx.state, q.id, 'clinic'), 30); assert.equal(L.balanceOf(ctx.state, c.id), 0);
  assert.throws(() => L.run(ctx, d => L.voidSale(d, s.id, 'تاني')));
  assert.equal(L.summary(ctx.state, '2026-12-01', '2026-12-02').total, 0); assert.deepEqual(L.checkInvariants(ctx.state), []);
});

t('bag custody separate: transfer, bag sale, settlement, return', () => {
  const { ctx, q } = setup();
  buy(ctx, [{ productId: q.id, packs: 10, costPack: 3000, expiry: '2028-01-01' }]);
  L.run(ctx, d => L.transferStock(d, { productId: q.id, from: 'clinic', to: 'bag', packs: 4 }));
  assert.equal(L.stockOf(ctx.state, q.id, 'clinic'), 60); assert.equal(L.stockOf(ctx.state, q.id, 'bag'), 40);
  assert.throws(() => L.run(ctx, d => L.makeSale(d, { location: 'bag', lines: [{ productId: q.id, unit: 'pack', n: 5, unitPrice: 5000 }] })));
  const { result: c } = L.run(ctx, d => L.saveCustomer(d, { name: 'مربي' }));
  sell(ctx, { location: 'bag', customerId: c.id, lines: [{ productId: q.id, unit: 'pack', n: 2, unitPrice: 5000 }], paid: 4000 });
  L.run(ctx, d => L.collectPayment(d, { customerId: c.id, amount: 1000, via: 'field' }));
  const info = L.bagSince(ctx.state); assert.equal(info.expectedCash, 5000); assert.equal(info.creditSales, 6000);
  const { result: se } = L.run(ctx, d => L.settleBag(d, { countedCash: 4800 })); assert.equal(se.diff, -200);
  clock = '2026-12-01T10:00:01.000Z';
  assert.equal(L.bagSince(ctx.state).expectedCash, 0);
  L.run(ctx, d => L.transferStock(d, { productId: q.id, from: 'bag', to: 'clinic', packs: 2 }));
  assert.equal(L.stockOf(ctx.state, q.id, 'clinic'), 80); assert.equal(L.stockOf(ctx.state, q.id, 'bag'), 0);
  assert.equal(Object.values(ctx.state.batches).filter(b => b.location === 'clinic').length, 1);
  assert.deepEqual(L.checkInvariants(ctx.state), []);
});

t('stocktake records differences as movements', () => {
  const { ctx, q } = setup();
  buy(ctx, [{ productId: q.id, packs: 5, costPack: 3000, expiry: '2028-01-01' }]);
  const b = Object.values(ctx.state.batches)[0];
  const { result: r } = L.run(ctx, d => L.doStocktake(d, { location: 'clinic', counts: { [b.id]: 47 } }));
  assert.equal(r.diffs[0].delta, -3); assert.equal(r.diffs[0].costValue, -900); assert.equal(ctx.state.batches[b.id].qty, 47);
  assert.deepEqual(L.checkInvariants(ctx.state), []);
});

t('pack size locked once stock exists; export/import round trip and tamper check', () => {
  const { ctx, q } = setup();
  buy(ctx, [{ productId: q.id, packs: 5, costPack: 3000, expiry: '2028-01-01' }]);
  assert.throws(() => L.run(ctx, d => L.saveProduct(d, { ...q, unitsPerPack: 12 })), e => e.code === 'UPP_LOCKED');
  const json = JSON.parse(JSON.stringify(L.exportData(ctx.state, clock)));
  const back = L.validateImport(json); assert.equal(JSON.stringify(back.batches), JSON.stringify(ctx.state.batches));
  json.batches[0].qty = 1; assert.throws(() => L.validateImport(json), e => e.code === 'IMPORT');
  assert.throws(() => L.validateImport({ app: 'other' }));
});

console.log(`\n${passed} passed, ${failed} failed`);
