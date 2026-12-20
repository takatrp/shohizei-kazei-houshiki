'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('../tax-engine.js');
const release = require('../release-history.js');

const {
  CONFIRMATION,
  ELIGIBILITY,
  parseAmountInput,
  taxFromAmount,
  calculateRegularAmount,
  calculateDetailedRegular,
  calculateDeclarationAmount,
  calculateNationalSalesTax,
  assessHighValueAsset,
  assessCurrentMethodChoice,
  optimizeFourPeriodRoutes,
  calculateSimplifiedTax,
  weightedExemptPurchaseRatio,
  calculateEligibility,
  validateTaxPeriod,
  sanitizeCsvCell,
  serializeStateIfEnabled
} = engine;

function saleRow(key, name, taxableBase, deemed, rate = 10){
  return {
    key,
    name,
    deemed,
    rowTaxableBase:taxableBase,
    rowTax:taxableBase * rate / 100
  };
}

function eligibilityContext(overrides = {}){
  return {
    start:'2026-01-01',
    end:'2026-12-31',
    entity:'individual',
    individualCalendarYear:true,
    invoiceRegistered:CONFIRMATION.YES,
    invoiceTransition:CONFIRMATION.YES,
    noSpecialExclusion:CONFIRMATION.YES,
    simpleNoticeReady:CONFIRMATION.YES,
    regularCreditConfirmed:CONFIRMATION.YES,
    baseSalesEntered:true,
    baseTaxableSales:0,
    specificInputEntered:true,
    specificSalesEntered:true,
    specificTaxableSales:0,
    specificPayrollEntered:false,
    specificPayrollAmount:0,
    specificUnder10m:true,
    ...overrides
  };
}

function routePeriod(label, amounts, overrides = {}){
  return {
    label,
    highValueAssetTrigger:false,
    methods:Object.entries(amounts).map(([key, amount]) => ({ key, amount, eligible:true })),
    ...overrides
  };
}

test('空欄と0円を区別する', () => {
  assert.deepEqual(parseAmountInput(''), { entered:false, valid:true, value:0, normalized:'', error:'' });
  const zero = parseAmountInput('0');
  assert.equal(zero.entered, true);
  assert.equal(zero.valid, true);
  assert.equal(zero.value, 0);
});

test('全角数字とカンマを正規化する', () => {
  const parsed = parseAmountInput('１２，３４５，６７８円');
  assert.equal(parsed.valid, true);
  assert.equal(parsed.value, 12345678);
});

test('無効文字列と禁止された負数をエラーにする', () => {
  assert.equal(parseAmountInput('abc').valid, false);
  assert.equal(parseAmountInput('-1').valid, false);
  assert.equal(parseAmountInput('-1', { allowNegative:true }).valid, true);
});

test('売上0円・税抜仕入1,000万円は本則で100万円の還付試算となる', () => {
  const salesTax = taxFromAmount(0, 10, 'excluded');
  const purchaseTax = taxFromAmount(10000000, 10, 'excluded');
  const result = calculateRegularAmount({ salesTax, invoiceTax:purchaseTax, exemptCreditableTax:0, creditRatio:1, adjustment:0 });
  assert.equal(result.amount, -1000000);
});

test('1,000万円・5,000万円の金額境界を判定する', () => {
  assert.equal(calculateEligibility(eligibilityContext({ baseTaxableSales:9999999 })).special2.eligibility, ELIGIBILITY.ELIGIBLE);
  assert.equal(calculateEligibility(eligibilityContext({ baseTaxableSales:10000000 })).special2.eligibility, ELIGIBILITY.ELIGIBLE);
  assert.equal(calculateEligibility(eligibilityContext({ baseTaxableSales:10000001 })).special2.eligibility, ELIGIBILITY.INELIGIBLE);
  assert.equal(calculateEligibility(eligibilityContext({ baseTaxableSales:49999999 })).simplified.eligibility, ELIGIBILITY.ELIGIBLE);
  assert.equal(calculateEligibility(eligibilityContext({ baseTaxableSales:50000000 })).simplified.eligibility, ELIGIBILITY.ELIGIBLE);
  assert.equal(calculateEligibility(eligibilityContext({ baseTaxableSales:50000001 })).simplified.eligibility, ELIGIBILITY.INELIGIBLE);
});

test('本則控除率の入力境界を検証する', () => {
  assert.equal(parseAmountInput('94.9999', { min:0, max:100 }).valid, true);
  assert.equal(parseAmountInput('95.0000', { min:0, max:100 }).valid, true);
  assert.equal(parseAmountInput('100.0000', { min:0, max:100 }).valid, true);
  assert.equal(parseAmountInput('100.0001', { min:0, max:100 }).valid, false);
});

