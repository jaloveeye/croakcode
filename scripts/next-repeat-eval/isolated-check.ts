// No generated code, model credentials or Docker socket are mounted on the host's behalf.
export function check(files: Record<string, unknown>, mode: "judge" | "tests" | "parser" | "workload") {
  const proc = Bun.spawnSync([
    "docker", "run", "--rm", "-i", "--network", "none", "--read-only",
    "--tmpfs", "/tmp:rw,nosuid,nodev,size=32m", "--user", "65534:65534",
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--pids-limit", "48",
    "--memory", "256m", "--cpus", "1",
    ...["workload.py", "workload_grade.py", "judge.py", "run.py", "isolated-check.py", "parser_task.py", "parser_grade.py", "summarize.py"].flatMap(name =>
      ["-v", import.meta.dir + "/" + name + ":/eval/" + name + ":ro"]),
    process.env.CROAK_EVAL_IMAGE || "croak-next-test:rg", "timeout", "45", "python3", "-B", "/eval/isolated-check.py", mode,
  ], { stdin: Buffer.from(JSON.stringify(files)) })
  if (proc.exitCode !== 0) throw new Error(proc.stderr.toString().slice(-500))
  return JSON.parse(proc.stdout.toString())
}
