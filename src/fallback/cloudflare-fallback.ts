import { spawn, spawnSync } from "child_process";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse, resolve, sep } from "node:path";
import { sanitizeOutput } from "../secrets-util.js";
import { WORKER_SCRIPT_SOURCE } from "./worker-template.js";

const CF_API_BASE = "https://api.cloudflare.com/client/v4";

/** Escopos mínimos de API Token exigidos pela feature de fallback. */
export const REQUIRED_TOKEN_SCOPES = [
  "Account > Cloudflare Pages: Edit",
  "Account > Workers Scripts: Edit",
  "Zone > Workers Routes: Edit",
  "Zone > Zone: Read",
];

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
export function isValidFallbackPath(path: string): boolean {
  const resolved = resolve(path);
  if (!existsSync(resolved)) return false;
  if (statSync(resolved).isDirectory()) {
    return existsSync(join(resolved, "index.html"));
  }
  return true;
}

/** Distância de edição (Levenshtein) entre duas strings. */
function levenshteinDistance(a: string, b: string): number {
  const dist: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = 0; i <= a.length; i++) dist[i][0] = i;
  for (let j = 0; j <= b.length; j++) dist[0][j] = j;

  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dist[i][j] = Math.min(
        dist[i - 1][j] + 1,
        dist[i][j - 1] + 1,
        dist[i - 1][j - 1] + cost,
      );
    }
  }
  return dist[a.length][b.length];
}

/** Tolerância a erro de digitação proporcional ao tamanho do nome buscado. */
function typoTolerance(name: string): number {
  return Math.max(1, Math.ceil(name.length / 3));
}

/** Entrada de `dir` mais parecida com `target` (case-insensitive), dentro da tolerância. */
function closestDirEntry(dir: string, target: string): string | undefined {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return undefined;
  }

  const targetLower = target.toLowerCase();
  let best: { name: string; distance: number } | undefined;
  for (const name of entries) {
    const distance = levenshteinDistance(name.toLowerCase(), targetLower);
    if (!best || distance < best.distance || (distance === best.distance && name < best.name)) {
      best = { name, distance };
    }
  }

  if (!best || best.distance > typoTolerance(target)) return undefined;
  return best.name;
}

/**
 * Localiza o caminho de fallback mesmo com erro de digitação. Anda segmento
 * por segmento a partir da raiz: enquanto o segmento existir literalmente,
 * segue por ele; quando não existir, procura na pasta anterior a entrada
 * mais parecida (Levenshtein, ignorando maiúsculas/minúsculas) dentro de uma
 * tolerância proporcional ao tamanho do nome. Só retorna um caminho se o
 * resultado final for válido (arquivo existente, ou pasta com `index.html`)
 * — nunca "inventa" uma pasta só porque o nome é parecido.
 */
export function findFallbackPathSuggestion(inputPath: string): string | undefined {
  const resolved = resolve(inputPath);
  if (isValidFallbackPath(resolved)) return resolved;

  const { root } = parse(resolved);
  const segments = resolved.slice(root.length).split(sep).filter(Boolean);

  let current = root;
  for (const segment of segments) {
    const direct = join(current, segment);
    if (existsSync(direct)) {
      current = direct;
      continue;
    }
    if (!existsSync(current) || !statSync(current).isDirectory()) return undefined;
    const match = closestDirEntry(current, segment);
    if (!match) return undefined;
    current = join(current, match);
  }

  return isValidFallbackPath(current) ? current : undefined;
}

/**
 * Deriva um nome de recurso Cloudflare (Pages project e Worker script,
 * mesmo namespace permitido pois não colidem entre si) a partir do domínio.
 */
export function sanitizeResourceName(domain: string): string {
  const SUFFIX = "-fallback";
  const MAX_LEN = 58;
  let base = domain
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const maxBaseLen = MAX_LEN - SUFFIX.length;
  if (base.length > maxBaseLen) {
    base = base.slice(0, maxBaseLen).replace(/-+$/g, "");
  }
  if (!base) base = "fallback-site";
  return `${base}${SUFFIX}`;
}

