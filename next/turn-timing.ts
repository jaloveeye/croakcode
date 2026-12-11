const TURN_PHASES = ["requesting", "reasoning", "responding", "tool-call", "tool", "permission", "question", "compacting"] as const
export type TurnPhase = typeof TURN_PHASES[number]

export function isTurnPhase(value: unknown): value is TurnPhase {
  return typeof value === "string" && (TURN_PHASES as readonly string[]).includes(value)
}

export const TURN_OUTCOMES = ["completed", "tool_round_limit", "cancelled", "timeout", "error"] as const
export type TurnOutcome = typeof TURN_OUTCOMES[number]

export function isTurnOutcome(value: unknown): value is TurnOutcome {
  return typeof value === "string" && (TURN_OUTCOMES as readonly string[]).includes(value)
}

export type TurnActivity = {
  activity: "idle" | "busy"
  phase?: TurnPhase
  phaseDetail?: string
  turnStartedAt?: number
  turnElapsedMs?: number
  turnOutcome?: TurnOutcome
}

export function formatElapsed(ms: number): string {
  const elapsed = Math.max(0, Math.floor(ms))
  const hours = Math.floor(elapsed / 3_600_000)
  const minutes = Math.floor(elapsed / 60_000) % 60
  const seconds = Math.floor(elapsed / 1000) % 60
  const clock = `${String(seconds).padStart(2, "0")}.${String(elapsed % 1000).padStart(3, "0")}s`
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${clock}` : `${minutes}:${clock}`
}
