import { spawn } from "node:child_process"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

const [profile, url] = process.argv.slice(2)
const chrome = spawn("chromium", [
  "--headless", "--no-sandbox", "--disable-dev-shm-usage", "--no-proxy-server",
  "--disable-background-networking", "--disable-gpu", "--renderer-process-limit=2",
  "--no-first-run", "--no-default-browser-check",
  "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank",
], { stdio: ["ignore", "ignore", "inherit"] })
let socket
try {
  let port
  for (let i = 0; i < 50 && !port; i++) {
    try { [port] = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n") }
    catch { await delay(100) }
    if (chrome.exitCode !== null) throw Error("Chromium exited before remote debugging started")
  }
  if (!port) throw Error("Chromium did not start remote debugging")
  const tabs = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json()
  const tab = tabs.find(entry => entry.type === "page")
  socket = new WebSocket(tab.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true })
    socket.addEventListener("error", reject, { once: true })
  })
  const requests = new Map()
  let id = 0
  let exceptions = 0
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data)
    if (message.method === "Runtime.exceptionThrown") exceptions++
    const request = requests.get(message.id)
    if (!request) return
    requests.delete(message.id)
    if (message.error) request.reject(Error(message.error.message))
    else request.resolve(message.result)
  })
  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      requests.set(++id, { resolve, reject })
      socket.send(JSON.stringify({ id, method, params }))
    })
  }
  await send("Runtime.enable")
  const result = await send("Page.navigate", { url })
  if (result.errorText) throw Error(result.errorText)
  for (let i = 0; i < 40; i++) {
    const { result: { value } } = await send("Runtime.evaluate", {
      expression: "({url:location.href,ready:document.readyState,title:document.title,body:document.body?.innerText||''})",
      returnByValue: true,
    })
    if (value?.url === url && value.ready === "complete") {
      console.log(JSON.stringify({ ...value, exceptions }))
      break
    }
    await delay(100)
  }
} finally {
  socket?.close()
  chrome.kill()
}
