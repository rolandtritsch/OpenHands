#!/usr/bin/env node
/**
 * Local Docker build helper.
 *
 * Reads version pins from config/defaults.json and invokes `docker build`
 * with the correct --build-arg values so developers never need to remember
 * (or hardcode) version strings.
 *
 * docker/Dockerfile has two independently buildable final stages:
 * backend-final (Agent Server + Automation) and frontend-final (the static
 * Canvas build). By default this script builds both, one `docker build`
 * invocation per target, each with its own tag suffix (-backend / -frontend).
 * Pass --target to build only one.
 *
 * Usage:
 *   node scripts/docker-build.mjs                      # both targets
 *   node scripts/docker-build.mjs --target backend      # backend-final only
 *   node scripts/docker-build.mjs --target frontend     # frontend-final only
 *   node scripts/docker-build.mjs --tag my-tag          # custom base tag
 *   node scripts/docker-build.mjs -- --no-cache         # extra docker args
 */
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(__dirname, "..");

const config = JSON.parse(
  readFileSync(join(projectRoot, "config", "defaults.json"), "utf-8"),
);

const agentServerImage = `${config.images.agentServer}:${config.versions.agentServer}-python`;
const agentServerVersion = config.versions.agentServer;
const automationVersion = config.versions.automation;
const canvasBasePath = config.paths.canvasBasePath;

const TARGETS = {
  backend: "backend-final",
  frontend: "frontend-final",
};

// Parse CLI: --tag <name>, --target backend|frontend, and everything after
// -- is passed to docker build.
let tag = "agent-canvas:local";
let requestedTargets = Object.keys(TARGETS); // both, by default
const extraArgs = [];
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--tag" && i + 1 < args.length) {
    tag = args[++i];
  } else if (args[i] === "--target" && i + 1 < args.length) {
    const value = args[++i];
    if (!TARGETS[value]) {
      console.error(
        `Unknown --target "${value}". Expected one of: ${Object.keys(TARGETS).join(", ")}`,
      );
      process.exit(1);
    }
    requestedTargets = [value];
  } else if (args[i] === "--") {
    extraArgs.push(...args.slice(i + 1));
    break;
  } else {
    extraArgs.push(args[i]);
  }
}

console.log(`Agent Server image      : ${agentServerImage}`);
console.log(`Automation version      : ${automationVersion}`);
console.log(`Canvas base path        : ${canvasBasePath}`);
console.log(`Targets                 : ${requestedTargets.join(", ")}`);

for (const target of requestedTargets) {
  const dockerTarget = TARGETS[target];
  // Always suffix by target, even for a single `--target` run: this script
  // may be invoked once per target (e.g. by CI, or two separate terminal
  // runs), and an unsuffixed tag would let the second invocation silently
  // overwrite the first image under the same tag.
  const targetTag = `${tag}-${target}`;

  const cmd = [
    "docker",
    "build",
    "-f",
    "docker/Dockerfile",
    "--target",
    dockerTarget,
    "--build-arg",
    `AGENT_SERVER_IMAGE=${agentServerImage}`,
    "--build-arg",
    `AGENT_SERVER_VERSION=${agentServerVersion}`,
    "--build-arg",
    `AUTOMATION_VERSION=${automationVersion}`,
    "--build-arg",
    `VITE_BASE_PATH=${canvasBasePath}`,
    "-t",
    targetTag,
    ...extraArgs,
    ".",
  ];

  console.log(`\nBuilding ${dockerTarget} -> ${targetTag}`);
  console.log(`$ ${cmd.join(" ")}\n`);

  try {
    execFileSync(cmd[0], cmd.slice(1), {
      cwd: projectRoot,
      stdio: "inherit",
    });
  } catch (err) {
    process.exit(err.status || 1);
  }
}
