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

function resolveStatus(env: FallbackEnv): number {
  const parsed = Number(env.FALLBACK_STATUS);
  return Number.isInteger(parsed) && parsed >= 100 && parsed <= 599 ? parsed : 503;
}

async function fallbackResponse(env: FallbackEnv): Promise<Response> {
  const pagesResponse = await fetch(env.FALLBACK_PAGES_URL);
  const html = await pagesResponse.text();
  return new Response(html, {
    status: resolveStatus(env),
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export const fallbackWorkerHandler = {
  async fetch(request: Request, env: FallbackEnv): Promise<Response> {
    let originResponse: Response;
    try {
      originResponse = await fetch(request);
    } catch {
      return fallbackResponse(env);
    }
    if (originResponse.status >= 500) {
      return fallbackResponse(env);
    }
    return originResponse;
  },
};

export const WORKER_SCRIPT_SOURCE = `function resolveStatus(env) {
  const parsed = Number(env.FALLBACK_STATUS);
  return Number.isInteger(parsed) && parsed >= 100 && parsed <= 599 ? parsed : 503;
}

async function fallbackResponse(env) {
  const pagesResponse = await fetch(env.FALLBACK_PAGES_URL);
  const html = await pagesResponse.text();
  return new Response(html, {
    status: resolveStatus(env),
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export default {
  async fetch(request, env) {
    let originResponse;
    try {
      originResponse = await fetch(request);
    } catch (err) {
      return fallbackResponse(env);
    }
    if (originResponse.status >= 500) {
      return fallbackResponse(env);
    }
    return originResponse;
  },
};
`;
