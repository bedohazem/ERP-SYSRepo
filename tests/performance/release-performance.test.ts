import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import {
  closeDb,
  getDb,
  getDbPath,
  resetDatabaseData,
} from '../../src/main/database/db';
import {
  createCategory,
  createProduct,
  getVariantByBarcode,
  searchSaleVariants,
} from '../../src/main/database/repositories/product.repo';
import {
  createSale,
  createSaleReturn,
  getSaleReceipt,
  listSales,
  listSaleReturns,
} from '../../src/main/database/repositories/sales.repo';
import {
  createSaleExchange,
  getSaleExchangeState,
  listSaleExchanges,
} from '../../src/main/database/repositories/sales-exchange.repo';
import { getSaleCurrentState } from '../../src/main/database/repositories/sales-current-state.repo';
import {
  getInventoryAnalytics,
  getStockMovements,
  getVariantStock,
  listInventoryPage,
} from '../../src/main/database/repositories/inventory.repo';
import { getReportsSummary } from '../../src/main/database/repositories/reports.repo';
import {
  closeCashShift,
  getCashShiftDetails,
  getCashShiftExpectedBalance,
  listCashShifts,
  openCashShift,
} from '../../src/main/database/repositories/cash-shifts.repo';
import {
  finishReceiptCopy,
  getReceiptPrintHistory,
  getReceiptPrintSummary,
  reserveReceiptCopy,
} from '../../src/main/database/repositories/tracked-receipt-print.repo';
import { getLocalBusinessDate } from '../../src/main/database/system-clock-guard';

// Opt-in only. The existing tests/setup.ts mocks Electron userData to a fresh
// erp-test-* temporary directory. Refuse to open any existing or non-test DB.
const runAudit = process.env.ERP_PERF_AUDIT === '1' ? it : it.skip;
const profiles = {
  quick: { sales: 1000, variants: 250, extraMovements: 20000 },
  release: { sales: 5000, variants: 1000, extraMovements: 100000 },
  stress: { sales: 10000, variants: 2000, extraMovements: 200000 },
} as const;

type Variant = NonNullable<ReturnType<typeof getVariantByBarcode>>;
type Metric = {
  name: string;
  samples: number;
  medianMs: number;
  p95Ms: number;
  maxMs: number;
  budgetMs: number;
  withinBudget: boolean;
};
const rounded = (x: number) => Math.round(x * 100) / 100;
function summarize(name: string, times: number[], budgetMs: number): Metric {
  const sorted = [...times].sort((a, b) => a - b);
  const p95 = sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)];
  return {
    name,
    samples: sorted.length,
    medianMs: rounded(sorted[Math.floor(sorted.length / 2)]),
    p95Ms: rounded(p95),
    maxMs: rounded(sorted[sorted.length - 1]),
    budgetMs,
    withinBudget: p95 <= budgetMs,
  };
}
function measured<T>(fn: () => T) {
  const start = performance.now();
  const result = fn();
  return { result, ms: performance.now() - start };
}
function mem() {
  const m = process.memoryUsage();
  return {
    rssMB: rounded(m.rss / 1048576),
    heapUsedMB: rounded(m.heapUsed / 1048576),
    heapTotalMB: rounded(m.heapTotal / 1048576),
    externalMB: rounded(m.external / 1048576),
  };
}
function saleItem(v: Variant, quantity = 1) {
  return {
    variant_id: v.variant_id,
    product_name: v.product_name,
    barcode: v.barcode,
    size: v.size,
    color: v.color,
    quantity,
    unit_price: v.sell_price,
  };
}
function sell(variants: Variant[], quantity = 1) {
  const items = variants.map((v) => saleItem(v, quantity));
  const total = items.reduce(
    (sum, item) => sum + item.quantity * item.unit_price,
    0,
  );
  return createSale({
    user_id: 1,
    customer_id: null,
    promotion_id: null,
    sub_total: total,
    grand_total: total,
    discount_value: 0,
    paid: total,
    change_amount: 0,
    payment_method: 'cash',
    items,
  }).saleId;
}
function closeShift(id: number) {
  const expected = getCashShiftExpectedBalance(id).expected_closing_amount;
  expect(expected).toBeGreaterThanOrEqual(500);
  return closeCashShift({
    shift_id: id,
    closed_by: 1,
    closing_counted_amount: expected,
    left_for_next_shift: 500,
  });
}
function returnOne(saleId: number, v: Variant) {
  const receipt = getSaleReceipt(saleId);
  const item = receipt.items.find(
    (row: any) => Number(row.variant_id) === v.variant_id,
  );
  if (!item) throw new Error('Missing original item for return');
  const result = createSaleReturn({
    original_sale_id: saleId,
    user_id: 1,
    refund_payment_method: 'store_cash',
    reason: 'Performance fixture',
    items: [
      { sale_item_id: Number(item.id), variant_id: v.variant_id, quantity: 1 },
    ],
  });
  expect(result.refundAmount).toBe(100);
}
function exchangeOne(saleId: number, v: Variant, replacement: Variant) {
  const state = getSaleExchangeState(saleId);
  const unit = state.groups
    .flatMap((group) => group.units)
    .find(
      (row: any) =>
        Number(row.current_variant_id) === v.variant_id &&
        Number(row.is_returned) !== 1,
    );
  if (!unit) throw new Error('Missing eligible exchange unit');
  const result = createSaleExchange({
    original_sale_id: saleId,
    user_id: 1,
    payment_method: 'store_cash',
    reason: 'Performance fixture',
    items: [
      {
        promotion_unit_id: Number(unit.id),
        new_variant_id: replacement.variant_id,
      },
    ],
  });
  expect(result.difference_amount).toBe(0);
}

