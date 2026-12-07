import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = resolve(import.meta.dirname, "..");
const PYTHON = process.env.PYTHON ?? "python3";
const PACKAGE = join(ROOT, "scripts", "package-next-release.py");
const INSTALL = join(ROOT, "scripts", "install-next.sh");
const VERSION = /^export const VERSION = "([^"]+)"$/m.exec(
  readFileSync(join(ROOT, "next", "version.ts"), "utf8"),
)?.[1];
assert.ok(VERSION, "next/version.ts must export VERSION");

function run(file, args, options = {}) {
  return spawnSync(file, args, { cwd: ROOT, encoding: "utf8", ...options });
}

test("next release packages and installs without touching croakcode", () => {
  const tmp = mkdtempSync(join(tmpdir(), "croak-next-release-"));
  try {
    const binRoot = join(tmp, "bins");
    const binary = join(binRoot, "linux-x64", "bin", "croakcode-next");
    mkdirSync(join(binRoot, "linux-x64", "bin"), { recursive: true });
    writeFileSync(binary, `#!/bin/sh\nprintf '%s\\n' ${VERSION}\n`);
    chmodSync(binary, 0o755);

    const out = join(tmp, "release");
    const packaged = run(PYTHON, [PACKAGE, "--no-build", "--bin-root", binRoot, "--out-dir", out, "--notes", "test", "linux-x64"]);
    assert.equal(packaged.status, 0, packaged.stderr);
    assert.match(packaged.stdout, new RegExp(`version ${VERSION}`));

    const archive = join(out, `croakcode-next-${VERSION}-linux-x64.tar.gz`);
    const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
    assert.equal(manifest.product, "croakcode-next");
    assert.equal(manifest.latest, VERSION);
    assert.equal(manifest.files["linux-x64"].file, `croakcode-next-${VERSION}-linux-x64.tar.gz`);
    assert.match(manifest.files["linux-x64"].sha256, /^[0-9a-f]{64}$/);
    assert.ok(existsSync(archive));
    assert.match(readFileSync(join(out, "SHA256SUMS"), "utf8"), new RegExp(`croakcode-next-${VERSION.replace(/\./g, "\\.")}-linux-x64\\.tar\\.gz`));

    const home = join(tmp, "home");
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    const existing = join(home, ".local", "bin", "croakcode");
    writeFileSync(existing, "#!/bin/sh\nprintf 'existing croakcode\\n'\n");
    chmodSync(existing, 0o755);

    const env = { ...process.env, HOME: home };
    const installed = run("bash", [INSTALL, "--dir", out, "--target", "linux-x64"], { env });
    assert.equal(installed.status, 0, installed.stderr);
    assert.equal(readFileSync(existing, "utf8"), "#!/bin/sh\nprintf 'existing croakcode\\n'\n");
    assert.ok(existsSync(join(home, ".local", "share", "croakcode-next", "croakcode-next")));

    const launcher = join(home, ".local", "bin", "croakcode-next");
    const launched = run(launcher, ["--version"], { env });
    assert.equal(launched.status, 0, launched.stderr);
    assert.equal(launched.stdout.trim(), VERSION);

    writeFileSync(archive, "corrupt");
    const rejected = run("bash", [INSTALL, "--dir", out, "--target", "linux-x64"], { env });
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /SHA-256/);
    assert.equal(readFileSync(existing, "utf8"), "#!/bin/sh\nprintf 'existing croakcode\\n'\n");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("legacy release script packages next as croakcode", () => {
  const tmp = mkdtempSync(join(tmpdir(), "croak-release-"));
  try {
    const binRoot = join(tmp, "bins");
    const binary = join(binRoot, "croakcode-linux-x64", "bin", "croakcode");
    mkdirSync(join(binRoot, "croakcode-linux-x64", "bin"), { recursive: true });
    writeFileSync(binary, `#!/bin/sh\nprintf '%s\\n' ${VERSION}\n`);
    chmodSync(binary, 0o755);

    const out = join(tmp, "release");
    const packaged = run(PYTHON, [
      join(ROOT, "scripts", "package-release.py"),
      "--no-build", "--bin-root", binRoot, "--out-dir", out,
      "--minimum", "0.6.16", "--notes", "test", "linux-x64",
    ]);
    assert.equal(packaged.status, 0, packaged.stderr);
    assert.match(packaged.stdout, new RegExp(`version ${VERSION}`));

    const archive = join(out, `croakcode-${VERSION}-linux-x64.tar.gz`);
    const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
    assert.equal(manifest.product, "croakcode");
    assert.equal(manifest.latest, VERSION);
    assert.equal(manifest.minimum, "0.6.16");
    assert.equal(manifest.files["linux-x64"].file, `croakcode-${VERSION}-linux-x64.tar.gz`);
    assert.match(manifest.files["linux-x64"].sha256, /^[0-9a-f]{64}$/);
    assert.ok(existsSync(archive));
    const listing = spawnSync("tar", ["-tzf", archive], { encoding: "utf8" });
    assert.equal(listing.status, 0, listing.stderr);
    assert.match(listing.stdout, /^bin\/croakcode$/m);
    assert.match(listing.stdout, /^config\/croakcode\.jsonc$/m);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
