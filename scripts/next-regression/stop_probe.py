"""Offline CLI probe. No tool call is supplied, so the requested edit is always missing."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from threading import Thread
from types import SimpleNamespace

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"next-repeat-eval"))
from run import run_pair, SOURCE
from summarize import next_session, read_events, codex_session, dsh_session, opencode_session


class Fixture(BaseHTTPRequestHandler):
    def log_message(self,*args):
        pass

    def do_GET(self):
        if self.path != "/v1/croak/models":
            return self.send_error(404)
        self.send_response(200)
        self.send_header("Content-Type","application/json")
        self.end_headers()
        self.wfile.write(json.dumps({"models":[dict(id="croak",display="fixture",levels=["none","low"],
            default="none",limits=dict(context=65536,output=1536))]}).encode())

    def do_POST(self):
        self.rfile.read(int(self.headers.get("Content-Length",0)))
        self.server.calls += 1
        if self.server.mode == "limit":
            self.send_response(400)
            self.send_header("Content-Type","application/json")
            self.end_headers()
            self.wfile.write(b'{"error":{"message":"Model request limit","code":"eval_request_limit"}}')
            return
        text = "RESULT=" + self.server.mode
        self.send_response(200)
        self.send_header("Content-Type","text/event-stream")
        self.end_headers()
        if self.path == "/v1/responses":
            item = dict(type="message",id="msg_1",role="assistant",status="completed",
                        content=[dict(type="output_text",text=text,annotations=[])])
            for name,fields in [
                ("response.created",dict(response=dict(id="resp_1",status="in_progress"))),
                ("response.output_item.added",dict(output_index=0,item={**item,"content":[],"status":"in_progress"})),
                ("response.output_text.delta",dict(output_index=0,content_index=0,item_id="msg_1",delta=text)),
                ("response.output_item.done",dict(output_index=0,item=item)),
                ("response.completed",dict(response=dict(id="resp_1",status="completed",output=[item]))),
            ]:
                self.wfile.write(("event: "+name+"\ndata: "+json.dumps(dict(type=name,**fields))+"\n\n").encode())
        elif self.path == "/v1/chat/completions":
            for delta,finish in [(dict(role="assistant",content=text),None),({},"stop")]:
                msg = dict(id="chatcmpl-test",object="chat.completion.chunk",model="fixture-chat",
                           choices=[dict(index=0,delta=delta,finish_reason=finish)])
                self.wfile.write(("data: "+json.dumps(msg)+"\n\n").encode())
            self.wfile.write(b"data: [DONE]\n\n")
        else:
            raise ValueError(self.path)


def probe(client,mode):
    with TemporaryDirectory() as tmp, ThreadingHTTPServer(("127.0.0.1",0),Fixture) as server:
        root = Path(tmp)
        server.mode,server.calls = mode,0
        url = f"http://127.0.0.1:{server.server_port}/v1"
        os.environ.update(HOME=tmp,FIXTURE_API_KEY="dummy",OPENCODE_DISABLE_AUTOUPDATE="true")
        if client == "next":
            origin=url[:-3]
            os.environ.update(CROAK_CONFIG_DIR=tmp,CROAK_AUTH_URL=origin,LITELLM_BASE_URL=origin)
            expiry=(datetime.now(timezone.utc)+timedelta(hours=1)).isoformat()
            (root/"session.json").write_text(json.dumps(dict(access_token="dummy",auth_url=origin,
                user=dict(username="fixture"),access_expires_at=expiry,session_expires_at=expiry,
                execution_permits=dict(required=True,public_key="AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
                                       url=origin+"/v1/execution-permits"))))
        patch = root/"patch.json"
        route = dict(api="openai-completions",apiKeyEnv="FIXTURE_API_KEY",baseURL=url,
                     models=[dict(id="fixture-chat",contextWindow=65536,maxTokens=2048)])
        patch.write_text(json.dumps([dict(id="llm-pi-ai",config=dict(providers=dict(fixture=route))),
                                     dict(id="agent-default-model",config=dict(provider="fixture",model="fixture-chat"))]))
        provider = json.dumps(dict(provider=dict(fixture=dict(npm="@ai-sdk/openai-compatible",
            options=dict(apiKey="dummy",baseURL=url),models={"fixture-chat":{}})),enabled_providers=["fixture"]))
        args = SimpleNamespace(output=root,scenario="missing-edit",experiments=False,timeout=25,
                               next="/eval/croakcode",codex_url=url,dsh="dsh",dsh_tmpdir="/native",dsh_key_env="FIXTURE_API_KEY",dsh_patch=patch,
                               opencode="opencode",opencode_model="fixture/fixture-chat",
                               prompt="Change the heading in README.md to Verified summary. End with RESULT=PASS or RESULT=FAIL.")
        Thread(target=server.serve_forever,daemon=True).start()
        try:
            run_pair(args,client,1,provider)
        finally:
            server.shutdown()
        out=root/(client+"-1")
        report=json.loads((out/"run.json").read_text())
        events=read_events(out/"events.jsonl")
        metrics=dict(next=next_session,codex=codex_session,dsh=dsh_session,opencode=opencode_session)[client](out,events)
        if not server.calls or report["timeout"] or (mode!="limit" and not metrics["answer"]):
            raise ValueError((server.calls,report["exit"],(out/"stderr.log").read_text()[-350:],str(events[-2:])[:380]))
        unchanged=(out/"project/README.md").read_text()==SOURCE["README.md"]
        print("PROBE",json.dumps(dict(client=client,mode=mode,requests=server.calls,exit=report["exit"],
              errors=sum(e["type"] in ("error","model_error","turn.failed") for e in events),answer=metrics["answer"],outcome=metrics["outcome"],unchanged=unchanged,tools=metrics["tools"])))


if __name__=="__main__":
    for mode in ("PASS","FAIL","limit"):
        probe(sys.argv[1],mode)