test('課税売上割合95％かつ5億円以下では方式にかかわらず全額控除する', () => {
  const result = calculateDetailedRegular({
    salesTax:50000000,
    purchaseTax:30000000,
    adjustment:100,
    method:'proportional',
    taxableSales:475000000,
    totalSales:500000000,
    periodMonths:12,
    taxableOnlyTax:0,
    commonTax:0
  });
  assert.equal(result.fullCreditEligible, true);
  assert.equal(result.regularCredit, 30000000);
  assert.equal(result.appliedMethod, 'full');
  assert.equal(result.amount, 20000100);
});

test('課税売上割合95％未満または5億円超では指定した控除方式を使う', () => {
  const below95 = calculateDetailedRegular({
    salesTax:1000, purchaseTax:800, adjustment:0, method:'proportional',
    taxableSales:949999, totalSales:1000000, taxableOnlyTax:0, commonTax:0
  });
  assert.equal(below95.fullCreditEligible, false);
  assert.equal(below95.regularCredit, 759.9992);

  const over500m = calculateDetailedRegular({
    salesTax:1000, purchaseTax:800, adjustment:0, method:'individual',
    taxableSales:500000001, totalSales:500000001, taxableOnlyTax:300, commonTax:200
  });
  assert.equal(over500m.fullCreditEligible, false);
  assert.equal(over500m.regularCredit, 500);
  assert.equal(over500m.appliedMethod, 'individual');
});

test('1年未満の課税期間は課税売上高を年換算して5億円判定を行う', () => {
  const result = calculateDetailedRegular({
    salesTax:1000,
    purchaseTax:800,
    adjustment:0,
    method:'individual',
    taxableSales:200000000,
    totalSales:200000000,
    taxableOnlyTax:300,
    commonTax:200,
    periodMonths:3
  });
  assert.equal(result.periodMonths, 3);
  assert.equal(result.annualizedTaxableSales, 800000000);
  assert.equal(result.fullCreditEligible, false);
  assert.equal(result.appliedMethod, 'individual');
});

test('返還後の売上税額の負号を保ち、異常な用途控除は仕入税額の範囲内に収める', () => {
  const result = calculateDetailedRegular({
    salesTax:-100, purchaseTax:500, adjustment:-50, method:'individual',
    taxableSales:50, totalSales:100, taxableOnlyTax:600, commonTax:Infinity
  });
  assert.equal(result.regularCredit, 500);
  // -100 sales tax after returns -500 capped credit -50 adjustment.
  assert.equal(result.amount, -650);
  assert.equal(result.taxableSalesRatio, 0.5);
});

test('本則精密計算は控除増となる負の調整額を反映する', () => {
  const result = calculateDetailedRegular({
    salesTax:100000,
    purchaseTax:50000,
    adjustment:-10000,
    method:'individual',
    taxableSales:10000000,
    totalSales:10000000,
    taxableOnlyTax:50000,
    commonTax:0
  });
  assert.equal(result.amount, 40000);
});

test('申告額は納付100円未満、還付1円未満を切り捨てて地方税を計算する', () => {
  assert.deepEqual(calculateDeclarationAmount({
    nationalSalesTax:2000.75,
    nationalCredit:766,
    nationalAdjustment:0
  }), {
    rawNational:1234.75,
    nationalAmount:1200,
    rawLocal:1200 * 22 / 78,
    localAmount:300,
    total:1500
  });
  assert.deepEqual(calculateDeclarationAmount({
    nationalSalesTax:0,
    nationalCredit:1234.75,
    nationalAdjustment:0
  }), {
    rawNational:-1234.75,
    nationalAmount:-1234,
    rawLocal:1234 * 22 / 78,
    localAmount:-348,
    total:-1582
  });
  assert.equal(Object.is(calculateDeclarationAmount({
    nationalSalesTax:0,
    nationalCredit:0.5,
    nationalAdjustment:0
  }).nationalAmount, -0), false);
});

test('国税売上税額は税率別課税標準の1000円未満と税額の1円未満を切り捨てる', () => {
  assert.deepEqual(calculateNationalSalesTax({
    taxableBase10:1234999,
    taxableBaseReduced:1001999
  }), {
    taxableBase10:1234000,
    taxableBaseReduced:1001000,
    nationalTax10:96252,
    nationalTaxReduced:62462,
    total:158714
  });
  assert.equal(calculateNationalSalesTax({
    taxableBase10:0,
    taxableBaseReduced:1000,
    reducedNationalRate:6
  }).nationalTaxReduced, 60);
});