async function cfRequest(
  path: string,
  apiToken: string,
  init: RequestInit = {},
): Promise<{ status: number; body: any }> {
  let res: Response;
  try {
    res = await fetch(`${CF_API_BASE}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${apiToken}`,
        ...(init.headers as Record<string, string> | undefined),
      },
    });
  } catch (err: any) {
    throw new Error(
      sanitizeOutput(`Falha ao conectar à API da Cloudflare: ${err.message}`, apiToken),
    );
  }

  const text = await res.text();
  let body: any;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { status: res.status, body };
}

function cfErrorMessage(status: number, body: any): string {
  const detail = typeof body === "object" ? body?.errors?.[0]?.message : undefined;
  if (status === 403 || status === 401) {
    return (
      `Permissão insuficiente na API da Cloudflare (status ${status})${detail ? `: ${detail}` : "."} ` +
      `Verifique se o CLOUDFLARE_API_TOKEN tem os escopos: ${REQUIRED_TOKEN_SCOPES.join(", ")}.`
    );
  }
  return `Erro na API da Cloudflare (status ${status})${detail ? `: ${detail}` : "."}`;
}

async function cfAssertOk(
  path: string,
  apiToken: string,
  init?: RequestInit,
): Promise<any> {
  const { status, body } = await cfRequest(path, apiToken, init);
  if (status < 200 || status >= 300) {
    throw new Error(sanitizeOutput(cfErrorMessage(status, body), apiToken));
  }
  return body;
}

async function cfCheckExists(
  path: string,
  apiToken: string,
): Promise<FallbackResourceState> {
  const { status, body } = await cfRequest(path, apiToken);
  if (status === 404) return { exists: false };
  if (status < 200 || status >= 300) {
    throw new Error(sanitizeOutput(cfErrorMessage(status, body), apiToken));
  }
  return { exists: true, detail: body?.result };
}

interface CfZone {
  id: string;
  name: string;
}

/**
 * Resolve a zona Cloudflare do domínio listando todas as zonas da conta e
 * escolhendo o `zone.name` mais longo que seja igual ou sufixo do domínio.
 * Evita heurísticas de TLD composto (ex.: ".com.br") ao usar a lista real
 * de zonas em vez de adivinhar o domínio registrável.
 */
async function resolveZone(domain: string, apiToken: string): Promise<CfZone> {
  const candidates: CfZone[] = [];
  let page = 1;
  const perPage = 50;

  while (true) {
    const body = await cfAssertOk(`/zones?page=${page}&per_page=${perPage}`, apiToken);
    const zones: CfZone[] = body?.result ?? [];
    for (const zone of zones) {
      if (domain === zone.name || domain.endsWith(`.${zone.name}`)) {
        candidates.push(zone);
      }
    }
    const totalPages = body?.result_info?.total_pages ?? page;
    if (page >= totalPages || zones.length === 0) break;
    page += 1;
  }

  if (candidates.length === 0) {
    throw new Error(
      `Nenhuma zona Cloudflare encontrada para "${domain}". Confirme que o domínio está ativo ` +
      "na conta associada a CLOUDFLARE_ACCOUNT_ID.",
    );
  }

  candidates.sort((a, b) => b.name.length - a.name.length);
  return candidates[0];
}

async function findMatchingRoute(
  zoneId: string,
  domain: string,
  apiToken: string,
): Promise<MatchedRoute | null> {
  const body = await cfAssertOk(`/zones/${zoneId}/workers/routes`, apiToken);
  const routes: MatchedRoute[] = body?.result ?? [];
  const pattern = `${domain}/*`;
  return routes.find((route) => route.pattern === pattern) ?? null;
}

