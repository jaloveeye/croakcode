import { generateKeyPairSync, randomUUID, sign } from "node:crypto"
import type { Gate } from "../../next/gate"
import { base, model } from "./live-model"

// Synthetic permissions only. Model responses always come from the selected local endpoint.
export function liveGate(allowed: string[], onRequest: (messages: { role: string; content: unknown }[]) => void, maxTokens = 1536): Gate {
  const keys = generateKeyPairSync("ed25519")
  const endpoint = new URL(base.href.replace(/\/$/, "") + "/chat/completions")
  return {
    publicKey: keys.publicKey,
    async post(route, raw, _identity, _timeout, _headers, signal) {
      const body = raw as Record<string, unknown>
      if (route === "/v1/execution-permits" && allowed.includes(String(body.tool))) {
        const now = Date.now()
        const payload = { ...body, aud: "croakcode", nonce: randomUUID(), iat: now, exp: now + 30000 }
        const segment = Buffer.from(JSON.stringify(payload)).toString("base64url")
        const signature = sign(null, Buffer.from(segment), keys.privateKey).toString("base64url")
        return Response.json({ token: segment + "." + signature })
      }
      if (route !== "/v1/chat/completions") throw new Error("Unexpected route")
      onRequest(body.messages as { role: string; content: unknown }[])
      return fetch(endpoint, {
        method: "POST", redirect: "error", signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, model, max_tokens: maxTokens, temperature: 0 }),
      })
    },
  }
}
