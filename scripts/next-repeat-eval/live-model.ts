import { homedir } from "node:os"
import { join } from "node:path"

const config = Bun.JSONC.parse(await Bun.file(join(homedir(), ".config/opencode/opencode.jsonc")).text())
const selected = config.model
const [provider, ...parts] = selected.split("/")
const model = parts.join("/")
const base = new URL(config.provider[provider].options.baseURL)
const [first, second] = base.hostname.split(".").map(Number)
// Only the explicitly selected OpenCode origin may receive its configured key.
const trusted = process.env.CROAK_EVAL_OPENCODE_ORIGIN === base.origin && provider === "litellm-head" &&
  base.hostname === "172.16.0.201"
const local = ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname)
const tailscale = /^100\.\d+\.\d+\.\d+$/.test(base.hostname) && first === 100 && second >= 64 && second <= 127
if (!model || (!local && !tailscale && !trusted) || !["http:", "https:"].includes(base.protocol) ||
    base.username || base.password || base.search || base.hash) throw new Error("Expected a local or Tailscale model endpoint")
export { base, model, selected }
export function inferenceHeaders(): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" }
  if (trusted) headers.Authorization = "Bearer " + config.provider[provider].options.apiKey
  return headers
}
