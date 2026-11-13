const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { discoverFileLocale, localeFromConfig, LOCALE_COMMAND } = require('../../desktop/files/fileLocale');

test('locale configuration is parsed as data with message precedence, never shell evaluated', () => {
  assert.equal(localeFromConfig('LANG="en_US.UTF-8"\nLC_MESSAGES="zh_CN.UTF-8"'), 'zh_CN.UTF-8');
  assert.equal(localeFromConfig('LANG="$(touch /tmp/invalid)"'), null);
  assert.equal(localeFromConfig('LANGUAGE=zh_CN:en\nLANG=C.UTF-8'), 'zh_CN');
  assert.equal(localeFromConfig('LANG=en_US.UTF-8\nLC_ALL=C'), 'C');
});

test('remote locale uses a fixed bounded command and wins over fallback files', async () => {
  let command, closed = 0, reads = 0;
  const conn = { client: { exec(script, options, callback) {
    command = script;
    assert.equal(options.pty, false);
    const channel = new EventEmitter(); channel.close = () => { closed++; };
    callback(null, channel);
    process.nextTick(() => { channel.emit('data', Buffer.from('zh_TW.UTF-8\n')); channel.emit('close'); });
  } } };
  const result = await discoverFileLocale(conn, '/home/not-shell-data', async () => { reads++; return 'LANG=en'; });
  assert.equal(command, LOCALE_COMMAND);
  assert.doesNotMatch(command, /not-shell-data/);
  assert.deepEqual(result, { locale: 'zh_TW.UTF-8', language: 'zh' });
  assert.equal(closed, 1);
  assert.equal(reads, 0);
});

test('missing exec/config falls back to English; user locale file precedes system locale', async () => {
  const paths = [];
  const result = await discoverFileLocale({}, '/home/u', async path => { paths.push(path); return 'LANG=en_GB.UTF-8'; });
  assert.deepEqual(paths, ['/home/u/.config/locale.conf']);
  assert.deepEqual(result, { locale: 'en_GB.UTF-8', language: 'en' });
  assert.deepEqual(await discoverFileLocale({}, null, async () => { throw new Error('denied'); }), { locale: null, language: 'en' });
});
