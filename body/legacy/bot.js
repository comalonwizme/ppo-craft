import mineflayer from 'mineflayer'
import readline from 'node:readline/promises'
import { stdin as input, stdout as output } from 'node:process'
import { executeAction } from './actions.js'

const HOST = process.env.MC_HOST || '127.0.0.1'
const PORT = Number(process.env.MC_PORT || 25565)
const COUNT = Number(process.env.BOT_COUNT || 1)

let activeBot = null
let cliStarted = false

function formatPos(pos) {
    if (!pos) return 'unknown'
    return `(${pos.x.toFixed(2)}, ${pos.y.toFixed(2)}, ${pos.z.toFixed(2)})`
}

async function startCli() {
    const rl = readline.createInterface({ input, output })

    try {
        while (true) {
            const raw = await rl.question('\n> ')
            const action = raw.trim()

            if (!action) continue

            const posBefore = formatPos(activeBot?.entity?.position)
            const t0 = performance.now()

            try {
                await executeAction(activeBot, action)

                const elapsed = (performance.now() - t0).toFixed(1)
                const posAfter = formatPos(activeBot?.entity?.position)

                console.log(`Action completed: ${action}`)
                console.log(`Pos: ${posBefore} -> ${posAfter} | Time: ${elapsed} ms`)
            } catch (err) {
                console.log(err.message)
            }
        }
    } finally {
        rl.close()
    }
}

function startBot(i, retryMs = 5000) {
    const name = `bot${i}`
    const bot = mineflayer.createBot({
        username: name, host: HOST, port: PORT, auth: 'offline',
        version: '1.20.4', viewDistance: 'tiny'
    })

    if (i === 0) {
        activeBot = bot
    }

    bot.once('spawn', () => {
        console.log(`[${name}] spawned at ${bot.entity.position}`)
        retryMs = 5000

        if (i === 0 && !cliStarted) {
            cliStarted = true
            startCli()
        }
    })

    bot.on('kicked', (r) => console.log(`[${name}] kicked:`, JSON.stringify(r)))
    bot.on('error', (e) => console.log(`[${name}] error:`, e.message))

    bot.on('end', (r) => {
        console.log(`[${name}] disconnected (${r}), retry in ${retryMs / 1000}s`)
        setTimeout(() => startBot(i, Math.min(retryMs * 2, 60000)), retryMs)
    })
}

for (let i = 0; i < COUNT; i++) {
    setTimeout(() => startBot(i), i * 1000)
}
