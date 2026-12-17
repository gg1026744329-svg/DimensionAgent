// One invocation, one JSON line. The native parent owns cancellation, the
// Windows job, paths, policy and bounded in-memory probe references.
import {readFileSync} from 'node:fs';
import {runProjectCheck} from './hermes-project-checks.mjs';

async function run({workspace, args, logDir, probeEnabled, previous}) {
  const probeScripts = probeEnabled ? new Map() : null;
  if (previous && probeScripts && typeof args.probe?.ref === 'string') {
    probeScripts.set(args.probe.ref, previous);
  }
  const receipt = await runProjectCheck(workspace, args, {logDir, probeScripts});
  const saved = receipt.probeRef && probeScripts?.get(receipt.probeRef);
  return {receipt, ...(saved ? {saved} : {})};
}

let result;
try {
  result = await run(JSON.parse(readFileSync(0,'utf8')));
} catch (error) {
  result = {error:String(error.message || '项目检查未完成').slice(0,1200)};
}
process.stdout.write(JSON.stringify(result)+'\n');
