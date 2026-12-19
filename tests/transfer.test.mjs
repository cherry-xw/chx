import test from 'node:test'
import assert from 'node:assert/strict'
import { fileChannel, likelyLan, maxBytes, validFile } from '../src/pages/main/transfer/channel.ts'

test('only selected, successful private host pairs suggest LAN', () => {
  const stats = new Map([
    ['t', { type: 'transport', selectedCandidatePairId: 'active' }],
    ['active', { state: 'succeeded', localCandidateId: 'a', remoteCandidateId: 'b' }],
    ['a', { candidateType: 'host', address: '192.168.0.2' }],
    ['b', { candidateType: 'host', address: '172.16.0.2' }]
  ])
  assert.equal(likelyLan(stats), true)
  for (const address of ['172.32.0.1', 'secret.local', null, '8.8.8.8']) {
    stats.get('b').address = address
    assert.equal(likelyLan(stats), false)
  }
  stats.get('b').address = '10.1.2.3'
  stats.get('b').candidateType = 'relay'
  assert.equal(likelyLan(stats), false)
  stats.get('b').candidateType = 'host'
  stats.get('t').selectedCandidatePairId = 'unknown'
  assert.equal(likelyLan(stats), false)
})

test('direct files require a complete payload and recipient acknowledgement', async t => {
  assert.equal(validFile('example', maxBytes), true)
  assert.equal(validFile('example', maxBytes + 1), false)
  const frames = [], responses = [], receipts = [], received = []
  let failures = 0
  function endpoint(out) {
    const channel = { send: data => out.push(data), close() {} }
    const files = fileChannel(channel, {
      progress() {}, connected() {}, failed() { failures++ },
      received(name, blob) { received.push({ name, blob }) },
      delivered(name) { receipts.push(name) }
    })
    t.after(files.close)
    const accept = data => channel.onmessage({ data })
    accept('pong')
    return { accept, ...files }
  }
  const sender = endpoint(frames), receiver = endpoint(responses)
  const text = '测试'.repeat(10000)
  await sender.send(new File([text], 'demo.txt'))
  for (const frame of frames) receiver.accept(frame)
  assert.equal(failures, 0)
  assert.equal(await received[0].blob.text(), text)
  assert.deepEqual(receipts, [])
  sender.accept(responses.shift())
  assert.deepEqual(receipts, ['demo.txt'])
  receiver.accept(frames[0])
  receiver.accept('end')
  assert.equal(failures, 1)
  assert.equal(received.length, 1)
  assert.equal(responses.length, 0)
})
