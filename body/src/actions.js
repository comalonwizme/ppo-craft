import { ACTIONS, STEP_TICKS, TURN } from './protocol.js'
import { clamp, keyOf, wrapAngle } from './geom.js'
import { coords, cursorBlock, validLog } from './world.js'
import { bounded, waitTicks } from './wait.js'

export function createState() {
    return {
        episode: null, phase: 'idle', bounds: null, logs: null, logKeys: null,
        dig: null, attempted: new Map(), completed: new Set(), lastDigError: null
    }
}

// Cancel the current dig before reset, non-attack action or loss of control.
export function cancelDig(bot, state) {
    const task = state.dig
    if (!task) return
    state.dig = null
    clearTimeout(task.timer)
    try { bot.stopDigging() }
    catch (error) { state.lastDigError = error.message }
}

export function invalidate(bot, state) {
    state.phase = 'idle'
    state.episode = null
    cancelDig(bot, state)
    bot.clearControlStates?.()
}

function startDig(bot, state) {
    const block = cursorBlock(bot)
    if (!validLog(block, state) || !bot.canDigBlock(block)) {
        cancelDig(bot, state)
        return
    }
    const key = keyOf(block.position)
    if (state.dig?.key === key) return   // consecutive attacks continue the same dig
    cancelDig(bot, state)
    const task = { key, episode: state.episode, timer: null }
    state.dig = task
    state.attempted.set(key, coords(block.position))
    state.lastDigError = null
    // The watchdog also runs if the next action never arrives.
    const duration = bot.digTime(block)
    const limit = Number.isFinite(duration) ? clamp(duration + 1500, 3000, 15000) : 3000
    task.timer = setTimeout(() => {
        if (state.dig === task) {
            cancelDig(bot, state)
            state.lastDigError = 'Dig timeout'
        }
    }, limit)
    // Don't auto-aim: the policy owns yaw and pitch.
    Promise.resolve().then(() => {
        if (state.dig !== task) return
        return bot.dig(block, 'ignore', 'raycast')
    }).then(() => {
        if (state.dig === task && task.episode === state.episode) state.completed.add(key)
    }).catch(error => {
        if (state.dig === task) state.lastDigError = error.message
    }).finally(() => {
        clearTimeout(task.timer)
        if (state.dig === task) state.dig = null
    })
}

export async function executeAction(bot, state, id, signal) {
    if (!Number.isInteger(id) || id < 0 || id >= ACTIONS.length) {
        throw new Error(`Invalid action id: ${id}`)
    }
    if (!bot?.entity || signal?.aborted) throw new Error('Bot not ready')
    const action = ACTIONS[id]
    try {
        bot.clearControlStates()
        if (action !== 'attack') cancelDig(bot, state)
        const { yaw, pitch } = bot.entity
        switch (action) {
            case 'forward':
                bot.setControlState('forward', true)
                break
            case 'jump_forward':
                bot.setControlState('forward', true)
                bot.setControlState('jump', true)
                break
            case 'turn_left':
                await bounded(() => bot.look(wrapAngle(yaw + TURN), pitch, true), { signal })
                break
            case 'turn_right':
                await bounded(() => bot.look(wrapAngle(yaw - TURN), pitch, true), { signal })
                break
            case 'look_up':
                await bounded(() => bot.look(yaw, clamp(pitch + TURN, -Math.PI/2, Math.PI/2), true), { signal })
                break
            case 'look_down':
                await bounded(() => bot.look(yaw, clamp(pitch - TURN, -Math.PI/2, Math.PI/2), true), { signal })
                break
            case 'attack':
                startDig(bot, state)
                break
        }
        await waitTicks(bot, STEP_TICKS, { signal })
    } catch (error) {
        cancelDig(bot, state)
        throw error
    } finally {
        bot.clearControlStates()
    }
}
