"""Adapt Responses text and tool calls only in the offline Codex comparison."""
import shutil
from repository import replace,HERE


def attach(root,bridge):
    replace(bridge,'resolve(codexBin!) + ":/usr/local/bin/codex:ro"',
            'resolve(codexBin!) + ":/usr/local/bin/codex:ro", "-v", resolve(codexBin!, "../../codex-resources/bwrap") + ":/usr/local/bin/bwrap:ro"')
    replace(bridge,'"--pids-limit", "160"','"--tmpfs", "/home/node:rw,exec,nosuid,nodev,size=64m,uid=1000,gid=1000", "--pids-limit", "160"')
    replace(root/"run.py",'"CODEX_HOME": str(out / "data")','"CODEX_HOME": "/home/node"')
    replace(root/"run.py",'"--ephemeral",','"--ephemeral", "-c", \x27web_search="disabled"\x27,')
    shutil.copyfile(HERE/"matrix_responses.ts",root/"matrix_responses.ts")
    replace(bridge,'import { liveGate }','import { chatRequest, responseEvents } from "./matrix_responses"\nimport { liveGate }')
    src=bridge.read_text()
    start=src.index('    if (responses) requests++')
    end=src.index('    if (responses && !response.ok)',start)
    bridge.write_text(src[:start]+'''    const response = await gate.post(responses ? "/v1/chat/completions" : route,
      responses ? chatRequest(body) : body, {sid:"fixture",rid:"fixture"},60000,undefined,AbortSignal.timeout(90000))
    const data = await response.text()
'''+src[end:])
    replace(bridge,'type: response.headers.get("content-type"), data}', '''type: response.headers.get("content-type"),
      data: responses && response.ok ? responseEvents(data,body.tools??[],requests) : data}''')
