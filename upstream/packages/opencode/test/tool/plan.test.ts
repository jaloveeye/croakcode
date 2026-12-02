import { afterEach, describe, expect } from "bun:test"
import { Effect, Fiber, Layer, Queue } from "effect"
import { Agent } from "../../src/agent/agent"
import { Bus } from "../../src/bus"
import { Provider } from "../../src/provider/provider"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { Question } from "../../src/question"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { Session } from "@/session/session"
import { PlanExitTool } from "../../src/tool/plan"
import { Truncate } from "@/tool/truncate"
import { CrossSpawnSpawner } from "@croakcode/core/cross-spawn-spawner"
import { disposeAllInstances } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const ref = {
  providerID: ProviderID.make("test"),
  modelID: ModelID.make("test-model"),
}

const it = testEffect(
  Layer.mergeAll(
    Agent.defaultLayer,
    Provider.defaultLayer,
    Question.layer.pipe(Layer.provideMerge(Bus.layer)),
    Session.defaultLayer,
    CrossSpawnSpawner.defaultLayer,
    Truncate.defaultLayer,
  ),
)

afterEach(async () => {
  await disposeAllInstances()
})

const pending = Effect.fn("PlanToolTest.pending")(function* (question: Question.Interface) {
  const bus = yield* Bus.Service
  const asked = yield* Queue.unbounded<void>()
  const off = yield* bus.subscribeCallback(Question.Event.Asked, () => Queue.offerUnsafe(asked, undefined))
  yield* Effect.addFinalizer(() => Effect.sync(off))

  for (;;) {
    const item = (yield* question.list())[0]
    if (item) return item
    yield* Queue.take(asked).pipe(Effect.timeout("2 seconds"))
  }
})

const seed = Effect.fn("PlanToolTest.seed")(function* () {
  const session = yield* Session.Service
  const chat = yield* session.create({ title: "Plan", agent: "plan" })
  const user = yield* session.updateMessage({
    id: MessageID.ascending(),
    role: "user",
    sessionID: chat.id,
    agent: "plan",
    model: ref,
    time: { created: Date.now() },
  })
  yield* session.updatePart({
    id: PartID.ascending(),
    messageID: user.id,
    sessionID: chat.id,
    type: "text",
    text: "plan it",
  })
  return chat
})

function ctx(sessionID: SessionID) {
  return {
    sessionID,
    messageID: MessageID.ascending(),
    callID: "plan-call",
    agent: "plan",
    abort: AbortSignal.any([]),
    messages: [],
    metadata: () => Effect.void,
    ask: () => Effect.void,
  }
}

describe("tool.plan_exit", () => {
  // croakcode hides the built-in build agent and sets default_agent to
  // dev-main. A hardcoded switch to "build" made the TUI refuse the hidden
  // agent and stay on plan, so the next turn could not edit again.
  it.instance(
    "switches to the configured default agent instead of the hidden built-in build",
    () =>
      Effect.gen(function* () {
        const session = yield* Session.Service
        const question = yield* Question.Service
        const chat = yield* seed()
        const info = yield* PlanExitTool
        const tool = yield* info.init()

        const fiber = yield* tool.execute({}, ctx(chat.id)).pipe(Effect.forkScoped)
        const item = yield* pending(question)
        yield* question.reply({ requestID: item.id, answers: [["Yes"]] })
        const result = yield* Fiber.join(fiber)

        const messages = yield* session.messages({ sessionID: chat.id })
        const lastUser = messages.findLast((message) => message.info.role === "user")
        if (lastUser?.info.role !== "user") return yield* Effect.die(new Error("missing approval message"))
        expect(lastUser.info.agent).toBe("dev-main")
        expect(result.title).toBe("Switching to dev-main agent")
        expect(result.output).toContain("dev-main")
      }),
    {
      config: {
        default_agent: "dev-main",
        agent: {
          build: { hidden: true },
          "dev-main": { description: "Main development agent", mode: "primary" },
        },
      },
    },
  )
})