test('高額資産の200万円・1000万円境界を資産区分別に判定する', () => {
  const goldBelow = assessHighValueAsset({
    hasAcquisition:'yes', amountEntered:true, amount:1999999, assetType:'gold',
    selfConstructed:false, acquisitionMethod:'regular'
  });
  const goldAt = assessHighValueAsset({
    hasAcquisition:'yes', amountEntered:true, amount:2000000, assetType:'gold',
    selfConstructed:false, acquisitionMethod:'regular'
  });
  const fixedAt = assessHighValueAsset({
    hasAcquisition:'yes', amountEntered:true, amount:10000000, assetType:'fixed',
    selfConstructed:false, acquisitionMethod:'regular'
  });
  const inventoryBelow = assessHighValueAsset({
    hasAcquisition:'yes', amountEntered:true, amount:9999999, assetType:'inventory',
    selfConstructed:false, acquisitionMethod:'regular'
  });
  assert.equal(goldBelow.status, 'clear');
  assert.equal(goldAt.status, 'restricted');
  assert.equal(goldAt.restrictionPeriods, 2);
  assert.equal(goldAt.simplifiedNoticeRestricted, true);
  assert.equal(inventoryBelow.status, 'clear');
  assert.equal(fixedAt.status, 'restricted');
});

test('高額資産は取得方式と未確認・自己建設を安全側で判定する', () => {
  const base = {
    hasAcquisition:'yes', amountEntered:true, amount:10000000,
    assetType:'inventory', selfConstructed:false
  };
  assert.equal(assessHighValueAsset({ hasAcquisition:'no' }).status, 'clear');
  assert.equal(assessHighValueAsset({ hasAcquisition:'unknown' }).status, 'unknown');
  assert.equal(assessHighValueAsset({ ...base, acquisitionMethod:'simplified' }).status, 'clear');
  assert.equal(assessHighValueAsset({ ...base, acquisitionMethod:'special2' }).status, 'clear');
  assert.equal(assessHighValueAsset({ ...base, acquisitionMethod:'special3' }).status, 'unknown');
  assert.equal(assessHighValueAsset({ ...base, acquisitionMethod:'unknown' }).status, 'unknown');
  assert.equal(assessHighValueAsset({ ...base, selfConstructed:true, acquisitionMethod:'regular' }).status, 'unknown');
  assert.equal(assessHighValueAsset({ ...base, amount:-1, acquisitionMethod:'regular' }).status, 'unknown');
});

test('100万円以上1000万円未満の固定資産は高額特定資産に該当しなくても別制度の留保を示す', () => {
  const result = assessHighValueAsset({
    hasAcquisition:'yes',
    amountEntered:true,
    amount:5000000,
    assetType:'fixed',
    selfConstructed:false,
    acquisitionMethod:'regular'
  });
  assert.equal(result.status, 'clear');
  assert.match(result.reason, /100万円以上/);
  assert.match(result.reason, /新設法人/);
  assert.match(result.reason, /3年間/);
});

