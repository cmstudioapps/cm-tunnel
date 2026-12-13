import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "events";
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  sanitizeResourceName,
  decideFallbackDecisions,
  inspectFallback,
  applyFallback,
  isValidFallbackPath,
  findFallbackPathSuggestion,
  prepareFallbackPagesDir,
  type FallbackInspection,
} from "../src/fallback/cloudflare-fallback.js";

const htmlFile = join(
  mkdtempSync(join(tmpdir(), "cm-tunnel-fallback-test-")),
  "fallback.html",
);
writeFileSync(htmlFile, "<html>manutenção</html>");

const landingDir = mkdtempSync(join(tmpdir(), "cm-tunnel-fallback-landing-"));
writeFileSync(join(landingDir, "index.html"), "<html><video src=\"clip.mp4\"></video></html>");
writeFileSync(join(landingDir, "clip.mp4"), "fake video bytes");

const landingDirNoIndex = mkdtempSync(join(tmpdir(), "cm-tunnel-fallback-no-index-"));
writeFileSync(join(landingDirNoIndex, "style.css"), "body{}");

function jsonResponse(status: number, body: unknown) {
  return {
    status,
    text: async () => JSON.stringify(body),
  } as Response;
}

// ============================================================
// isValidFallbackPath
// ============================================================

describe("isValidFallbackPath", () => {
  it("aceita um arquivo HTML existente", () => {
    expect(isValidFallbackPath(htmlFile)).toBe(true);
  });

  it("rejeita caminho inexistente", () => {
    expect(isValidFallbackPath(join(tmpdir(), "nao-existe-123.html"))).toBe(false);
  });

  it("aceita uma pasta que contém index.html", () => {
    expect(isValidFallbackPath(landingDir)).toBe(true);
  });

  it("rejeita uma pasta sem index.html", () => {
    expect(isValidFallbackPath(landingDirNoIndex)).toBe(false);
  });
});

// ============================================================
// findFallbackPathSuggestion
// ============================================================

describe("findFallbackPathSuggestion", () => {
  const parentDir = mkdtempSync(join(tmpdir(), "cm-tunnel-fuzzy-parent-"));
  const correctDir = join(parentDir, "landing");
  mkdirSync(correctDir);
  writeFileSync(join(correctDir, "index.html"), "<html><video src=\"clip.mp4\"></video></html>");
  writeFileSync(join(correctDir, "clip.mp4"), "fake video bytes");

  it("caminho já válido: devolve ele mesmo (resolvido)", () => {
    expect(findFallbackPathSuggestion(correctDir)).toBe(correctDir);
  });

  it("acha a pasta faltando uma letra", () => {
    expect(findFallbackPathSuggestion(join(parentDir, "landng"))).toBe(correctDir);
  });

  it("acha a pasta com letra trocada", () => {
    expect(findFallbackPathSuggestion(join(parentDir, "lending"))).toBe(correctDir);
  });

  it("acha a pasta com maiúsculas erradas", () => {
    expect(findFallbackPathSuggestion(join(parentDir, "LANDING"))).toBe(correctDir);
  });

  it("acha um arquivo HTML com letra trocada", () => {
    const fileDir = mkdtempSync(join(tmpdir(), "cm-tunnel-fuzzy-file-"));
    const correctFile = join(fileDir, "manutencao.html");
    writeFileSync(correctFile, "<html>em breve</html>");
    expect(findFallbackPathSuggestion(join(fileDir, "manutenção.html"))).toBe(correctFile);
  });

  it("não inventa pasta quando o nome é completamente diferente", () => {
    expect(findFallbackPathSuggestion(join(parentDir, "zzqxw9k1"))).toBeUndefined();
  });

  it("não sugere uma pasta sem index.html mesmo com nome idêntico", () => {
    expect(findFallbackPathSuggestion(landingDirNoIndex)).toBeUndefined();
  });

  it("pasta-mãe também inexistente: não quebra, só não acha nada", () => {
    expect(
      findFallbackPathSuggestion(join(tmpdir(), "zzqxw9k1-pasta-mae-inexistente", "landing")),
    ).toBeUndefined();
  });
});

// ============================================================
// prepareFallbackPagesDir
// ============================================================

