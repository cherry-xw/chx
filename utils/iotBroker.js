const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const fs = require('node:fs');
const { once } = require('node:events');
const https = require('node:https');
const tls = require('node:tls');
const { WebSocketServer, createWebSocketStream } = require('ws');
const { deviceIdPattern, parseReport } = require('./iotRelay');

const digest = value => createHash('sha256').update(value).digest();
const devicePrefix = id => `chery/v1/devices/${id}/`;
const webTopic = owner => `chery/v1/web/${digest(owner).toString('hex')}/events`;

async function createIotBroker(relays, activeSession) {
  const { Aedes } = await import('aedes');
  const tickets = new Map();
  const broker = await Aedes.createBroker({
    maxSubscriptions: 1, keepaliveLimit: 90, connectTimeout: 10000,
    preConnect(client, packet, done) {
      const { will, clientId } = packet;
      const validWill = client.req ? !will : will && packet.keepalive === 15 && will.qos === 1 && will.retain &&
        will.topic === devicePrefix(clientId.slice(4)) + 'availability' && will.payload.toString() === 'offline';
      if (!packet.clean || packet.protocolVersion !== 4 || !validWill) return done(new Error('Invalid MQTT V1 session'));
      done(null, true);
    },
    authenticate(client, username, password, done) {
      if (!password || !username) return done(null, false);
      if (client.req) {
        const key = password.toString();
        const ticket = tickets.get(key);
        if (!ticket || client.id !== ticket.clientId || username !== 'web') return done(null, false);
        tickets.delete(key);
        if (Date.now() >= ticket.expires || !activeSession(ticket)) return done(null, false);
        client.web = ticket;
      } else {
        if (!deviceIdPattern.test(username) || client.id !== `chx_${username}`) return done(null, false);
        const row = relays.find(username);
        if (!row || row.production_status === 'disabled' || !timingSafeEqual(row.password_hash, digest(password))) return done(null, false);
        client.deviceId = username;
        client.credential = row.password_hash;
      }
      done(null, true);
    },
    authorizeSubscribe(client, sub, done) {
      const allowed = client.web ? activeSession(client.web) && sub.topic === webTopic(client.web.owner)
        : sub.topic === devicePrefix(client.deviceId) + 'cmd';
      done(null, allowed && sub.qos === 1 ? sub : null);
    },
    authorizeForward(client, packet) {
      if (client.web) {
        const { owner } = client.web;
        if (!activeSession(client.web) || packet.topic !== webTopic(owner)) return null;
        const event = JSON.parse(packet.payload);
        const row = relays.find(event.deviceId);
        return event.event === 'removed' || (row?.owner === owner && row.auth_version === event.authVersion) ? packet : null;
      }
      const id = client.deviceId;
      return packet.topic === devicePrefix(id) + 'cmd' && relays.canDeliver(id, client, packet.payload) ? packet : null;
    },
    authorizePublish(client, packet, done) {
      const id = client?.deviceId;
      const prefix = devicePrefix(id);
      const topic = packet.topic.slice(prefix.length);
      if (!id || !packet.topic.startsWith(prefix) || packet.qos !== 1 || packet.retain !== (topic !== 'ack')) {
        return done(new Error('MQTT publish denied'));
      }
      const data = parseReport(id, topic, packet.payload);
      if (!data) return done(new Error('Invalid MQTT V1 report'));
      try {
        relays.receive(client, id, topic, data);
      } catch (err) {
        console.error('[iot] 无法保存设备上报', err.code);
        return done(err);
      }
      done(null);
    }
  });

  broker.on('error', err => console.error('[iot] Broker 错误', err.message));
  broker.on('clientReady', client => {
    if (client.web) {
      if (!activeSession(client.web)) client.close();
      return;
    }
    const row = relays.find(client.deviceId);
    if (!row || row.production_status === 'disabled' || !row.password_hash.equals(client.credential)) return client.close();
    relays.connect(client, row);
  });
  broker.on('clientDisconnect', client => {
    if (client.deviceId) relays.disconnect(client.deviceId, client);
  });

  function cleanup(owner) {
    for (const [key, ticket] of tickets) {
      if (ticket.owner === owner || ticket.expires <= Date.now()) tickets.delete(key);
    }
    for (const client of Object.values(broker.clients)) {
      if (client.web && (client.web.owner === owner || !activeSession(client.web))) client.close();
    }
  }
  const sweep = setInterval(cleanup, 30000);
  sweep.unref();
  broker.once('closed', () => clearInterval(sweep));
  relays.attach({
    subscribed: client => !client.closed && client.subscriptions[devicePrefix(client.deviceId) + 'cmd']?.qos === 1,
    notify(owner, event) {
      broker.publish({ topic: webTopic(owner), payload: Buffer.from(JSON.stringify(event)), qos: 1, retain: false }, err => {
        if (err) console.error('[iot] 反馈发送失败', err.message);
      });
    },
    publish(id, json, done) {
      broker.publish({ topic: devicePrefix(id) + 'cmd', payload: Buffer.from(json), qos: 1, retain: false }, done);
    }
  });
  return {
    broker, revoke: cleanup,
    ticket(owner, sid) {
      const password = randomBytes(32).toString('base64url');
      const clientId = `web_${randomBytes(12).toString('hex')}`;
      tickets.set(password, { owner, sid, clientId: `chx_${clientId}`, expires: Date.now() + 60000 });
      return { clientId, password, topic: webTopic(owner) };
    }
  };
}

async function startIot(app) {
  const { cert, key, mqttPort, httpsPort } = app.locals.config.iot;
  if (!cert && !key) return;
  if (mqttPort === 1883) throw new Error('禁止使用明文 MQTT 端口 1883');
  if (!cert || !key || ![mqttPort, httpsPort].every(port => Number.isInteger(port) && port > 0 && port <= 65535)) {
    throw new Error('请配置完整的 IOT_TLS_CERT、IOT_TLS_KEY 及有效端口');
  }
  const options = { cert: fs.readFileSync(cert), key: fs.readFileSync(key), minVersion: 'TLSv1.2' };
  const { broker } = await app.locals.iot.open();
  const devices = tls.createServer(options, socket => broker.handle(socket));
  const web = https.createServer(options, (req, res) => {
    if (req.url.startsWith('/api/iot/') || req.url.split('?')[0] === '/api/device/list') return app(req, res);
    res.writeHead(404).end();
  });
  const wss = new WebSocketServer({
    server: web, path: '/api/iot/mqtt', maxPayload: 4096,
    verifyClient: ({ origin }) => origin === app.locals.config.frontendOrigin
  });
  wss.on('connection', (socket, request) => broker.handle(createWebSocketStream(socket), request));
  await once(web.listen(httpsPort, '127.0.0.1'), 'listening');
  await once(devices.listen(mqttPort), 'listening');
}

module.exports = { createIotBroker, startIot, digest };
