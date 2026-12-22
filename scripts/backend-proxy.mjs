#!/usr/bin/env node
/**
 * Backend-only ingress proxy.
 *
 * Used by docker/entrypoint-backend.sh in the split-image deployment
 * (backend-final), which runs agent-server + automation with no local
 * frontend to serve. Unlike scripts/static-server.mjs it has no --dir, no
 * static-file middleware, and no SPA fallback: every request is proxied.
 *
 * Routes are matched by longest prefix first (reusing createRouter from
 * proxy-utils.mjs, the same router static-server.mjs uses), and anything that
 * matches no explicit --route falls through to --agent-server-url. This is
 * how a deployment-supplied extra route (e.g. the bundled editor under
 * /vscode) coexists with "everything else -> agent-server" without a special
 * case: it is just another prefix the router matches before the default.
 *
 * Usage:
 *   node scripts/backend-proxy.mjs \
 *     --port 8000 --host :: \
 *     --agent-server-url http://127.0.0.1:18000 \
 *     --route "/api/automation=http://127.0.0.1:18001" \
 *     --route "/vscode=http://127.0.0.1:8001"
 */

import { createServer } from "node:http";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { DEFAULT_BIND_HOST, isForeignLoopbackRequest } from "./bind-host.mjs";
import {
  createProxyHandlers,
  createRouter,
  isServerInfoRequest,
  matchesPathPrefix,
  proxyServerInfoRequest,
} from "./proxy-utils.mjs";

export function parseArgs(argv = process.argv.slice(2)) {
  const config = {
    port: 8000,
    host: DEFAULT_BIND_HOST,
    agentServerUrl: null,
    routes: {},
    noReferrerPrefixes: [],
    runtimeServicesInfo: null,
  };

  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    switch (flag) {
      case "-p":
      case "--port":
        config.port = Number.parseInt(argv[++i], 10);
        break;
      case "-H":
      case "--host":
        config.host = argv[++i];
        break;
      case "--agent-server-url":
        config.agentServerUrl = argv[++i];
        break;
      case "-r":
      case "--route": {
        const value = argv[++i];
        const eq = value.indexOf("=");
        if (eq < 0) {
          throw new Error(`Invalid --route (expected /prefix=url): ${value}`);
        }
        const prefix = value.slice(0, eq);
        const url = value.slice(eq + 1);
        if (!prefix.startsWith("/")) {
          throw new Error(`--route prefix must start with '/': ${prefix}`);
        }
        config.routes[prefix] = url;
        break;
      }
      case "--runtime-services-info":
        config.runtimeServicesInfo = argv[++i] || null;
        break;
      case "--no-referrer-prefix": {
        const prefix = argv[++i];
        if (!prefix || !prefix.startsWith("/")) {
          throw new Error(
            `--no-referrer-prefix value must start with '/': ${prefix ?? "(empty)"}`,
          );
        }
        config.noReferrerPrefixes.push(prefix);
        break;
      }
      case "-h":
      case "--help":
        showHelp();
        process.exit(0);
      default:
        throw new Error(`Unknown flag: ${flag}`);
    }
  }

  if (!config.agentServerUrl) {
    throw new Error("--agent-server-url is required");
  }

  return config;
}

function showHelp() {
  console.log(`
Backend-only ingress proxy (no static files, no SPA fallback).

USAGE:
  node scripts/backend-proxy.mjs [options]

OPTIONS:
  -p, --port  <port>           Port to bind (default: 8000)
  -H, --host  <host>           Hostname to bind (default: 127.0.0.1 loopback)
  --agent-server-url <url>     Default backend: every request that matches no
                               --route is proxied here (required)
  -r, --route <prefix=url>     Proxy <prefix> (and subpaths) to <url> instead
                               of --agent-server-url; may be repeated.
                               WebSockets supported.
  --no-referrer-prefix <p>     Send "Referrer-Policy: no-referrer" on proxied
                               responses under <p>. For upstreams whose URL
                               carries a credential in the query string.
  --runtime-services-info <json>
                               Append a JSON description of the local runtime
                               services to proxied /server_info responses as
                               runtime_services, same as static-server.mjs, so
                               a frontend on a different origin still sees
                               this container's automation/agent-server URLs.
  -h, --help                   Show this help
`);
}

export function startBackendProxy(config) {
  const host = config.host || DEFAULT_BIND_HOST;
  const route = createRouter(config.routes, config.agentServerUrl);
  const proxy = createProxyHandlers({ label: `backend-proxy:${config.port}` });
  const noReferrerPrefixes = config.noReferrerPrefixes ?? [];

  const uninstallDiagnostics = proxy.installDiagnostics();

  const server = createServer((req, res) => {
    if (isForeignLoopbackRequest(req, host)) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }
    const url = req.url ?? "/";
    if (noReferrerPrefixes.some((prefix) => matchesPathPrefix(url, prefix))) {
      res.setHeader("Referrer-Policy", "no-referrer");
    }
    const backend = route(url);
    if (
      config.runtimeServicesInfo &&
      isServerInfoRequest(req) &&
      (req.method === "GET" || req.method === "HEAD")
    ) {
      proxyServerInfoRequest(req, res, backend, config.runtimeServicesInfo);
      return;
    }
    proxy.proxyHttp(req, res, backend);
  });

  server.on("upgrade", (req, socket, head) => {
    if (isForeignLoopbackRequest(req, host, { upgrade: true })) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    proxy.proxyWebSocket(req, socket, head, route(req.url ?? "/"));
  });
  server.on("close", uninstallDiagnostics);

  return new Promise((resolveListen) => {
    server.listen(config.port, host, () => {
      console.log("");
      console.log(`Backend proxy listening on http://${host}:${config.port}/`);
      console.log(`  * (default) -> ${config.agentServerUrl}`);
      const sortedRoutes = Object.entries(config.routes).sort(
        ([a], [b]) => b.length - a.length,
      );
      for (const [prefix, backend] of sortedRoutes) {
        console.log(`  ${prefix} -> ${backend}`);
      }
      console.log("");
      resolveListen(server);
    });
  });
}

const isMainModule =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  try {
    const config = parseArgs();
    await startBackendProxy(config);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
