const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
test('食品1％の案内は成立日、適用期間と国税庁の資料を示す', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.match(html, /2026年12月14日成立/);
  assert.match(html, /2027年4月1日から2029年3月31日まで1％/);
  assert.ok(html.includes('https://www.nta.go.jp/taxes/shiraberu/zeimokubetsu/shohi/keigenzeiritsu/pdf/0026008-127_qa.pdf'));
  assert.doesNotMatch(html, /改正案|法案成立前|未施行制度|大綱に基づく/);
  assert.match(html, /申告・届出の判断には個別の要件確認が必要/);
});
