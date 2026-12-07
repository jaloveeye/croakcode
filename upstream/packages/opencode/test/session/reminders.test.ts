import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { AppFileSystem } from "@croakcode/core/filesystem"
import { Agent } from "@/agent/agent"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { MessageV2 } from "@/session/message-v2"
import { SessionReminders } from "@/session/reminders"
import { Session } from "@/session/session"
import { MessageID, SessionID } from "@/session/schema"
import BUILD_SWITCH from "@/session/prompt/build-switch.txt"
import { testEffect } from "../lib/effect"

const it = testEffect(
  Layer.mergeAll(
    AppFileSystem.defaultLayer,
    RuntimeFlags.layer({ experimentalPlanMode: false }),
    Session.defaultLayer,
  ),
)

function messages() {
  const sessionID = SessionID.make("ses_reminders_test")
  const user = {
    id: MessageID.ascending(),
    role: "user",
    sessionID,
    agent: "dev-main",
    time: { created: Date.now() },
  }
  const assistant = { id: MessageID.ascending(), role: "assistant", sessionID, agent: "plan" }
  return {
    session: { id: sessionID } as Session.Info,
    list: [
      { info: user, parts: [] },
      { info: assistant, parts: [] },
    ] as unknown as MessageV2.WithParts[],
  }
}

describe("session.reminders (legacy plan mode)", () => {
  // croakcode hides build and defaults to dev-main. The switch reminder used
  // to require the literal build agent, so dev-main never received it after a
  // plan turn even though it is the implementation agent.
  it.instance(
    "injects the build switch reminder for a non-plan agent after a plan turn",
    () =>
      Effect.gen(function* () {
        const input = messages()
        const result = yield* SessionReminders.apply({
          messages: input.list,
          agent: { name: "dev-main" } as Agent.Info,
          session: input.session,
        })
        const last = result.findLast((message) => message.info.role === "user")
        const text = last?.parts.flatMap((part) => (part.type === "text" ? [part.text] : []))
        expect(text).toContain(BUILD_SWITCH)
      }),
  )

  it.instance(
    "does not inject the build switch reminder while the agent is still plan",
    () =>
      Effect.gen(function* () {
        const input = messages()
        const result = yield* SessionReminders.apply({
          messages: input.list,
          agent: { name: "plan" } as Agent.Info,
          session: input.session,
        })
        const last = result.findLast((message) => message.info.role === "user")
        const text = last?.parts.flatMap((part) => (part.type === "text" ? [part.text] : []))
        expect(text).not.toContain(BUILD_SWITCH)
      }),
  )
})
