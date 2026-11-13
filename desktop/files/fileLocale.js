// Fixed, read-only command. Never source user files or interpolate paths into a
// shell; configuration fallbacks are parsed as data through bounded SFTP reads.
const LOCALE_COMMAND = 'printf "%s\\n" "${LC_ALL:-${LC_MESSAGES:-${LANGUAGE:-${LANG:-}}}}"';

function validLocale(value) {
  const candidate = String(value || '').trim().split(':')[0];
  return /^(?:[A-Za-z]{2,3}(?:[_-][A-Za-z]{2})?(?:\.[A-Za-z0-9_-]+)?(?:@[A-Za-z0-9_-]+)?|C(?:\.[A-Za-z0-9_-]+)?|POSIX)$/.test(candidate) ? candidate : null;
}

function localeFromConfig(text) {
  const values = new Map();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(LC_ALL|LC_MESSAGES|LANGUAGE|LANG)\s*=\s*["']?([^"'\s#]+)["']?\s*(?:#.*)?$/.exec(line);
    if (match) values.set(match[1], match[2]);
  }
  for (const key of ['LC_ALL', 'LC_MESSAGES', 'LANGUAGE', 'LANG']) {
    const value = validLocale(values.get(key));
    if (value) return value;
  }
  return null;
}

function sessionLocale(conn, timeoutMs = 1500) {
  if (typeof conn.client?.exec !== 'function') return Promise.resolve(null);
  return new Promise(resolve => {
    let settled = false, stream = null, output = '', bytes = 0;
    const finish = value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { stream?.close?.(); } catch { /* disconnected */ }
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    timer.unref?.();
    try {
      conn.client.exec(LOCALE_COMMAND, { pty: false }, (error, channel) => {
        if (settled) { try { channel?.close?.(); } catch { /* disconnected */ } return; }
        if (error || !channel) return finish(null);
        stream = channel;
        channel.on('data', chunk => { bytes += chunk.length; if (bytes > 1024) finish(null); else output += chunk.toString('utf8'); });
        channel.stderr?.on('data', () => {});
        channel.on('error', () => finish(null));
        channel.on('close', () => finish(validLocale(output)));
      });
    } catch { finish(null); }
  });
}

async function discoverFileLocale(conn, homePath, readText) {
  let locale = await sessionLocale(conn);
  if (!locale) {
    const paths = homePath ? [`${homePath.replace(/\/$/, '')}/.config/locale.conf`, `${homePath.replace(/\/$/, '')}/.pam_environment`, '/etc/default/locale'] : ['/etc/default/locale'];
    for (const path of paths) {
      try { locale = localeFromConfig(await readText(path)); } catch { /* absent or inaccessible */ }
      if (locale) break;
    }
  }
  return { locale, language: locale && /^zh(?:[_\-.@]|$)/i.test(locale) ? 'zh' : 'en' };
}

module.exports = { discoverFileLocale, localeFromConfig, LOCALE_COMMAND };
