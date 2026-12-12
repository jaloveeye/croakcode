import { homedir } from "node:os"
import { join } from "node:path"

const config = Bun.JSONC.parse(await Bun.file(join(homedir(), ".config/opencode/opencode.jsonc")).text())
const selected = config.model
const [provider, ...parts] = selected.split("/")
const model = parts.join("/")
const base = new URL(config.provider[provider].options.baseURL)
const [first, second] = base.hostname.split(".").map(Number)
const local = ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname)
const tailscale = /^100\.\d+\.\d+\.\d+$/.test(base.hostname) && first === 100 && second >= 64 && second <= 127
if (!model || (!local && !tailscale) || !["http:", "https:"].includes(base.protocol) ||
    base.username || base.password || base.search || base.hash) throw new Error("Expected a local or Tailscale model endpoint")
export { base, model, selected }