describe("prepareFallbackPagesDir", () => {
  it("arquivo único: copia para pasta temporária como index.html", () => {
    const { dir, cleanup } = prepareFallbackPagesDir(htmlFile);
    expect(dir).not.toBe(landingDir);
    expect(existsSync(join(dir, "index.html"))).toBe(true);
    cleanup();
    expect(existsSync(dir)).toBe(false);
  });

  it("pasta: usa o diretório original direto, sem copiar", () => {
    const { dir, cleanup } = prepareFallbackPagesDir(landingDir);
    expect(dir).toBe(landingDir);
    expect(existsSync(join(dir, "clip.mp4"))).toBe(true);
    cleanup();
    // Cleanup de pasta do usuário é no-op: não deve apagar o diretório original.
    expect(existsSync(landingDir)).toBe(true);
  });
});

// ============================================================
// sanitizeResourceName
// ============================================================

describe("sanitizeResourceName", () => {
  it("gera nome a partir de domínio simples", () => {
    expect(sanitizeResourceName("api.exemplo.com")).toBe("api-exemplo-com-fallback");
  });

  it("lida com TLD composto (.com.br)", () => {
    expect(sanitizeResourceName("api.meudominio.com.br")).toBe(
      "api-meudominio-com-br-fallback",
    );
  });

  it("normaliza maiúsculas e caracteres inválidos", () => {
    expect(sanitizeResourceName("API.Exemplo_Teste.COM")).toBe(
      "api-exemplo-teste-com-fallback",
    );
  });

  it("trunca nomes longos mantendo o sufixo -fallback", () => {
    const longDomain = `${"a".repeat(80)}.com`;
    const name = sanitizeResourceName(longDomain);
    expect(name.length).toBeLessThanOrEqual(58);
    expect(name.endsWith("-fallback")).toBe(true);
  });
});

// ============================================================
// decideFallbackDecisions (pura)
// ============================================================

describe("decideFallbackDecisions", () => {
  const baseInspection: FallbackInspection = {
    resourceName: "x-fallback",
    zoneId: "zone-1",
    pagesProject: { exists: false },
    workerScript: { exists: false },
    matchingRoute: null,
    routePointsElsewhere: false,
    pagesUrl: "https://x-fallback.pages.dev",
  };

  it("nada existe: cria tudo, update é irrelevante", () => {
    const decisions = decideFallbackDecisions(baseInspection, false);
    expect(decisions).toEqual({
      createPages: true,
      updatePages: false,
      createWorker: true,
      updateWorker: false,
      createRoute: true,
      updateRoute: false,
    });
  });

  it("tudo existe e update=false: reusa sem alterar", () => {
    const inspection: FallbackInspection = {
      ...baseInspection,
      pagesProject: { exists: true },
      workerScript: { exists: true },
      matchingRoute: { id: "r1", pattern: "x/*", script: "x-fallback" },
    };
    const decisions = decideFallbackDecisions(inspection, false);
    expect(decisions).toEqual({
      createPages: false,
      updatePages: false,
      createWorker: false,
      updateWorker: false,
      createRoute: false,
      updateRoute: false,
    });
  });

  it("tudo existe e update=true: atualiza pages e worker", () => {
    const inspection: FallbackInspection = {
      ...baseInspection,
      pagesProject: { exists: true },
      workerScript: { exists: true },
      matchingRoute: { id: "r1", pattern: "x/*", script: "x-fallback" },
    };
    const decisions = decideFallbackDecisions(inspection, true);
    expect(decisions.updatePages).toBe(true);
    expect(decisions.updateWorker).toBe(true);
    expect(decisions.createRoute).toBe(false);
    expect(decisions.updateRoute).toBe(false);
  });

  it("rota aponta para outro script: corrige independente de update", () => {
    const inspection: FallbackInspection = {
      ...baseInspection,
      pagesProject: { exists: true },
      workerScript: { exists: true },
      matchingRoute: { id: "r1", pattern: "x/*", script: "outro-script" },
      routePointsElsewhere: true,
    };
    const decisions = decideFallbackDecisions(inspection, false);
    expect(decisions.updateRoute).toBe(true);
    expect(decisions.createRoute).toBe(false);
  });
});

// ============================================================
// inspectFallback (mock de fetch)
// ============================================================

