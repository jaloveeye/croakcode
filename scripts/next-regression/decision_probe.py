import shutil
from repository import HERE, replace


def attach(root, live):
    if live not in ("guide", "control"):
        raise ValueError(live)
    bridge = root / "live-cli.ts"
    shutil.copyfile(HERE/"decision_probe.ts",root/"decision_probe.ts")
    replace(bridge,'let requests = 0','''import { decision, refocus } from "./decision_probe"
let pair: any
let requests = 0''')
    replace(bridge,'{ verified, intervention,','{ verified, pair, intervention,')
    replace(bridge,'    const started = performance.now()', '''    let shadowDecision
    const guided = ''' + str(live=="guide").lower() + '''
    const probeHere = !permit && requests === 22 && client === "next"
    const baselineBody = body
    const focused = probeHere ? refocus(baselineBody) : undefined
    if (probeHere) {
      const separate = liveGate([], () => {}, maxTokens)
      const response = await separate.post(route, guided ? baselineBody : focused,
        {sid:"fixture",rid:"fixture"},60000,undefined,AbortSignal.timeout(60000))
      if (!response.ok) throw Error("Shadow request failed")
      shadowDecision = decision(await response.text())
    }
    const started = performance.now()''')
    replace(bridge,'await gate.post(route, body, {sid: "fixture"', 'await gate.post(route, probeHere && guided ? focused : body, {sid: "fixture"')
    replace(bridge,'    if (responses && !response.ok)', '''    if (probeHere) pair = {live: guided ? "guide" : "control", request: requests,
      shadow: shadowDecision, actual: decision(data), history: requestProfile(body).history}
    if (responses && !response.ok)''')
