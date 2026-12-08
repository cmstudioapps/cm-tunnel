import { type Plan } from './cli-utils.js';
export declare const CONFIG_FILE = ".cm-tunnel.json";
/** Carrega `.env` do diretório atual (com fallback para Node < 20.12). */
export declare function loadDotEnv(): void;
export declare function loadConfig(): Plan | null;
export declare function saveConfig(plan: Plan): void;
export declare function saveTokenToEnv(token: string): void;
/**
 * Salva as credenciais usadas pela feature de fallback (Pages/Worker).
 * Distintas de CLOUDFLARE_TOKEN: são um API Token geral da Cloudflare, não
 * o token de execução do túnel.
 */
export declare function saveFallbackCredsToEnv(apiToken: string, accountId: string): void;
