import { readFileSync } from 'node:fs'

const spec = JSON.parse(readFileSync(new URL('../../shared/protocol.json', import.meta.url), 'utf8'))
export const VERSION = spec.version
export const ACTIONS = Object.freeze(spec.actions)
export const OBS_FIELDS = Object.freeze(spec.observation)
export const STEP_TICKS = spec.step_ticks
export const TURN = spec.turn_degrees * Math.PI / 180
export const REACH = spec.reach
export const SEARCH_RADIUS = spec.search_radius
