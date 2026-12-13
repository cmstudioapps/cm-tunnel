import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { EventEmitter } from "events";
import { Provider, TunnelResult } from "./Provider.js";
import { RateLimiter, RateLimitOptions, ClientIpConfig } from "./RateLimiter.js";
import { StaticServer, ServeOptions } from "./StaticServer.js";
import { validateCredentialsFile } from "./providers/cloudflare.js";
import type { CloudflareMode, CloudflareOptions } from "./providers/cloudflare.js";
import {
  applyFallback,
  decideFallbackDecisions,
  findFallbackPathSuggestion,
  inspectFallback,
  isValidFallbackPath,
} from "./fallback/cloudflare-fallback.js";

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
  // Fallback signature
  on(event: string | symbol, listener: (...args: any[]) => void): this;
}

/**
 * Cabeçalho confiável para o IP do cliente, conforme o provedor.
 * - Cloudflare sobrescreve `cf-connecting-ip` na borda.
 * - LocalTunnel/ngrok anexam o IP real ao final de `x-forwarded-for`.
 */
function providerClientIp(providerName: string): ClientIpConfig {
  if (providerName === "cloudflare") {
    return { header: "cf-connecting-ip", strategy: "first" };
  }
  return { header: "x-forwarded-for", strategy: "last" };
}

/**
 * Injeta o `clientIp` adequado ao provedor sem sobrescrever uma escolha
 * explícita do usuário (inclusive `false`).
 */
function withProviderClientIp(
  rateLimit: RateLimitOptions | true,
  providerName: string,
): RateLimitOptions | true {
  const clientIp = providerClientIp(providerName);
  if (rateLimit === true) {
    return { maxRequestsPerMinute: 100, clientIp };
  }
  return rateLimit.clientIp === undefined
    ? { ...rateLimit, clientIp }
    : rateLimit;
}

/**
 * Determina o modo efetivo do Cloudflare com base nas opções.
 */
function resolveCloudflareMode(cf: CloudflareOptions): CloudflareMode {
  if (cf.mode) return cf.mode;
  if (cf.token || cf.tunnelId || cf.tunnelName || cf.credentialsFile || cf.domain) {
    return "named";
  }
  return "quick";
}

/**
 * Valida as opções do Cloudflare antes de carregar o provider.
 * Erros de configuração são capturados aqui, antes do spawn do processo.
 */
function validateCloudflareOptions(options: TunnelOptions): void {
  if (options.provider?.toLowerCase() !== "cloudflare" || !options.cloudflare) {
    return;
  }

  const cf = options.cloudflare;
  const mode = resolveCloudflareMode(cf);

  if (mode === "named") {
    const hasToken = !!cf.token;
    const hasCredentials = !!cf.credentialsFile;
    const hasTunnelRef = !!(cf.tunnelId || cf.tunnelName);

    // Com token: não precisa de tunnelId/credenciais (token já contém tudo)
    if (!hasToken) {
      if (!hasTunnelRef) {
        throw new Error(
          'Cloudflare Named Tunnel requer "token" ou "tunnelId"/"tunnelName". ' +
          "Use token: process.env.CLOUDFLARE_TOKEN ou forneça tunnelId com credentialsFile."
        );
      }
      if (!hasCredentials) {
        throw new Error(
          "Cloudflare Named Tunnel sem token requer credentialsFile. " +
          "Forneça o caminho do arquivo JSON de credenciais ou use autenticação por token."
        );
      }
    }

    // Token e credenciais não devem ser usados juntos
    if (hasToken && hasCredentials) {
      throw new Error(
        "Não utilize token e credentialsFile simultaneamente. Escolha um método de autenticação."
      );
    }

    // Validar existência e formato do arquivo de credenciais quando informado
    if (hasCredentials) {
      validateCredentialsFile(cf.credentialsFile!);
    }
  }
}

/**
 * Valida e normaliza `options.fallback` antes de qualquer chamada à API da
 * Cloudflare. Fallback só é suportado com Cloudflare Named Tunnel (domain
 * configurado) — é um recurso do lado da borda (Worker + Pages), não tem
 * equivalente em quick tunnel, localtunnel ou ngrok.
 */
function validateFallbackOptions(options: TunnelOptions): FallbackOptions | undefined {
  if (!options.fallback) return undefined;

  const normalized: FallbackOptions =
    typeof options.fallback === "string" ? { html: options.fallback } : options.fallback;

  if (options.provider?.toLowerCase() !== "cloudflare") {
    throw new Error('Fallback só é suportado com provider "cloudflare".');
  }

  const cf = options.cloudflare ?? {};
  const mode = resolveCloudflareMode(cf);
  if (mode !== "named" || !cf.domain) {
    throw new Error(
      'Fallback requer Cloudflare Named Tunnel com domain configurado (cloudflare.mode: "named", cloudflare.domain: "...").',
    );
  }

  if (!isValidFallbackPath(normalized.html)) {
    // Tolera erro de digitação: procura a pasta/arquivo mais parecido antes
    // de desistir, em vez de falhar na primeira letra fora do lugar.
    const suggestion = findFallbackPathSuggestion(normalized.html);
    if (suggestion) {
      options.onLog?.(
        `Aviso: caminho de fallback "${normalized.html}" não encontrado exatamente — usando "${suggestion}" (correspondência aproximada).`,
      );
      return { ...normalized, html: suggestion };
    }
    if (!existsSync(resolve(normalized.html))) {
      throw new Error(`Arquivo de fallback não encontrado: "${normalized.html}".`);
    }
    throw new Error(`Pasta de fallback sem "index.html": "${normalized.html}".`);
  }

  return normalized;
}

