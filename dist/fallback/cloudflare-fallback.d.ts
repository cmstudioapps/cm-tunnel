/** Escopos mínimos de API Token exigidos pela feature de fallback. */
export declare const REQUIRED_TOKEN_SCOPES: string[];
export interface CloudflareFallbackCredentials {
    apiToken: string;
    accountId: string;
}
export interface FallbackResourceState {
    exists: boolean;
    /** Presente apenas quando o recurso existe. */
    detail?: unknown;
}
export interface MatchedRoute {
    id: string;
    pattern: string;
    script?: string;
}
export interface FallbackInspection {
    /** Nome usado tanto para o Pages project quanto para o Worker script. */
    resourceName: string;
    zoneId: string;
    pagesProject: FallbackResourceState;
    workerScript: FallbackResourceState;
    /** Rota com pattern === `${domain}/*`, se existir, aponte para onde apontar. */
    matchingRoute: MatchedRoute | null;
    /** true quando `matchingRoute` existe mas aponta para outro script. */
    routePointsElsewhere: boolean;
    /** URL pública do Pages, construída a partir do nome (não verificada por fetch). */
    pagesUrl: string;
}
export interface FallbackDecisions {
    createPages: boolean;
    updatePages: boolean;
    createWorker: boolean;
    updateWorker: boolean;
    createRoute: boolean;
    updateRoute: boolean;
}
export type ResourceOutcome = "created" | "reused" | "updated";
export interface FallbackSummary {
    resourceName: string;
    pagesUrl: string;
    pages: ResourceOutcome;
    worker: ResourceOutcome;
    route: ResourceOutcome;
}
export interface ApplyFallbackOptions {
    domain: string;
    /** Caminho do arquivo HTML único a publicar no Pages. */
    htmlFile: string;
    credentials: CloudflareFallbackCredentials;
    /** Status HTTP da resposta de fallback (padrão: 503). */
    status?: number;
    /** Diretório de trabalho para o `wrangler` (padrão: process.cwd()). */
    cwd?: string;
    /** Callback de log, análogo a `onLog` em `TunnelOptions`. */
    onLog?: (line: string) => void;
}
/**
 * Deriva um nome de recurso Cloudflare (Pages project e Worker script,
 * mesmo namespace permitido pois não colidem entre si) a partir do domínio.
 */
export declare function sanitizeResourceName(domain: string): string;
export declare function inspectFallback(domain: string, credentials: CloudflareFallbackCredentials): Promise<FallbackInspection>;
/**
 * Calcula as decisões de criação/atualização a partir do estado inspecionado.
 * Pura e determinística — reusada tanto pelo `--yes` da CLI quanto pelo
 * caminho 100% programático (`tunnel({ fallback })`, sem prompts possíveis).
 */
export declare function decideFallbackDecisions(inspection: FallbackInspection, update: boolean): FallbackDecisions;
export declare function prepareFallbackPagesDir(htmlFilePath: string): {
    dir: string;
    cleanup: () => void;
};
export declare function applyFallback(options: ApplyFallbackOptions, inspection: FallbackInspection, decisions: FallbackDecisions): Promise<FallbackSummary>;
