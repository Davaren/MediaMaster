import type { Supervisor } from "./supervisor.js";

export class WorkerClient {
  constructor(private supervisor: Supervisor) {}

  catalogue(pathname: string, init: RequestInit = {}): Promise<Response> {
    return this.call(this.supervisor.state.cataloguePort, pathname, init);
  }

  ai(pathname: string, init: RequestInit = {}): Promise<Response> {
    return this.call(this.supervisor.state.aiPort, pathname, init);
  }

  private async call(port: number, pathname: string, init: RequestInit): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("x-internal-token", this.supervisor.state.token);
    if (init.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    const url = `http://127.0.0.1:${port}${pathname}`;
    const who = port === this.supervisor.state.cataloguePort ? "catalogue" : "ai";
    let last: unknown;
    // fetch throws before a response when the socket is reset (keep-alive race or
    // the worker is restarting). The request was not applied, so retry every method.
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return await fetch(url, { ...init, headers });
      } catch (e) {
        last = e;
        const code = causeCode(e);
        const retryable =
          code === "ECONNREFUSED" ||
          code === "ECONNRESET" ||
          code === "EPIPE" ||
          code === "ECONNABORTED" ||
          code === "UND_ERR_SOCKET";
        if (!retryable || attempt === 4) break;
        await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
      }
    }
    const code = causeCode(last);
    const detail = code && code !== "fetch failed" ? ` (${code})` : "";
    throw new Error(`${who} worker is unreachable${detail}`);
  }
}

function causeCode(e: unknown): string | undefined {
  if (!e || typeof e !== "object") return undefined;
  const cause = (e as { cause?: { code?: string; message?: string; errors?: unknown[] } }).cause;
  if (!cause) return undefined;
  if (cause.code) return cause.code;
  const nested = cause.errors?.find((item) => item && typeof item === "object" && "code" in item) as
    | { code?: string }
    | undefined;
  return nested?.code || cause.message;
}
