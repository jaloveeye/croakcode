"""Replay recorded read windows through the candidate, then probe its real notice."""
import json
import os
import shutil
import sys
from pathlib import Path

from history_pair import configure as configure_history
from product_matrix import run
from repository import HERE, replace

TRACE = HERE / "../../next/regression-1214/locations/comparison.json"


def sequence(mode):
    trace = json.loads(TRACE.read_text())[0]["trace"]
    reads = [(s["start"], s["end"]) for t in trace for s in t["previous"]
             if s.get("file") == "tui.ts" and s.get("start")]
    if len(reads) < 12 or reads[-12:] != reads[-4:] * 3:
        raise ValueError("Expected recorded four-read sequence repeated three times")
    prefix = reads[:-12]
    if mode == "compact":
        prefix = [span for span in prefix if any(span[0] <= n <= span[1] for n in (1212, 3989))]
    return prefix + reads[-8:]


def configure(root, mode):
    configure_history(root, "hangul")
    prefix = sequence(mode)
    conditions = ["control", "notice"]
    if os.getenv("REPLAY_RANGES", "1") == "1":
        conditions.append("ranges")
    order = conditions + conditions[::-1]
    for name in ("decision_probe.ts", "repeat_replay.ts"):
        shutil.copyfile(HERE / name, root / name)
    bridge = root / "live-cli.ts"
    replace(bridge, "let requests = 0", f'''import {{ replayResponse, withoutRepeatNotice }} from "./repeat_replay"
import {{ decision }} from "./decision_probe"
const prefix = {json.dumps(prefix)} as [number, number][]
let replayed = 0
let notices = 0
let probes: unknown
let followups = 0
let requests = 0''')
    replace(bridge, "{ verified, intervention,", "{ probes, verified, intervention,")
    replace(bridge, "    const started = performance.now()", '''    if (!permit) {
      if (probes) {
        if (++followups > 3) throw Error("Unexpected requests after the replay completed")
        child.stdin.write(JSON.stringify({status:200, type:"text/event-stream",
          data:replayResponse(replayed+1+followups)}) + "\\n")
        continue
      }
      if (hints.includes("반복 탐색 안내")) notices++
      if (replayed < prefix.length) {
        if (notices) throw Error("Repeat notice arrived before scheduled probe")
        const [offset, end] = prefix[replayed++]!
        const data = replayResponse(replayed, {filePath:"tui.ts", offset, limit:end-offset+1})
        child.stdin.write(JSON.stringify({status:200, type:"text/event-stream", data}) + "\\n")
        continue
      }
      if (notices !== 1 || !hints.includes("반복 탐색 안내")) throw Error("Expected the candidate to issue its own repeat notice")
      const control = withoutRepeatNotice(body)
      const lastMessage = body.messages.at(-1)
      const ranges = prefix.slice(-4).map(([start,end]) => "tui.ts " + start + "–" + end + "행")
      const evidence = {...body, messages:[...body.messages.slice(0,-1),{
        ...lastMessage,content:lastMessage.content + "\\n\\n방금 반복해 읽은 구간: " + ranges.join(", "),
      }]}
      const outputs = []
      for (const condition of ''' + json.dumps(order) + ''') {
        const response = await gate.post(route, condition === "control" ? control : condition === "notice" ? body : evidence,
          {sid:"fixture",rid:"fixture"},60000,undefined,AbortSignal.timeout(60000))
        if (!response.ok) throw Error("Replay inference HTTP " + response.status)
        outputs.push({condition,...decision(await response.text())})
      }
      probes = {replayed, notices, history:requestProfile(control).history, settings:requestProfile({
        ...control, temperature:0, max_tokens:maxTokens,
      }).settings, enableThinking, outputs}
      child.stdin.write(JSON.stringify({status:200, type:"text/event-stream",
        data:replayResponse(replayed+1)}) + "\\n")
      continue
    }
    const started = performance.now()''')


if __name__ == "__main__":
    binary, out = map(Path, sys.argv[1:])
    out.mkdir(mode=0o700)
    os.environ["CROAK_EVAL_IMAGE"] = "node:22-bookworm"
    for mode in ("recorded", "compact"):
        run(binary, out/mode, ["next"], True, lambda root: configure(root, mode), ["hangul"])