runAudit(
  'isolated ERP release performance and financial smoke audit',
  async () => {
    const profileName = process.env.ERP_PERF_PROFILE || 'release';
    if (!Object.prototype.hasOwnProperty.call(profiles, profileName))
      throw new Error('Unknown ERP_PERF_PROFILE');
    const profile = profiles[profileName as keyof typeof profiles];
    const soakSeconds = Number(process.env.ERP_PERF_SOAK_SECONDS ?? 60);
    if (
      !Number.isInteger(soakSeconds) ||
      soakSeconds < 0 ||
      soakSeconds > 28800
    )
      throw new Error('ERP_PERF_SOAK_SECONDS must be 0..28800');
    const dbPath = getDbPath();
    const directory = fs.realpathSync(path.dirname(dbPath));
    const tempRoot = fs.realpathSync(os.tmpdir());
    if (
      process.env.VITEST !== 'true' ||
      process.env.ERP_SYSTEM_CLOCK_TEST_BYPASS !== '1' ||
      path.dirname(directory).toLowerCase() !== tempRoot.toLowerCase() ||
      !path.basename(directory).startsWith('erp-test-') ||
      path.basename(dbPath) !== 'erp.db' ||
      fs.existsSync(dbPath)
    ) {
      throw new Error(
        'Unsafe benchmark database path; refusing to run: ' + dbPath,
      );
    }
    const started = performance.now();
    const metrics: Metric[] = [];
    const budgets = {
      sale: 300,
      return: 500,
      exchange: 500,
      barcode: 100,
      search: 200,
      inventory: 500,
      reports: 2500,
      shift: 1000,
      history: 300,
      receipt: 300,
    };
    function sample<T>(
      name: string,
      fn: () => T,
      budget: number,
      repeats = 10,
    ) {
      fn(); // warm-up, separate from measured samples
      const times: number[] = [];
      for (let i = 0; i < repeats; i++) times.push(measured(fn).ms);
      const metric = summarize(name, times, budget);
      metrics.push(metric);
      console.log('[PERF]', name, JSON.stringify(metric));
    }
    let reportPath = '';
    try {
      const db = getDb();
      resetDatabaseData();
      const day = getLocalBusinessDate();
      const category = createCategory({ name: 'Performance Catalog' });
      const variants: Variant[] = [];
      const seedStart = performance.now();
      console.log('[PERF] Isolated DB:', dbPath);
      console.log('[PERF] Profile:', profileName, JSON.stringify(profile));
      for (let i = 0; i < profile.variants; i += 5) {
        const codes = Array.from(
          { length: 5 },
          (_, n) => 'PERF' + String(i + n).padStart(6, '0'),
        );
        createProduct({
          name: 'Performance Product ' + i,
          category_id: category.id,
          image_path: null,
          description: null,
          variants: codes.map((barcode, n) => ({
            barcode,
            size: String(n),
            color: 'Black',
            buy_price: 50,
            sell_price: 100,
            min_stock: 1,
            opening_qty: 1000,
          })),
        });
        for (const barcode of codes) {
          const variant = getVariantByBarcode(barcode);
          if (!variant) throw new Error('Missing seeded barcode ' + barcode);
          variants.push(variant);
        }
      }
      // Bulk, balanced historical rows ONLY in the isolated fixture. Costs and
      // quantity net to zero. Financial sales/returns/exchanges use real repos.
      const insert = db.prepare(
        "INSERT INTO stock_movements (variant_id, type, quantity, unit_cost, cost_value, reference_type, notes, created_by) VALUES (?, ?, 1, 50, 50, 'performance_fixture', 'Synthetic balanced history', 1)",
      );
      db.transaction(() => {
        for (let i = 0; i < profile.extraMovements / 2; i++) {
          const id = variants[i % variants.length].variant_id;
          insert.run(id, 'in');
          insert.run(id, 'out');
        }
      })();
      expect(getVariantStock(variants[0].variant_id)).toBe(1000);
      console.log('[PERF] Catalog and synthetic movements seeded');
      const sales: number[] = [];
      const shifts: number[] = [];
      const saleTimes: number[] = [],
        returnTimes: number[] = [],
        exchangeTimes: number[] = [];
      let expectedNet = 0,
        expectedReturns = 0,
        expectedExchanges = 0;
      let shift = openCashShift({ opening_counted_amount: 500, opened_by: 1 });
      for (let i = 0; i < profile.sales; i++) {
        const variant = variants[i % variants.length];
        const result = measured(() => sell([variant], 2));
        sales.push(result.result);
        saleTimes.push(result.ms);
        expectedNet += 200;
        if (i % 25 === 0) {
          const ret = measured(() => returnOne(result.result, variant));
          returnTimes.push(ret.ms);
          expectedReturns++;
          expectedNet -= 100;
        } else if (i % 25 === 1) {
          const exchange = measured(() =>
            exchangeOne(
              result.result,
              variant,
              variants[(i + 1) % variants.length],
            ),
          );
          exchangeTimes.push(exchange.ms);
          expectedExchanges++;
        }
        if (i % 20 === 0) {
          const target = { kind: 'sale' as const, id: result.result };
          for (let copy = 0; copy < 2; copy++) {
            const record = reserveReceiptCopy(
              target,
              1,
              'dialog',
              'Performance mock - no print',
              'history',
            );
            finishReceiptCopy(target, record.id, true);
          }
        }
        if ((i + 1) % 100 === 0 && i + 1 < profile.sales) {
          closeShift(shift.id);
          shifts.push(shift.id);
          shift = openCashShift({ opening_counted_amount: 500, opened_by: 1 });
        }
        if ((i + 1) % 1000 === 0) console.log('[PERF] Sales seeded:', i + 1);
      }
      // A deliberately complicated invoice: 40 distinct items, 20 exchanges,
      // 10 separate returns on untouched original items.
      const complexId = sell(variants.slice(0, 40));
      sales.push(complexId);
      expectedNet += 4000;
      for (let i = 0; i < 20; i++) {
        exchangeTimes.push(
          measured(() => exchangeOne(complexId, variants[i], variants[40 + i]))
            .ms,
        );
        expectedExchanges++;
      }
      for (let i = 20; i < 30; i++) {
        returnTimes.push(measured(() => returnOne(complexId, variants[i])).ms);
        expectedReturns++;
        expectedNet -= 100;
      }
      const complex = getSaleCurrentState(complexId);
      expect(complex.financials.net_grand_total).toBeCloseTo(3000, 2);
      expect(complex.financials.net_paid_amount).toBeCloseTo(3000, 2);
      expect(complex.financials.financial_integrity_delta).toBeCloseTo(0, 2);
      closeShift(shift.id);
      shifts.push(shift.id);
      const lastShift = shift.id;
      const seedMs = rounded(performance.now() - seedStart);
      metrics.push(
        summarize(
          'createSale (all seeded normal invoices)',
          saleTimes,
          budgets.sale,
        ),
        summarize(
          'createSale (last 100 normal invoices)',
          saleTimes.slice(-100),
          budgets.sale,
        ),
        summarize('createSaleReturn', returnTimes, budgets.return),
        summarize(
          'createSaleExchange incl. state load',
          exchangeTimes,
          budgets.exchange,
        ),
      );
      const summary = getReportsSummary();
      expect(summary.summary.sales_count).toBe(sales.length);
      expect(summary.summary.returns_count).toBe(expectedReturns);
      expect(summary.summary.exchange_count).toBe(expectedExchanges);
      expect(summary.summary.net_sales).toBeCloseTo(expectedNet, 2);
      const filtered = getReportsSummary({ date_from: day, date_to: day });
      // All financial records in this fixture are created during the current run.
      // If the run crossed midnight, the full-range assertions remain authoritative.
      if (getLocalBusinessDate() === day)
        expect(filtered.summary.net_sales).toBeCloseTo(expectedNet, 2);
      expect(listSales({ limit: 50, actor_id: 1 }).total).toBe(sales.length);
      expect(listInventoryPage({ limit: 50 }).total).toBe(variants.length);
      const movementCount = (
        db.prepare('SELECT COUNT(*) AS n FROM stock_movements').get() as {
          n: number;
        }
      ).n;
      expect(movementCount).toBeGreaterThanOrEqual(profile.extraMovements);
      const lastSales = sales.slice(-50);
      const queries = [
        {
          name: 'barcode exact',
          fn: () => getVariantByBarcode(variants[0].barcode),
          budget: budgets.barcode,
        },
        {
          name: 'product search',
          fn: () =>
            searchSaleVariants({ query: 'Performance Product', limit: 30 }),
          budget: budgets.search,
        },
        {
          name: 'sales page 1',
          fn: () => listSales({ limit: 50, actor_id: 1 }),
          budget: budgets.history,
        },
        {
          name: 'sales deep page',
          fn: () =>
            listSales({
              limit: 50,
              offset: Math.floor(profile.sales / 100) * 50,
              actor_id: 1,
            }),
          budget: budgets.history,
        },
        {
          name: 'return list',
          fn: () => listSaleReturns({ limit: 50, actor_id: 1 }),
          budget: budgets.history,
        },
        {
          name: 'exchange list',
          fn: () => listSaleExchanges({ limit: 50, actor_id: 1 }),
          budget: budgets.history,
        },
        {
          name: 'complex receipt state',
          fn: () => getSaleCurrentState(complexId),
          budget: budgets.receipt,
        },
        {
          name: 'complex exchange state',
          fn: () => getSaleExchangeState(complexId),
          budget: budgets.receipt,
        },
        {
          name: 'inventory page',
          fn: () => listInventoryPage({ limit: 50 }),
          budget: budgets.inventory,
        },
        {
          name: 'inventory filtered search',
          fn: () => listInventoryPage({ search: 'PERF000010', limit: 50 }),
          budget: budgets.inventory,
        },
        {
          name: 'inventory analytics',
          fn: () => getInventoryAnalytics(),
          budget: budgets.inventory,
        },
        {
          name: 'stock movements deep page',
          fn: () =>
            getStockMovements({
              limit: 50,
              offset: Math.floor(movementCount / 2),
            }),
          budget: budgets.inventory,
        },
        {
          name: 'stock movements variant',
          fn: () =>
            getStockMovements({
              variant_id: variants[0].variant_id,
              limit: 50,
            }),
          budget: budgets.inventory,
        },
        {
          name: 'all reports',
          fn: () => getReportsSummary(),
          budget: budgets.reports,
        },
        {
          name: 'date-filtered reports',
          fn: () => getReportsSummary({ date_from: day, date_to: day }),
          budget: budgets.reports,
        },
        {
          name: 'shift history',
          fn: () => listCashShifts({ limit: 50 }),
          budget: budgets.history,
        },
        {
          name: 'shift details (100+ invoices)',
          fn: () => getCashShiftDetails(lastShift),
          budget: budgets.shift,
        },
        {
          name: '50 receipt count queries',
          fn: () =>
            lastSales.map((id) => getReceiptPrintSummary({ kind: 'sale', id })),
          budget: 100,
        },
        {
          name: 'receipt print history',
          fn: () => getReceiptPrintHistory({ kind: 'sale', id: sales[0] }),
          budget: 100,
        },
      ];
      for (const q of queries) sample<unknown>(q.name, q.fn, q.budget, 10);
      // Warm, read-heavy endurance run using actual repositories. This measures
      // the test worker only; it is not an Electron renderer or an 8-hour day.
      await delay(250);
      const memoryBefore = mem();
      let peakRssMB = memoryBefore.rssMB,
        peakHeapUsedMB = memoryBefore.heapUsedMB;
      let cycles = 0,
        operations = 0;
      const soakStart = performance.now(),
        cpuBefore = process.cpuUsage();
      const soakTimes: Record<string, number[]> = {};
      const deadline = soakStart + soakSeconds * 1000;
      const checkpoints: Array<{
        seconds: number;
        rssMB: number;
        heapUsedMB: number;
      }> = [];
      let checkpointAt = 0;
      while (performance.now() < deadline) {
        const q = queries[operations % queries.length];
        const result = measured<unknown>(q.fn);
        // Bounded ring for measurements, even during an optional eight-hour run.
        const times = (soakTimes[q.name] ??= []);
        if (times.length >= 1000) times.shift();
        times.push(result.ms);
        operations++;
        if (operations % queries.length === 0) cycles++;
        const current = mem();
        peakRssMB = Math.max(peakRssMB, current.rssMB);
        peakHeapUsedMB = Math.max(peakHeapUsedMB, current.heapUsedMB);
        const seconds = (performance.now() - soakStart) / 1000;
        if (seconds >= checkpointAt) {
          if (checkpoints.length < 500)
            checkpoints.push({
              seconds: rounded(seconds),
              rssMB: current.rssMB,
              heapUsedMB: current.heapUsedMB,
            });
          checkpointAt = seconds + 60;
          console.log(
            '[PERF] Soak checkpoint:',
            JSON.stringify({
              seconds: rounded(seconds),
              operations,
              ...current,
            }),
          );
        }
        await delay(100);
      }
      const soakMs = performance.now() - soakStart;
      const cpu = process.cpuUsage(cpuBefore);
      const memoryAfter = mem();
      const oneCorePercent =
        soakSeconds > 0
          ? rounded((cpu.user + cpu.system) / 10 / Math.max(1, soakMs))
          : null;
      const endurance = {
        requestedSeconds: soakSeconds,
        actualSeconds: rounded(soakMs / 1000),
        operations,
        cycles,
        before: memoryBefore,
        after: memoryAfter,
        peakRssMB,
        peakHeapUsedMB,
        cpuOneCorePercent: oneCorePercent,
        cpuMachinePercent:
          oneCorePercent === null
            ? null
            : rounded(oneCorePercent / Math.max(1, os.cpus().length)),
        checkpoints,
        recentTimings: queries
          .filter((q) => soakTimes[q.name]?.length)
          .map((q) => summarize(q.name, soakTimes[q.name], q.budget)),
      };
      expect(
        getSaleCurrentState(complexId).financials.net_grand_total,
      ).toBeCloseTo(3000, 2);
      expect(getReportsSummary().summary.net_sales).toBeCloseTo(expectedNet, 2);
      expect(db.pragma('quick_check', { simple: true })).toBe('ok');
      expect(db.pragma('foreign_key_check')).toEqual([]);
      const report = {
        profile: profileName,
        fixture: {
          sales: sales.length,
          variants: variants.length,
          movements: movementCount,
          syntheticBalancedMovements: profile.extraMovements,
          returns: expectedReturns,
          exchanges: expectedExchanges,
          shifts: shifts.length,
          complexInvoice: { items: 40, returns: 10, exchanges: 20 },
          businessDate: day,
          seedMs,
        },
        host: {
          platform: process.platform,
          node: process.version,
          cpu: os.cpus()[0]?.model,
          logicalCpus: os.cpus().length,
          ramMB: rounded(os.totalmem() / 1048576),
        },
        financialChecks: {
          status: 'PASS',
          expectedNet,
          actualNet: summary.summary.net_sales,
        },
        metrics,
        endurance,
        elapsedMs: rounded(performance.now() - started),
        notes: [
          'Indicative latency budgets, not hardware-independent guarantees.',
          'Repository calls only; excludes renderer, printer, and IPC transport.',
          'Synthetic stock history has zero net quantity/value; financial operations use actual repositories.',
          'Most financial rows share one business date. This is not a production distribution.',
          'CPU and RAM are for the Vitest worker only. Memory growth is not by itself proof of a leak.',
        ],
      };
      reportPath = path.join(
        tempRoot,
        'erp-perf-' + process.pid + '-' + Date.now() + '.json',
      );
      fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
      console.table(
        metrics.map((m) => ({
          ...m,
          withinBudget: m.withinBudget ? 'OK' : 'REVIEW',
        })),
      );
      console.log('[PERF] Endurance:', JSON.stringify(endurance));
      console.log('[PERF] FINANCIAL CHECKS: PASS');
      console.log('[PERF] REPORT:', reportPath);
      if (process.env.ERP_PERF_STRICT === '1')
        expect(
          metrics.filter((m) => !m.withinBudget).map((m) => m.name),
        ).toEqual([]);
    } finally {
      closeDb();
      // Only this run's validated fresh temporary directory, never userData.
      fs.rmSync(directory, { recursive: true, force: true });
      if (reportPath) console.log('[PERF] Saved report:', reportPath);
    }
  },
  12 * 60 * 60 * 1000,
);
