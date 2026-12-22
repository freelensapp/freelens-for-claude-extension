/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  encodeSseEvent,
  isEffortLevel,
  isNamespaceView,
  isPermissionMode,
  SSE_HEARTBEAT,
  type StatusResponse,
} from "../../common/protocol";
import { isClusterFrameOrigin } from "./frame-origin";

import type { SessionManager } from "../claude/session-manager";

/** Heartbeat interval for open SSE streams. */
const HEARTBEAT_MS = 15_000;

export interface BridgeServerDeps {
  token: string;
  sessionManager: SessionManager;
  /** Produce the current status; `refresh` re-runs Claude Code detection. */
  getStatus: (refresh: boolean) => Promise<StatusResponse>;
}

/**
 * Whether the request carries the expected bearer token. Both sides are hashed
 * first, so that `timingSafeEqual` compares buffers of one length and the time
 * it takes tells nothing about the header, its length included.
 */
export function isAuthorized(req: IncomingMessage, token: string): boolean {
  const header = req.headers.authorization;
  if (!token || typeof header !== "string") return false;
  const expected = createHash("sha256").update(`Bearer ${token}`).digest();
  const actual = createHash("sha256").update(header).digest();
  return timingSafeEqual(actual, expected);
}

/**
 * Allow the request's origin for CORS. Only called for a cluster frame
 * origin; any other gets no CORS header, so the browser keeps the response
 * from the page.
 */
function applyCors(res: ServerResponse, origin: string): void {
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.setHeader("Vary", "Origin");
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  return JSON.parse(raw);
}

/** Match `/clusters/:id/<suffix>` and return the decoded id, or null. */
function matchCluster(pathname: string, suffix: string): string | null {
  const match = pathname.match(new RegExp(`^/clusters/([^/]+)/${suffix}$`));
  return match ? decodeURIComponent(match[1]) : null;
}

/**
 * The local HTTP bridge between the renderer chat UI and the main-process
 * Claude Agent SDK. Plain `node:http`, bound to `127.0.0.1` on an ephemeral
 * port, guarded by a per-launch bearer token.
 */
export class BridgeServer {
  private readonly server: Server;
  private port = 0;

