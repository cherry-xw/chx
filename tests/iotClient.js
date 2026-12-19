const { once } = require('node:events');
const { duplexPair } = require('node:stream');
const { MqttClient } = require('mqtt');

// Exercise MQTT CONNECT and packet framing without opening a network listener.
async function openClient(t, broker, { deviceId, clientId, password }) {
  const [front, back] = duplexPair();
  broker.handle(back, deviceId ? undefined : {});
  const client = new MqttClient(() => front, {
    protocolVersion: 4, clean: true, reconnectPeriod: 0, keepalive: deviceId ? 15 : 60,
    clientId: `chx_${deviceId || clientId}`, username: deviceId || 'web', password,
    will: deviceId ? {
      topic: `chery/v1/devices/${deviceId}/availability`, payload: 'offline', retain: true, qos: 1
    } : undefined
  });
  t.after(() => { client.end(true); });
  await once(client, 'connect');
  return client;
}

module.exports = { openClient };
