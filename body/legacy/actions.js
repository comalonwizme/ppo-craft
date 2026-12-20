import { error } from "node:console"

export const ACTIONS = [
    'noop', 'forward', 'jump_forward'
]

const STEP_TICKS = 4

export async function executeAction(bot, action){
    if (!ACTIONS.includes(action)){
        throw new Error(`Unknown action: ${action}`)
    }

    if (!bot || !bot.entity){
        throw new Error(`Bot is not spawned or disconnected`)
    }

    try{
        bot.clearControlStates();

        if(action == 'forward'){
            bot.setControlState('forward', true)
        }
        if(action == 'jump_forward'){
            bot.setControlState('forward', true)
            bot.setControlState('jump', true)
        }
        await bot.waitForTicks(STEP_TICKS);
    } finally {
        bot.clearControlStates();
    }
}