export async function inspectFallback(
  domain: string,
  credentials: CloudflareFallbackCredentials,
): Promise<FallbackInspection> {
  const resourceName = sanitizeResourceName(domain);
  const { apiToken, accountId } = credentials;
  const zone = await resolveZone(domain, apiToken);

  const [pagesProject, workerScript, matchingRoute] = await Promise.all([
    cfCheckExists(`/accounts/${accountId}/pages/projects/${resourceName}`, apiToken),
    cfCheckExists(`/accounts/${accountId}/workers/scripts/${resourceName}`, apiToken),
    findMatchingRoute(zone.id, domain, apiToken),
  ]);

  const routePointsElsewhere = !!matchingRoute && matchingRoute.script !== resourceName;

  return {
    resourceName,
    zoneId: zone.id,
    pagesProject,
    workerScript,
    matchingRoute,
    routePointsElsewhere,
    pagesUrl: `https://${resourceName}.pages.dev`,
  };
}

/**
 * Calcula as decisões de criação/atualização a partir do estado inspecionado.
 * Pura e determinística — reusada tanto pelo `--yes` da CLI quanto pelo
 * caminho 100% programático (`tunnel({ fallback })`, sem prompts possíveis).
 */
export function decideFallbackDecisions(
  inspection: FallbackInspection,
  update: boolean,
): FallbackDecisions {
  const pagesExists = inspection.pagesProject.exists;
  const workerExists = inspection.workerScript.exists;
  return {
    createPages: !pagesExists,
    updatePages: pagesExists && update,
    createWorker: !workerExists,
    updateWorker: workerExists && update,
    createRoute: !inspection.matchingRoute,
    // Repontar a rota é uma correção estrutural, não "conteúdo a preservar" —
    // aplicada independentemente de `update`.
    updateRoute: !!inspection.matchingRoute && inspection.routePointsElsewhere,
  };
}

/**
 * Prepara o diretório a publicar no Pages. Se `sourcePath` já é uma pasta
 * (deve conter `index.html`), ela é usada diretamente — sem cópia — para que
 * todos os assets dentro dela (vídeo, CSS, JS, imagens) sejam publicados
 * junto. Se for um arquivo único, mantém o comportamento legado: copia para
 * uma pasta temporária renomeando para `index.html`.
 */
export function prepareFallbackPagesDir(sourcePath: string): {
  dir: string;
  cleanup: () => void;
} {
  const resolved = resolve(sourcePath);
  if (statSync(resolved).isDirectory()) {
    return { dir: resolved, cleanup: () => {} };
  }

  const dir = mkdtempSync(join(tmpdir(), "cm-tunnel-fallback-"));
  copyFileSync(resolved, join(dir, "index.html"));
  return {
    dir,
    cleanup: () => {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Best-effort: diretório temporário, sem impacto se a limpeza falhar.
      }
    },
  };
}

function checkWranglerPresence(): void {
  const check = spawnSync("wrangler", ["--version"], { stdio: "ignore" });
  if (check.error) {
    throw new Error(
      'wrangler não encontrado no PATH. Instale com "npm install -g wrangler" ou veja ' +
      "https://developers.cloudflare.com/workers/wrangler/install-and-update/",
    );
  }
}

function runWrangler(
  args: string[],
  opts: {
    cwd?: string;
    credentials: CloudflareFallbackCredentials;
    onLog?: (line: string) => void;
  },
): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn("wrangler", args, {
      cwd: opts.cwd,
      env: {
        ...process.env,
        CLOUDFLARE_API_TOKEN: opts.credentials.apiToken,
        CLOUDFLARE_ACCOUNT_ID: opts.credentials.accountId,
      },
    });

    let lastOutput = "";
    const handleOutput = (data: Buffer) => {
      const text = sanitizeOutput(data.toString(), opts.credentials.apiToken);
      opts.onLog?.(text);
      lastOutput = (lastOutput + text).slice(-4000);
    };
    child.stdout?.on("data", handleOutput);
    child.stderr?.on("data", handleOutput);

    child.on("error", (err: any) => {
      reject(
        new Error(`Falha ao executar wrangler: ${sanitizeOutput(err.message, opts.credentials.apiToken)}`),
      );
    });

    child.on("close", (code) => {
      if (code === 0) {
        resolvePromise();
        return;
      }
      reject(
        new Error(
          `wrangler encerrou com código ${code}.` +
          (lastOutput.trim() ? ` Saída:\n${lastOutput.trim()}` : ""),
        ),
      );
    });
  });
}

