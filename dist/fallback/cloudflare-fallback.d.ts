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
    /**
     * Caminho do arquivo HTML único, ou de uma pasta contendo `index.html` (e
     * demais assets referenciados por ele — CSS, JS, vídeo, imagens), a
     * publicar no Pages.
     */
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
 * Valida o caminho informado para o fallback: aceita um arquivo HTML único,
 * ou uma pasta (ex.: `/landing`) contendo `index.html` — nesse caso, todos os
 * outros arquivos da pasta (vídeo, CSS, JS, imagens) são publicados junto,
 * desde que referenciados pelo `index.html`.
 */
export declare function isValidFallbackPath(path: string): boolean;
/**
 * Localiza o caminho de fallback mesmo com erro de digitação. Anda segmento
 * por segmento a partir da raiz: enquanto o segmento existir literalmente,
 * segue por ele; quando não existir, procura na pasta anterior a entrada
 * mais parecida (Levenshtein, ignorando maiúsculas/minúsculas) dentro de uma
 * tolerância proporcional ao tamanho do nome. Só retorna um caminho se o
 * resultado final for válido (arquivo existente, ou pasta com `index.html`)
 * — nunca "inventa" uma pasta só porque o nome é parecido.
 */
export declare function findFallbackPathSuggestion(inputPath: string): string | undefined;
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
/**
 * Prepara o diretório a publicar no Pages. Se `sourcePath` já é uma pasta
 * (deve conter `index.html`), ela é usada diretamente — sem cópia — para que
 * todos os assets dentro dela (vídeo, CSS, JS, imagens) sejam publicados
 * junto. Se for um arquivo único, mantém o comportamento legado: copia para
 * uma pasta temporária renomeando para `index.html`.
 */
export declare function prepareFallbackPagesDir(sourcePath: string): {
    dir: string;
    cleanup: () => void;
};
export declare function applyFallback(options: ApplyFallbackOptions, inspection: FallbackInspection, decisions: FallbackDecisions): Promise<FallbackSummary>;
