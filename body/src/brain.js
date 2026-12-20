import WebSocket from 'ws'
import { randomUUID } from 'node:crypto'
import { VERSION } from './protocol.js'
import { createState, executeAction, invalidate } from './actions.js'
import { observe } from './observe.js'
import { prepareReset, awaitLocation, finishReset } from './reset-sync.js'

// One websocket owns the body at a time. No queue of stale commands survives
// a reconnect. After any failure the Python side must reset the world.
export function connectBrain(bot, slot, url) {
    let stopped = false
    let current = null
    let retryTimer
    let retryMs = 1000

    function connect() {
        if (stopped) return
        const ws = new WebSocket(url, { handshakeTimeout: 5000, maxPayload: 256 * 1024 })
        const controller = new AbortController()
        const state = createState()
        const session = randomUUID()
        const peer = { ws, controller, state, session, busy: false, hello: false, lastSeq: 0 }
        current = peer
        const live = () => !stopped && current === peer && !controller.signal.aborted
        const send = msg => {
            if (!live() || ws.readyState !== WebSocket.OPEN) throw new Error('Brain connection not open')
            ws.send(JSON.stringify(msg))
        }
        const handshakeTimer = setTimeout(() => ws.terminate(), 6000)
        ws.on('open', () => {
            try { send({ type: 'hello', version: VERSION, slot, session }) }
            catch { ws.terminate() }
        })
        ws.on('message', raw => {
            if (!live()) return
            let msg
            try { msg = JSON.parse(raw.toString()) }
            catch { ws.terminate(); return }
            if (!peer.hello) {
                if (msg?.type !== 'hello_ack' || msg.version !== VERSION || msg.session !== session) {
                    ws.terminate()
                    return
                }
                peer.hello = true
                clearTimeout(handshakeTimer)
                retryMs = 1000
                console.log(`[slot ${slot}] brain connected`)
                return
            }
            if (peer.busy || !msg || msg.version !== VERSION ||
                !Number.isSafeInteger(msg.seq) || msg.seq <= peer.lastSeq ||
                typeof msg.episode !== 'string' || !msg.episode) {
                ws.terminate()
                return
            }
            peer.lastSeq = msg.seq
            peer.busy = true
            const base = { version: VERSION, seq: msg.seq, episode: msg.episode }
            ;(async () => {
                try {
                    const signal = controller.signal
                    if (msg.type === 'prepare_reset') {
                        prepareReset(bot, state, msg.episode)
                        send({ ...base, type: 'ack' })
                        return
                    }
                    if (msg.episode !== state.episode) throw new Error('Stale episode')
                    switch (msg.type) {
                        case 'await_location':
                            await awaitLocation(bot, state, msg, signal)
                            send({ ...base, type: 'ack' })
                            break
                        case 'finish_reset':
                            await finishReset(bot, state, msg, signal)
                            send({ ...base, type: 'obs', ...observe(bot, state) })
                            break
                        case 'step':
                            if (state.phase !== 'ready') throw new Error('Reset required')
                            await executeAction(bot, state, msg.action, signal)
                            send({ ...base, type: 'obs', ...observe(bot, state) })
                            break
                        default:
                            throw new Error('Unknown message type')
                    }
                } catch (error) {
                    if (!live()) return
                    invalidate(bot, state)
                    try { send({ ...base, type: 'error', message: String(error.message ?? error) }) }
                    catch { /* socket already gone */ }
                    // Resetting the Minecraft connection on operation failure
                    // prevents a timed-out Mineflayer promise from touching a new episode.
                    try { bot.quit('Infrastructure operation failed') } catch { ws.terminate() }
                } finally {
                    peer.busy = false
                }
            })().catch(error => {
                console.error(`[slot ${slot}] unexpected request failure:`, error)
                ws.terminate()
            })
        })
        ws.on('error', error => {
            console.log(`[slot ${slot}] brain error: ${error.message}`)
            ws.terminate()
        })
        ws.once('close', () => {
            clearTimeout(handshakeTimer)
            if (current !== peer) return
            current = null
            controller.abort()
            invalidate(bot, state)
            if (stopped) return
            // If an operation is still running, discard this body instance.
            if (peer.busy) {
                try { bot.quit('Brain disconnected during operation'); return }
                catch (error) { console.error(error.message); return }
            }
            console.log(`[slot ${slot}] brain disconnected; retry in ${retryMs} ms`)
            retryTimer = setTimeout(connect, retryMs)
            retryMs = Math.min(retryMs * 2, 10000)
        })
    }

    connect()
    return function stop() {
        stopped = true
        clearTimeout(retryTimer)
        if (current) {
            current.controller.abort()
            invalidate(bot, current.state)
            current.ws.terminate()
        }
    }
}