  constructor(private readonly deps: BridgeServerDeps) {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((error) => {
        if (!res.headersSent) sendJson(res, 500, { error: String(error) });
        else res.end();
      });
    });
  }

  async start(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", () => {
        this.server.off("error", reject);
        resolve();
      });
    });
    const address = this.server.address();
    if (address && typeof address === "object") this.port = address.port;
    return this.port;
  }

  getPort(): number {
    return this.port;
  }

  /**
   * Stop listening and drop every open connection. `close()` alone waits for
   * them, and an event stream stays open for as long as its frame does, so
   * `onDeactivate` would never return and the host would keep the IPC handler
   * that the next activation registers again.
   */
  async stop(): Promise<void> {
    const closed = new Promise<void>((resolve) => this.server.close(() => resolve()));
    this.server.closeAllConnections();
    await closed;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // The client calls `127.0.0.1:<port>`. Any other Host is a request that
    // reached the socket under another name, as a DNS rebinding page does.
    if (req.headers.host !== `127.0.0.1:${this.port}`) {
      sendJson(res, 403, { error: "Forbidden host" });
      return;
    }

    // A browser sends an Origin with every cross-origin request; only the
    // cluster frames get one through. A request without it is not from a page
    // and still has to carry the token.
    const origin = req.headers.origin;
    if (origin !== undefined) {
      if (!isClusterFrameOrigin(origin)) {
        sendJson(res, 403, { error: "Forbidden origin" });
        return;
      }
      applyCors(res, origin);
    }

    // The preflight carries no token; it is answered for a cluster frame only.
    if (req.method === "OPTIONS") {
      res.writeHead(origin === undefined ? 403 : 204);
      res.end();
      return;
    }

    if (!isAuthorized(req, this.deps.token)) {
      sendJson(res, 401, { error: "Unauthorized" });
      return;
    }

    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const { pathname } = url;

    if (req.method === "GET" && pathname === "/status") {
      const refresh = url.searchParams.get("refresh") === "1";
      sendJson(res, 200, await this.deps.getStatus(refresh));
      return;
    }

    const eventsId = matchCluster(pathname, "events");
    if (req.method === "GET" && eventsId) {
      this.handleEvents(req, res, eventsId);
      return;
    }

    const usageId = matchCluster(pathname, "usage");
    if (req.method === "GET" && usageId) {
      sendJson(res, 200, await this.deps.sessionManager.getClusterUsage(usageId));
      return;
    }

    const contextId = matchCluster(pathname, "context");
    if (req.method === "GET" && contextId) {
      sendJson(res, 200, await this.deps.sessionManager.getClusterContext(contextId));
      return;
    }

    const modelsId = matchCluster(pathname, "models");
    if (req.method === "GET" && modelsId) {
      sendJson(res, 200, await this.deps.sessionManager.getClusterModels(modelsId));
      return;
    }

    const messagesId = matchCluster(pathname, "messages");
    if (req.method === "POST" && messagesId) {
      const body = (await readJsonBody(req)) as { text?: unknown };
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text) {
        sendJson(res, 400, { error: "Missing message text" });
        return;
      }
      await this.deps.sessionManager.sendMessage(messagesId, text);
      sendJson(res, 202, { accepted: true });
      return;
    }

    const interruptId = matchCluster(pathname, "interrupt");
    if (req.method === "POST" && interruptId) {
      await this.deps.sessionManager.interrupt(interruptId);
      sendJson(res, 202, { accepted: true });
      return;
    }

    const sessionId = matchCluster(pathname, "session");
    if (req.method === "DELETE" && sessionId) {
      await this.deps.sessionManager.dispose(sessionId);
      sendJson(res, 200, { disposed: true });
      return;
    }

    const modeId = matchCluster(pathname, "permission-mode");
    if (req.method === "POST" && modeId) {
      const body = (await readJsonBody(req)) as { mode?: unknown };
      if (!isPermissionMode(body.mode)) {
        sendJson(res, 400, { error: "Invalid permission mode" });
        return;
      }
      if (!this.deps.sessionManager.setPermissionMode(modeId, body.mode)) {
        sendJson(res, 403, { error: "This permission mode is turned off in the preferences" });
        return;
      }
      sendJson(res, 200, { mode: body.mode });
      return;
    }

    const modelId = matchCluster(pathname, "model");
    if (req.method === "POST" && modelId) {
      const body = (await readJsonBody(req)) as { model?: unknown };
      const model = body.model;
      // Validated loosely: the picker now sources its options live from the
      // SDK (see GET .../models), so any non-empty string may be a valid
      // choice — the SDK itself rejects an unknown model when the turn runs.
      if (model !== null && (typeof model !== "string" || !model.trim())) {
        sendJson(res, 400, { error: "Invalid model" });
        return;
      }
      this.deps.sessionManager.setModel(modelId, model ?? undefined);
      sendJson(res, 200, { model });
      return;
    }

    const effortId = matchCluster(pathname, "effort");
    if (req.method === "POST" && effortId) {
      const body = (await readJsonBody(req)) as { effort?: unknown };
      const effort = body.effort;
      if (effort !== null && !isEffortLevel(effort)) {
        sendJson(res, 400, { error: "Invalid effort" });
        return;
      }
      this.deps.sessionManager.setEffort(effortId, effort ?? undefined);
      sendJson(res, 200, { effort });
      return;
    }

    const remoteId = matchCluster(pathname, "remote-control");
    if (req.method === "POST" && remoteId) {
      const body = (await readJsonBody(req)) as { enabled?: unknown };
      if (typeof body.enabled !== "boolean") {
        sendJson(res, 400, { error: "Invalid value of enabled" });
        return;
      }
      sendJson(res, 200, await this.deps.sessionManager.setRemoteControl(remoteId, body.enabled));
      return;
    }

    const namespacesId = matchCluster(pathname, "namespaces");
    if (req.method === "POST" && namespacesId) {
      const view = await readJsonBody(req);
      if (!isNamespaceView(view)) {
        sendJson(res, 400, { error: "Invalid namespaces" });
        return;
      }
      this.deps.sessionManager.setNamespaceView(namespacesId, view);
      sendJson(res, 200, {});
      return;
    }

    const retryId = matchCluster(pathname, "retry");
    if (req.method === "POST" && retryId) {
      const result = await this.deps.sessionManager.retry(retryId);
      if (result === "nothing_to_retry") {
        sendJson(res, 409, { error: "Nothing to retry" });
        return;
      }
      sendJson(res, 202, { accepted: true });
      return;
    }

    const permissionMatch = pathname.match(/^\/permissions\/([^/]+)$/);
    if (req.method === "POST" && permissionMatch) {
      const requestId = decodeURIComponent(permissionMatch[1]);
      const body = (await readJsonBody(req)) as { behavior?: unknown };
      if (body.behavior !== "allow" && body.behavior !== "deny") {
        sendJson(res, 400, { error: "Invalid behavior" });
        return;
      }
      const result = this.deps.sessionManager.resolvePermission(requestId, body.behavior);
      if (result === "not_found") {
        sendJson(res, 404, { error: "Unknown permission request" });
        return;
      }
      if (result === "already_resolved") {
        sendJson(res, 409, { error: "Permission request already resolved" });
        return;
      }
      sendJson(res, 200, { resolved: true });
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  }

  private handleEvents(req: IncomingMessage, res: ServerResponse, clusterId: string): void {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    });
    res.write(SSE_HEARTBEAT);

    const unsubscribe = this.deps.sessionManager.subscribe(clusterId, (event) => {
      res.write(encodeSseEvent(event));
    });

    const heartbeat = setInterval(() => {
      res.write(SSE_HEARTBEAT);
    }, HEARTBEAT_MS);

    const cleanup = () => {
      clearInterval(heartbeat);
      unsubscribe();
    };
    req.on("close", cleanup);
    res.on("close", cleanup);
  }
}
