'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const DEFAULT_CONFIG = path.resolve(__dirname, '../config/desktop-local-public.json');

function validatePublicConfig(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.bridgeVersion !== 1 ||
      typeof value.extensionPublicKey !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.extensionPublicKey) ||
      typeof value.extensionId !== 'string' || !/^[a-p]{32}$/.test(value.extensionId) ||
      !Array.isArray(value.allowedWebOrigins) || !value.allowedWebOrigins.length || value.allowedWebOrigins.length > 16 ||
      !Number.isInteger(value.defaultPort) || value.defaultPort < 1024 || value.defaultPort > 65535 ||
      typeof value.websiteUrl !== 'string' ||
      Object.keys(value).some((key) => !['bridgeVersion', 'extensionPublicKey', 'extensionId', 'allowedWebOrigins', 'defaultPort', 'websiteUrl'].includes(key))) {
    throw new Error('Invalid desktop-local public configuration');
  }
  const key = Buffer.from(value.extensionPublicKey, 'base64');
  if (key.toString('base64') !== value.extensionPublicKey) throw new Error('Extension public key must use canonical base64');
  const publicKey = crypto.createPublicKey({ key, format: 'der', type: 'spki' });
  if (publicKey.asymmetricKeyType !== 'rsa' || publicKey.asymmetricKeyDetails.modulusLength < 2048) throw new Error('Extension key must be RSA SPKI with at least 2048 bits');
  const id = [...crypto.createHash('sha256').update(key).digest('hex').slice(0, 32)].map((digit) => String.fromCharCode(97 + parseInt(digit, 16))).join('');
  if (id !== value.extensionId) throw new Error('Extension ID does not match public key');
  for (const origin of value.allowedWebOrigins) {
    if (typeof origin !== 'string') throw new Error('Invalid public web origin');
    const url = new URL(origin);
    if (url.protocol !== 'https:' || url.origin !== origin || url.username || url.password ||
        /(?:^|\.)(?:localhost|example\.(?:com|org|net))$|\.(?:example|test|invalid|localhost)$/.test(url.hostname)) {
      throw new Error('Public configuration requires actual exact HTTPS origins, not placeholders');
    }
  }
  const website = new URL(value.websiteUrl);
  if (website.protocol !== 'https:' || !value.allowedWebOrigins.includes(website.origin) || website.username || website.password) throw new Error('Website URL is outside allowed origins');
  return Object.freeze({ ...value, allowedWebOrigins: Object.freeze([...new Set(value.allowedWebOrigins)]) });
}

function loadPublicConfig(filename = DEFAULT_CONFIG) {
  let bytes;
  try { bytes = fs.readFileSync(filename); }
  catch (error) {
    if (error.code === 'ENOENT') throw new Error(`Missing public configuration: ${filename}. Provide approved website origins and fixed extension public key/ID; no sample values are generated.`);
    throw error;
  }
  const config = validatePublicConfig(JSON.parse(bytes.toString('utf8')));
  return { config, sourceSHA256: crypto.createHash('sha256').update(bytes).digest('hex') };
}

module.exports = { loadPublicConfig, validatePublicConfig, DEFAULT_CONFIG };
