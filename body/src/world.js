import vec3 from 'vec3'
import { REACH, SEARCH_RADIUS } from './protocol.js'
import { viewDir, isOakLog, inBounds, keyOf } from './geom.js'

const { Vec3 } = vec3
export const vec = p => new Vec3(...p)
export const coords = p => [p.x, p.y, p.z]
export const eyePos = bot => bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0)

export function cursorBlock(bot) {
    const { yaw, pitch } = bot.entity
    return bot.world.raycast(eyePos(bot), vec(viewDir(yaw, pitch)), REACH)
}

export function validLog(block, state) {
    return isOakLog(block) && inBounds(block.position, state.bounds) &&
        (!state.logKeys || state.logKeys.has(keyOf(block.position)))
}

export function nearestLog(bot, state) {
    const eye = eyePos(bot)
    // During training only inspect known arena positions within view range.
    // Their current block state is still read from Mineflayer's world cache.
    const positions = state.logs ?? bot.findBlocks({
        matching: bot.registry.blocksByName.oak_log.id,
        maxDistance: SEARCH_RADIUS,
        count: 128
    }).map(coords)
    let best = null
    for (const position of positions) {
        const p = vec(position)
        const center = p.offset(0.5, 0.5, 0.5)
        const d = center.distanceTo(eye)
        if (d > SEARCH_RADIUS || (best && d >= best.distance)) continue
        const block = bot.blockAt(p)
        if (validLog(block, state)) best = { position, distance: d, center }
    }
    return best
}

export function digCandidates(bot, state) {
    const out = []
    for (const [key, position] of state.attempted) {
        const block = bot.blockAt(vec(position))
        if (state.completed.has(key) || (block && !isOakLog(block))) out.push(position)
    }
    return out
}
