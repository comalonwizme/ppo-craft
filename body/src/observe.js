import { OBS_FIELDS, SEARCH_RADIUS } from './protocol.js'
import { clamp, yawTo, pitchTo, wrapAngle } from './geom.js'
import { cursorBlock, digCandidates, eyePos, nearestLog, validLog } from './world.js'

export function observe(bot, state) {
    const e = bot.entity
    if (!e) throw new Error('Bot has no entity')
    const obs = new Array(OBS_FIELDS.length).fill(0)
    const target = nearestLog(bot, state)
    obs[1] = 1
    if (target) {
        const d = target.center.minus(eyePos(bot))
        const relativeYaw = wrapAngle(yawTo(d.x, d.z) - e.yaw)
        const relativePitch = pitchTo(d.x, d.y, d.z) - e.pitch
        obs[0] = 1
        obs[1] = clamp(target.distance / SEARCH_RADIUS, 0, 1)
        obs[2] = Math.sin(relativeYaw)
        obs[3] = Math.cos(relativeYaw)
        obs[4] = clamp(d.y / SEARCH_RADIUS, -1, 1)
        obs[5] = clamp(relativePitch / (Math.PI / 2), -1, 1)
    }
    const looking = validLog(cursorBlock(bot), state)
    obs[6] = looking ? 1 : 0
    obs[7] = state.dig ? 1 : 0
    obs[8] = e.onGround ? 1 : 0
    obs[9] = clamp(e.pitch / (Math.PI / 2), -1, 1)
    if (obs.some(x => !Number.isFinite(x) || x < -1 || x > 1)) {
        throw new Error('Invalid observation')
    }
    return {
        obs,
        info: {
            target: target?.position ?? null,
            distance: target?.distance ?? null,
            looking: Boolean(looking),
            position: [e.position.x, e.position.y, e.position.z],
            yaw: e.yaw,
            pitch: e.pitch,
            logs_inventory: bot.inventory.items().filter(i => i.name === 'oak_log').reduce((n, i) => n + i.count, 0),
            dig_candidates: digCandidates(bot, state),
            last_dig_error: state.lastDigError
        }
    }
}
