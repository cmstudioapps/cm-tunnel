import { describe, it, expect, afterEach } from "vitest";
import { createServer, type Server } from "node:net";
import { findFreePort, scanRunningPorts } from "../src/net-utils.js";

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
