// Mineflayer convention: yaw=0 -> north (-Z); positive yaw -> west (-X).
// Positive pitch looks up. Verify cardinal directions in the manual smoke test.
export const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x))
export const wrapAngle = a => ((a + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI
export const yawTo = (dx, dz) => Math.atan2(-dx, -dz)
export const pitchTo = (dx, dy, dz) => Math.atan2(dy, Math.hypot(dx, dz))

export function viewDir(yaw, pitch) {
    const cp = Math.cos(pitch)
    return [-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp]
}

export const keyOf = p => Array.isArray(p) ? p.join(',') : [p.x, p.y, p.z].join(',')
export const isOakLog = block => block?.name === 'oak_log'
export const inBounds = (p, b) => !b ||
    (p.x >= b.x1 && p.x <= b.x2 && p.z >= b.z1 && p.z <= b.z2 && p.y >= b.y && p.y <= b.top)