describe("inspectFallback", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("resolve a zona mais longa entre candidatas (evita heurística de TLD)", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/zones?")) {
        return jsonResponse(200, {
          result: [
            { id: "z1", name: "exemplo.com.br" },
            { id: "z2", name: "sub.exemplo.com.br" },
          ],
          result_info: { total_pages: 1 },
        });
      }
      if (url.includes("/pages/projects/")) return jsonResponse(404, {});
      if (url.includes("/workers/scripts/")) return jsonResponse(404, {});
      if (url.includes("/workers/routes")) return jsonResponse(200, { result: [] });
      throw new Error(`URL inesperada: ${url}`);
    });

    const inspection = await inspectFallback("api.sub.exemplo.com.br", {
      apiToken: "tok",
      accountId: "acc",
    });

    expect(inspection.zoneId).toBe("z2");
  });

  it("pagina a listagem de zonas", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/zones?page=1")) {
        return jsonResponse(200, {
          result: [{ id: "z-other", name: "outro.com" }],
          result_info: { total_pages: 2 },
        });
      }
      if (url.includes("/zones?page=2")) {
        return jsonResponse(200, {
          result: [{ id: "z-match", name: "meudominio.com.br" }],
          result_info: { total_pages: 2 },
        });
      }
      if (url.includes("/pages/projects/")) return jsonResponse(404, {});
      if (url.includes("/workers/scripts/")) return jsonResponse(404, {});
      if (url.includes("/workers/routes")) return jsonResponse(200, { result: [] });
      throw new Error(`URL inesperada: ${url}`);
    });

    const inspection = await inspectFallback("api.meudominio.com.br", {
      apiToken: "tok",
      accountId: "acc",
    });

    expect(inspection.zoneId).toBe("z-match");
  });

  it("lança erro claro quando nenhuma zona corresponde", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, { result: [], result_info: { total_pages: 1 } }),
    );

    await expect(
      inspectFallback("api.semzona.com", { apiToken: "tok", accountId: "acc" }),
    ).rejects.toThrow(/Nenhuma zona Cloudflare encontrada/);
  });

  it("marca pages/worker como existentes quando a API responde 200", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/zones?")) {
        return jsonResponse(200, {
          result: [{ id: "z1", name: "exemplo.com" }],
          result_info: { total_pages: 1 },
        });
      }
      if (url.includes("/pages/projects/")) return jsonResponse(200, { result: { id: "p1" } });
      if (url.includes("/workers/scripts/")) return jsonResponse(200, { result: { id: "w1" } });
      if (url.includes("/workers/routes")) {
        return jsonResponse(200, {
          result: [{ id: "r1", pattern: "api.exemplo.com/*", script: "outro" }],
        });
      }
      throw new Error(`URL inesperada: ${url}`);
    });

    const inspection = await inspectFallback("api.exemplo.com", {
      apiToken: "tok",
      accountId: "acc",
    });

    expect(inspection.pagesProject.exists).toBe(true);
    expect(inspection.workerScript.exists).toBe(true);
    expect(inspection.matchingRoute?.script).toBe("outro");
    expect(inspection.routePointsElsewhere).toBe(true);
  });

  it("403 gera erro claro sobre permissão", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(403, { errors: [{ message: "Authentication error" }] }),
    );

    await expect(
      inspectFallback("api.exemplo.com", { apiToken: "tok", accountId: "acc" }),
    ).rejects.toThrow(/[Pp]ermiss/);
  });
});

// ============================================================
// applyFallback (mock de fetch + child_process)
// ============================================================

vi.mock("child_process", async (importOriginal) => {
  const original = await importOriginal<typeof import("child_process")>();
  return {
    ...original,
    spawn: vi.fn(),
    spawnSync: vi.fn(original.spawnSync),
  };
});

import { spawn, spawnSync } from "child_process";
const spawnMock = vi.mocked(spawn);
const spawnSyncMock = vi.mocked(spawnSync);

function createMockWranglerProcess() {
  const proc = new EventEmitter() as any;
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  return proc;
}

const baseInspection: FallbackInspection = {
  resourceName: "api-exemplo-com-fallback",
  zoneId: "zone-1",
  pagesProject: { exists: false },
  workerScript: { exists: false },
  matchingRoute: null,
  routePointsElsewhere: false,
  pagesUrl: "https://api-exemplo-com-fallback.pages.dev",
};

