import { describe, it, expect, afterEach } from "vitest";
import { createServer, type Server } from "node:net";
import { findFreePort, scanRunningPorts, waitForPortInUse } from "../src/net-utils.js";

const serversToClose: Server[] = [];

async function listenOnFreePort(): Promise<number> {
  const port = await findFreePort();
  const server = createServer();
  await new Promise<void>((resolveListen) => server.listen(port, "127.0.0.1", resolveListen));
  serversToClose.push(server);
  return port;
}

afterEach(async () => {
  await Promise.all(
    serversToClose.splice(0).map((server) => new Promise<void>((r) => server.close(() => r()))),
  );
});

describe("scanRunningPorts", () => {
  it("devolve só as portas com algo escutando, na ordem da lista recebida", async () => {
    const busyA = await listenOnFreePort();
    const free = await findFreePort();
    const busyB = await listenOnFreePort();

    const running = await scanRunningPorts(5, [busyA, free, busyB]);

    expect(running).toEqual([busyA, busyB]);
  });

  it("respeita o limite mesmo com mais portas em uso", async () => {
    const busy = [await listenOnFreePort(), await listenOnFreePort(), await listenOnFreePort()];

    const running = await scanRunningPorts(2, busy);

    expect(running).toEqual(busy.slice(0, 2));
  });

  it("nenhuma porta testada em uso: devolve lista vazia", async () => {
    const free = [await findFreePort(), await findFreePort(), await findFreePort()];

    const running = await scanRunningPorts(5, free);

    expect(running).toEqual([]);
  });
});

describe("waitForPortInUse", () => {
  it("porta já em uso: resolve true quase imediatamente", async () => {
    const port = await listenOnFreePort();

    const start = Date.now();
    const result = await waitForPortInUse(port, { timeoutMs: 5000, intervalMs: 50 });

    expect(result).toBe(true);
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it("porta livre o tempo todo: desiste depois do timeout e resolve false", async () => {
    const port = await findFreePort();

    const start = Date.now();
    const result = await waitForPortInUse(port, { timeoutMs: 300, intervalMs: 50 });

    expect(result).toBe(false);
    expect(Date.now() - start).toBeGreaterThanOrEqual(300);
  });

  it("servidor sobe depois de um tempo: detecta assim que começa a escutar", async () => {
    const port = await findFreePort();
    const waitPromise = waitForPortInUse(port, { timeoutMs: 5000, intervalMs: 30 });

    setTimeout(async () => {
      const server = createServer();
      await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
      serversToClose.push(server);
    }, 150);

    const result = await waitPromise;
    expect(result).toBe(true);
  });

  it("chama onTick a cada tentativa enquanto a porta não sobe", async () => {
    const port = await findFreePort();
    const ticks: number[] = [];

    await waitForPortInUse(port, { timeoutMs: 200, intervalMs: 40, onTick: (elapsed) => ticks.push(elapsed) });

    expect(ticks.length).toBeGreaterThan(0);
  });
});