test('新規の簡易課税選択は現在期と次期の2期を拘束する', () => {
  const result = optimizeFourPeriodRoutes({
    initialElectionStatus:'none',
    noticeReady:'yes',
    periods:[
      routePeriod('1期', { regular:100, simplified:10 }),
      routePeriod('2期', { regular:0, simplified:20 }),
      routePeriod('3期', { regular:30, simplified:200 }, { discontinuanceReady:'yes' }),
      routePeriod('4期', { regular:40, simplified:200 })
    ]
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.bestRoute.map(step => step.method), ['simplified', 'simplified', 'regular', 'regular']);
  assert.equal(result.cumulative, 100);
  assert.match(result.bestRoute[0].action, /選択届出書/);
  assert.match(result.bestRoute[2].action, /不適用届出/);
});

test('2割特例期に将来届出を計画し3割特例後に簡易課税へ移る100万円経路を認識する', () => {
  const result = optimizeFourPeriodRoutes({
    initialElectionStatus:'none',
    noticeReady:'yes',
    periods:[
      routePeriod('令和8年', {
        regular:500000,
        simplified:300000,
        special2:200000
      }, { start:'2026-01-01',end:'2026-12-31',futureElectionReady:'yes',
        futureElectionDetails:{entityType:'individual',filingStatus:'planned',asOfDate:'2026-09-26',
          confirmedReturnDeadline:'2028-03-31'} }),
      routePeriod('令和9年', {
        regular:500000,
        simplified:300000,
        special3:250000
      }, { start:'2027-01-01',end:'2027-12-31' }),
      routePeriod('令和10年', {
        regular:500000,
        simplified:300000,
        special3:250000
      }, { start:'2028-01-01',end:'2028-12-31' }),
      routePeriod('令和11年', {
        regular:500000,
        simplified:300000
      }, { start:'2029-01-01',end:'2029-12-31' })
    ]
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.bestRoute.map(step => step.method), [
    'special2', 'special3', 'special3', 'simplified'
  ]);
  assert.equal(result.cumulative, 1000000);
  assert.match(result.bestRoute[0].action, /対象期確定申告期限（2028-03-31）までに届出/);
  assert.match(result.bestRoute[0].action, /条件付き/);
});

test('届出有効かつ2年継続済みでも当期の不適用届出確認なしに本則へ移さない', () => {
  const periods = [
    routePeriod('1期', { regular:0, simplified:100 }),
    routePeriod('2期', { regular:0, simplified:100 }),
    routePeriod('3期', { regular:0, simplified:100 }),
    routePeriod('4期', { regular:0, simplified:100 })
  ];
  const notFiled = optimizeFourPeriodRoutes({
    initialElectionStatus:'free',
    noticeReady:'no',
    periods
  });
  assert.equal(notFiled.ok, true);
  assert.equal(notFiled.bestRoute[0].method, 'simplified');

  periods[0].discontinuanceReady = 'yes';
  const filed = optimizeFourPeriodRoutes({
    initialElectionStatus:'free',
    noticeReady:'no',
    periods
  });
  assert.equal(filed.ok, true);
  assert.deepEqual(filed.bestRoute.map(step => step.method), [
    'regular', 'regular', 'regular', 'regular'
  ]);
  assert.match(filed.bestRoute[0].action, /初日の前日まで/);
});

test('当期と4期は簡易課税の初年度・2年目・継続済みの本則選択可否を共有する', () => {
  for(const initialElectionStatus of ['first', 'second', 'free']){
    const result = assessCurrentMethodChoice({
      initialElectionStatus, methodKey:'regular', discontinuanceReady:'no'
    });
    assert.equal(result.eligibility, ELIGIBILITY.INELIGIBLE, initialElectionStatus);
    assert.match(result.reasons.join(''), initialElectionStatus === 'free' ? /不適用届出書/ : /2年継続/);
    assert.equal(result.transitions.length, 0);
    const route = optimizeFourPeriodRoutes({
      initialElectionStatus,
      periods:[
        routePeriod('当期', { regular:-100, simplified:10 }, { discontinuanceReady:'no' }),
        routePeriod('2期', { regular:100, simplified:10 }),
        routePeriod('3期', { regular:100, simplified:10 }),
        routePeriod('4期', { regular:100, simplified:10 })
      ]
    });
    assert.equal(route.ok, true);
    assert.notEqual(route.bestRoute[0].method, 'regular', initialElectionStatus);
  }
});

test('本則への不適用届出の有無・未確認を区別し、2年継続と5000万円超例外を維持する', () => {
  const choice = (initialElectionStatus, discontinuanceReady, extra = {}) => assessCurrentMethodChoice({
    initialElectionStatus, methodKey:'regular', discontinuanceReady, ...extra
  });
  assert.equal(choice('free', 'yes').eligibility, ELIGIBILITY.ELIGIBLE);
  assert.match(choice('free', 'yes').transitions[0].action, /不適用届出/);
  assert.equal(choice('free', 'no').eligibility, ELIGIBILITY.INELIGIBLE);
  assert.equal(choice('free', 'unknown').eligibility, ELIGIBILITY.UNKNOWN);
  assert.match(choice('free', 'unknown').reasons.join(''), /未確認/);
  assert.equal(choice('first', 'yes').eligibility, ELIGIBILITY.INELIGIBLE);
  assert.equal(choice('second', 'yes').eligibility, ELIGIBILITY.INELIGIBLE);
  const exception = choice('second', 'no', { simplifiedUnavailablePreservesElection:true });
  assert.equal(exception.eligibility, ELIGIBILITY.ELIGIBLE);
  assert.match(exception.transitions[0].action, /届出効力を維持/);
  assert.equal(choice('none', 'no').eligibility, ELIGIBILITY.ELIGIBLE);
  assert.equal(choice('unknown', 'yes').eligibility, ELIGIBILITY.UNKNOWN);
});

test('当期の簡易課税は新規届出・高額資産の制限を4期と同じ条件で判定する', () => {
  const current = noticeReady => assessCurrentMethodChoice({
    initialElectionStatus:'none', methodKey:'simplified', noticeReady
  });
  assert.equal(current('yes').eligibility, ELIGIBILITY.ELIGIBLE);
  assert.equal(current('no').eligibility, ELIGIBILITY.INELIGIBLE);
  assert.equal(current('unknown').eligibility, ELIGIBILITY.UNKNOWN);
  assert.match(current('unknown').reasons.join(''), /届出書/);
  assert.equal(assessCurrentMethodChoice({
    initialElectionStatus:'first', methodKey:'simplified', noticeReady:'unknown'
  }).eligibility, ELIGIBILITY.ELIGIBLE);
  const assetRoute = optimizeFourPeriodRoutes({
    initialElectionStatus:'none', noticeReady:'yes',
    periods:[
      routePeriod('1期', { regular:0 }, { highValueAssetTrigger:true }),
      routePeriod('2期', { regular:100, simplified:1, special2:1 }),
      routePeriod('3期', { regular:100, simplified:1 }),
      routePeriod('4期', { regular:100, simplified:1 })
    ]
  });
  assert.equal(assetRoute.ok, true);
  assert.equal(assetRoute.bestRoute[1].method, 'regular');
});

test('課税期間の共通検証は欠落・逆転・存在しない日付を拒み、短期の有効期間を維持する', () => {
  assert.deepEqual(validateTaxPeriod('2028-01-01', '2028-01-31'), { valid:true, errors:[] });
  assert.match(validateTaxPeriod('', '2028-12-31').errors.join(''), /開始日/);
  assert.match(validateTaxPeriod('2028-01-01', '').errors.join(''), /終了日/);
  assert.match(validateTaxPeriod('2028-12-31', '2028-01-01').errors.join(''), /終了日は開始日以降/);
  assert.match(validateTaxPeriod('2028-02-30', '2028-12-31').errors.join(''), /開始日を正しい日付/);
  assert.equal(calculateEligibility(eligibilityContext({ start:'2028-02-30' })).periodValid, false);
  assert.equal(calculateEligibility(eligibilityContext({ start:'2028-01-01', end:'2028-01-31' })).periodValid, true);
});

test('5000万円超で簡易課税が使えない期も届出効力を保って次期に復活する', () => {
  const unavailableSimplified = routePeriod('1期', { regular:100, simplified:1 });
  unavailableSimplified.methods.find(method => method.key === 'simplified').eligible = false;
  unavailableSimplified.simplifiedUnavailablePreservesElection = true;
  const result = optimizeFourPeriodRoutes({
    initialElectionStatus:'second',
    noticeReady:'no',
    periods:[
      unavailableSimplified,
      routePeriod('2期', { regular:500, simplified:10 }),
      routePeriod('3期', { regular:500, simplified:10 }),
      routePeriod('4期', { regular:500, simplified:10 })
    ]
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.bestRoute.map(step => step.method), ['regular', 'simplified', 'simplified', 'simplified']);
  assert.match(result.bestRoute[0].action, /届出効力を維持/);
});

test('高額資産取得後2期は簡易の新規選択と2割・3割特例を除外する', () => {
  // The year-bound prior filing plan is not the old undated boolean.
  const result = optimizeFourPeriodRoutes({
    initialElectionStatus:'none',
    noticeReady:'yes',
    periods:[
      routePeriod('1期', { regular:0 }, { start:'2026-01-01',end:'2026-12-31',highValueAssetTrigger:true }),
      routePeriod('2期', { regular:100, simplified:1, special2:0, special3:0 }, {start:'2027-01-01',end:'2027-12-31'}),
      routePeriod('3期', { regular:100, simplified:1, special2:0, special3:0 }, {
        start:'2028-01-01',end:'2028-12-31',futureElectionReady:'yes',
        futureElectionDetails:{entityType:'corporation',consumptionTaxExtension:'none',
          filingStatus:'planned',asOfDate:'2026-09-26'}
      }),
      routePeriod('4期', { regular:100, simplified:1, special2:50, special3:50 }, {start:'2029-01-01',end:'2029-12-31'})
    ]
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.bestRoute.map(step => step.method), ['regular', 'regular', 'regular', 'simplified']);
  assert.equal(result.cumulative, 201);
});

test('簡易課税の届出確認だけが未了でも2年拘束中の本則移行を許可しない', () => {
  const unavailable = routePeriod('1期', { regular:1, simplified:10 });
  unavailable.methods.find(method => method.key === 'simplified').eligible = false;
  const result = optimizeFourPeriodRoutes({
    initialElectionStatus:'first',
    noticeReady:'no',
    periods:[
      unavailable,
      routePeriod('2期', { regular:1, simplified:10 }),
      routePeriod('3期', { regular:1, simplified:10 }),
      routePeriod('4期', { regular:1, simplified:10 })
    ]
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /選択可能/);
});

test('現在期の届出可を将来期の新規届出へ自動流用しない', () => {
  const periods = [
    routePeriod('1期', { regular:0, simplified:1000 }),
    routePeriod('2期', { regular:100, simplified:0 }),
    routePeriod('3期', { regular:100, simplified:0 }),
    routePeriod('4期', { regular:100, simplified:0 })
  ];
  periods[0].noticeReady = 'yes';
  periods.slice(1).forEach(period => { period.noticeReady = 'unknown'; });
  const result = optimizeFourPeriodRoutes({
    initialElectionStatus:'none',
    noticeReady:'yes',
    periods
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.bestRoute.map(step => step.method), ['regular','regular','regular','regular']);
});

test('届出有効中でも本則で高額資産を取得した後は簡易課税へ復帰させない', () => {
  const first = routePeriod('1期', { regular:0, simplified:1 }, {
    start:'2026-01-01',end:'2026-12-31',
    highValueAssetTrigger:true,
    discontinuanceReady:'yes'
  });
  first.methods.find(method => method.key === 'simplified').eligible = false;
  const result = optimizeFourPeriodRoutes({
    initialElectionStatus:'free',
    noticeReady:'yes',
    periods:[
      first,
      routePeriod('2期', { regular:100, simplified:1 }, {start:'2027-01-01',end:'2027-12-31'}),
      routePeriod('3期', { regular:100, simplified:1 }, {start:'2028-01-01',end:'2028-12-31',futureElectionReady:'yes',
        futureElectionDetails:{entityType:'corporation',consumptionTaxExtension:'none',
          filingStatus:'planned',asOfDate:'2026-09-26'}}),
      routePeriod('4期', { regular:100, simplified:1 }, {start:'2029-01-01',end:'2029-12-31'})
    ]
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.bestRoute.map(step => step.method), ['regular', 'regular', 'regular', 'simplified']);
  assert.match(result.bestRoute[0].action, /高額資産取得/);
});

test('2割・3割特例は簡易届出を維持しながら拘束期間を経過させる', () => {
  const result = optimizeFourPeriodRoutes({
    initialElectionStatus:'first',
    noticeReady:'no',
    periods:[
      routePeriod('1期', { regular:100, simplified:20, special2:5 }),
      routePeriod('2期', { regular:100, simplified:20, special3:5 }),
      routePeriod('3期', { regular:1, simplified:20 }, { discontinuanceReady:'yes' }),
      routePeriod('4期', { regular:1, simplified:20 })
    ]
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.bestRoute.map(step => step.method), ['special2', 'special3', 'regular', 'regular']);
  assert.equal(result.cumulative, 12);
});

test('簡易届出状態が未確認なら4期最適化を行わない', () => {
  const result = optimizeFourPeriodRoutes({
    initialElectionStatus:'unknown',
    noticeReady:'yes',
    periods:Array.from({ length:4 }, (_, index) => routePeriod(`${index + 1}期`, { regular:0 }))
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /未確認/);
  assert.deepEqual(result.bestRoute, []);
});

test('簡易課税の1事業75％特例を適用する', () => {
  const result = calculateSimplifiedTax([
    saleRow('type1', '第1種', 8000000, 0.90),
    saleRow('type6', '第6種', 2000000, 0.40)
  ]);
  assert.equal(result.normalCredit, 800000);
  assert.equal(result.deemedCredit, 900000);
  assert.equal(result.amount, 100000);
  assert.equal(result.method, 'single75');
});

test('簡易課税の2事業75％特例を適用する', () => {
  const result = calculateSimplifiedTax([
    saleRow('type1', '第1種', 4000000, 0.90),
    saleRow('type2', '第2種', 4000000, 0.80),
    saleRow('type6', '第6種', 2000000, 0.40)
  ]);
  assert.equal(result.normalCredit, 760000);
  assert.equal(result.deemedCredit, 840000);
  assert.equal(result.amount, 160000);
  assert.equal(result.method, 'pair75');
});

test('75％境界を正しく判定する', () => {
  const atBoundary = calculateSimplifiedTax([
    saleRow('type1', '第1種', 7500000, 0.90),
    saleRow('type6', '第6種', 2500000, 0.40)
  ]);
  const belowBoundary = calculateSimplifiedTax([
    saleRow('type1', '第1種', 7499990, 0.90),
    saleRow('type6', '第6種', 2500010, 0.40)
  ]);
  assert.equal(atBoundary.method, 'single75');
  assert.equal(belowBoundary.method, 'normal');
});

test('2割特例の期間境界を判定する', () => {
  assert.equal(calculateEligibility(eligibilityContext()).special2.eligibility, ELIGIBILITY.ELIGIBLE);
  const after = calculateEligibility(eligibilityContext({ start:'2026-10-01', end:'2027-09-30', entity:'corporation' }));
  assert.equal(after.special2.eligibility, ELIGIBILITY.INELIGIBLE);
});

test('3割特例は個人のみ候補となる', () => {
  const individual = calculateEligibility(eligibilityContext({ start:'2027-01-01', end:'2027-12-31' }));
  const corporation = calculateEligibility(eligibilityContext({ start:'2027-04-01', end:'2028-03-31', entity:'corporation' }));
  assert.equal(individual.special3.eligibility, ELIGIBILITY.ELIGIBLE);
  assert.equal(corporation.special3.eligibility, ELIGIBILITY.INELIGIBLE);
});

test('三値の未確認を要確認として返す', () => {
  const result = calculateEligibility(eligibilityContext({ invoiceRegistered:CONFIRMATION.UNKNOWN }));
  assert.equal(result.special2.eligibility, ELIGIBILITY.UNKNOWN);
  assert.match(result.special2.reasons.join(' '), /未確認/);
});

test('基準期間売上高0円と特定期間売上高0円を入力済みとして扱う', () => {
  const result = calculateEligibility(eligibilityContext({ baseTaxableSales:0, specificTaxableSales:0 }));
  assert.equal(result.special2.eligibility, ELIGIBILITY.ELIGIBLE);
  assert.equal(result.simplified.eligibility, ELIGIBILITY.ELIGIBLE);
});

test('免税仕入控除率を期間内の日数で按分する', () => {
  const result = weightedExemptPurchaseRatio('2026-04-01', '2027-03-31');
  assert.equal(result.valid, true);
  assert.equal(result.totalDays, 365);
  assert.equal(result.breakdown[0].days, 183);
  assert.equal(result.breakdown[1].days, 182);
  assert.ok(Math.abs(result.ratio - 0.7501369863013699) < 1e-12);
  assert.equal(Math.round(1000000 * result.ratio), 750137);
});

test('免税仕入控除率の日付境界を判定する', () => {
  const boundaries = [
    ['2023-09-30', 1], ['2023-10-01', .8],
    ['2026-09-30', .8], ['2026-10-01', .7],
    ['2028-09-30', .7], ['2028-10-01', .5],
    ['2030-09-30', .5], ['2030-10-01', .3],
    ['2031-09-30', .3], ['2031-10-01', 0]
  ];
  boundaries.forEach(([date, ratio]) => {
    assert.equal(weightedExemptPurchaseRatio(date, date).ratio, ratio);
  });
});

test('保存オフでは保存データを生成しない', () => {
  assert.equal(serializeStateIfEnabled(false, { amount:100 }), null);
  assert.equal(typeof serializeStateIfEnabled(true, { amount:100 }), 'string');
});

test('CSVインジェクション文字列を無害化する', () => {
  assert.equal(sanitizeCsvCell('=1+1'), "'=1+1");
  assert.equal(sanitizeCsvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(sanitizeCsvCell(-100), '-100');
});

test('リリースメタデータを最新版から一元生成する', () => {
  assert.equal(release.APP_META.version, release.RELEASE_HISTORY[0].version);
  assert.equal(release.APP_META.updatedAt, release.RELEASE_HISTORY[0].date);
  assert.equal(release.APP_META.version, 'r36.0.6');
  assert.equal(release.RELEASE_HISTORY[0].recalcRecommended,false);
  assert.match(release.RELEASE_HISTORY[0].title,/改正法成立/);
  const csvFix=release.RELEASE_HISTORY.find(item=>item.version==='r36.0.5');
  assert.equal(csvFix.recalcRecommended,true);
  assert.match(csvFix.title,/確定CSV.*注意付き概算/);
  const precisionRelease=release.RELEASE_HISTORY.find(item=>item.version==='r36.0.4');
  assert.match(precisionRelease.title,/食品対象期間額.*計算停止/);
  assert.doesNotMatch(release.RELEASE_HISTORY[0].title,/未公開/);
  const videoRelease=release.RELEASE_HISTORY.find(item=>item.version==='r36.0.3');
  assert.equal(videoRelease.recalcRecommended,false);
  assert.match(videoRelease.title,/マニュアル動画/);
  const interimRelease=release.RELEASE_HISTORY.find(item=>item.version==='r36.0.2');
  assert.equal(interimRelease.recalcRecommended,true);
  assert.match(interimRelease.title,/中間納付.*入力案内/);
  const summaryRelease=release.RELEASE_HISTORY.find(item=>item.version==='r36.0.1');
  assert.equal(summaryRelease.recalcRecommended,false);
  assert.match(summaryRelease.title,/計算概要.*税率合計/);
  const featureRelease=release.RELEASE_HISTORY.find(item=>item.version==='r36.0');
  assert.ok(release.RELEASE_HISTORY.some(item=>item.version==='r35.9'));
  assert.equal(featureRelease.recalcRecommended,true);
  assert.match(featureRelease.title,/食品政策シナリオ.*4金額入力/);
  assert.match(featureRelease.changes.join(' '),/代理値とは分離/);
  const historical = release.RELEASE_HISTORY.filter(item=>!item.version.startsWith('r36.'));
  assert.equal(historical[1].version,'r35.8');
  assert.equal(historical[1].recalcRecommended,false);
  assert.match(historical[1].title,/通常.*金額入力.*任意.*確認欄/);
  assert.match(historical[1].changes.join(' '),/STEP2から.*切替検討へ移動/);
  assert.equal(historical[2].version,'r35.7');
  assert.equal(historical[2].recalcRecommended,true);
  assert.match(historical[2].title,/終了日確認.*STEP2.*入力負担/);
  assert.match(historical[2].changes.join(' '),/フォーカスが外れた時だけ/);
  assert.match(historical[2].changes.join(' '),/初期値として自動設定/);
  assert.equal(historical[3].version,'r35.6');
  assert.match(historical[3].title,/輸入55.*65.*75.*法人1％.*期間/);
  assert.match(historical[3].changes.join(' '),/1年以外/);
  assert.match(historical[3].changes.join(' '),/両端の1日/);
  assert.equal(historical[4].version,'r35.5');
  assert.match(historical[4].title,/変更案B.*日常の増減.*納付.*還付/);
  assert.equal(historical[5].version,'r35.4');
  assert.match(historical[5].title,/FX4クラウド.*CSV/);
  assert.equal(historical[6].version,'r35.3');
  assert.match(historical[6].title,/8％対1％比較.*課税方式/);
  assert.equal(historical[7].version,'r35.2');
  assert.match(historical[7].title,/資金増減基準/);
  const previous = historical.slice(8);
  assert.equal(previous[0].version,'r35.1');
  assert.equal(previous[0].recalcRecommended,false);
  assert.equal(previous[1].version,'r35');
  assert.equal(previous[1].recalcRecommended,false);
  assert.equal(previous[2].version,'r34');
  assert.equal(previous[2].recalcRecommended,false);
  assert.equal(previous[3].version,'r33');
  assert.equal(previous[3].recalcRecommended,true);
  assert.equal(previous[4].version,'r32.2');
  assert.equal(previous[5].version,'r32.1');
  assert.equal(previous[6].version,'r32');
  assert.equal(previous[3].recalcRecommended,true);
  assert.equal(previous[6].recalcRecommended,false);
  assert.equal(previous[7].version,'r31.1');
  assert.equal(previous[7].recalcRecommended,true);
  assert.equal(previous[8].version,'r31');
  assert.equal(previous[8].recalcRecommended,false);
  assert.equal(previous[9].version,'r30');
  assert.equal(previous[9].recalcRecommended,true);
  assert.match(release.APP_META.currentLawBasisLabel, /国税庁/);
  assert.match(release.APP_META.proposalBasisLabel, /2026年12月14日成立.*2027年4月1日.*2029年3月31日/);
});

test('4期表示に最有利見込みを使わず、出力関数に版数と未確認事項がある', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.doesNotMatch(html, /4期[^\n]{0,80}最有利見込み/);
  assert.match(html, /APP_META\.version/);
  assert.match(html, /未確認事項/);
});