describe("applyFallback", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { result: {} }));
    vi.stubGlobal("fetch", fetchMock);
    spawnSyncMock.mockReturnValue({ error: undefined } as any);
    spawnMock.mockImplementation(() => {
      const proc = createMockWranglerProcess();
      setImmediate(() => proc.emit("close", 0));
      return proc;
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    spawnSyncMock.mockRestore();
    spawnMock.mockRestore();
  });

  it("criado do zero: cria pages, worker e rota", async () => {
    const decisions = decideFallbackDecisions(baseInspection, false);

    const summary = await applyFallback(
      {
        domain: "api.exemplo.com",
        htmlFile,
        credentials: { apiToken: "tok", accountId: "acc" },
      },
      baseInspection,
      decisions,
    );

    expect(summary).toEqual({
      resourceName: "api-exemplo-com-fallback",
      pagesUrl: "https://api-exemplo-com-fallback.pages.dev",
      pages: "created",
      worker: "created",
      route: "created",
    });
    expect(spawnMock).toHaveBeenCalled();
  });

  it("já existia: reutiliza sem chamar fetch nem wrangler", async () => {
    const inspection: FallbackInspection = {
      ...baseInspection,
      pagesProject: { exists: true },
      workerScript: { exists: true },
      matchingRoute: { id: "r1", pattern: "api.exemplo.com/*", script: baseInspection.resourceName },
    };
    const decisions = decideFallbackDecisions(inspection, false);

    const summary = await applyFallback(
      {
        domain: "api.exemplo.com",
        htmlFile,
        credentials: { apiToken: "tok", accountId: "acc" },
      },
      inspection,
      decisions,
    );

    expect(summary.pages).toBe("reused");
    expect(summary.worker).toBe("reused");
    expect(summary.route).toBe("reused");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it("atualizado a seu pedido: reenvia pages e worker, mantém rota", async () => {
    const inspection: FallbackInspection = {
      ...baseInspection,
      pagesProject: { exists: true },
      workerScript: { exists: true },
      matchingRoute: { id: "r1", pattern: "api.exemplo.com/*", script: baseInspection.resourceName },
    };
    const decisions = decideFallbackDecisions(inspection, true);

    const summary = await applyFallback(
      {
        domain: "api.exemplo.com",
        htmlFile,
        credentials: { apiToken: "tok", accountId: "acc" },
      },
      inspection,
      decisions,
    );

    expect(summary.pages).toBe("updated");
    expect(summary.worker).toBe("updated");
    expect(summary.route).toBe("reused");
    expect(spawnMock).toHaveBeenCalled();
  });

  it("só faltava o Worker: cria só o worker, mantém o resto", async () => {
    const inspection: FallbackInspection = {
      ...baseInspection,
      pagesProject: { exists: true },
      workerScript: { exists: false },
      matchingRoute: { id: "r1", pattern: "api.exemplo.com/*", script: baseInspection.resourceName },
    };
    const decisions = decideFallbackDecisions(inspection, false);

    const summary = await applyFallback(
      {
        domain: "api.exemplo.com",
        htmlFile,
        credentials: { apiToken: "tok", accountId: "acc" },
      },
      inspection,
      decisions,
    );

    expect(summary.pages).toBe("reused");
    expect(summary.worker).toBe("created");
    expect(summary.route).toBe("reused");
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it("htmlFile é uma pasta: publica a pasta inteira (com assets) direto, sem copiar", async () => {
    const decisions = decideFallbackDecisions(baseInspection, false);

    const summary = await applyFallback(
      {
        domain: "api.exemplo.com",
        htmlFile: landingDir,
        credentials: { apiToken: "tok", accountId: "acc" },
      },
      baseInspection,
      decisions,
    );

    expect(summary.pages).toBe("created");
    expect(spawnMock).toHaveBeenCalled();
    const [, args] = spawnMock.mock.calls[0];
    expect(args).toContain(landingDir);
  });

  it("wrangler ausente: lança erro antes de qualquer chamada REST", async () => {
    spawnSyncMock.mockReturnValue({ error: new Error("ENOENT") } as any);
    const decisions = decideFallbackDecisions(baseInspection, false);

    await expect(
      applyFallback(
        {
          domain: "api.exemplo.com",
          htmlFile,
          credentials: { apiToken: "tok", accountId: "acc" },
        },
        baseInspection,
        decisions,
      ),
    ).rejects.toThrow(/wrangler/);

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
