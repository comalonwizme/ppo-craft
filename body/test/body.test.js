import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

// Full fake-body test uses the real vec3 package. Install bot dependencies first.
test('all actions, digging continuation and cancellation', async t => {
    let api, Vec3
    try {
        api = await import('../src/actions.js')
        Vec3 = (await import('vec3')).default.Vec3
    } catch (error) {
        if (error.code === 'ERR_MODULE_NOT_FOUND' && error.message.includes("'vec3'")) {
            t.skip('Install npm dependencies to run the full body test')
            return
        }
        throw error
    }
    const {executeAction,createState} = api
    const bot = new EventEmitter()
    const block = {name:'oak_log',position:new Vec3(0,0,-2)}
    bot.entity = {position:new Vec3(0,0,0),yaw:0,pitch:0,onGround:true}
    bot.controls={}
    bot.clearControlStates=()=>{bot.controls={}}
    bot.setControlState=(key,value)=>{bot.controls[key]=value}
    bot.look=async(yaw,pitch)=>{Object.assign(bot.entity,{yaw,pitch})}
    bot.world={raycast:()=>block}
    bot.canDigBlock=()=>true
    bot.digTime=()=>500
    let digCount=0, rejectDig
    bot.dig=()=>{digCount++; return new Promise((_,reject)=>{rejectDig=reject})}
    bot.stopDigging=()=>rejectDig?.(new Error('cancelled'))
    const state=createState()
    const tick=()=>new Promise(resolve=>setImmediate(resolve))
    async function step(id,expected={}) {
        const p=executeAction(bot,state,id)
        await tick()
        assert.deepEqual(bot.controls,expected)
        for(let i=0;i<4;i++)bot.emit('physicsTick')
        await p
        assert.deepEqual(bot.controls,{})
    }
    await step(0)
    await step(1,{forward:true})
    await step(2,{forward:true,jump:true})
    await step(3)
    assert.ok(bot.entity.yaw>0)
    await step(4)
    assert.ok(Math.abs(bot.entity.yaw)<1e-8)
    await step(5)
    assert.ok(bot.entity.pitch>0)
    await step(6)
    await step(7)
    await step(7)
    assert.equal(digCount,1)
    await step(0)
    assert.equal(state.dig,null)
    assert.equal(bot.listenerCount('physicsTick'),0)
    assert.equal(bot.listenerCount('end'),0)
})
