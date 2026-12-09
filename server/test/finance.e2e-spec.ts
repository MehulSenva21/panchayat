/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- assertions walk untyped JSON response bodies */
import { type NestExpressApplication } from '@nestjs/platform-express';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import request from 'supertest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { groupInr } from '../src/modules/finance/export/format';
import { FinanceReconciliationProcessor } from '../src/modules/finance/reconciliation.processor';
import { createTestApp } from './support/create-test-app';
import {
  auth,
  createGeography,
  type Geography,
  makeSuperAdmin,
  useStaffSession,
  signIn,
  type SignedIn,
} from './support/identity';

/**
 * Stage 7 finance API, end to end on the embedded test database. The golden dataset of DESIGN §5.4 is entered
 * through the API (create → submit → approve → post) and every figure of §5.4 is asserted exactly.
 */
jest.setTimeout(120_000);

type Body = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const execFileAsync = promisify(execFile);

/** "1234.50" -> 123450n (exact sums in tests). */
const cents = (s: string) => BigInt(s.replace('.', ''));
const sumCents = (values: string[]) => values.reduce((a, v) => a + cents(v), 0n);

describe('Finance (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let server: ReturnType<NestExpressApplication['getHttpServer']>;
  let geo: Geography;
  let superAdmin: SignedIn;
  let talati: SignedIn;
  let sarpanch: SignedIn;
  let financeManager: SignedIn;
  let citizen: SignedIn;
  let fmAssignmentId: string;

  const tag = randomUUID().slice(0, 6).toUpperCase();
  const ids: Record<string, string> = {};
  const cat: Record<string, string> = {};

  // ----- helpers -----
  const admin = (path: string) => `/api/v1/admin/finance/${path}`;
  const post = (who: SignedIn, path: string, body: object = {}) =>
    request(server).post(admin(path)).set(auth(who)).set('Accept-Language', 'en').send(body);
  const patch = (who: SignedIn, path: string, body: object) =>
    request(server).patch(admin(path)).set(auth(who)).set('Accept-Language', 'en').send(body);
  const get = (who: SignedIn, path: string) =>
    request(server).get(admin(path)).set(auth(who)).set('Accept-Language', 'en');
  const pub = (gp: string, path: string) =>
    request(server).get(`/api/v1/public/panchayats/${gp}/finance/${path}`);

  async function file(gp: string): Promise<string> {
    const f = await prisma.fileObject.create({
      data: {
        storageKey: `test/finance/${randomUUID()}.pdf`,
        originalName: 'evidence.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 1024,
        sha256: 'a'.repeat(64),
        gramPanchayatId: gp,
      },
    });
    return f.id;
  }

  /** submit (talati) → approve (sarpanch) → post (talati). */
  async function advance(collection: string, id: string, until: 'APPROVED' | 'POSTED' = 'POSTED') {
    await post(talati, `${collection}/${id}/submit`).expect(200);
    await post(sarpanch, `${collection}/${id}/approve`, { comment: 'Checked' }).expect(200);
    if (until === 'POSTED') {
      const res = await post(talati, `${collection}/${id}/post`);
      if (res.status !== 200) throw new Error(`post ${collection} failed: ${JSON.stringify(res.body)}`);
      return res.body.data as Body;
    }
    return undefined;
  }

  async function create(who: SignedIn, collection: string, body: object): Promise<string> {
    const res = await post(who, collection, body);
    if (res.status !== 201) throw new Error(`create ${collection} failed: ${JSON.stringify(res.body)}`);
    return res.body.data.id as string;
  }

  async function postedEntry(collection: string, body: object): Promise<string> {
    const id = await create(talati, collection, body);
    await advance(collection, id);
    return id;
  }

  const expense = (
    key: string,
    account: string,
    category: string,
    amount: string,
    paymentDate: string,
    extra: object = {},
  ) => ({
    gramPanchayatId: geo.gpId,
    fundAccountId: ids[account],
    categoryId: cat[category],
    description: { en: `Expense ${key}`, gu: `ખર્ચ ${key}` },
    amount,
    paymentDate,
    paymentMode: 'PFMS',
    voucherNumber: `V-${tag}-${key}`,
    transactionReference: `UTR-${tag}-${key}`,
    payeeName: `Payee ${key} Contractors`,
    ...extra,
  });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    server = app.getHttpServer();
    geo = await createGeography(app);
    [superAdmin, talati, sarpanch, financeManager, citizen] = await Promise.all(
      Array.from({ length: 5 }, () => signIn(app)),
    );
    await makeSuperAdmin(app, superAdmin.userId);
    // Administration accepts only sessions from the official sign-in.
    await useStaffSession(app, superAdmin);
    const assign = async (who: SignedIn, role: string, gp: string) => {
      const res = await request(server)
        .post('/api/v1/admin/role-assignments')
        .set(auth(superAdmin))
        .send({ userId: who.userId, role, scopeLevel: 'PANCHAYAT', scopeId: gp })
        .expect(201);
      return res.body.data.id as string;
    };
    await assign(talati, 'TALATI', geo.gpId);
    await assign(sarpanch, 'SARPANCH', geo.gpId);
    await assign(talati, 'TALATI', geo.otherGpId);
    await assign(sarpanch, 'SARPANCH', geo.otherGpId);
    fmAssignmentId = await assign(financeManager, 'FINANCE_MANAGER', geo.gpId);
    for (const official of [talati, sarpanch, financeManager]) await useStaffSession(app, official);

    for (const code of [
      'ROAD_CONSTRUCTION',
      'WATER_SUPPLY',
      'SANITATION',
      'STREET_LIGHTING',
      'ADMINISTRATIVE',
      'MAINTENANCE',
      'OTHER',
    ]) {
      cat[code] = (await prisma.expenseCategory.findFirstOrThrow({ where: { code, stateId: null } })).id;
    }
    const source = async (key: string, code: string, type: string, en: string) => {
      ids[key] = (
        await prisma.fundSource.create({
          data: { code: `${code}-${tag}`, type: type as never, name: { en, gu: en } },
        })
      ).id;
    };
    await source('15FC', '15FC-TIED', 'CENTRAL_FINANCE_COMMISSION', '15th Finance Commission - Tied');
    await source('SBMGC', 'SBMG-CENTRAL', 'CENTRAL_SCHEME', 'SBM-G central share');
    await source('SBMGS', 'SBMG-STATE', 'STATE_SCHEME', 'SBM-G state share');
    await source('OWN', 'OWN', 'OWN_SOURCE_REVENUE', 'Own revenue');
    const scheme = async (key: string, code: string, en: string) => {
      ids[key] = (
        await prisma.scheme.create({
          data: {
            code: `${code}-${tag}`,
            level: 'CENTRAL',
            sector: 'SANITATION',
            name: { en, gu: en },
            contentStatus: 'PUBLISHED',
            publishedAt: new Date(),
          },
        })
      ).id;
    };
    await scheme('SBM', 'SBM-G', 'Swachh Bharat Mission (Grameen)');
    await scheme('OTHER_SCHEME', 'JJM', 'Jal Jeevan Mission');
    const project = async (key: string, title: string, estimate: string, extra: object = {}) => {
      ids[key] = (
        await prisma.project.create({
          data: {
            gramPanchayatId: geo.gpId,
            title: { en: title, gu: title },
            category: 'WATER_SUPPLY',
            financialYear: '2026-27',
            estimatedCost: estimate,
            workCode: `${key}-${tag}`,
            ...extra,
          },
        })
      ).id;
    };
    await project('P_TANK', 'Water tank', '500000.00');
    await project('P_ROAD', 'Road, Patel Falia', '840000.00');
    await project('P_TOILET', 'Toilet block', '100000.00', { schemeId: ids.SBM });
  });

  afterAll(async () => {
    await app.close();
  });

  // =====================================================================================================
  describe('golden dataset (DESIGN §5.4) entered through the API', () => {
    it('creates fund accounts (masked numbers, dedicated source / scheme)', async () => {
      const account = async (key: string, body: object) => {
        ids[key] = await create(superAdmin, 'fund-accounts', {
          gramPanchayatId: geo.gpId,
          firstFinancialYear: '2026-27',
          ...body,
        });
      };
      await account('A1', {
        code: `A1-${tag}`,
        name: { en: '15th FC Tied', gu: '૧૫મું નાણાપંચ' },
        kind: 'BANK',
        bankName: 'Bank of Baroda',
        accountNumberLast4: '1111',
        fundSourceId: ids['15FC'],
      });
      await account('A2', {
        code: `A2-${tag}`,
        name: { en: 'SBM-G', gu: 'સ્વચ્છ ભારત' },
        kind: 'PFMS',
        schemeId: ids.SBM,
      });
      await account('A3', {
        code: `A3-${tag}`,
        name: { en: 'Own funds', gu: 'પોતાનું ભંડોળ' },
        kind: 'BANK',
        accountNumberLast4: '3333',
      });
      await account('A4', { code: `A4-${tag}`, name: { en: 'Cash book', gu: 'રોકડ મેળ' }, kind: 'CASH' });

      const bad = await post(superAdmin, 'fund-accounts', {
        gramPanchayatId: geo.gpId,
        firstFinancialYear: '2026-27',
        code: `BAD-${tag}`,
        name: { en: 'x', gu: 'x' },
        kind: 'BANK',
        accountNumberLast4: '123456789012',
      });
      expect(bad.status).toBe(400);
      expect(bad.body.error.code).toBe('VALIDATION_FAILED');
    });

    it('posts INITIAL opening balances with evidence (required before any posting)', async () => {
      for (const [key, amount] of [
        ['A1', '300000.00'],
        ['A2', '140500.00'],
        ['A3', '750000.00'],
        ['A4', '50000.00'],
      ] as const) {
        const res = await post(talati, `fund-accounts/${ids[key]}/opening-balances`, {
          amount,
          reason: 'Balance as per statement of 31-03-2026',
          evidenceFileId: await file(geo.gpId),
        }).expect(201);
        ids[`OB_${key}`] = res.body.data.id;
        await advance('opening-balances', res.body.data.id);
      }
    });

    it('records sanctions (never income) and grant releases, receipts, expenses and a transfer in date order', async () => {
      const allocation = (key: string, source: string, amount: string, scheme?: string) =>
        postedEntry('allocations', {
          gramPanchayatId: geo.gpId,
          financialYear: '2026-27',
          fundSourceId: ids[source],
          schemeId: scheme ? ids[scheme] : undefined,
          sanctionedAmount: amount,
          orderNumber: `ORD-${key}`,
        }).then((id) => (ids[key] = id));
      await allocation('AL1', '15FC', '2400000.00');
      await allocation('AL2', 'SBMGC', '480000.00', 'SBM');
      await allocation('AL3', 'SBMGS', '320000.00', 'SBM');

      const release = (
        key: string,
        al: string,
        account: string,
        inst: number,
        amount: string,
        date: string,
      ) =>
        postedEntry('releases', {
          allocationId: ids[al],
          fundAccountId: ids[account],
          installmentNumber: inst,
          amount,
          releasedOn: date,
          receivedOn: date,
          transactionReference: `PFMS-${tag}-${key}`,
        }).then((id) => (ids[key] = id));
      const receipt = (key: string, account: string, type: string, amount: string, date: string) =>
        postedEntry('receipts', {
          gramPanchayatId: geo.gpId,
          revenueType: type,
          fundAccountId: ids[account],
          fundSourceId: ids.OWN,
          amount,
          receivedOn: date,
          periodStart: `${date.slice(0, 7)}-01`,
          periodEnd: date,
          referenceNumber: `RCPT-${tag}-${key}`,
        }).then((id) => (ids[key] = id));
      const spend = (
        key: string,
        account: string,
        category: string,
        amount: string,
        date: string,
        extra: object,
      ) =>
        postedEntry('expenses', expense(key, account, category, amount, date, extra)).then(
          (id) => (ids[key] = id),
        );

      await release('R1', 'AL1', 'A1', 1, '1200000.00', '2026-04-18');
      await spend('E1', 'A1', 'WATER_SUPPLY', '450000.00', '2026-04-25', {
        fundSourceId: ids['15FC'],
        projectId: ids.P_TANK,
      });
      await receipt('OR1', 'A4', 'PROPERTY_TAX', '185000.00', '2026-04-30');
      await release('R2', 'AL2', 'A2', 1, '360000.00', '2026-05-06');
      await release('R3', 'AL3', 'A2', 1, '240000.00', '2026-05-06');
      await spend('E2', 'A2', 'SANITATION', '310000.00', '2026-05-20', {
        fundSourceId: ids.SBMGC,
        schemeId: ids.SBM,
      });
      await spend('E3', 'A3', 'ADMINISTRATIVE', '35500.00', '2026-05-28', { fundSourceId: ids.OWN });
      await receipt('OR2', 'A4', 'WATER_TAX', '65000.00', '2026-05-31');
      ids.T1 = await postedEntry('transfers', {
        gramPanchayatId: geo.gpId,
        fromFundAccountId: ids.A4,
        toFundAccountId: ids.A3,
        amount: '200000.00',
        transferredOn: '2026-06-01',
        transactionReference: `SLIP-${tag}`,
      });
      await release('R4', 'AL1', 'A1', 2, '1200000.00', '2026-06-02');
      await receipt('OR3', 'A3', 'RENT', '20000.00', '2026-06-02');
      await spend('E4', 'A1', 'ROAD_CONSTRUCTION', '680000.00', '2026-06-02', {
        fundSourceId: ids['15FC'],
        projectId: ids.P_ROAD,
      });
      await spend('E5', 'A4', 'MAINTENANCE', '12250.00', '2026-06-02', { fundSourceId: ids.OWN });
      await spend('E6', 'A3', 'STREET_LIGHTING', '48000.00', '2026-06-10', { fundSourceId: ids.OWN });
    });

    it('reverses a posted expense (mirror on the same date) and records the corrected one', async () => {
      const res = await post(talati, `expenses/${ids.E6}/reversal`, {
        reason: 'Amount entered wrongly',
      }).expect(201);
      expect(res.body.data).toMatchObject({
        entryType: 'REVERSAL',
        reversalOfId: ids.E6,
        amount: '48000.00',
        paymentDate: '2026-06-10',
        postingStatus: 'DRAFT',
      });
      ids.E6R = res.body.data.id;
      await advance('expenses', ids.E6R);
      ids.E7 = await postedEntry(
        'expenses',
        expense('E7', 'A3', 'STREET_LIGHTING', '40800.00', '2026-06-10', { fundSourceId: ids.OWN }),
      );
      // E9: submitted, never posted -> only in the admin pending block.
      ids.E9 = await create(talati, 'expenses', expense('E9', 'A3', 'OTHER', '25000.00', '2026-06-20'));
      await post(talati, `expenses/${ids.E9}/submit`).expect(200);
    });

    it('publishes everything dated up to 31 May (bulk publication)', async () => {
      const res = await post(talati, 'publications', {
        gramPanchayatId: geo.gpId,
        through: '2026-05-31',
      }).expect(200);
      expect(res.body.data).toMatchObject({
        openingBalances: 4,
        releases: 3,
        receipts: 2,
        expenses: 3,
        transfers: 0,
      });
      expect(res.body.data.batchId).toEqual(expect.any(String));
      ids.BATCH = res.body.data.batchId;
    });

    it('every entry published in bulk is traced to its batch; earlier batches by request id', async () => {
      const batch = await prisma.auditLog.findFirstOrThrow({
        where: { action: 'finance.publication', entityId: ids.BATCH },
      });
      const changes = batch.changes as Body;
      expect(changes).toMatchObject({ batchId: ids.BATCH, through: '2026-05-31' });
      expect([...changes.entryIds.expenses].sort()).toEqual([ids.E1, ids.E2, ids.E3].sort());
      expect([...changes.entryIds.releases].sort()).toEqual([ids.R1, ids.R2, ids.R3].sort());
      expect([...changes.entryIds.receipts].sort()).toEqual([ids.OR1, ids.OR2].sort());
      expect(changes.entryIds.openingBalances).toHaveLength(4);
      expect(changes.counts).toMatchObject({ expenses: 3, releases: 3, receipts: 2, transfers: 0 });

      const history = await get(talati, `expenses/${ids.E2}/history`).expect(200);
      expect(history.body.data.publicationBatches).toEqual([
        expect.objectContaining({ batchId: ids.BATCH, through: '2026-05-31', matchedBy: 'ENTRY_ID' }),
      ]);
      // The entry's own row-level audit entry for the publication carries the batch's request id.
      const rowEntries = (history.body.data.audit as Body[]).filter((a) => a.requestId === batch.requestId);
      expect(rowEntries).toHaveLength(1);
      expect(rowEntries[0].changes.after.publicationStatus).toBe('PUBLISHED');
      // June entries were not in the batch.
      const june = await get(talati, `expenses/${ids.E4}/history`).expect(200);
      expect(june.body.data.publicationBatches).toEqual([]);

      // A batch recorded before entry-id lists existed (counts only) is found through the shared request id.
      const own = await prisma.auditLog.findFirstOrThrow({
        where: { entityType: 'revenue_receipts', entityId: ids.OR3, requestId: { not: null } },
      });
      await prisma.auditLog.create({
        data: {
          action: 'finance.publication',
          entityType: 'finance_publication',
          gramPanchayatId: geo.gpId,
          requestId: own.requestId,
          changes: { through: '2026-06-02', counts: { receipts: 1 } },
        },
      });
      const legacy = await get(talati, `receipts/${ids.OR3}/history`).expect(200);
      expect(legacy.body.data.publicationBatches).toEqual([
        expect.objectContaining({ through: '2026-06-02', matchedBy: 'REQUEST_ID' }),
      ]);
    });
  });

  // =====================================================================================================
  describe('admin analytics on the golden dataset', () => {
    const q = `gramPanchayatId=${'GP'}`;
    const gpq = () => q.replace('GP', geo.gpId);

    it('summary cards: opening, income, expenses, closing, utilisation 33.9 %, pending kept apart', async () => {
      const res = await get(talati, `analytics/summary?${gpq()}&financialYear=2026-27`).expect(200);
      const d = res.body.data;
      expect(d).toMatchObject({
        openingBalance: '1240500.00',
        income: '3270000.00',
        expenses: '1528550.00',
        net: '1741450.00',
        closingBalance: '2981950.00',
        transfers: { in: '200000.00', out: '200000.00' },
      });
      expect(d.fundUtilization).toEqual({
        percent: '33.9',
        numerator: { label: 'Net posted expenses', amount: '1528550.00' },
        denominator: {
          label: 'Total available funds = opening balance + receipts',
          amount: '4510500.00',
          parts: { openingBalance: '1240500.00', receipts: '3270000.00' },
        },
        formula: 'NET_EXPENSES / (OPENING_BALANCE + RECEIPTS) × 100',
        basis: 'POSTED',
        includesOpeningBalance: true,
        notes: [],
      });
      expect(d.counts).toEqual({ incomeEntries: 7, expenseEntries: 7, reversals: 1 });
      expect(d.pending.count).toBe(1);
      expect(d.pending.items).toEqual([
        { kind: 'EXPENSE', postingStatus: 'SUBMITTED', count: 1, amount: '25000.00' },
      ]);
      expect(res.body.meta).toMatchObject({
        basis: 'POSTED',
        coverage: null,
        currency: 'INR',
        period: { from: '2026-04-01', to: '2027-03-31' },
        openingBalanceStatus: 'PROVISIONAL',
        scope: { level: 'PANCHAYAT', id: geo.gpId },
      });
    });

    it('monthly (R6, R7): Apr / May / Jun income, expenses and closing; Σ months = FY', async () => {
      const res = await get(talati, `analytics/monthly?${gpq()}&from=2026-04-01&to=2026-06-30`).expect(200);
      const m = res.body.data.items as Body[];
      expect(m.map((x) => [x.month, x.income, x.expenses, x.net, x.closingBalance])).toEqual([
        ['2026-04', '1385000.00', '450000.00', '935000.00', '2175500.00'],
        ['2026-05', '665000.00', '345500.00', '319500.00', '2495000.00'],
        ['2026-06', '1220000.00', '733050.00', '486950.00', '2981950.00'],
      ]);
      expect(m[1].openingBalance).toBe(m[0].closingBalance);
      expect(res.body.data.totals).toMatchObject({ income: '3270000.00', expenses: '1528550.00' });
    });

    it('daily: transfers are not income or expense; many entries on one day; reversals net on their day', async () => {
      const res = await get(talati, `analytics/daily?${gpq()}&from=2026-04-01&to=2026-06-30`).expect(200);
      const days = res.body.data.items as Body[];
      expect(days).toHaveLength(91);
      const day = (d: string) => days.find((x) => x.date === d)!;
      expect(day('2026-06-01')).toMatchObject({
        income: '0.00',
        expenses: '0.00',
        transferIn: '200000.00',
        transferOut: '200000.00',
      });
      expect(day('2026-06-02')).toMatchObject({
        income: '1220000.00',
        expenses: '692250.00',
        net: '527750.00',
        incomeCount: 2,
        expenseCount: 2,
      });
      expect(day('2026-06-10')).toMatchObject({ expenses: '40800.00', expenseCount: 2, reversalCount: 1 });
      // R6: Σ days = month = FY; running balance chains.
      expect(sumCents(days.filter((x) => x.date.startsWith('2026-05')).map((x) => x.income))).toBe(
        cents('665000.00'),
      );
      expect(sumCents(days.map((x) => x.expenses))).toBe(cents('1528550.00'));
      for (let i = 1; i < days.length; i++) expect(days[i].openingBalance).toBe(days[i - 1].closingBalance);
      expect(days[days.length - 1].closingBalance).toBe('2981950.00');

      const running = await get(
        talati,
        `analytics/running-balance?${gpq()}&from=2026-06-01&to=2026-06-02`,
      ).expect(200);
      expect(running.body.data).toMatchObject({
        openingBalance: '2495000.00',
        points: [
          { date: '2026-06-01', balance: '2495000.00' },
          { date: '2026-06-02', balance: '3022750.00' },
        ],
      });
      const tooLong = await get(talati, `analytics/daily?${gpq()}&from=2025-01-01&to=2026-06-30`);
      expect(tooLong.status).toBe(400);
    });

    it('fund-account balances (R1): Σ accounts = Panchayat', async () => {
      const res = await get(talati, `analytics/fund-accounts?${gpq()}&from=2026-04-01&to=2026-06-30`).expect(
        200,
      );
      const byCode = Object.fromEntries((res.body.data.items as Body[]).map((a) => [a.fundAccountId, a]));
      expect(byCode[ids.A1]).toMatchObject({
        openingBalance: '300000.00',
        income: '2400000.00',
        expenses: '1130000.00',
        closingBalance: '1570000.00',
      });
      expect(byCode[ids.A2]).toMatchObject({
        openingBalance: '140500.00',
        income: '600000.00',
        expenses: '310000.00',
        closingBalance: '430500.00',
      });
      expect(byCode[ids.A3]).toMatchObject({
        income: '20000.00',
        transferIn: '200000.00',
        expenses: '76300.00',
        closingBalance: '893700.00',
      });
      expect(byCode[ids.A4]).toMatchObject({
        income: '250000.00',
        expenses: '12250.00',
        transferOut: '200000.00',
        closingBalance: '87750.00',
      });
      expect(byCode[ids.A1].accountNumberLast4).toBe('1111');
      expect(res.body.data.totals).toEqual({
        openingBalance: '1240500.00',
        income: '3270000.00',
        transferIn: '200000.00',
        expenses: '1528550.00',
        transferOut: '200000.00',
        closingBalance: '2981950.00',
      });
      const list = await get(talati, `fund-accounts?${gpq()}`).expect(200);
      expect((list.body.data as Body[]).find((a) => a.id === ids.A4)).toMatchObject({
        balance: '87750.00',
        isLegacy: false,
      });
    });

    it('fund sources (R4, D6): 41.9 % with opening, 86.1 % / 0.0 % / 32.8 % receipts only', async () => {
      const res = await get(talati, `analytics/sources?${gpq()}&financialYear=2026-27`).expect(200);
      const by = Object.fromEntries((res.body.data.sources as Body[]).map((s) => [s.fundSourceId, s]));
      expect(by[ids['15FC']]).toMatchObject({
        received: '2400000.00',
        spent: '1130000.00',
        sanctioned: '2400000.00',
        attributableOpening: '300000.00',
        fundingLevel: 'CENTRAL',
      });
      expect(by[ids['15FC']].utilization).toMatchObject({
        percent: '41.9',
        includesOpeningBalance: true,
        denominator: { amount: '2700000.00' },
      });
      expect(by[ids.SBMGC].utilization).toMatchObject({ percent: '86.1', includesOpeningBalance: false });
      expect(by[ids.SBMGC].utilization.notes[0].code).toBe('OPENING_NOT_ATTRIBUTABLE');
      expect(by[ids.SBMGS].utilization.percent).toBe('0.0');
      expect(by[ids.OWN]).toMatchObject({ received: '270000.00', spent: '88550.00' });
      expect(by[ids.OWN].utilization.percent).toBe('32.8');
      expect(res.body.data.totals).toEqual({ received: '3270000.00', spent: '1528550.00' });
      // R4: Σ rows (+ "not linked") = totals
      const rows = res.body.data.sources as Body[];
      expect(sumCents(rows.map((r) => r.spent))).toBe(cents('1528550.00'));
    });

    it('scheme utilisation (D5, D6, R3): SBM-G 41.9 %, sanction 38.8 %, remaining 4,30,500; rows add up', async () => {
      const res = await get(talati, `analytics/scheme-utilization?${gpq()}&financialYear=2026-27`).expect(
        200,
      );
      const sbm = (res.body.data.schemes as Body[]).find((s) => s.schemeId === ids.SBM)!;
      expect(sbm).toMatchObject({
        sanctioned: '800000.00',
        released: '600000.00',
        pendingRelease: '200000.00',
        attributableOpening: '140500.00',
        received: '600000.00',
        spent: '310000.00',
        remaining: '430500.00',
      });
      expect(sbm.utilization.percent).toBe('41.9');
      expect(sbm.sanctionUtilization.percent).toBe('38.8');
      expect(res.body.data.notLinked).toMatchObject({
        attributableOpening: '1100000.00',
        received: '2670000.00',
        spent: '1218550.00',
        remaining: '2551450.00',
      });
      expect(res.body.data.totals.remaining).toBe('2981950.00');
    });

    it('expense categories (R5) and project-wise expenditure', async () => {
      const res = await get(talati, `analytics/expense-categories?${gpq()}&financialYear=2026-27`).expect(
        200,
      );
      expect((res.body.data.categories as Body[]).map((c) => [c.code, c.amount, c.sharePercent])).toEqual([
        ['ROAD_CONSTRUCTION', '680000.00', '44.5'],
        ['WATER_SUPPLY', '450000.00', '29.4'],
        ['SANITATION', '310000.00', '20.3'],
        ['STREET_LIGHTING', '40800.00', '2.7'],
        ['ADMINISTRATIVE', '35500.00', '2.3'],
        ['MAINTENANCE', '12250.00', '0.8'],
      ]);
      expect(res.body.data.total).toBe('1528550.00');

      const projects = await get(
        talati,
        `analytics/project-expenditure?${gpq()}&financialYear=2026-27`,
      ).expect(200);
      const by = Object.fromEntries(
        (projects.body.data.projects as Body[]).map((p) => [p.projectId ?? 'none', p]),
      );
      expect(by[ids.P_TANK]).toMatchObject({ spent: '450000.00', estimatedCost: '500000.00' });
      expect(by[ids.P_TANK].percentOfEstimate.percent).toBe('90.0');
      expect(by[ids.P_ROAD].percentOfEstimate.percent).toBe('81.0');
      expect(by.none).toMatchObject({ spent: '398550.00', label: 'No project' });
    });

    it('filters: month, fund account, funding source, scheme and category', async () => {
      const may = await get(talati, `analytics/summary?${gpq()}&month=2026-05`).expect(200);
      expect(may.body.data).toMatchObject({
        openingBalance: '2175500.00',
        income: '665000.00',
        expenses: '345500.00',
        closingBalance: '2495000.00',
      });
      const a3 = await get(
        talati,
        `analytics/summary?${gpq()}&financialYear=2026-27&fundAccountId=${ids.A3}`,
      ).expect(200);
      expect(a3.body.data).toMatchObject({
        openingBalance: '750000.00',
        expenses: '76300.00',
        closingBalance: '893700.00',
      });
      const own = await get(
        talati,
        `analytics/summary?${gpq()}&financialYear=2026-27&fundSourceId=${ids.OWN}`,
      ).expect(200);
      expect(own.body.data).toMatchObject({ income: '270000.00', expenses: '88550.00' });
      const sbm = await get(
        talati,
        `analytics/summary?${gpq()}&financialYear=2026-27&schemeId=${ids.SBM}`,
      ).expect(200);
      expect(sbm.body.data).toMatchObject({
        openingBalance: '140500.00',
        income: '600000.00',
        expenses: '310000.00',
        closingBalance: '430500.00',
      });
      expect(sbm.body.data.fundUtilization.percent).toBe('41.9');
      const road = await get(
        talati,
        `analytics/summary?${gpq()}&financialYear=2026-27&categoryId=${cat.ROAD_CONSTRUCTION}`,
      ).expect(200);
      expect(road.body.data).toMatchObject({
        openingBalance: null,
        expenses: '680000.00',
        closingBalance: null,
      });
      expect(road.body.meta.openingBalanceMode).toBe('NONE');
    });

    it('yearly comparison and taluka scope (R9: Σ Panchayats)', async () => {
      const res = await get(talati, `analytics/yearly?${gpq()}&years=2025-26,2026-27`).expect(200);
      expect(
        (res.body.data.items as Body[]).map((y) => [
          y.financialYear,
          y.openingBalance,
          y.income,
          y.expenses,
          y.closingBalance,
        ]),
      ).toEqual([
        ['2025-26', '0.00', '0.00', '0.00', '0.00'],
        ['2026-27', '1240500.00', '3270000.00', '1528550.00', '2981950.00'],
      ]);
      const taluka = await get(
        superAdmin,
        `analytics/summary?scopeLevel=TALUKA&scopeId=${geo.talukaId}&financialYear=2026-27`,
      ).expect(200);
      expect(taluka.body.data).toMatchObject({ income: '3270000.00', expenses: '1528550.00' });
      expect(taluka.body.meta.scope.level).toBe('TALUKA');
    });

    it('drill-down transactions (admin): internal fields, paginated', async () => {
      const res = await get(
        talati,
        `transactions?${gpq()}&financialYear=2026-27&direction=EXPENSE&pageSize=50`,
      ).expect(200);
      expect(res.body.meta.page.total).toBe(8); // 7 expenses + 1 reversal line
      const e4 = (res.body.data as Body[]).find((t) => t.id === ids.E4)!;
      expect(e4).toMatchObject({
        amount: '680000.00',
        date: '2026-06-02',
        payeeName: 'Payee E4 Contractors',
        voucherNumber: `V-${tag}-E4`,
        category: { code: 'ROAD_CONSTRUCTION' },
        fundAccount: { id: ids.A1 },
      });
      const reversal = (res.body.data as Body[]).find((t) => t.id === ids.E6R)!;
      expect(reversal).toMatchObject({ entryType: 'REVERSAL', amount: '-48000.00' });
    });

    it('fund-account statement: opening, lines with running balance, closing', async () => {
      const res = await get(talati, `fund-accounts/${ids.A4}/statement?financialYear=2026-27`).expect(200);
      expect(res.body.data.openingBalance).toBe('50000.00');
      expect((res.body.data.lines as Body[]).map((l) => l.balance)).toEqual([
        '235000.00',
        '300000.00',
        '100000.00',
        '87750.00',
      ]);
      expect(res.body.data.closingBalance).toBe('87750.00');
    });

    it('history: workflow steps (with the role used) and audit log of an entry', async () => {
      const res = await get(talati, `expenses/${ids.E4}/history`).expect(200);
      expect((res.body.data.workflow as Body[]).map((w) => [w.action, w.actorRole])).toEqual([
        ['SUBMITTED', 'TALATI'],
        ['APPROVED', 'SARPANCH'],
        ['POSTED', 'TALATI'],
      ]);
      expect((res.body.data.workflow as Body[]).every((w) => /^[0-9a-f]{64}$/.test(w.snapshotHash))).toBe(
        true,
      );
      const actions = (res.body.data.audit as Body[]).map((a) => a.action);
      expect(actions[0]).toBe('expenses.insert');
      expect(actions.filter((a) => a === 'expenses.update')).toHaveLength(3);
      expect(
        (res.body.data.audit as Body[]).every(
          (a) => a.actorId === talati.userId || a.actorId === sarpanch.userId,
        ),
      ).toBe(true);
    });
  });

  // =====================================================================================================
  describe('public API: published records only (D1, D8)', () => {
    it('summary: published basis, labelled, with publication date; no unpublished amounts or counts', async () => {
      const res = await pub(geo.gpId, 'analytics/summary?financialYear=2026-27&lang=en').expect(200);
      expect(res.body.data).toMatchObject({
        openingBalance: '1240500.00',
        income: '2050000.00',
        expenses: '795500.00',
        closingBalance: '2495000.00',
        closingBalanceLabel: 'Published balance',
        counts: { incomeEntries: 5, expenseEntries: 3, reversals: 0 },
      });
      expect(res.body.data.pending).toBeUndefined();
      expect(res.body.data.transfers).toBeUndefined();
      expect(res.body.meta).toMatchObject({
        basis: 'PUBLISHED',
        coverage: {
          label: { en: 'Published records only', gu: 'માત્ર પ્રકાશિત નોંધો' },
          publishedThrough: '2026-05-31',
        },
      });
      expect(res.body.meta.coverage.lastPublishedAt).toEqual(expect.any(String));
      expect(res.body.data.fundUtilization.notes.map((n: Body) => n.code)).toContain(
        'PUBLISHED_RECORDS_ONLY',
      );
      const gu = await pub(geo.gpId, 'analytics/summary?financialYear=2026-27')
        .set('Accept-Language', 'gu')
        .expect(200);
      expect(gu.body.meta.coverage.text).toBe('માત્ર પ્રકાશિત નોંધો');
    });

    it('never exposes payee, voucher, references, accounts, workflow or June (unpublished) figures', async () => {
      const paths = [
        'analytics/summary?financialYear=2026-27',
        'analytics/daily?from=2026-04-01&to=2026-06-30',
        'analytics/monthly?financialYear=2026-27',
        'analytics/yearly?financialYear=2026-27',
        'analytics/balances?financialYear=2026-27',
        'analytics/fund-distribution?financialYear=2026-27',
        'analytics/scheme-utilization?financialYear=2026-27',
        'analytics/expense-categories?financialYear=2026-27',
        'analytics/project-expenditure?financialYear=2026-27',
        'transactions?financialYear=2026-27&pageSize=100',
      ];
      for (const path of paths) {
        const res = await pub(geo.gpId, path).expect(200);
        const text = JSON.stringify(res.body);
        for (const secret of [
          'Payee',
          `V-${tag}`,
          `UTR-${tag}`,
          `PFMS-${tag}`,
          `RCPT-${tag}`,
          `SLIP-${tag}`,
          `A1-${tag}`,
          'postingStatus',
          'SUBMITTED',
          'payeeName',
          'voucherNumber',
          ids.A1,
          '680000.00',
        ]) {
          expect({ path, leaked: text.includes(secret) ? secret : null }).toEqual({ path, leaked: null });
        }
      }
      const tx = await pub(geo.gpId, 'transactions?financialYear=2026-27&pageSize=100').expect(200);
      expect(tx.body.meta.page.total).toBe(8);
      expect(Object.keys(tx.body.data[0]).sort()).toEqual(
        [
          'amount',
          'category',
          'date',
          'description',
          'direction',
          'entryType',
          'fundSource',
          'id',
          'kind',
          'project',
          'revenueType',
          'scheme',
        ].sort(),
      );
    });

    it('monthly public figures stop at the publication date; unpublishing changes public totals only', async () => {
      const m = await pub(geo.gpId, 'analytics/monthly?from=2026-04-01&to=2026-06-30').expect(200);
      expect((m.body.data.items as Body[]).map((x) => x.income)).toEqual(['1385000.00', '665000.00', '0.00']);
      await post(talati, `releases/${ids.R1}/unpublish`, { reason: 'Reference under check' }).expect(200);
      const after = await pub(geo.gpId, 'analytics/summary?financialYear=2026-27').expect(200);
      expect(after.body.data.income).toBe('850000.00');
      const adminView = await get(
        talati,
        `analytics/summary?gramPanchayatId=${geo.gpId}&financialYear=2026-27`,
      ).expect(200);
      expect(adminView.body.data.income).toBe('3270000.00');
      await post(talati, `releases/${ids.R1}/publish`).expect(200);
      const again = await post(talati, `releases/${ids.R1}/publish`);
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('WORKFLOW_TRANSITION_INVALID');
    });

    it('is reachable without signing in; unknown Panchayat is 404', async () => {
      await pub(randomUUID(), 'analytics/summary').expect(404);
      await request(server)
        .get(admin(`analytics/summary?gramPanchayatId=${geo.gpId}`))
        .expect(401);
    });
  });

  // =====================================================================================================
  describe('financial rules become clear API errors (no SQL, no internal details)', () => {
    const noSql = (body: Body) => {
      const text = JSON.stringify(body);
      for (const s of ['violates', 'relation "', 'SQL', 'plpgsql', 'pg_']) expect(text).not.toContain(s);
    };

    it('scheme allocation exceeded (D5) and insufficient fund balance (D10, backdated)', async () => {
      const e8 = await create(
        talati,
        'expenses',
        expense('E8', 'A2', 'SANITATION', '500000.00', '2026-06-15', { schemeId: ids.SBM }),
      );
      await advance('expenses', e8, 'APPROVED');
      const res = await post(talati, `expenses/${e8}/post`);
      expect(res.status).toBe(422);
      expect(res.body.error).toMatchObject({
        code: 'SCHEME_FUNDS_EXCEEDED',
        message: 'The scheme has ₹4,30,500.00 available; this entry needs ₹5,00,000.00.',
        details: { schemeId: ids.SBM, available: '430500.00', requested: '500000.00' },
      });
      noSql(res.body);
      expect((await prisma.expense.findUniqueOrThrow({ where: { id: e8 } })).postingStatus).toBe('APPROVED');
      await post(sarpanch, `expenses/${e8}/reject`, { comment: 'Over scheme funds' }).expect(200);
      await request(server)
        .delete(admin(`expenses/${e8}`))
        .set(auth(talati))
        .expect(204);

      const cash = await create(talati, 'expenses', expense('CASH', 'A4', 'OTHER', '95000.00', '2026-05-01'));
      await advance('expenses', cash, 'APPROVED');
      const d10 = await post(talati, `expenses/${cash}/post`);
      expect(d10.status).toBe(422);
      expect(d10.body.error).toMatchObject({
        code: 'ACCOUNT_BALANCE_INSUFFICIENT',
        details: {
          fundAccountId: ids.A4,
          fromDate: '2026-05-01',
          lowestBalance: '87750.00',
          requested: '95000.00',
        },
      });
      noSql(d10.body);
      await post(sarpanch, `expenses/${cash}/reject`, { comment: 'No funds' }).expect(200);
      await request(server)
        .delete(admin(`expenses/${cash}`))
        .set(auth(talati))
        .expect(204);
    });

    it('transaction already posted: editing, deleting and posting again are refused', async () => {
      const edit = await patch(talati, `expenses/${ids.E4}`, { amount: '1.00' });
      expect(edit.status).toBe(409);
      expect(edit.body.error.code).toBe('ENTRY_POSTED_IMMUTABLE');
      const del = await request(server)
        .delete(admin(`expenses/${ids.E4}`))
        .set(auth(talati));
      expect(del.body.error.code).toBe('ENTRY_POSTED_IMMUTABLE');
      const again = await post(talati, `expenses/${ids.E4}/post`);
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('ENTRY_ALREADY_POSTED');
      // Database guard, bypassing the API: still refused.
      await expect(
        prisma.expense.update({ where: { id: ids.E4 }, data: { amount: '1.00' } }),
      ).rejects.toThrow(/ENTRY_POSTED_IMMUTABLE/);
    });

    it('workflow: no posting without approval; no self-approval; rejected entries are never counted', async () => {
      const id = await create(talati, 'expenses', expense('W1', 'A3', 'OTHER', '100.00', '2026-06-20'));
      const early = await post(talati, `expenses/${id}/post`);
      expect(early.status).toBe(409);
      expect(early.body.error.code).toBe('WORKFLOW_TRANSITION_INVALID');
      await post(superAdmin, `expenses/${id}/submit`).expect(200);
      const self = await post(superAdmin, `expenses/${id}/approve`);
      expect(self.status).toBe(403);
      expect(self.body.error.code).toBe('SELF_APPROVAL_NOT_ALLOWED');
      await post(sarpanch, `expenses/${id}/reject`, { comment: 'Wrong head' }).expect(200);
      const noComment = await post(sarpanch, `expenses/${id}/reject`, {});
      expect(noComment.status).toBe(400);
      await patch(talati, `expenses/${id}`, { amount: '150.00' }).expect(200);
      await request(server)
        .delete(admin(`expenses/${id}`))
        .set(auth(talati))
        .expect(204);
      const s = await get(
        talati,
        `analytics/summary?gramPanchayatId=${geo.gpId}&financialYear=2026-27`,
      ).expect(200);
      expect(s.body.data.expenses).toBe('1528550.00');
    });

    it('release beyond the sanction; release of an unposted allocation', async () => {
      const over = await create(talati, 'releases', {
        allocationId: ids.AL1,
        fundAccountId: ids.A1,
        installmentNumber: 3,
        amount: '0.01',
        releasedOn: '2026-06-20',
        receivedOn: '2026-06-20',
      });
      await advance('releases', over, 'APPROVED');
      const res = await post(talati, `releases/${over}/post`);
      expect(res.status).toBe(422);
      expect(res.body.error).toMatchObject({
        code: 'RELEASE_EXCEEDS_SANCTION',
        details: { releasedTotal: '2400000.01', sanctioned: '2400000.00' },
      });
      await post(sarpanch, `releases/${over}/reject`, { comment: 'Over the limit' }).expect(200);
      await request(server)
        .delete(admin(`releases/${over}`))
        .set(auth(talati))
        .expect(204);
    });

    it('invalid FY transaction date, dedicated accounts and scheme restrictions', async () => {
      const early = await post(talati, 'expenses', expense('EARLY', 'A3', 'OTHER', '10.00', '2026-03-31'));
      expect(early.status).toBe(422);
      expect(early.body.error).toMatchObject({
        code: 'FUND_ACCOUNT_NOT_USABLE',
        details: { firstFinancialYear: '2026-27' },
      });
      const untagged = await post(
        talati,
        'expenses',
        expense('UNTAGGED', 'A2', 'SANITATION', '10.00', '2026-06-20'),
      );
      expect(untagged.status).toBe(422);
      expect(untagged.body.error.code).toBe('FUND_ACCOUNT_DEDICATED');
      const mismatch = await post(
        talati,
        'expenses',
        expense('MISMATCH', 'A3', 'SANITATION', '10.00', '2026-06-20', {
          projectId: ids.P_TOILET,
          schemeId: ids.OTHER_SCHEME,
        }),
      );
      expect(mismatch.status).toBe(422);
      expect(mismatch.body.error.code).toBe('SCHEME_MISMATCH');
      const crossSource = await post(talati, 'transfers', {
        gramPanchayatId: geo.gpId,
        fromFundAccountId: ids.A1,
        toFundAccountId: ids.A3,
        amount: '10.00',
        transferredOn: '2026-06-20',
      });
      expect(crossSource.status).toBe(422);
      expect(crossSource.body.error.code).toBe('FUND_ACCOUNT_DEDICATED');
      const same = await post(talati, 'transfers', {
        gramPanchayatId: geo.gpId,
        fromFundAccountId: ids.A3,
        toFundAccountId: ids.A3,
        amount: '10.00',
        transferredOn: '2026-06-20',
      });
      expect(same.status).toBe(400);
      for (const r of [early, untagged, mismatch, crossSource]) noSql(r.body);
    });

    it('invalid reversals: of a draft, twice, and of a reversal', async () => {
      const draft = await create(talati, 'expenses', expense('DR', 'A3', 'OTHER', '10.00', '2026-06-20'));
      const r1 = await post(talati, `expenses/${draft}/reversal`, { reason: 'Entered twice' });
      expect(r1.status).toBe(422);
      expect(r1.body.error.code).toBe('REVERSAL_INVALID');
      await request(server)
        .delete(admin(`expenses/${draft}`))
        .set(auth(talati))
        .expect(204);
      const twice = await post(talati, `expenses/${ids.E6}/reversal`, { reason: 'again' });
      expect(twice.body.error.code).toBe('REVERSAL_INVALID');
      const ofReversal = await post(talati, `expenses/${ids.E6R}/reversal`, { reason: 'again' });
      expect(ofReversal.body.error.code).toBe('REVERSAL_INVALID');
    });

    it('authorised adjustment needs reason and evidence', async () => {
      const noEvidence = await post(talati, 'expenses', {
        ...expense('ADJ0', 'A3', 'OTHER', '10.00', '2026-06-20'),
        entryType: 'ADJUSTMENT',
        correctionReason: 'Bank charges missed',
      });
      expect(noEvidence.status).toBe(422);
      expect(noEvidence.body.error.code).toBe('CONSTRAINT_VIOLATION');
      expect(noEvidence.body.error.details.constraint).toEqual(expect.any(String));
      noSql(noEvidence.body);
      const noReason = await post(talati, 'expenses', {
        ...expense('ADJ1', 'A3', 'OTHER', '10.00', '2026-06-20'),
        entryType: 'ADJUSTMENT',
      });
      expect(noReason.status).toBe(400);
      const ok = await create(talati, 'expenses', {
        ...expense('ADJ2', 'A3', 'OTHER', '118.00', '2026-06-20'),
        entryType: 'ADJUSTMENT',
        correctionReason: 'Bank charges missed in June',
        billFileId: await file(geo.gpId),
      });
      await advance('expenses', ok);
      ids.ADJ2 = ok;
    });

    it('validation: money only as decimal strings', async () => {
      const res = await post(talati, 'expenses', {
        ...expense('NUM', 'A3', 'OTHER', '1', '2026-06-20'),
        amount: 1000,
      });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      const threeDecimals = await post(
        talati,
        'expenses',
        expense('DEC', 'A3', 'OTHER', '10.001', '2026-06-20'),
      );
      expect(threeDecimals.status).toBe(400);
    });
  });

  // =====================================================================================================
  describe('permissions (admin routes)', () => {
    it('refuses citizens, other Panchayats and missing permissions', async () => {
      const c = await get(citizen, `analytics/summary?gramPanchayatId=${geo.gpId}`);
      expect(c.status).toBe(403);
      // A citizen session is refused for administration before any permission is looked at.
      expect(c.body.error.code).toBe('STAFF_SESSION_REQUIRED');
      const other = await get(talati, `analytics/summary?gramPanchayatId=${geo.otherStateGpId}`);
      expect(other.status).toBe(403);
      expect(other.body.error.code).toBe('OUT_OF_SCOPE');
      const create = await post(talati, 'expenses', {
        ...expense('X', 'A3', 'OTHER', '1.00', '2026-06-20'),
        gramPanchayatId: geo.otherStateGpId,
      });
      expect(create.body.error.code).toBe('OUT_OF_SCOPE');
      const approveBySarpanchOnly = await post(
        sarpanch,
        'expenses',
        expense('S', 'A3', 'OTHER', '1.00', '2026-06-20'),
      );
      expect(approveBySarpanchOnly.status).toBe(403);
      const accountsByTalati = await post(talati, 'fund-accounts', {
        gramPanchayatId: geo.gpId,
        code: 'NOPE',
        name: { en: 'x', gu: 'x' },
        kind: 'CASH',
        firstFinancialYear: '2026-27',
      });
      expect(accountsByTalati.status).toBe(403);
    });

    it('D7: a finance manager limited to one fund account', async () => {
      await request(server)
        .put(`/api/v1/admin/role-assignments/${fmAssignmentId}/fund-accounts`)
        .set(auth(superAdmin))
        .send({ fundAccountIds: [ids.A3] })
        .expect(200);
      const list = await get(financeManager, `fund-accounts?gramPanchayatId=${geo.gpId}`).expect(200);
      expect((list.body.data as Body[]).map((a) => a.id)).toEqual([ids.A3]);
      const refused = await post(
        financeManager,
        'expenses',
        expense('FM1', 'A1', 'OTHER', '1.00', '2026-06-20', { fundSourceId: ids['15FC'] }),
      );
      expect(refused.status).toBe(403);
      expect(refused.body.error).toMatchObject({
        code: 'FUND_ACCOUNT_NOT_PERMITTED',
        details: { fundAccountIds: [ids.A1] },
      });
      const allowed = await post(
        financeManager,
        'expenses',
        expense('FM2', 'A3', 'OTHER', '1.00', '2026-06-20'),
      );
      expect(allowed.status).toBe(201);
      await request(server)
        .delete(admin(`expenses/${allowed.body.data.id}`))
        .set(auth(financeManager))
        .expect(204);
      const summary = await get(
        financeManager,
        `analytics/summary?gramPanchayatId=${geo.gpId}&financialYear=2026-27`,
      ).expect(200);
      expect(summary.body.data).toMatchObject({ openingBalance: '750000.00', closingBalance: '893582.00' });
      expect(summary.body.meta.filters.fundAccountLimit).toEqual([ids.A3]);
      const other = await get(
        financeManager,
        `analytics/summary?gramPanchayatId=${geo.gpId}&fundAccountId=${ids.A1}`,
      );
      expect(other.body.error.code).toBe('FUND_ACCOUNT_NOT_PERMITTED');
      const statement = await get(financeManager, `fund-accounts/${ids.A1}/statement?financialYear=2026-27`);
      expect(statement.body.error.code).toBe('FUND_ACCOUNT_NOT_PERMITTED');
      await request(server)
        .put(`/api/v1/admin/role-assignments/${fmAssignmentId}/fund-accounts`)
        .set(auth(superAdmin))
        .send({ fundAccountIds: [] })
        .expect(200);
      const all = await get(financeManager, `fund-accounts?gramPanchayatId=${geo.gpId}`).expect(200);
      expect(all.body.data).toHaveLength(4);
    });
  });

  // =====================================================================================================
  describe('concurrent posting', () => {
    it('two postings that each fit but together exceed the scheme funds: exactly one succeeds', async () => {
      const x1 = await create(
        talati,
        'expenses',
        expense('X1', 'A2', 'SANITATION', '300000.00', '2026-06-15', { schemeId: ids.SBM }),
      );
      const x2 = await create(
        talati,
        'expenses',
        expense('X2', 'A2', 'SANITATION', '200000.00', '2026-06-15', { schemeId: ids.SBM }),
      );
      await advance('expenses', x1, 'APPROVED');
      await advance('expenses', x2, 'APPROVED');
      const results = await Promise.all([
        post(talati, `expenses/${x1}/post`),
        post(talati, `expenses/${x2}/post`),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 422]);
      const failed = results.find((r) => r.status === 422)!;
      expect(['SCHEME_FUNDS_EXCEEDED', 'ACCOUNT_BALANCE_INSUFFICIENT']).toContain(failed.body.error.code);
      const loser = results[0].status === 422 ? x1 : x2;
      await post(sarpanch, `expenses/${loser}/reject`, { comment: 'Funds used' }).expect(200);
      await request(server)
        .delete(admin(`expenses/${loser}`))
        .set(auth(talati))
        .expect(204);
    });

    it('scheme boundary: one paisa over is refused, the exact amount is accepted', async () => {
      const s = await get(
        talati,
        `analytics/scheme-utilization?gramPanchayatId=${geo.gpId}&financialYear=2026-27`,
      ).expect(200);
      const remaining = (s.body.data.schemes as Body[]).find((x) => x.schemeId === ids.SBM)!
        .remaining as string;
      const plus = (cents(remaining) + 1n).toString();
      const over = await create(
        talati,
        'expenses',
        expense('B1', 'A2', 'SANITATION', `${plus.slice(0, -2)}.${plus.slice(-2)}`, '2026-06-16', {
          schemeId: ids.SBM,
        }),
      );
      await advance('expenses', over, 'APPROVED');
      expect((await post(talati, `expenses/${over}/post`)).status).toBe(422);
      await post(sarpanch, `expenses/${over}/reject`, { comment: 'Over the limit' }).expect(200);
      await request(server)
        .delete(admin(`expenses/${over}`))
        .set(auth(talati))
        .expect(204);
      const exact = await create(
        talati,
        'expenses',
        expense('B2', 'A2', 'SANITATION', remaining, '2026-06-16', { schemeId: ids.SBM }),
      );
      await advance('expenses', exact);
      const after = await get(
        talati,
        `analytics/scheme-utilization?gramPanchayatId=${geo.gpId}&financialYear=2026-27`,
      ).expect(200);
      expect((after.body.data.schemes as Body[]).find((x) => x.schemeId === ids.SBM)!.remaining).toBe('0.00');
    });

    it('the same entry posted twice at once: one 200, one ENTRY_ALREADY_POSTED; counted once', async () => {
      const before = await get(
        talati,
        `analytics/summary?gramPanchayatId=${geo.gpId}&financialYear=2026-27`,
      ).expect(200);
      const y = await create(talati, 'expenses', expense('Y', 'A3', 'OTHER', '1000.00', '2026-06-21'));
      await advance('expenses', y, 'APPROVED');
      const results = await Promise.all([
        post(talati, `expenses/${y}/post`),
        post(talati, `expenses/${y}/post`),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(results.find((r) => r.status === 409)!.body.error.code).toBe('ENTRY_ALREADY_POSTED');
      const after = await get(
        talati,
        `analytics/summary?gramPanchayatId=${geo.gpId}&financialYear=2026-27`,
      ).expect(200);
      expect(cents(after.body.data.expenses) - cents(before.body.data.expenses)).toBe(100000n);
      const records = await prisma.verificationRecord.count({ where: { entityId: y, action: 'POSTED' } });
      expect(records).toBe(1);
    });
  });

  // =====================================================================================================
  describe('year closing and carry-forward (D3)', () => {
    let closingId: string;
    let accountsAtClose: Record<string, string>;

    it('preview lists blockers; posting is refused while an entry is pending', async () => {
      const preview = await post(talati, 'year-closings/preview', {
        gramPanchayatId: geo.gpId,
        financialYear: '2026-27',
      }).expect(200);
      expect(preview.body.data.canClose).toBe(false);
      expect(preview.body.data.blockers[0]).toMatchObject({
        code: 'PENDING_ENTRIES',
        details: { pendingCount: 1 },
      });
      const created = await post(talati, 'year-closings', {
        gramPanchayatId: geo.gpId,
        financialYear: '2026-27',
      }).expect(201);
      closingId = created.body.data.id;
      expect(created.body.data).toMatchObject({ version: 1, postingStatus: 'DRAFT' });
      await advance('year-closings', closingId, 'APPROVED');
      const blocked = await post(talati, `year-closings/${closingId}/post`);
      expect(blocked.status).toBe(422);
      expect(blocked.body.error).toMatchObject({
        code: 'YEAR_CLOSING_BLOCKED',
        details: { pendingCount: 1, financialYear: '2026-27' },
      });
    });

    it('closes the year once nothing is pending; carry-forwards equal each account’s closing balance', async () => {
      await post(sarpanch, `expenses/${ids.E9}/reject`, { comment: 'Not paid this year' }).expect(200);
      await request(server)
        .delete(admin(`expenses/${ids.E9}`))
        .set(auth(talati))
        .expect(204);
      const accounts = await get(
        talati,
        `analytics/fund-accounts?gramPanchayatId=${geo.gpId}&financialYear=2026-27`,
      ).expect(200);
      accountsAtClose = Object.fromEntries(
        (accounts.body.data.items as Body[]).map((a) => [a.fundAccountId, a.closingBalance]),
      );
      const preview = await post(talati, 'year-closings/preview', {
        gramPanchayatId: geo.gpId,
        financialYear: '2026-27',
      }).expect(200);
      expect(preview.body.data.canClose).toBe(true);
      const posted = await post(talati, `year-closings/${closingId}/post`).expect(200);
      expect(posted.body.data.closingTotal).toBe(accounts.body.data.totals.closingBalance);
      for (const key of ['A1', 'A2', 'A3', 'A4']) {
        const ob = await get(talati, `fund-accounts/${ids[key]}/opening-balances`).expect(200);
        const cf = (ob.body.data as Body[]).find(
          (o) => o.kind === 'CARRY_FORWARD' && o.financialYear === '2027-28',
        )!;
        expect(cf).toMatchObject({
          amount: accountsAtClose[ids[key]],
          version: 1,
          postingStatus: 'POSTED',
          closingId,
        });
      }
      const balances = await get(
        talati,
        `analytics/balances?gramPanchayatId=${geo.gpId}&years=2026-27,2027-28`,
      ).expect(200);
      const [y1, y2] = balances.body.data.items as Body[];
      expect(y1).toMatchObject({ closingStatus: 'CLOSED', closingRecord: { isCurrent: true } });
      expect(y1.closingRecord.carryForwardTotal).toBe(y1.closingBalance);
      expect(y2.openingBalance).toBe(y1.closingBalance); // R7: closing = next opening
      const next = await get(
        talati,
        `analytics/summary?gramPanchayatId=${geo.gpId}&financialYear=2027-28`,
      ).expect(200);
      expect(next.body.meta.openingBalanceStatus).toBe('CLOSED');
    });

    it('new entries into the closed year are refused (FINANCIAL_YEAR_CLOSED)', async () => {
      const late = await create(talati, 'expenses', expense('LATE', 'A3', 'OTHER', '10.00', '2026-06-25'));
      await advance('expenses', late, 'APPROVED');
      const res = await post(talati, `expenses/${late}/post`);
      expect(res.status).toBe(409);
      expect(res.body.error).toMatchObject({
        code: 'FINANCIAL_YEAR_CLOSED',
        details: { financialYear: '2026-27' },
      });
      await post(sarpanch, `expenses/${late}/reject`, { comment: 'Year closed' }).expect(200);
      await request(server)
        .delete(admin(`expenses/${late}`))
        .set(auth(talati))
        .expect(204);
    });

    it('a correction (reversal + adjustment) into the closed year makes the closing out of date; re-closing writes v2', async () => {
      const rev = await post(talati, `expenses/${ids.E5}/reversal`, {
        reason: 'Audit: bill was 12,520',
      }).expect(201);
      await advance('expenses', rev.body.data.id);
      const adj = await create(talati, 'expenses', {
        ...expense('E5A', 'A4', 'MAINTENANCE', '12520.00', '2026-06-02', { fundSourceId: ids.OWN }),
        entryType: 'ADJUSTMENT',
        correctionReason: 'Audit: correct bill amount 12,520',
        billFileId: await file(geo.gpId),
      });
      await advance('expenses', adj);

      const recon = await get(talati, `reconciliation?gramPanchayatId=${geo.gpId}`).expect(200);
      expect(recon.body.data.ok).toBe(false);
      expect(recon.body.data.checks.find((c: Body) => c.code === 'CLOSINGS_CURRENT').status).toBe('FAIL');
      const stale = await get(talati, `analytics/balances?gramPanchayatId=${geo.gpId}&years=2026-27`).expect(
        200,
      );
      expect(stale.body.data.items[0].closingStatus).toBe('OUT_OF_DATE');
      const meta = await get(
        talati,
        `analytics/summary?gramPanchayatId=${geo.gpId}&financialYear=2027-28`,
      ).expect(200);
      expect(meta.body.meta.openingBalanceStatus).toBe('OUT_OF_DATE');

      const noReason = await post(talati, 'year-closings', {
        gramPanchayatId: geo.gpId,
        financialYear: '2026-27',
      });
      expect(noReason.status).toBe(400);
      const v2 = await post(talati, 'year-closings', {
        gramPanchayatId: geo.gpId,
        financialYear: '2026-27',
        reason: 'Audit correction to E5',
      }).expect(201);
      expect(v2.body.data).toMatchObject({ version: 2, supersedesId: closingId });
      await advance('year-closings', v2.body.data.id);
      const ob = await get(talati, `fund-accounts/${ids.A4}/opening-balances`).expect(200);
      const cfs = (ob.body.data as Body[]).filter(
        (o) => o.kind === 'CARRY_FORWARD' && o.financialYear === '2027-28',
      );
      expect(cfs.map((o) => [o.version, o.amount])).toEqual([
        [1, accountsAtClose[ids.A4]],
        [2, (Number(accountsAtClose[ids.A4]) - 270).toFixed(2)],
      ]);
      const fresh = await get(talati, `analytics/balances?gramPanchayatId=${geo.gpId}&years=2026-27`).expect(
        200,
      );
      expect(fresh.body.data.items[0]).toMatchObject({
        closingStatus: 'CLOSED',
        closingRecord: { version: 2, isCurrent: true },
      });
      const list = await get(talati, `year-closings?gramPanchayatId=${geo.gpId}`).expect(200);
      expect((list.body.data as Body[]).map((c) => [c.version, c.isCurrent])).toEqual([
        [1, false],
        [2, true],
      ]);
    });
  });

  // =====================================================================================================
  describe('financial exports: CSV and PDF from the dashboard calculations', () => {
    type Csv = { title: string; header: string[]; rows: string[][] };
    const exportsBase = (who: SignedIn | null, report: string, query: string, gp?: string) => {
      const url = gp
        ? `/api/v1/public/panchayats/${gp}/finance/exports/${report}?${query}`
        : admin(`exports/${report}?${query}`);
      const req = request(server).get(url);
      if (who) req.set(auth(who));
      return req.buffer(true).parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
    };
    const adminFile = async (report: string, query: string, who: SignedIn = talati) => {
      const res = await exportsBase(who, report, `gramPanchayatId=${geo.gpId}&lang=en&${query}`);
      if (res.status !== 200) throw new Error(`${report}: ${res.status} ${String(res.body)}`);
      return res;
    };
    const publicFile = async (report: string, query: string) => {
      const res = await exportsBase(null, report, `lang=en&${query}`, geo.gpId);
      if (res.status !== 200) throw new Error(`${report}: ${res.status} ${String(res.body)}`);
      return res;
    };

    /** RFC 4180 parser (quoted fields, doubled quotes, CRLF); asserts and strips the UTF-8 BOM. */
    function parseCsv(body: Buffer): string[][] {
      expect([...body.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      const text = body.toString('utf8').slice(1);
      const rows: string[][] = [];
      let row: string[] = [];
      let field = '';
      let quoted = false;
      for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quoted) {
          if (c === '"' && text[i + 1] === '"') {
            field += '"';
            i++;
          } else if (c === '"') quoted = false;
          else field += c;
        } else if (c === '"') quoted = true;
        else if (c === ',') {
          row.push(field);
          field = '';
        } else if (c === '\r' && text[i + 1] === '\n') {
          row.push(field);
          rows.push(row);
          row = [];
          field = '';
          i++;
        } else field += c;
      }
      return rows;
    }
    /** Blocks separated by empty lines: report details first, then sections (title, header, rows), then notes. */
    function csvSections(body: Buffer): { info: string[][]; sections: Csv[] } {
      const blocks: string[][][] = [[]];
      for (const r of parseCsv(body)) {
        if (r.length === 1 && r[0] === '') blocks.push([]);
        else blocks[blocks.length - 1].push(r);
      }
      const [info, ...rest] = blocks;
      return {
        info,
        sections: rest.map(([[title], header, ...rows]) => ({ title, header: header ?? [], rows })),
      };
    }
    const section = (body: Buffer, titleEn: string) => {
      const found = csvSections(body).sections.find((s) => s.title.startsWith(`${titleEn} /`));
      if (!found) throw new Error(`no section ${titleEn}`);
      return found;
    };
    const cell = (s: Csv, row: string[], headerEn: string) => {
      const i = s.header.findIndex((h) => h.startsWith(`${headerEn} /`));
      if (i < 0) throw new Error(`no column ${headerEn} in ${s.header.join(' | ')}`);
      return row[i];
    };
    const totals = (s: Csv) => s.rows.find((r) => r.includes('Total / કુલ'))!;

    let pdfCount = 0;
    async function pdfText(body: Buffer): Promise<{
      pages: number;
      lines: { page: number; text: string }[];
      actualText: string[];
      fonts: string[];
      info: Body;
    }> {
      expect(body.subarray(0, 5).toString()).toBe('%PDF-');
      const dir = await mkdtemp(join(tmpdir(), 'gp-pdf-'));
      const path = join(dir, 'report.pdf');
      await writeFile(path, body);
      // Optional: keep every exported PDF for visual inspection (EXPORT_SAMPLES_DIR=/some/dir npm run test:e2e).
      if (process.env.EXPORT_SAMPLES_DIR) {
        const name = `${String(++pdfCount).padStart(2, '0')}-${(expect.getState().currentTestName ?? 'pdf').replace(/[^a-z0-9]+/gi, '-').slice(-60)}.pdf`;
        await writeFile(join(process.env.EXPORT_SAMPLES_DIR, name), body);
      }
      const { stdout } = await execFileAsync(
        process.execPath,
        [join(__dirname, 'support', 'pdf-text.mjs'), path],
        {
          maxBuffer: 64 * 1024 * 1024,
        },
      );
      await rm(dir, { recursive: true, force: true });
      return JSON.parse(stdout);
    }
    const pdfTotalLine = (pdf: Awaited<ReturnType<typeof pdfText>>) =>
      pdf.lines.find((l) => l.text.startsWith('Total / કુલ'))?.text ?? '';

    const fy = 'financialYear=2026-27';

    it('totals rows in CSV and PDF equal the dashboard totals for every report with totals', async () => {
      const cases: { report: string; query: string; path: string; pairs: [string, (d: Body) => string][] }[] =
        [
          {
            report: 'daily',
            query: 'from=2026-04-01&to=2026-06-30',
            path: 'analytics/daily',
            pairs: [
              ['Opening balance (₹)', (d) => d.totals.openingBalance],
              ['Receipts (₹)', (d) => d.totals.income],
              ['Expenses (₹)', (d) => d.totals.expenses],
              ['Net (₹)', (d) => d.totals.net],
              ['Transfers in (₹)', (d) => d.totals.transferIn],
              ['Closing balance (₹)', (d) => d.totals.closingBalance],
            ],
          },
          {
            report: 'monthly',
            query: fy,
            path: 'analytics/monthly',
            pairs: [
              ['Receipts (₹)', (d) => d.totals.income],
              ['Expenses (₹)', (d) => d.totals.expenses],
              ['Closing balance (₹)', (d) => d.totals.closingBalance],
            ],
          },
          {
            report: 'fund-accounts',
            query: fy,
            path: 'analytics/fund-accounts',
            pairs: [
              ['Opening balance (₹)', (d) => d.totals.openingBalance],
              ['Receipts (₹)', (d) => d.totals.income],
              ['Expenses (₹)', (d) => d.totals.expenses],
              ['Closing balance (₹)', (d) => d.totals.closingBalance],
            ],
          },
          {
            report: 'fund-sources',
            query: fy,
            path: 'analytics/sources',
            pairs: [
              ['Received (₹)', (d) => d.totals.received],
              ['Spent (₹)', (d) => d.totals.spent],
            ],
          },
          {
            report: 'schemes',
            query: fy,
            path: 'analytics/scheme-utilization',
            pairs: [
              ['Opening attributable (₹)', (d) => d.totals.openingBalance],
              ['Received (₹)', (d) => d.totals.received],
              ['Spent (₹)', (d) => d.totals.spent],
              ['Remaining (₹)', (d) => d.totals.remaining],
            ],
          },
          {
            report: 'expense-categories',
            query: fy,
            path: 'analytics/expense-categories',
            pairs: [['Expenses (₹)', (d) => d.total]],
          },
          {
            report: 'projects',
            query: fy,
            path: 'analytics/project-expenditure',
            pairs: [['Spent (₹)', (d) => d.total]],
          },
        ];
      for (const c of cases) {
        const dash = (await get(talati, `${c.path}?gramPanchayatId=${geo.gpId}&${c.query}`).expect(200)).body
          .data;
        const csv = await adminFile(c.report, `format=csv&${c.query}`);
        expect(csv.headers['content-type']).toBe('text/csv; charset=utf-8');
        expect(csv.headers['content-disposition']).toMatch(
          /^attachment; filename="gp-finance-.+-internal\.csv"$/,
        );
        const main = section(csv.body as Buffer, 'Details');
        const pdf = await pdfText((await adminFile(c.report, `format=pdf&${c.query}`)).body as Buffer);
        const pdfTotals = pdfTotalLine(pdf);
        for (const [header, value] of c.pairs) {
          expect({ report: c.report, header, csv: cell(main, totals(main), header) }).toEqual({
            report: c.report,
            header,
            csv: value(dash),
          });
          expect({ report: c.report, header, inPdf: pdfTotals.includes(groupInr(value(dash))) }).toEqual({
            report: c.report,
            header,
            inPdf: true,
          });
        }
      }
      // The golden figures themselves (DESIGN §5.4), as exported.
      const monthly = section((await adminFile('monthly', `format=csv&${fy}`)).body as Buffer, 'Details');
      expect(cell(monthly, totals(monthly), 'Receipts (₹)')).toBe('3270000.00');
      expect(cell(monthly, totals(monthly), 'Opening balance (₹)')).toBe('1240500.00');
    });

    it('every row of daily, monthly, category and scheme exports equals the dashboard row', async () => {
      const daily = (
        await get(talati, `analytics/daily?gramPanchayatId=${geo.gpId}&from=2026-04-01&to=2026-06-30`).expect(
          200,
        )
      ).body.data;
      const dcsv = section(
        (await adminFile('daily', 'format=csv&from=2026-04-01&to=2026-06-30')).body as Buffer,
        'Details',
      );
      expect(
        dcsv.rows
          .filter((r) => /^\d{4}-/.test(r[0]))
          .map((r) => [
            r[0],
            cell(dcsv, r, 'Receipts (₹)'),
            cell(dcsv, r, 'Expenses (₹)'),
            cell(dcsv, r, 'Closing balance (₹)'),
          ]),
      ).toEqual((daily.items as Body[]).map((i) => [i.date, i.income, i.expenses, i.closingBalance]));
      const cats = (
        await get(talati, `analytics/expense-categories?gramPanchayatId=${geo.gpId}&${fy}`).expect(200)
      ).body.data;
      const ccsv = section(
        (await adminFile('expense-categories', `format=csv&${fy}`)).body as Buffer,
        'Details',
      );
      expect(
        ccsv.rows
          .filter((r) => r[0] !== 'Total / કુલ')
          .map((r) => [r[0], cell(ccsv, r, 'Expenses (₹)'), cell(ccsv, r, 'Share (%)')]),
      ).toEqual((cats.categories as Body[]).map((c) => [c.code, c.amount, c.sharePercent ?? '']));
      const schemes = (
        await get(talati, `analytics/scheme-utilization?gramPanchayatId=${geo.gpId}&${fy}`).expect(200)
      ).body.data;
      const scsv = section((await adminFile('schemes', `format=csv&${fy}`)).body as Buffer, 'Details');
      const sbm = scsv.rows.find((r) => r[0] === `SBM-G-${tag}`)!;
      const sbmDash = (schemes.schemes as Body[]).find((s) => s.code === `SBM-G-${tag}`)!;
      expect([
        cell(scsv, sbm, 'Available (₹)'),
        cell(scsv, sbm, 'Spent (₹)'),
        cell(scsv, sbm, 'Remaining (₹)'),
        cell(scsv, sbm, 'Utilisation (%)'),
        cell(scsv, sbm, 'Of sanction (%)'),
      ]).toEqual([
        sbmDash.available,
        sbmDash.spent,
        sbmDash.remaining,
        sbmDash.utilization.percent,
        sbmDash.sanctionUtilization.percent,
      ]);
    });

    it('yearly and opening / receipts / expenses / closing reports carry the dashboard figures', async () => {
      const yearly = (
        await get(talati, `analytics/yearly?gramPanchayatId=${geo.gpId}&years=2025-26,2026-27`).expect(200)
      ).body.data;
      const ycsv = section(
        (await adminFile('yearly', 'format=csv&years=2025-26,2026-27')).body as Buffer,
        'By financial year',
      );
      expect(
        ycsv.rows.map((r) => [
          r[0],
          cell(ycsv, r, 'Opening balance (₹)'),
          cell(ycsv, r, 'Receipts (₹)'),
          cell(ycsv, r, 'Expenses (₹)'),
          cell(ycsv, r, 'Closing balance (₹)'),
          cell(ycsv, r, 'Utilisation (%)'),
        ]),
      ).toEqual(
        (yearly.items as Body[]).map((y) => [
          y.financialYear,
          y.openingBalance,
          y.income,
          y.expenses,
          y.closingBalance,
          y.fundUtilization.percent ?? '',
        ]),
      );
      const ypdf = await pdfText(
        (await adminFile('yearly', 'format=pdf&years=2025-26,2026-27')).body as Buffer,
      );
      const row = ypdf.lines.find((l) => l.text.startsWith('2026-27'))!.text;
      const y = (yearly.items as Body[])[1];
      for (const v of [y.openingBalance, y.income, y.expenses, y.closingBalance])
        expect(row).toContain(groupInr(v));

      const summary = (await get(talati, `analytics/summary?gramPanchayatId=${geo.gpId}&${fy}`).expect(200))
        .body.data;
      const bcsv = section(
        (await adminFile('balances', `format=csv&${fy}`)).body as Buffer,
        'Summary for the period',
      );
      const amount = (item: string) => bcsv.rows.find((r) => r[0] === item)![1];
      expect([
        amount('Opening balance (₹)'),
        amount('Receipts (₹)'),
        amount('Expenses (₹)'),
        amount('Transfers in (₹)'),
        amount('Closing balance (₹)'),
      ]).toEqual([
        summary.openingBalance,
        summary.income,
        summary.expenses,
        summary.transfers.in,
        summary.closingBalance,
      ]);
      expect(bcsv.rows.find((r) => r[0] === 'Utilisation (%)')![2]).toBe(summary.fundUtilization.percent);
      const bpdf = await pdfText((await adminFile('balances', `format=pdf&${fy}`)).body as Buffer);
      for (const [label, v] of [
        ['Opening balance (₹)', summary.openingBalance],
        ['Receipts (₹)', summary.income],
        ['Expenses (₹)', summary.expenses],
        ['Closing balance (₹)', summary.closingBalance],
      ]) {
        expect(bpdf.lines.some((l) => l.text.startsWith(label) && l.text.includes(groupInr(v)))).toBe(true);
      }
    });

    it('reversals and adjustments: shown as their own lines, netted in every total', async () => {
      const dash = (await get(talati, `analytics/summary?gramPanchayatId=${geo.gpId}&${fy}`).expect(200)).body
        .data;
      const res = await adminFile('transactions', `format=csv&${fy}&pageSize=5000`);
      expect(res.headers['x-total-count']).toBeDefined();
      const lines = section(res.body as Buffer, 'Transactions');
      const byId = (id: string) => lines.rows.find((r) => cell(lines, r, 'Entry ID') === id)!;
      const e6r = byId(ids.E6R);
      expect([
        cell(lines, e6r, 'Entry type'),
        cell(lines, e6r, 'Amount (₹)'),
        cell(lines, e6r, 'Date'),
      ]).toEqual(['Reversal', '-48000.00', '2026-06-10']);
      const adj = byId(ids.ADJ2);
      expect([cell(lines, adj, 'Entry type'), cell(lines, adj, 'Amount (₹)')]).toEqual([
        'Adjustment',
        '118.00',
      ]);
      expect(
        lines.rows.filter((r) => cell(lines, r, 'Entry type') === 'Reversal').length,
      ).toBeGreaterThanOrEqual(2);
      // Σ lines (reversals negative, adjustments positive) = dashboard totals.
      const total = (direction: string) =>
        sumCents(
          lines.rows
            .filter((r) => cell(lines, r, 'Direction') === direction)
            .map((r) => cell(lines, r, 'Amount (₹)')),
        );
      expect(total('Receipt')).toBe(cents(dash.income));
      expect(total('Expense')).toBe(cents(dash.expenses));
      expect(total('Transfer in')).toBe(cents(dash.transfers.in));
      const allPages = section(res.body as Buffer, 'Totals for the whole selection (all pages)');
      expect(allPages.rows.find((r) => r[0] === 'Expenses (₹)')![1]).toBe(dash.expenses);
      // Admin exports are internal: payee, voucher and bank reference are present.
      expect(cell(lines, byId(ids.E4), 'Payee')).toBe('Payee E4 Contractors');
      expect(cell(lines, byId(ids.E4), 'Voucher no.')).toBe(`V-${tag}-E4`);
      const pdf = await pdfText(
        (await adminFile('transactions', `format=pdf&${fy}&pageSize=5000`)).body as Buffer,
      );
      expect(pdf.lines.some((l) => l.text.includes('Reversal') && l.text.includes('-48,000.00'))).toBe(true);
      expect(pdf.lines.some((l) => l.text.includes('Adjustment') && l.text.includes('118.00'))).toBe(true);
      expect(pdf.lines.some((l) => l.text.includes('Confidential'))).toBe(true);
      // Category view: the reversed street-light bill nets out on the dashboard and in the export alike.
      const cats = section(
        (await adminFile('expense-categories', `format=csv&${fy}`)).body as Buffer,
        'Details',
      );
      const street = cats.rows.find((r) => r[0] === 'STREET_LIGHTING')!;
      expect([cell(cats, street, 'Expenses (₹)'), cell(cats, street, 'Reversals')]).toEqual([
        '40800.00',
        '1',
      ]);
    });

    it('filters give the same figures as the dashboard with the same filters', async () => {
      const filters = [
        'month=2026-05',
        `${fy}&fundAccountId=${ids.A3}`,
        `${fy}&fundSourceId=${ids.OWN}`,
        `${fy}&schemeId=${ids.SBM}`,
        `${fy}&categoryId=${cat.ROAD_CONSTRUCTION}`,
        `from=2026-06-01&to=2026-06-10`,
      ];
      for (const f of filters) {
        const dash = (await get(talati, `analytics/summary?gramPanchayatId=${geo.gpId}&${f}`).expect(200))
          .body.data;
        const s = section(
          (await adminFile('balances', `format=csv&${f}`)).body as Buffer,
          'Summary for the period',
        );
        const amount = (item: string) => s.rows.find((r) => r[0] === item)![1];
        expect({
          f,
          values: [
            amount('Opening balance (₹)'),
            amount('Receipts (₹)'),
            amount('Expenses (₹)'),
            amount('Closing balance (₹)'),
          ],
        }).toEqual({
          f,
          values: [dash.openingBalance ?? '', dash.income, dash.expenses, dash.closingBalance ?? ''],
        });
        const tx = (await get(talati, `transactions?gramPanchayatId=${geo.gpId}&${f}&pageSize=1`).expect(200))
          .body.meta.page.total;
        const file = await adminFile('transactions', `format=csv&${f}`);
        expect({
          f,
          total: Number(file.headers['x-total-count']),
          rows: section(file.body as Buffer, 'Transactions').rows.length,
        }).toEqual({ f, total: tx, rows: tx });
      }
      const info = csvSections(
        (await adminFile('balances', `format=csv&${fy}&fundSourceId=${ids.OWN}`)).body as Buffer,
      ).info;
      expect(info.find((r) => r[0] === 'Filters / ફિલ્ટર')![1]).toBe('Funding source: Own revenue');
      const pdf = await pdfText(
        (await adminFile('balances', `format=pdf&${fy}&schemeId=${ids.SBM}`)).body as Buffer,
      );
      expect(pdf.lines.some((l) => l.text.includes('Scheme: Swachh Bharat Mission (Grameen)'))).toBe(true);
    });

    it('pagination: large transaction lists are exported page by page, in dashboard order', async () => {
      const dash = (
        await get(talati, `transactions?gramPanchayatId=${geo.gpId}&${fy}&page=2&pageSize=3`).expect(200)
      ).body;
      const res = await adminFile('transactions', `format=csv&${fy}&page=2&pageSize=3`);
      expect(res.headers).toMatchObject({
        'x-total-count': String(dash.meta.page.total),
        'x-page': '2',
        'x-total-pages': String(dash.meta.page.totalPages),
      });
      expect(res.headers['content-disposition']).toContain('-p2-internal.csv');
      const lines = section(res.body as Buffer, 'Transactions');
      expect(lines.rows.map((r) => cell(lines, r, 'Entry ID'))).toEqual(
        (dash.data as Body[]).map((t) => t.id),
      );
      const info = csvSections(res.body as Buffer).info;
      expect(info.find((r) => r[0] === 'Rows / હરોળ')![1]).toBe(
        `4–6 / ${dash.meta.page.total} (page 2 / ${dash.meta.page.totalPages})`,
      );
      const tooBig = await exportsBase(talati, 'transactions', `gramPanchayatId=${geo.gpId}&pageSize=5001`);
      expect(tooBig.status).toBe(400);
    });

    it('Gujarati: CSV opens in Excel (BOM, UTF-8); the PDF embeds the Gujarati font and carries the logical text', async () => {
      const csv = await exportsBase(talati, 'monthly', `gramPanchayatId=${geo.gpId}&${fy}&format=csv`)
        .set('Accept-Language', 'gu')
        .expect(200);
      const text = (csv.body as Buffer).toString('utf8');
      expect(text.charCodeAt(0)).toBe(0xfeff);
      expect(text).toContain('Monthly financial report / માસિક નાણાકીય અહેવાલ');
      expect(text).toContain('Receipts (₹) / આવક (₹)');
      expect(text).toContain('નોંધાયેલી (પોસ્ટ થયેલી) નોંધો — આંતરિક');
      const pdfRes = await exportsBase(
        talati,
        'fund-accounts',
        `gramPanchayatId=${geo.gpId}&${fy}&format=pdf&lang=gu`,
      ).expect(200);
      expect(pdfRes.headers['content-type']).toBe('application/pdf');
      const pdf = await pdfText(pdfRes.body as Buffer);
      expect(pdf.fonts).toEqual(
        expect.arrayContaining([
          'NotoSans-Regular',
          'NotoSans-Bold',
          'NotoSansGujarati-Regular',
          'NotoSansGujarati-Bold',
        ]),
      );
      // ActualText = what viewers copy and search: logical order, with conjuncts and reph intact.
      for (const phrase of [
        'ભંડોળ ખાતા મુજબ અહેવાલ',
        'પોતાનું ભંડોળ',
        'રોકડ મેળ',
        'સ્વચ્છ ભારત',
        'શરૂઆતની',
        'નાણાકીય વર્ષ',
      ]) {
        expect({ phrase, found: pdf.actualText.some((t) => t.includes(phrase.trim())) }).toEqual({
          phrase,
          found: true,
        });
      }
      expect(pdf.info.Title).toBe('Fund-account-wise report / ભંડોળ ખાતા મુજબ અહેવાલ');
      const month = await pdfText(
        (
          await exportsBase(talati, 'monthly', `gramPanchayatId=${geo.gpId}&${fy}&format=pdf&lang=gu`).expect(
            200,
          )
        ).body as Buffer,
      );
      expect(month.actualText).toEqual(expect.arrayContaining(['એપ્રિલ ', 'માર્ચ ']));
      // Visible glyph text is drawn too (pdfjs reads it in visual order): unchanged words come out exactly.
      expect(month.lines.some((l) => l.text.includes('આવક'))).toBe(true);
    });

    it('public exports: published records only, labelled, and never private fields', async () => {
      const reports = [
        'daily',
        'monthly',
        'yearly',
        'balances',
        'fund-sources',
        'schemes',
        'expense-categories',
        'projects',
        'transactions',
      ];
      const secrets = [
        'Payee',
        'payee',
        'Voucher',
        'Reference',
        'Fund account',
        'Posted at',
        'Confidential',
        `V-${tag}`,
        `UTR-${tag}`,
        `PFMS-${tag}`,
        `RCPT-${tag}`,
        `SLIP-${tag}`,
        `A1-${tag}`,
        'XXXX1111',
        ids.A1,
        '6,80,000.00',
        '680000.00',
        'SUBMITTED',
      ];
      for (const report of reports) {
        const query = report === 'daily' ? 'from=2026-04-01&to=2026-06-30' : fy;
        const csv = ((await publicFile(report, `format=csv&${query}`)).body as Buffer).toString('utf8');
        const pdfRes = await publicFile(report, `format=pdf&${query}`);
        expect(pdfRes.headers['cache-control']).toBe('public, max-age=60');
        const pdf = await pdfText(pdfRes.body as Buffer);
        const pdfAll = [...pdf.lines.map((l) => l.text), ...pdf.actualText, JSON.stringify(pdf.info)].join(
          '\n',
        );
        for (const secret of secrets) {
          expect({
            report,
            csvLeak: csv.includes(secret) ? secret : null,
            pdfLeak: pdfAll.includes(secret) ? secret : null,
          }).toEqual({
            report,
            csvLeak: null,
            pdfLeak: null,
          });
        }
        expect(csv).toContain('Records included / સમાવેલ નોંધો,Published records only');
        expect(csv).toContain('Published up to / પ્રકાશિત તારીખ સુધી,31-05-2026');
        expect(
          pdf.lines.some(
            (l) => l.text.startsWith('Published records only / ') && l.text.includes('Page 1 of'),
          ),
        ).toBe(true);
      }
      // Public figures = public dashboard figures.
      const pub2627 = (await pub(geo.gpId, `analytics/summary?${fy}`).expect(200)).body.data;
      const s = section(
        (await publicFile('balances', `format=csv&${fy}`)).body as Buffer,
        'Summary for the period',
      );
      expect(s.rows.map((r) => r[1])).toEqual([
        pub2627.openingBalance,
        pub2627.income,
        pub2627.expenses,
        pub2627.closingBalance,
        '',
      ]);
      const lines = section(
        (await publicFile('transactions', `format=csv&${fy}`)).body as Buffer,
        'Transactions',
      );
      const pubTx = (await pub(geo.gpId, `transactions?${fy}&pageSize=100`).expect(200)).body;
      expect(lines.rows.map((r) => cell(lines, r, 'Entry ID'))).toEqual(
        (pubTx.data as Body[]).map((t) => t.id),
      );
      expect(lines.header.map((h) => h.split(' / ')[0])).toEqual([
        'Date',
        'Record',
        'Direction',
        'Entry type',
        'Amount (₹)',
        'Funding source',
        'Scheme',
        'Expense category',
        'Work',
        'Revenue type',
        'Description',
        'Entry ID',
      ]);
      // Admin-only report and unknown report.
      expect((await exportsBase(null, 'fund-accounts', fy, geo.gpId)).status).toBe(404);
      expect((await exportsBase(null, 'payees', fy, geo.gpId)).status).toBe(400);
    });

    it('access: sign-in, permissions, scope and the D7 fund-account limit; every admin export is audited', async () => {
      expect((await request(server).get(admin(`exports/daily?gramPanchayatId=${geo.gpId}`))).status).toBe(
        401,
      );
      const citizenRes = await exportsBase(citizen, 'daily', `gramPanchayatId=${geo.gpId}`);
      expect(citizenRes.status).toBe(403);
      const unknown = await exportsBase(talati, 'payees', `gramPanchayatId=${geo.gpId}`);
      expect(unknown.status).toBe(400);
      const badFormat = await exportsBase(talati, 'daily', `gramPanchayatId=${geo.gpId}&format=xlsx`);
      expect(badFormat.status).toBe(400);
      // CSV amounts are always plain decimals: the former amountFormat option no longer exists.
      const inr = await exportsBase(talati, 'daily', `gramPanchayatId=${geo.gpId}&amountFormat=inr`);
      expect(inr.status).toBe(400);

      await request(server)
        .put(`/api/v1/admin/role-assignments/${fmAssignmentId}/fund-accounts`)
        .set(auth(superAdmin))
        .send({ fundAccountIds: [ids.A3] })
        .expect(200);
      try {
        const limited = await adminFile('transactions', `format=csv&${fy}&pageSize=5000`, financeManager);
        const lines = section(limited.body as Buffer, 'Transactions');
        expect(lines.rows.length).toBeGreaterThan(0);
        expect(new Set(lines.rows.map((r) => cell(lines, r, 'Fund account')))).toEqual(
          new Set([`A3-${tag}`]),
        );
        const fmDash = (
          await get(financeManager, `analytics/summary?gramPanchayatId=${geo.gpId}&${fy}`).expect(200)
        ).body.data;
        const s = section(
          (await adminFile('balances', `format=csv&${fy}`, financeManager)).body as Buffer,
          'Summary for the period',
        );
        expect(s.rows.find((r) => r[0] === 'Closing balance (₹)')![1]).toBe(fmDash.closingBalance);
        const other = await exportsBase(
          financeManager,
          'daily',
          `gramPanchayatId=${geo.gpId}&fundAccountId=${ids.A1}`,
        );
        expect(other.status).toBe(403);
      } finally {
        await request(server)
          .put(`/api/v1/admin/role-assignments/${fmAssignmentId}/fund-accounts`)
          .set(auth(superAdmin))
          .send({ fundAccountIds: [] })
          .expect(200);
      }

      const res = await adminFile('schemes', `format=pdf&${fy}`);
      const reportId = res.headers['x-report-id'];
      const entry = await prisma.auditLog.findFirstOrThrow({
        where: { action: 'finance.export', entityId: reportId },
      });
      expect(entry).toMatchObject({ actorId: talati.userId, gramPanchayatId: geo.gpId });
      expect(entry.changes).toMatchObject({
        report: 'schemes',
        format: 'pdf',
        sha256: res.headers['x-content-sha256'],
      });
      expect(
        createHash('sha256')
          .update(res.body as Buffer)
          .digest('hex'),
      ).toBe(res.headers['x-content-sha256']);
      const pdf = await pdfText(res.body as Buffer);
      expect(pdf.lines.some((l) => l.text.includes(reportId))).toBe(true);
      expect(res.headers['cache-control']).toBe('private, no-store');
    });

    it('large selection: a full-year daily PDF and a 5,000-row page stay within limits', async () => {
      const started = Date.now();
      const daily = await adminFile('daily', `format=pdf&${fy}`);
      const pdf = await pdfText(daily.body as Buffer);
      expect(pdf.pages).toBeGreaterThan(5);
      expect(
        pdf.lines.filter((l) => /^\d{2}-\d{2}-2026 /.test(l.text) || /^\d{2}-\d{2}-2027 /.test(l.text))
          .length,
      ).toBe(365);
      expect(Date.now() - started).toBeLessThan(20_000);
    });
  });

  // =====================================================================================================
  describe('LEGACY records and the financial-year boundary (second Panchayat)', () => {
    let legacyAccount: string;
    let legacyExpense: string;

    beforeAll(async () => {
      // Simulates rows migrated from v0.2 (only the v0.4 migration may create LEGACY accounts): triggers are
      // bypassed for the insert on this test database, then the rollup is applied through its own function.
      legacyAccount = randomUUID();
      legacyExpense = randomUUID();
      const legacyReceipt = randomUUID();
      await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
        await tx.$executeRaw`INSERT INTO fund_accounts (id, "gramPanchayatId", code, name, kind, "firstFinancialYear", "updatedAt")
          VALUES (${legacyAccount}::uuid, ${geo.otherGpId}::uuid, 'LEGACY', '{"en":"Unassigned (before fund accounts)","gu":"ફાળવેલ નથી"}', 'LEGACY', '2025-26', now())`;
        await tx.$executeRaw`INSERT INTO revenue_receipts (id, "gramPanchayatId", "financialYear", "revenueType", "fundAccountId", amount,
            "receivedOn", "receivedOnEstimated", "periodStart", "periodEnd", "postingStatus", "postedAt", "updatedAt")
          VALUES (${legacyReceipt}::uuid, ${geo.otherGpId}::uuid, '2025-26', 'PROPERTY_TAX', ${legacyAccount}::uuid, 8000,
                  '2025-05-01', true, '2025-04-01', '2025-05-01', 'POSTED', now(), now())`;
        await tx.$executeRaw`INSERT INTO expenses (id, "gramPanchayatId", "financialYear", "categoryId", "legacyCategory", "fundAccountId",
            description, amount, "paymentDate", "paymentMode", "postingStatus", "postedAt", "updatedAt")
          VALUES (${legacyExpense}::uuid, ${geo.otherGpId}::uuid, '2025-26', ${cat.OTHER}::uuid, 'OTHER', ${legacyAccount}::uuid,
                  '{"en":"Old payment"}', 5000, '2025-06-01', 'CASH', 'POSTED', now(), now())`;
      });
      await prisma.$transaction([
        prisma.$executeRaw`SELECT finance_rollup_apply('OWN_REVENUE', ${legacyReceipt}::uuid, 1, 0)`,
        prisma.$executeRaw`SELECT finance_rollup_apply('EXPENSE', ${legacyExpense}::uuid, 1, 0)`,
      ]);
      ids.B1 = await create(superAdmin, 'fund-accounts', {
        gramPanchayatId: geo.otherGpId,
        code: `B1-${tag}`,
        name: { en: 'Cash', gu: 'રોકડ' },
        kind: 'CASH',
        firstFinancialYear: '2026-27',
      });
      const ob = await post(talati, `fund-accounts/${ids.B1}/opening-balances`, {
        amount: '1000.00',
        reason: 'Cash in hand',
        evidenceFileId: await file(geo.otherGpId),
      }).expect(201);
      await advance('opening-balances', ob.body.data.id);
    });

    it('LEGACY history is kept, flagged and counted; the account takes no new entries', async () => {
      const acc = await get(
        talati,
        `analytics/fund-accounts?gramPanchayatId=${geo.otherGpId}&financialYear=2025-26`,
      ).expect(200);
      const legacy = (acc.body.data.items as Body[]).find((a) => a.fundAccountId === legacyAccount)!;
      expect(legacy).toMatchObject({
        isLegacy: true,
        income: '8000.00',
        expenses: '5000.00',
        closingBalance: '3000.00',
      });
      const next = await get(
        talati,
        `analytics/summary?gramPanchayatId=${geo.otherGpId}&financialYear=2026-27`,
      ).expect(200);
      expect(next.body.data.openingBalance).toBe('4000.00'); // LEGACY 3,000 + B1 1,000
      const refused = await post(talati, 'expenses', {
        gramPanchayatId: geo.otherGpId,
        fundAccountId: legacyAccount,
        categoryId: cat.OTHER,
        description: { en: 'x' },
        amount: '1.00',
        paymentDate: '2026-06-01',
      });
      expect(refused.status).toBe(422);
      expect(refused.body.error).toMatchObject({
        code: 'FUND_ACCOUNT_NOT_USABLE',
        message: 'The LEGACY account takes no new entries.',
      });
    });

    it('a LEGACY entry can still be reversed', async () => {
      const rev = await post(talati, `expenses/${legacyExpense}/reversal`, {
        reason: 'Duplicate of a 2024 payment',
      }).expect(201);
      await advance('expenses', rev.body.data.id);
      const y = await get(talati, `analytics/yearly?gramPanchayatId=${geo.otherGpId}&years=2025-26`).expect(
        200,
      );
      expect(y.body.data.items[0]).toMatchObject({ income: '8000.00', expenses: '0.00', reversalCount: 1 });
    });

    it('31 March and 1 April fall in different financial years on daily, monthly and yearly views', async () => {
      for (const [date, amount] of [
        ['2027-03-31', '100.00'],
        ['2027-04-01', '200.00'],
      ]) {
        await postedEntry('receipts', {
          gramPanchayatId: geo.otherGpId,
          revenueType: 'MARKET_FEE',
          fundAccountId: ids.B1,
          amount,
          receivedOn: date,
        });
      }
      const y = await get(
        talati,
        `analytics/yearly?gramPanchayatId=${geo.otherGpId}&years=2026-27,2027-28`,
      ).expect(200);
      expect((y.body.data.items as Body[]).map((i) => [i.financialYear, i.income])).toEqual([
        ['2026-27', '100.00'],
        ['2027-28', '200.00'],
      ]);
      const m = await get(
        talati,
        `analytics/monthly?gramPanchayatId=${geo.otherGpId}&from=2027-03-01&to=2027-04-30`,
      ).expect(200);
      expect((m.body.data.items as Body[]).map((i) => [i.month, i.income])).toEqual([
        ['2027-03', '100.00'],
        ['2027-04', '200.00'],
      ]);
      const d = await get(
        talati,
        `analytics/daily?gramPanchayatId=${geo.otherGpId}&from=2027-03-31&to=2027-04-01`,
      ).expect(200);
      expect((d.body.data.items as Body[]).map((i) => [i.date, i.income, i.closingBalance])).toEqual([
        ['2027-03-31', '100.00', '9100.00'],
        ['2027-04-01', '200.00', '9300.00'],
      ]);
      const y27 = await get(
        talati,
        `analytics/summary?gramPanchayatId=${geo.otherGpId}&financialYear=2027-28`,
      ).expect(200);
      // LEGACY 8,000 after the reversal + B1 1,000 + 100 received on 31 March
      expect(y27.body.data.openingBalance).toBe('9100.00');
    });
  });

  // =====================================================================================================
  describe('nightly reconciliation (read-only)', () => {
    it('passes every check on consistent data, for one Panchayat and for all', async () => {
      for (const gp of [geo.gpId, geo.otherGpId]) {
        const res = await get(talati, `reconciliation?gramPanchayatId=${gp}`).expect(200);
        expect({ gp, failed: (res.body.data.checks as Body[]).filter((c) => c.status === 'FAIL') }).toEqual({
          gp,
          failed: [],
        });
        expect(res.body.data.modifiedData).toBe(false);
      }
      const all = await get(superAdmin, 'reconciliation').expect(200);
      expect(all.body.data.ok).toBe(true);
      const denied = await get(talati, 'reconciliation');
      expect(denied.body.error.code).toBe('OUT_OF_SCOPE');
    });

    it('detects a corrupted daily summary row, never changes posted records, and stores the report', async () => {
      const snapshot = async () => ({
        expenses: await prisma.expense.findMany({
          where: { gramPanchayatId: geo.gpId },
          orderBy: { id: 'asc' },
        }),
        rollup: await prisma.financeDailyTotal.findMany({
          where: { gramPanchayatId: geo.gpId },
          orderBy: { id: 'asc' },
        }),
      });
      const row = await prisma.financeDailyTotal.findFirstOrThrow({
        where: {
          gramPanchayatId: geo.gpId,
          direction: 'EXPENSE',
          entryDate: new Date('2026-06-02T00:00:00Z'),
        },
      });
      const corrupt = (delta: number) =>
        prisma.$transaction([
          prisma.$queryRaw`SELECT set_config('app.finance_rollup', 'on', true)`,
          prisma.$executeRaw`UPDATE finance_daily_totals SET "postedAmount" = "postedAmount" + ${delta} WHERE id = ${row.id}`,
        ]);
      await corrupt(1);
      try {
        const before = await snapshot();
        const res = await post(talati, 'reconciliation/runs', { gramPanchayatId: geo.gpId }).expect(201);
        const failed = (res.body.data.checks as Body[]).filter((c) => c.status === 'FAIL').map((c) => c.code);
        expect(failed).toEqual(
          expect.arrayContaining(['ROLLUP_MATCHES_LEDGER', 'TOTALS_MATCH_SOURCE_TRANSACTIONS']),
        );
        const d = (res.body.data.discrepancies as Body[]).find((x) => x.code === 'ROLLUP_MISMATCH')!;
        expect(cents(d.rollup_posted) - cents(d.ledger_posted)).toBe(100n);
        expect(await snapshot()).toEqual(before); // nothing repaired or changed silently
        const runs = await get(talati, `reconciliation/runs?gramPanchayatId=${geo.gpId}`).expect(200);
        expect(runs.body.data[0]).toMatchObject({
          triggeredBy: talati.userId,
          report: { ok: false, runId: res.body.data.runId },
        });
        // The BullMQ worker runs the same job (nightly schedule) and stores it as the job.
        const job = await app
          .get(FinanceReconciliationProcessor)
          .process({ id: 'test', data: { gramPanchayatId: geo.gpId } } as never);
        expect(job.ok).toBe(false);
        const stored = await get(talati, `reconciliation/runs?gramPanchayatId=${geo.gpId}`).expect(200);
        expect(stored.body.data[0].triggeredBy).toBe('NIGHTLY_JOB');
      } finally {
        await corrupt(-1); // test cleanup on the test database
      }
      const clean = await get(talati, `reconciliation?gramPanchayatId=${geo.gpId}`).expect(200);
      expect(clean.body.data.ok).toBe(true);
    });
  });

  describe('documentation', () => {
    it('documents the finance routes in Swagger', async () => {
      const res = await request(server).get('/docs-json').expect(200);
      const paths = Object.keys(res.body.paths as object);
      for (const p of [
        '/api/v1/admin/finance/expenses',
        '/api/v1/admin/finance/{collection}/{id}/post',
        '/api/v1/admin/finance/analytics/summary',
        '/api/v1/admin/finance/reconciliation',
        '/api/v1/public/panchayats/{gramPanchayatId}/finance/analytics/summary',
        '/api/v1/admin/finance/exports/{report}',
        '/api/v1/public/panchayats/{gramPanchayatId}/finance/exports/{report}',
      ]) {
        expect(paths).toContain(p);
      }
      const exportOp = res.body.paths['/api/v1/admin/finance/exports/{report}'].get;
      expect(exportOp.parameters.map((x: Body) => x.name)).toEqual(
        expect.arrayContaining(['report', 'format', 'page', 'pageSize', 'gramPanchayatId']),
      );
    });
  });
});
