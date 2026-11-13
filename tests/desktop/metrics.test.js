const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

test('host metrics use CPU counter deltas and preserve unknown values', () => {
  const helper = path.resolve(__dirname, '../../desktop/helper/desktop_helper.py');
  const script = `
import importlib.util, io, json, sys
from unittest.mock import patch
spec = importlib.util.spec_from_file_location('desktop_helper', sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
suite = module.SystemProviderSuite(lambda *args: None)
suite.mock_mode = False
suite._previous_cpu_sample = None
samples = iter(['cpu 100 0 100 800 0 0 0 0\\n', 'cpu 150 0 150 900 0 0 0 0\\n'])
def fake_open(name, *args, **kwargs):
    if name == '/proc/stat': return io.StringIO(next(samples))
    raise OSError('unavailable')
with patch('builtins.open', fake_open), patch.object(module.os, 'getloadavg', side_effect=OSError()):
    first = suite._read_host_metrics()
    second = suite._read_host_metrics()
print(json.dumps([first, second]))
`;
  const result = spawnSync('python3', ['-B', '-c', script, helper], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const [first, second] = JSON.parse(result.stdout);
  assert.equal(first.cpuPercent, null);
  assert.equal(second.cpuPercent, 50);
  assert.equal(first.memory, null);
  assert.equal(first.loadAvg, null);
  assert.equal(first.uptimeSeconds, null);
});
