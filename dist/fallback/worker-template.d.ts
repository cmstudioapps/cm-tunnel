/**
 * Fonte do Worker de fallback: tenta a origem e, em 5xx ou falha de fetch,
 * devolve o HTML publicado no Cloudflare Pages (buscado em tempo de
 * requisição via `env.FALLBACK_PAGES_URL`, nunca embutido no deploy do
 * Worker — republicar no Pages é suficiente para atualizar a página).
 *
 * Este arquivo mantém DUAS representações da mesma lógica, sincronizadas
 * manualmente:
 * - `fallbackWorkerHandler`: TypeScript, usado diretamente pelos testes.
 * - `WORKER_SCRIPT_SOURCE`: a fonte JS literal enviada ao Cloudflare no
 *   upload do Worker (roda sob o runtime do Workers, não sob Node/tsc).
 * Qualquer mudança de comportamento precisa ser replicada nos dois.
 */
export interface FallbackEnv {
    FALLBACK_PAGES_URL: string;
    FALLBACK_STATUS?: string;
}
export declare const fallbackWorkerHandler: {
    fetch(request: Request, env: FallbackEnv): Promise<Response>;
};
export declare const WORKER_SCRIPT_SOURCE = "function resolveStatus(env) {\n  const parsed = Number(env.FALLBACK_STATUS);\n  return Number.isInteger(parsed) && parsed >= 100 && parsed <= 599 ? parsed : 503;\n}\n\nasync function fallbackResponse(env) {\n  const pagesResponse = await fetch(env.FALLBACK_PAGES_URL);\n  const html = await pagesResponse.text();\n  return new Response(html, {\n    status: resolveStatus(env),\n    headers: {\n      \"content-type\": \"text/html; charset=utf-8\",\n      \"cache-control\": \"no-store\",\n    },\n  });\n}\n\nexport default {\n  async fetch(request, env) {\n    let originResponse;\n    try {\n      originResponse = await fetch(request);\n    } catch (err) {\n      return fallbackResponse(env);\n    }\n    if (originResponse.status >= 500) {\n      return fallbackResponse(env);\n    }\n    return originResponse;\n  },\n};\n";
