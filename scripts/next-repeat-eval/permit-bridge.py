"""Opt-in contract check using a trusted croakagent/gateway/auth checkout and a throwaway key."""
import json
from pathlib import Path
import sys
import time

auth = Path(sys.argv[1]).resolve(strict=True)
if not (auth / "permit_core.py").is_file():
    raise SystemExit("Expected croakagent/gateway/auth/permit_core.py")
sys.path.insert(0, str(auth))
import permit_core
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

key = Ed25519PrivateKey.generate()
print(permit_core.public_key_b64(key), flush=True)
for line in sys.stdin:
    request = permit_core.parse_request(json.loads(line))
    payload = permit_core.payload(request, time.time_ns() // 1_000_000)
    print(permit_core.sign_token(payload, key), flush=True)
