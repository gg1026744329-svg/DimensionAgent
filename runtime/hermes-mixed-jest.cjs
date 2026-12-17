// Build the positional Jest path filter inside this process so large workspaces
// do not exceed the Windows command-line limit. Project Jest options still apply.
const fs = require('node:fs');
const path = require('node:path');
const native = JSON.parse(fs.readFileSync(0, 'utf8'));
const paths = native.map(file => path.resolve(file).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
process.argv.splice(1, 1);
process.argv.push('^(?!(?:' + paths.join('|') + ')$)');
require(process.argv[1]);
