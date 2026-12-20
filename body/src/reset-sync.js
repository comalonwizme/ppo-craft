import { keyOf, inBounds, isOakLog } from './geom.js'
import { vec } from './world.js'
import { cancelDig } from './actions.js'
import { bounded, waitTicks, waitUntil } from './wait.js'

const isPoint = (p, integer = false) => Array.isArray(p) && p.length === 3 &&
    p.every(v => Number.isFinite(v) && (!integer || Number.isInteger(v)))

function validateLocation(spawn, bounds) {
    if (!isPoint(spawn) || !bounds || !['x1','x2','z1','z2','y','top'].every(k => Number.isInteger(bounds[k]))) {
        throw new Error('Invalid arena location')
    }
    if (bounds.x1 > bounds.x2 || bounds.z1 > bounds.z2 || bounds.y > bounds.top) {
        throw new Error('Invalid arena bounds')
    }
}

function isAtLocation(bot, spawn, b) {
    const e = bot.entity
    if (!e || e.position.distanceTo(vec(spawn)) > 0.8 || !e.onGround) return false
    for (const x of [b.x1, b.x2]) for (const z of [b.z1, b.z2]) {
        if (!bot.blockAt(vec([x, b.y-1, z]))) return false
    }
    return true
}

export function prepareReset(bot, state, episode) {
    cancelDig(bot, state)
    bot.clearControlStates()
    state.episode = episode
    state.phase = 'preparing'
    state.bounds = null
    state.logs = null
    state.logKeys = null
    state.attempted.clear()
    state.completed.clear()
    state.lastDigError = null
}

export async function awaitLocation(bot, state, { spawn, bounds }, signal) {
    if (state.phase !== 'preparing') throw new Error('Reset has not been prepared')
    validateLocation(spawn, bounds)
    await waitUntil(bot, () => isAtLocation(bot, spawn, bounds), { signal, timeoutMs: 8000 })
}

export async function finishReset(bot, state, { spawn, bounds, logs }, signal) {
    if (state.phase !== 'preparing') throw new Error('Reset has not been prepared')
    validateLocation(spawn, bounds)
    if (!Array.isArray(logs) || !logs.length || logs.length > 512 ||
        logs.some(p => !isPoint(p, true) || !inBounds(vec(p), bounds))) {
        throw new Error('Invalid reset log positions')
    }
    const keys = new Set(logs.map(keyOf))
    if (keys.size !== logs.length) throw new Error('Duplicate reset logs')
    await waitUntil(bot, () =>
        isAtLocation(bot, spawn, bounds) &&
        bot.game?.gameMode === 'survival' &&
        logs.every(p => isOakLog(bot.blockAt(vec(p)))) &&
        bot.inventory.items().length === 1 &&
        bot.inventory.items()[0].name === 'iron_axe' &&
        bot.inventory.items()[0].count === 1,
    { signal, timeoutMs: 8000 })
    const axe = bot.inventory.items()[0]
    if (bot.heldItem?.name !== 'iron_axe') {
        await bounded(() => bot.equip(axe, 'hand'), { signal, timeoutMs: 4000 })
    }
    await waitTicks(bot, 2, { signal })
    if (bot.heldItem?.name !== 'iron_axe') throw new Error('Axe not equipped')
    state.bounds = bounds
    state.logs = logs
    state.logKeys = keys
    state.phase = 'ready'
}
