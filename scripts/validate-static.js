'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const htmlPath = path.join(root, 'index.html');
const html = fs.readFileSync(htmlPath, 'utf8');

for(const file of ['manual-video.js','taxable-window-rows.js','prior-actual-evidence.js','continuation-ui.js','food-period-estimator.js','food-interim-comparison.js','tax-obligation.js','four-amount-entry.js','sales-scenario.js','shared-case-facts.js','input-diagnostics.js','cashflow-event-chart.js','cashflow-panel-data.js','cashflow-panel-view.js']){
  if(!html.includes(`src="${file}"`) && !html.includes(`src="${file}?v=${require('../package.json').version}"`)) throw new Error(`Missing presentation module: ${file}`);
  new Function(fs.readFileSync(path.join(root,file),'utf8'));
}

for(const file of ['import-purchases.js', 'tax-engine.js', 'tax-return-engine.js', 'switch-decision.js', 'journal-csv.js', 'tax-entry-rows.js', 'tax-entry-csv.js', 'cashflow-engine.js', 'cashflow-adapter.js', 'method-cashflow-adapter.js', 'cashflow-defaults.js', 'input-requirements.js', 'tax-calendar.js', 'election-deadline.js', 'interim-tax-engine.js', 'release-history.js', 'forstaff.png', 'manual/usage-manual.pdf', 'manual/csv-import-guide.mp4']){
  if(!fs.existsSync(path.join(root, file))) throw new Error(`Missing static asset: ${file}`);
}

for(const file of ['import-purchases.js', 'tax-engine.js', 'tax-return-engine.js', 'switch-decision.js', 'journal-csv.js', 'tax-entry-rows.js', 'tax-entry-csv.js', 'cashflow-engine.js', 'cashflow-adapter.js', 'method-cashflow-adapter.js', 'cashflow-defaults.js', 'input-requirements.js', 'tax-calendar.js', 'election-deadline.js', 'interim-tax-engine.js', 'release-history.js']){
  new Function(fs.readFileSync(path.join(root, file), 'utf8'));
}

for(const match of html.matchAll(/<script(?:[^>]*)>([\s\S]*?)<\/script>/g)){
  if(match[1].trim()) new Function(match[1]);
}

for(const marker of ['release-history.js', 'tax-engine.js', 'tax-return-engine.js', 'switch-decision.js', 'journal-csv.js', 'tax-entry-rows.js', 'tax-entry-csv.js', 'cashflow-engine.js', 'cashflow-adapter.js', 'method-cashflow-adapter.js', 'cashflow-defaults.js', 'input-requirements.js', 'tax-calendar.js', 'election-deadline.js', 'interim-tax-engine.js', 'journalCsvFile', 'foodProposalFields', 'switchDecisionPanel', 'latestRelease', 'methodCards', 'projectionRows', 'workflowScreen5', 'cashflowMonthlyTable', 'foodDefaultAssumptionNotice', 'cashflowAutoSummary']){
  if(!html.includes(marker)) throw new Error(`Missing HTML marker: ${marker}`);
}

const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
const dynamicIds = [...html.matchAll(/\.id\s*=\s*'([^']+)'/g)].map(match => match[1]);
const duplicateIds = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
if(duplicateIds.length) throw new Error(`Duplicate HTML ids: ${duplicateIds.join(', ')}`);

const staticIdReferences = [...html.matchAll(/\$\('([^']+)'\)/g)].map(match => match[1]);
const missingIds = [...new Set(staticIdReferences.filter(id => !ids.includes(id) && !dynamicIds.includes(id)))];
if(missingIds.length) throw new Error(`Missing referenced HTML ids: ${missingIds.join(', ')}`);

console.log('Static validation passed.');