export async function createTunnel(
  options: TunnelOptions,
): Promise<TunnelInstance> {
  // Com `serve`, a porta é opcional: um servidor interno é iniciado em porta aleatória.
  if (!options.serve && (!options.port || isNaN(options.port))) {
    throw new Error("Porta inválida.");
  }
  if (!options.provider) {
    throw new Error("Provider inexistente.");
  }

  // Valida opções do Cloudflare antes de tentar carregar o provider
  validateCloudflareOptions(options);
  const fallback = validateFallbackOptions(options);

  const providerName = options.provider.toLowerCase();

  // Mapa explícito de loaders: import() com variável não é resolvido por
  // bundlers/test runners (ex: Vite), além de dificultar o tree-shaking.
  const providerLoaders: Record<
    string,
    () => Promise<{ default: new (options: any) => Provider }>
  > = {
    cloudflare: () => import("./providers/cloudflare.js"),
    localtunnel: () => import("./providers/localtunnel.js"),
    ngrok: () => import("./providers/ngrok.js"),
  };

  const loadProvider = providerLoaders[providerName];
  if (!loadProvider) {
    throw new Error(`Provider inexistente: "${providerName}".`);
  }

  const ProviderClass: new (options: any) => Provider =
    (await loadProvider()).default;

  let rateLimiterInstance: RateLimiter | null = null;
  let staticServerInstance: StaticServer | null = null;
  let servedPort: number | null = null;
  
  // A porta do usuário (ou gerada pelo StaticServer) que o túnel/proxy vai mirar
  let targetPort = options.port || 3000;

  const cleanup = () => {
    rateLimiterInstance?.stop();
    staticServerInstance?.stop();
  };

  // We wrap the result in an EventEmitter to match the required API
  const emitter = new EventEmitter() as TunnelInstance;
  let started = false;

  try {
    if (options.serve) {
      staticServerInstance = new StaticServer(options.serve);
      const serveResult = await staticServerInstance.start();
      servedPort = serveResult.port;
      targetPort = serveResult.port; // O túnel ou proxy apontará para o StaticServer
    }

    if (options.rateLimit) {
      rateLimiterInstance = new RateLimiter(
        targetPort,
        withProviderClientIp(options.rateLimit, providerName),
      );
      targetPort = await rateLimiterInstance.start(); // O túnel apontará para o proxy
    }

    if (fallback) {
      // Caminho 100% programático (sem prompts possíveis): decide
      // criar/reusar/atualizar deterministicamente a partir de
      // `fallback.update`. Roda antes do provider para que qualquer falha
      // (permissão, zona não encontrada, wrangler ausente) impeça o túnel
      // de subir sem fallback, em vez de aplicar silenciosamente depois.
      const apiToken = process.env.CLOUDFLARE_API_TOKEN;
      const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
      if (!apiToken || !accountId) {
        throw new Error(
          "Fallback requer CLOUDFLARE_API_TOKEN e CLOUDFLARE_ACCOUNT_ID no ambiente " +
          "(diferentes do CLOUDFLARE_TOKEN usado para o túnel).",
        );
      }

      const domain = options.cloudflare!.domain!;
      const credentials = { apiToken, accountId };
      const inspection = await inspectFallback(domain, credentials);
      const decisions = decideFallbackDecisions(inspection, fallback.update ?? false);
      await applyFallback(
        {
          domain,
          htmlFile: fallback.html,
          status: fallback.status,
          credentials,
          onLog: options.onLog,
        },
        inspection,
        decisions,
      );
    }

    const providerInstance = new ProviderClass({ ...options, port: targetPort });

    providerInstance.on("ready", (url) => {
      // Os providers emitem "ready" antes de start() resolver. Adiamos a
      // reemissão para que listeners registrados depois do await recebam o evento.
      setImmediate(() => emitter.emit("ready", url));
    });
    providerInstance.on("close", () => {
      cleanup();
      emitter.emit("close");
    });
    providerInstance.on("error", (err) => {
      // Durante a inicialização o erro já é propagado pela rejeição de start().
      // Reemitir aqui, antes de o consumidor receber o emitter, derrubaria o
      // processo com um evento "error" sem listener.
      if (started) emitter.emit("error", err);
    });

    const result = await providerInstance.start();
    started = true;

    // Assign properties from result to the emitter instance to conform to TunnelInstance
    Object.assign(emitter, {
      provider: result.provider,
      url: result.url,
      port: options.port ?? servedPort ?? targetPort, // Porta original, do servidor interno ou do proxy
      stop: () => {
        cleanup();
        result.stop();
      },
      process: result.process,
    });

    return emitter;
  } catch (err: any) {
    // Se o provider falhar depois que serve/rateLimit subiram, eles precisam
    // ser encerrados para não deixar portas/processos órfãos.
    cleanup();
    throw new Error(`Falha ao iniciar o túnel: ${err.message}`);
  }
}
