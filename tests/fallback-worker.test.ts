import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fallbackWorkerHandler, type FallbackEnv } from "../src/fallback/worker-template.js";

const env: FallbackEnv = { FALLBACK_PAGES_URL: "https://x-fallback.pages.dev" };

describe("fallbackWorkerHandler", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("repassa a resposta da origem quando ela responde 200", async () => {
    fetchMock.mockResolvedValueOnce(new Response("hello", { status: 200 }));

    const res = await fallbackWorkerHandler.fetch(new Request("https://example.com/"), env);

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("hello");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("repassa respostas 4xx (não é 5xx)", async () => {
    fetchMock.mockResolvedValueOnce(new Response("not found", { status: 404 }));

    const res = await fallbackWorkerHandler.fetch(new Request("https://example.com/missing"), env);

    expect(res.status).toBe(404);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("devolve o fallback quando a origem responde 5xx", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response("boom", { status: 502 }))
      .mockResolvedValueOnce(new Response("<html>fallback</html>", { status: 200 }));

    const res = await fallbackWorkerHandler.fetch(new Request("https://example.com/"), env);

    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await res.text()).toBe("<html>fallback</html>");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("devolve o fallback quando o fetch da origem rejeita", async () => {
    fetchMock
      .mockRejectedValueOnce(new Error("network error"))
      .mockResolvedValueOnce(new Response("<html>fallback</html>", { status: 200 }));

    const res = await fallbackWorkerHandler.fetch(new Request("https://example.com/"), env);

    expect(res.status).toBe(503);
    expect(await res.text()).toBe("<html>fallback</html>");
  });

  it("usa FALLBACK_STATUS quando definido e válido", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response("boom", { status: 500 }))
      .mockResolvedValueOnce(new Response("<html>fallback</html>", { status: 200 }));

    const res = await fallbackWorkerHandler.fetch(new Request("https://example.com/"), {
      ...env,
      FALLBACK_STATUS: "502",
    });

    expect(res.status).toBe(502);
  });

  it("ignora FALLBACK_STATUS inválido e usa 503", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response("boom", { status: 500 }))
      .mockResolvedValueOnce(new Response("<html>fallback</html>", { status: 200 }));

    const res = await fallbackWorkerHandler.fetch(new Request("https://example.com/"), {
      ...env,
      FALLBACK_STATUS: "not-a-number",
    });

    expect(res.status).toBe(503);
  });
});
