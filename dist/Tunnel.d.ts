import { EventEmitter } from "events";
import { TunnelResult } from "./Provider.js";
import { RateLimitOptions } from "./RateLimiter.js";
import { ServeOptions } from "./StaticServer.js";
import type { CloudflareMode, CloudflareOptions } from "./providers/cloudflare.js";
export type { CloudflareMode, CloudflareOptions };
export interface FallbackOptions {
    /**
     * Caminho do arquivo HTML, ou de uma pasta contendo `index.html` (e demais
     * assets referenciados por ele), publicado no Cloudflare Pages.
     */
    html: string;
    /** Status HTTP da resposta de fallback (padrão: 503). */
    status?: number;
    /**
     * Reenvia o HTML e reconfigura o Worker mesmo se os recursos já
     * existirem na conta Cloudflare (padrão: false — reusa sem alterar).
     */
    update?: boolean;
}
export type FallbackOption = string | FallbackOptions;
export interface TunnelOptions {
    provider: string;
    port?: number;
    /** Subdomínio fixo (localtunnel). */
    subdomain?: string;
    /** Domínio completo já registrado (ngrok). */
    domain?: string;
    authtoken?: string;
    rateLimit?: RateLimitOptions | boolean;
    serve?: ServeOptions;
    cloudflare?: CloudflareOptions;
    /**
     * Página exibida quando a origem responde 5xx ou está fora do ar.
     * Só suportado com provider "cloudflare" em modo Named Tunnel (domain
     * configurado). Requer CLOUDFLARE_API_TOKEN/CLOUDFLARE_ACCOUNT_ID e o
     * `wrangler` instalado.
     */
    fallback?: FallbackOption;
    /** Recebe a saída bruta (sanitizada) do provedor, útil para logs ao vivo. */
    onLog?: (line: string) => void;
}
export interface TunnelInstance extends TunnelResult, EventEmitter {
    on(event: "ready", listener: (url: string) => void): this;
    on(event: "close", listener: () => void): this;
    on(event: "error", listener: (err: Error) => void): this;
    on(event: string | symbol, listener: (...args: any[]) => void): this;
}
export declare function createTunnel(options: TunnelOptions): Promise<TunnelInstance>;
