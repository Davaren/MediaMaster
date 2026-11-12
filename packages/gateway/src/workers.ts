import type { Supervisor } from "./supervisor.js";

export class WorkerClient {
  constructor(private supervisor: Supervisor) {}

  catalogue(pathname: string, init: RequestInit = {}): Promise<Response> {
    return this.call(this.supervisor.state.cataloguePort, pathname, init);
  }

  ai(pathname: string, init: RequestInit = {}): Promise<Response> {
    return this.call(this.supervisor.state.aiPort, pathname, init);
  }

  private call(port: number, pathname: string, init: RequestInit): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("x-internal-token", this.supervisor.state.token);
    if (init.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    return fetch(`http://127.0.0.1:${port}${pathname}`, { ...init, headers });
  }
}
