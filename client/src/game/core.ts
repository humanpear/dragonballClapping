export {
  ACTIONS,
  ACTION_COST,
  TURN_TIMING_RULES,
  TOUCH_DEBOUNCE_MS,
  applyActionEnergy,
  canAffordAction,
  confirmActionByEnergy,
  decideCpuAction,
  getBeatDurationForTurn,
  getCpuCandidateActions,
  getEnabledActionsByEnergy,
  isAction,
  resolveTurnOutcome,
  type Action,
  type TurnOutcome
} from "../../../shared/game.js";
