"""Four-request transport probe. Never print model text, arguments, or tool outputs."""
from pathlib import Path
import sys
import product_matrix as matrix

original = matrix.setup


def setup(root, adapter):
    bridge = original(root, adapter)
    matrix.replace(bridge, 'const responses = client === "codex"', '''if (body.input) {
      for (const item of body.input.slice(-3)) {
        const text = JSON.stringify(item.output ?? "")
        const category = text.match(/bwrap|namespace|permission denied|operation not permitted|sandbox|unknown tool|unsupported tool|not found|invalid arguments|exit code 0|not available|does not exist|landlock|seccomp|failed to create|failed to launch|helper|bubblewrap|denied|unshare|userns/ig)
        console.error(item.type, item.name?.match(/^[a-z_]+$/)?.[0], category, text.length)
      }
    }
    const responses = client === "codex"''')
    matrix.replace(bridge, 'requests >= requestLimit', 'requests >= 4')
    return bridge


if __name__ == "__main__":
    matrix.setup = setup

    matrix.run(Path(sys.argv[1]), Path(sys.argv[2]), ["codex"], True, tasks=("bug",))
