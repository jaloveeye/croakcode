// Run from the host for OpenCode or pipe the configuration to an isolated Linux DSH container.
import { base, model } from "./live-model"
import fixture from "./repair.json"

const client = Bun.argv[2]
if (!["opencode", "dsh"].includes(client)) throw new Error("Choose opencode or dsh")
const data = JSON.stringify({ client, fixture, model, url: base.href })
if (client === "dsh") {
  // Only this synthetic task and the keyless route are passed to Docker.
  console.log(data)
} else {
  const proc = Bun.spawn(["python3", "-B", import.meta.dir + "/repair-client.py"], {
    stdin: new Blob([data]), stdout: "inherit", stderr: "inherit",
    env: { PATH: process.env.PATH },
  })
  process.exitCode = await proc.exited
}
