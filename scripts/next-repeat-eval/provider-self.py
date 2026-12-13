"""Check JSONC model selection without calling any model."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from run import load_provider

with TemporaryDirectory() as tmp:
    path = Path(tmp) / "opencode.jsonc"
    path.write_text('''{
      // The other provider must not reach the child.
      "model": "local/team/chat",
      "provider": {"local": {"models": {"team/chat": {}}},
                   "other": {"options": {"apiKey": "unrelated-secret"}}}
    }''')
    model, content = load_provider(path)
    assert model == "local/team/chat"
    assert json.loads(content)["enabled_providers"] == ["local"]
    assert set(json.loads(content)["provider"]) == {"local"}
    assert "unrelated-secret" not in content
    assert load_provider(path, "other/default")[0] == "other/default"
    try:
        load_provider(path, "missing/default")
    except ValueError:
        pass
    else:
        raise AssertionError("unknown provider accepted")
