import mineflayer from 'mineflayer'
import readline from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import { ACTIONS, OBS_FIELDS } from './protocol.js'
import { createState, executeAction, invalidate } from './actions.js'
import { observe } from './observe.js'
import { connectBrain } from './brain.js'

const HOST = process.env.MC_HOST || '127.0.0.1'
const PORT = Number(process.env.MC_PORT || 25565)
const COUNT = Number(process.env.BOT_COUNT || 1)
const BRAIN_URL = process.env.BRAIN_URL || 'ws://127.0.0.1:8765'
const MANUAL = process.argv.includes('--manual')

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) throw new Error('Invalid MC_PORT')
if (!Number.isSafeInteger(COUNT) || COUNT < 1 || COUNT > 32) throw new Error('BOT_COUNT must be 1..32')
if (MANUAL && COUNT !== 1) throw new Error('Manual mode requires BOT_COUNT=1')
if (!['ws:', 'wss:'].includes(new URL(BRAIN_URL).protocol)) throw new Error('Invalid BRAIN_URL')

let stopping = false
let active = null
let rl
const clients = new Map()
const timers = new Set()
function schedule(fn, ms) {
    if (stopping) return
    const timer = setTimeout(() => { timers.delete(timer); if (!stopping) fn() }, ms)
    timers.add(timer)
}

function startBot(slot, retryMs = 5000) {
    const name = `bot${slot}`
    const bot = mineflayer.createBot({
        username: name, host: HOST, port: PORT, auth: 'offline',
        version: '1.20.4', viewDistance: 'tiny'
    })
    const controller = new AbortController()
    const entry = { bot, controller, body: createState(), stopBrain: null }
    clients.set(slot, entry)

    bot.once('spawn', () => {
        if (stopping) return
        console.log(`[${name}] spawned at ${bot.entity.position}`)
        retryMs = 5000
        if (MANUAL) active = entry
        else entry.stopBrain = connectBrain(bot, slot, BRAIN_URL)
    })
    bot.on('kicked', reason => console.log(`[${name}] kicked:`, JSON.stringify(reason)))
    bot.on('error', err => console.log(`[${name}] error:`, err.message))
    bot.once('end', reason => {
        controller.abort()
        entry.stopBrain?.()
        if (MANUAL && active === entry) {
            invalidate(bot, entry.body)
            active = null
        }
        if (clients.get(slot) === entry) clients.delete(slot)
        if (stopping) return
        console.log(`[${name}] disconnected (${reason}), retry in ${retryMs / 1000}s`)
        schedule(() => startBot(slot, Math.min(retryMs * 2, 60000)), retryMs)
    })
}

function shutdown() {
    if (stopping) return
    stopping = true
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
    rl?.close()
    for (const entry of clients.values()) {
        entry.controller.abort()
        entry.stopBrain?.()
        if (MANUAL) invalidate(entry.bot, entry.body)
        try { entry.bot.quit('Shutdown') } catch { /* already disconnected */ }
    }
    setTimeout(() => process.exit(process.exitCode ?? 0), 1000).unref()
}

async function manualCli() {
    rl = readline.createInterface({ input: stdin, output: stdout, prompt: '\n> ' })
    rl.once('close', shutdown)
    rl.on('SIGINT', shutdown)
    console.log('Commands:', [...ACTIONS, 'observe', 'help', 'exit'].join(', '))
    rl.prompt()
    for await (const raw of rl) {
        if (stopping) break
        const cmd = raw.trim()
        if (cmd === 'exit') { shutdown(); break }
        if (cmd === 'help') console.log(ACTIONS.join(', '), '| observe | exit')
        else if (cmd) {
            const entry = active
            try {
                if (!entry) throw new Error('Bot not spawned')
                const start = performance.now()
                if (cmd !== 'observe') {
                    const id = ACTIONS.indexOf(cmd)
                    if (id < 0) throw new Error(`Unknown command: ${cmd} (try help)`)
                    await executeAction(entry.bot, entry.body, id, entry.controller.signal)
                    if (entry !== active) throw new Error('Connection changed')
                }
                const { obs, info } = observe(entry.bot, entry.body)
                console.log(`[manual] ${cmd} ${(performance.now()-start).toFixed(1)}ms`)
                console.log(Object.fromEntries(OBS_FIELDS.map((name, i) => [name, +obs[i].toFixed(3)])))
                console.log(info)
                console.log('controls:', {
                    forward:entry.bot.getControlState('forward'),
                    jump:entry.bot.getControlState('jump')
                })
            } catch (error) {
                console.error(error.message)
            }
        }
        if (!stopping) rl.prompt()
    }
}

process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
for (let i = 0; i < COUNT; i++) schedule(() => startBot(i), i * 1000)
if (MANUAL) manualCli().catch(error => {
    console.error(error)
    process.exitCode = 1
    shutdown()
})
