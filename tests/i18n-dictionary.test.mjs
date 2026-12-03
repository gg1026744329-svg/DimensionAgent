// Checks the English interface dictionaries: they load, every placeholder in a key appears in
// its translation, no translation is empty, and the backend dictionary doesn't repeat keys of
// the main one (it is loaded after it, so a repeat would silently override the UI wording).
// Run: node tests/i18n-dictionary.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (name) => fs.readFileSync(new URL(`../ui/${name}`, import.meta.url), 'utf8');
const sandbox = { window: {} };
vm.runInNewContext(read('i18n-en.js'), sandbox);
const main = { ...sandbox.window.__DIM_I18N_EN };
assert.ok(Object.keys(main).length > 4000, 'i18n-en.js defines window.__DIM_I18N_EN');

const backendSandbox = { window: {} };
vm.runInNewContext(read('i18n-en-backend.js'), backendSandbox);
const backend = backendSandbox.window.__DIM_I18N_EN;
assert.ok(backend && typeof backend === 'object', 'i18n-en-backend.js merges into window.__DIM_I18N_EN');

const norm = (s) => s.replace(/\s+/g, ' ').trim();
const mainKeys = new Set(Object.keys(main).map(norm));
const repeated = Object.keys(backend).filter((k) => mainKeys.has(norm(k)));
assert.deepEqual(repeated, [], 'backend dictionary does not repeat keys from i18n-en.js');

const placeholders = (s) => (s.match(/\{\d+\}/g) || []).sort().join(',');
let count = 0;
for (const dict of [main, backend]) {
  for (const [zh, en] of Object.entries(dict)) {
    count++;
    assert.equal(typeof en, 'string', `translation for "${zh}" is a string`);
    assert.ok(en.trim(), `translation for "${zh}" is not empty`);
    assert.equal(placeholders(en), placeholders(zh), `placeholders match for "${zh}"`);
  }
}
console.log(`i18n dictionaries ok: ${Object.keys(main).length} interface + ${Object.keys(backend).length} backend entries (${count} total)`);
