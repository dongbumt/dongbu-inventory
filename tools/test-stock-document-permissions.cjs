const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {stripTypeScriptTypes} = require('node:module');

const traceNo = '001234567890';
const inventory = 'inventory-stock-documents';
const transactions = 'transaction-stock-documents';
const welstory = 'welstory-stock-documents';

async function checkHandler(name, providerResponse) {
  const filename = path.join(__dirname, '../supabase/functions', name, 'index.ts');
  const source = fs.readFileSync(filename, 'utf8').replace(/^import [^\n]+\n/, '');
  let handle, providerCalls = 0;
  let permissions = [];
  vm.runInNewContext(stripTypeScriptTypes(source), {
    URL, Response, AbortSignal, AbortController, DOMException,
    Deno: {env: {get: () => 'fixture'}, serve: fn => { handle = fn; }},
    createClient: () => ({
      rpc: async (procedure, {p_token}) => {
        assert.equal(procedure, 'dbmt_erp_session');
        return {data: {ok: p_token === 'fixture', permissions}};
      }
    }),
    fetch: async () => { providerCalls++; return providerResponse(); }
  });

  async function check(purpose, expectedStatus, token = 'fixture') {
    const callsBefore = providerCalls;
    const response = await handle(new Request('http://localhost/', {
      method: 'POST', body: JSON.stringify({purpose, traceNo, sessionToken: token, speciesHint: 'cattle'})
    }));
    const body = await response.json();
    assert.equal(response.status, expectedStatus, name + ' ' + purpose + ' ' + JSON.stringify(body));
    if (expectedStatus === 200) {
      const doc = {number: 'DOC1', date: '2026-12-01'};
      if (name === 'livestock-trace-lookup' && [inventory,transactions].includes(purpose)) doc.slaughterHouse = '가상 축산물공판장';
      assert.deepEqual(body, {ok: true, traceNo, documents: [doc]});
      assert.equal(providerCalls, callsBefore + 1);
    } else {
      assert.equal(providerCalls, callsBefore);
    }
  }

  permissions = [{menuCode: 'stock', canView: true}];
  await check(inventory, 200);
  await check(inventory, 401, '');
  await check(inventory, 401, 'expired');
  await check(welstory, 403);
  await check(transactions, 403);
  await check(undefined, 403); // The transaction lookup still needs write permission.
  permissions = [{menuCode: 'transactions', canView: true}];
  await check(transactions, 200);
  await check(transactions, 401, '');
  await check(transactions, 401, 'expired');
  await check(undefined, 403);
  await check(inventory, 403);
  await check(welstory, 403);
  permissions = [{menuCode: 'transactions', canView: false, canUpdate: true}];
  await check(transactions, 403);
  permissions = [{menuCode: 'welstory_management', canView: true}];
  await check(welstory, 200);
  await check(transactions, 403);
  await check(inventory, 403);
  permissions = [{menuCode: 'stock', canView: false, canUpdate: true}];
  await check(inventory, 403);
}

Promise.all([
  checkHandler('meatwatch-lookup', () => Response.json({
    returnCode: '0', distbIdntfcNo: traceNo, blNo: 'DOC1', applyDt: '20261201'
  })),
  checkHandler('livestock-trace-lookup', () => new Response(
    '<response><header><resultCode>00</resultCode></header><body><items><item>' +
    '<animalNo>' + traceNo + '</animalNo><issueNo>DOC1</issueNo><issueDate>20261201</issueDate>' +
    '<abattNm> 가상 축산물공판장 </abattNm><abattDate>20261130</abattDate>' +
    '</item></items></body></response>'
  ))
]).then(() => console.log('PASS: both document endpoints enforce separate transaction, inventory and Welstory view permissions.'))
  .catch(error => { console.error(error); process.exitCode = 1; });
