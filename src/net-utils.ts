import { createConnection, createServer } from 'node:net';

/** Retorna uma porta livre em 127.0.0.1. */
export function findFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address !== 'string') {
        const port = address.port;
        server.close(() => resolvePort(port));
        return;
      }
      server.close();
      reject(new Error('Não foi possível obter uma porta livre.'));
    });
  });
}

/** Retorna true se a porta está livre para um novo servidor. */
export function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolvePort) => {
    const server = createServer();
    server.once('error', () => resolvePort(false));
    server.once('listening', () => {
      server.close(() => resolvePort(true));
    });
    server.listen(port, '127.0.0.1');
  });
}

/** Retorna true se há algo escutando na porta. */
export function isPortInUse(port: number): Promise<boolean> {
  return new Promise((resolvePort) => {
    const socket = createConnection({ port, host: '127.0.0.1' });
    socket.once('connect', () => {
      socket.destroy();
      resolvePort(true);
    });
    socket.once('error', () => resolvePort(false));
  });
}

/**
 * Espera ativamente até que algo esteja escutando em `port`, tentando a cada
 * `intervalMs` por até `timeoutMs`. Devolve `true` assim que detectar o
 * servidor, ou `false` se o tempo esgotar sem sucesso — nunca lança por
 * timeout, quem chama decide o que fazer (abortar, avisar, etc.).
 */
export function waitForPortInUse(
  port: number,
  options: { timeoutMs?: number; intervalMs?: number; onTick?: (elapsedMs: number) => void } = {},
): Promise<boolean> {
  const timeoutMs = options.timeoutMs ?? 15000;
  const intervalMs = options.intervalMs ?? 300;
  const startedAt = Date.now();

  return new Promise((resolvePort) => {
    const tick = async () => {
      const elapsed = Date.now() - startedAt;
      if (await isPortInUse(port)) {
        resolvePort(true);
        return;
      }
      if (elapsed >= timeoutMs) {
        resolvePort(false);
        return;
      }
      options.onTick?.(elapsed);
      setTimeout(tick, intervalMs);
    };
    tick();
  });
}

/**
 * Portas comuns de servidores de desenvolvimento, na ordem de prioridade
 * em que devem aparecer quando mais de uma estiver em uso ao mesmo tempo.
 */
export const COMMON_DEV_PORTS = [
  3000, 8080, 5000, 8000, 3001, 5173, 4200, 4000, 1337, 8888,
  6006, 9000, 3333, 5001, 9229, 8081, 4321, 2368, 7000, 5050,
];

/**
 * Varre `ports` (padrão: `COMMON_DEV_PORTS`) em paralelo e devolve as que
 * têm algo escutando, na mesma ordem de `ports` e limitadas a `limit`
 * resultados. O parâmetro `ports` existe sobretudo para testes.
 */
export async function scanRunningPorts(
  limit = 5,
  ports: number[] = COMMON_DEV_PORTS,
): Promise<number[]> {
  const checks = await Promise.all(
    ports.map(async (port) => ((await isPortInUse(port)) ? port : undefined)),
  );
  return checks.filter((port): port is number => port !== undefined).slice(0, limit);
}