async function ensurePagesProject(
  options: ApplyFallbackOptions,
  decisions: FallbackDecisions,
  resourceName: string,
): Promise<ResourceOutcome> {
  if (!decisions.createPages && !decisions.updatePages) return "reused";

  checkWranglerPresence();

  const { apiToken, accountId } = options.credentials;

  if (decisions.createPages) {
    await cfAssertOk(`/accounts/${accountId}/pages/projects`, apiToken, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: resourceName, production_branch: "production" }),
    });
  }

  const { dir, cleanup } = prepareFallbackPagesDir(options.htmlFile);
  try {
    // VERIFY AT IMPLEMENTATION TIME: confirmar as flags não-interativas
    // exatas da versão de wrangler instalada (ex.: necessidade de CI=true).
    await runWrangler(
      [
        "pages",
        "deploy",
        dir,
        "--project-name",
        resourceName,
        "--branch",
        "production",
        "--commit-dirty=true",
      ],
      { cwd: options.cwd, credentials: options.credentials, onLog: options.onLog },
    );
  } finally {
    cleanup();
  }

  return decisions.createPages ? "created" : "updated";
}

async function ensureWorkerScript(
  decisions: FallbackDecisions,
  resourceName: string,
  pagesUrl: string,
  status: number,
  credentials: CloudflareFallbackCredentials,
): Promise<ResourceOutcome> {
  if (!decisions.createWorker && !decisions.updateWorker) return "reused";

  const metadata = {
    main_module: "worker.js",
    bindings: [
      { type: "plain_text", name: "FALLBACK_PAGES_URL", text: pagesUrl },
      { type: "plain_text", name: "FALLBACK_STATUS", text: String(status) },
    ],
    compatibility_date: new Date().toISOString().slice(0, 10),
  };

  // VERIFY AT IMPLEMENTATION TIME: confirmar contra a doc/API atual se o
  // nome da parte do script precisa de filename e se "metadata" deve ou
  // não ter content-type explícito.
  const form = new FormData();
  form.append("metadata", JSON.stringify(metadata));
  form.append(
    "worker.js",
    new Blob([WORKER_SCRIPT_SOURCE], { type: "application/javascript+module" }),
    "worker.js",
  );

  await cfAssertOk(
    `/accounts/${credentials.accountId}/workers/scripts/${resourceName}`,
    credentials.apiToken,
    { method: "PUT", body: form as any },
  );

  return decisions.createWorker ? "created" : "updated";
}

async function ensureWorkerRoute(
  decisions: FallbackDecisions,
  inspection: FallbackInspection,
  domain: string,
  resourceName: string,
  credentials: CloudflareFallbackCredentials,
): Promise<ResourceOutcome> {
  if (decisions.createRoute) {
    await cfAssertOk(`/zones/${inspection.zoneId}/workers/routes`, credentials.apiToken, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pattern: `${domain}/*`, script: resourceName }),
    });
    return "created";
  }
  if (decisions.updateRoute && inspection.matchingRoute) {
    await cfAssertOk(
      `/zones/${inspection.zoneId}/workers/routes/${inspection.matchingRoute.id}`,
      credentials.apiToken,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pattern: `${domain}/*`, script: resourceName }),
      },
    );
    return "updated";
  }
  return "reused";
}

export async function applyFallback(
  options: ApplyFallbackOptions,
  inspection: FallbackInspection,
  decisions: FallbackDecisions,
): Promise<FallbackSummary> {
  const pages = await ensurePagesProject(options, decisions, inspection.resourceName);
  const worker = await ensureWorkerScript(
    decisions,
    inspection.resourceName,
    inspection.pagesUrl,
    options.status ?? 503,
    options.credentials,
  );
  const route = await ensureWorkerRoute(
    decisions,
    inspection,
    options.domain,
    inspection.resourceName,
    options.credentials,
  );

  return {
    resourceName: inspection.resourceName,
    pagesUrl: inspection.pagesUrl,
    pages,
    worker,
    route,
  };
}
