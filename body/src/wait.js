// A single owner of each temporary listener and timer. No uncancelled Promise.race.
export function waitTicks(bot, ticks, { signal, timeoutMs = 2000 } = {}) {
    if (!Number.isInteger(ticks) || ticks < 1) throw new RangeError('ticks must be positive')
    return new Promise((resolve, reject) => {
        let remaining = ticks
        let settled = false
        let timer
        const finish = (error) => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            bot.off('physicsTick', onTick)
            bot.off('end', onEnd)
            signal?.removeEventListener('abort', onAbort)
            if (error) reject(error)
            else resolve()
        }
        const onTick = () => { if (--remaining === 0) finish() }
        const onEnd = reason => finish(new Error(`Minecraft disconnected: ${reason ?? 'unknown'}`))
        const onAbort = () => finish(new Error('Operation cancelled'))
        if (signal?.aborted) return onAbort()
        bot.on('physicsTick', onTick)
        bot.once('end', onEnd)
        signal?.addEventListener('abort', onAbort, { once: true })
        timer = setTimeout(() => finish(new Error(`Physics tick timeout (${timeoutMs} ms)`)), timeoutMs)
    })
}

// Polling for concrete reset postconditions, with a monotonic deadline.
export async function waitUntil(bot, predicate, { signal, timeoutMs = 8000 } = {}) {
    const deadline = performance.now() + timeoutMs
    for (;;) {
        if (signal?.aborted) throw new Error('Operation cancelled')
        if (predicate()) return
        const left = deadline - performance.now()
        if (left <= 0) throw new Error('Reset postcondition timeout')
        await waitTicks(bot, 1, { signal, timeoutMs: Math.min(left, 2000) })
    }
}

// For Mineflayer operations that return promises; session cancellation rejects
// the caller. A failed operation invalidates the session instead of retrying it.
export function bounded(operation, { signal, timeoutMs = 2000 } = {}) {
    return new Promise((resolve, reject) => {
        let timer
        let settled = false
        const finish = (error, value) => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            signal?.removeEventListener('abort', onAbort)
            if (error) reject(error)
            else resolve(value)
        }
        const onAbort = () => finish(new Error('Operation cancelled'))
        if (signal?.aborted) return onAbort()
        signal?.addEventListener('abort', onAbort, { once: true })
        timer = setTimeout(() => finish(new Error('Mineflayer operation timed out')), timeoutMs)
        Promise.resolve().then(() => {
            if (signal?.aborted) throw new Error('Operation cancelled')
            return operation()
        }).then(value => finish(null, value), error => finish(error))
    })
}
