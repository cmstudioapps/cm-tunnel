/** Retorna uma porta livre em 127.0.0.1. */
export declare function findFreePort(): Promise<number>;
/** Retorna true se a porta está livre para um novo servidor. */
export declare function isPortFree(port: number): Promise<boolean>;
/** Retorna true se há algo escutando na porta. */
export declare function isPortInUse(port: number): Promise<boolean>;
/**
 * Espera ativamente até que algo esteja escutando em `port`, tentando a cada
 * `intervalMs` por até `timeoutMs`. Devolve `true` assim que detectar o
 * servidor, ou `false` se o tempo esgotar sem sucesso — nunca lança por
 * timeout, quem chama decide o que fazer (abortar, avisar, etc.).
 */
export declare function waitForPortInUse(port: number, options?: {
    timeoutMs?: number;
    intervalMs?: number;
    onTick?: (elapsedMs: number) => void;
}): Promise<boolean>;
/**
 * Portas comuns de servidores de desenvolvimento, na ordem de prioridade
 * em que devem aparecer quando mais de uma estiver em uso ao mesmo tempo.
 */
export declare const COMMON_DEV_PORTS: number[];
/**
 * Varre `ports` (padrão: `COMMON_DEV_PORTS`) em paralelo e devolve as que
 * têm algo escutando, na mesma ordem de `ports` e limitadas a `limit`
 * resultados. O parâmetro `ports` existe sobretudo para testes.
 */
export declare function scanRunningPorts(limit?: number, ports?: number[]): Promise<number[]>;
