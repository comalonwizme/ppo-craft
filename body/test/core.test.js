import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { viewDir, yawTo, pitchTo, wrapAngle } from '../src/geom.js'
import { waitTicks, bounded } from '../src/wait.js'
import { ACTIONS, OBS_FIELDS, STEP_TICKS } from '../src/protocol.js'

function approx(a, b) { assert.ok(Math.abs(a-b) < 1e-10, `${a} != ${b}`) }

test('shared action and observation contract', () => {
    assert.equal(ACTIONS.length, 8)
    assert.equal(ACTIONS[7], 'attack')
    assert.equal(OBS_FIELDS.length, 10)
    assert.equal(STEP_TICKS, 4)
})

test('cardinal direction and inverse geometry', () => {
    for (const [yaw,expected] of [[0,[0,0,-1]], [Math.PI/2,[-1,0,0]],
        [-Math.PI/2,[1,0,0]], [Math.PI,[0,0,1]]]) {
        const actual = viewDir(yaw,0)
        actual.forEach((x,i) => approx(x,expected[i]))
        approx(wrapAngle(yawTo(actual[0],actual[2])-yaw),0)
    }
    approx(pitchTo(0,1,0),Math.PI/2)
    approx(wrapAngle(Math.PI),-Math.PI)
})

test('exactly four physics ticks and no temporary listeners', async () => {
    const bot = new EventEmitter()
    let done = false
    const p = waitTicks(bot, 4).then(() => { done = true })
    for (let i=0;i<3;i++) bot.emit('physicsTick')
    await Promise.resolve()
    assert.equal(done,false)
    bot.emit('physicsTick')
    await p
    assert.equal(bot.listenerCount('physicsTick'),0)
    assert.equal(bot.listenerCount('end'),0)
})

test('end, cancellation, timeout release listeners', async () => {
    const bot = new EventEmitter()
    let p = waitTicks(bot,4)
    bot.emit('end','test')
    await assert.rejects(p,/disconnected/)
    const c = new AbortController()
    p = waitTicks(bot,4,{signal:c.signal})
    c.abort()
    await assert.rejects(p,/cancelled/)
    await assert.rejects(waitTicks(bot,4,{timeoutMs:10}),/timeout/)
    assert.equal(bot.listenerCount('physicsTick'),0)
    assert.equal(bot.listenerCount('end'),0)
})

test('bounded operation timeout', async () => {
    assert.equal(await bounded(()=>Promise.resolve(4)),4)
    await assert.rejects(bounded(()=>new Promise(()=>{}),{timeoutMs:10}),/timed out/)
})
