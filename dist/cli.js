#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, } from "node:fs";
import { join, resolve } from "node:path";
import prompts from "prompts";
import tunnel from "./index.js";
import { Dashboard } from "./dashboard.js";
import { BOLD, CYAN, RESET } from "./dashboard.js";
import { runDoctor } from "./doctor.js";
import { CONFIG_FILE, loadConfig, loadDotEnv, saveConfig, saveFallbackCredsToEnv, saveTokenToEnv, } from "./config.js";
import { isPortFree, isPortInUse, scanRunningPorts, waitForPortInUse } from "./net-utils.js";
import { HELP, STRINGS, buildTunnelOptions, detectLang, guessMode, isFallbackApplicable, isValidDomain, isValidPort, normalizeDomain, normalizePrefix, parseCliArgs, } from "./cli-utils.js";
import { applyFallback, decideFallbackDecisions, findFallbackPathSuggestion, inspectFallback, isValidFallbackPath, } from "./fallback/cloudflare-fallback.js";
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
/** Quanto tempo esperar ativamente pelo servidor local (--target) antes de desistir. */
const SERVER_WAIT_TIMEOUT_MS = 20000;
function langFromArgv() {
    const index = process.argv.indexOf("--lang");
    return index >= 0 ? process.argv[index + 1] : undefined;
}
function starterHtml(lang) {
    const language = lang === "pt" ? "pt-BR" : "en";
    const title = lang === "pt" ? "Meu site" : "My site";
    const text = lang === "pt"
        ? "Site publicado com cm-tunnel."
        : "Site published with cm-tunnel.";
    return `<!doctype html>
<html lang="${language}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
  </head>
  <body>
    <h1>${text}</h1>
  </body>
</html>
`;
}
const STARTER_API = `export default function handler(req, res) {
  res.json({ ok: true, method: req.method, time: new Date().toISOString() });
}
`;
const STARTER_API_SERVER = `import http from 'node:http';

const port = Number(process.env.PORT);

const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ ok: true, url: req.url }));
});

server.listen(port, '127.0.0.1');
`;
const BANNER_FONT = {
    C: ["█████", "█    ", "█    ", "█    ", "█████"],
    M: ["█   █", "██ ██", "█ █ █", "█   █", "█   █"],
    "-": ["     ", "     ", "█████", "     ", "     "],
    T: ["█████", "  █  ", "  █  ", "  █  ", "  █  "],
    U: ["█   █", "█   █", "█   █", "█   █", "█████"],
    N: ["█   █", "██  █", "█ █ █", "█  ██", "█   █"],
    E: ["█████", "█    ", "████ ", "█    ", "█████"],
    L: ["█    ", "█    ", "█    ", "█    ", "█████"],
};
function printBanner() {
    const blank = ["     ", "     ", "     ", "     ", "     "];
    const letters = "CM-TUNNEL".split("").map((ch) => BANNER_FONT[ch] ?? blank);
    console.log();
    for (let row = 0; row < 5; row++) {
        console.log(`${BOLD}${CYAN}${letters.map((rows) => rows[row]).join(" ")}${RESET}`);
    }
    console.log();
}
function onCancel(s) {
    console.log(`\n${s.cancelled}`);
    process.exit(0);
}
async function askText(s, message, initial, validate) {
    const res = await prompts({ type: "text", name: "value", message, initial, validate }, { onCancel: () => onCancel(s) });
    return String(res.value ?? "").trim();
}
async function askPassword(s, message) {
    const res = await prompts({ type: "password", name: "value", message }, { onCancel: () => onCancel(s) });
    return String(res.value ?? "").trim();
}
async function askConfirm(s, message, initial) {
    const res = await prompts({ type: "confirm", name: "value", message, initial }, { onCancel: () => onCancel(s) });
    return !!res.value;
}
async function askSelect(s, message, choices, initial) {
    const res = await prompts({ type: "select", name: "value", message, choices, initial }, { onCancel: () => onCancel(s) });
    return res.value;
}
async function askPort(s, message, initial) {
    const res = await prompts({
        type: "number",
        name: "value",
        message,
        initial,
        min: 1,
        max: 65535,
        validate: (value) => isValidPort(Number(value)) || s.invalidPort,
    }, { onCancel: () => onCancel(s) });
    return Number(res.value);
}
/**
 * Pergunta a porta do servidor já rodando. Varre portas comuns de dev
 * (até 5, priorizando as mais usuais) e mostra como lista selecionável,
 * sempre com a opção de digitar outra porta manualmente.
 */
async function askServerPort(s, message, initial) {
    const running = await scanRunningPorts();
    if (running.length === 0) {
        return askPort(s, message, initial);
    }
    const choices = [
        ...running.map((port) => ({ title: s.serverPortRunning(port), value: String(port) })),
        { title: s.serverPortTypeOther, value: "other" },
    ];
    const picked = await askSelect(s, message, choices, 0);
    return picked === "other" ? askPort(s, message, initial) : Number(picked);
}
/**
 * Valida o caminho de fallback informado e, se não bater exatamente, tenta
 * achar a pasta/arquivo mais parecido (tolera letra trocada, maiúscula
 * errada, etc.). Em modo `--yes` aplica a sugestão direto (avisando); em
 * modo interativo confirma com o usuário antes de usar.
 */
async function resolveFallbackCandidate(s, rawPath, yes) {
    if (isValidFallbackPath(rawPath))
        return resolve(rawPath);
    const suggestion = findFallbackPathSuggestion(rawPath);
    if (!suggestion)
        return undefined;
    if (yes) {
        console.warn(s.fallbackSuggestionApplied(rawPath, suggestion));
        return suggestion;
    }
    const accept = await askConfirm(s, s.fallbackSuggestionConfirm(rawPath, suggestion), true);
    return accept ? suggestion : undefined;
}
async function ensureFolder(s, lang, dir, kind, yes, dryRun, apiMode = "handlers") {
    if (!dir)
        return;
    if (dryRun)
        return;
    const abs = resolve(dir);
    if (existsSync(abs)) {
        if (!statSync(abs).isDirectory())
            throw new Error(s.folderNotDir(dir));
        return;
    }
    const create = yes || (await askConfirm(s, s.createFolder(dir), true));
    if (!create)
        throw new Error(s.folderNotDir(dir));
    mkdirSync(abs, { recursive: true });
    if (kind === "site") {
        writeFileSync(join(abs, "index.html"), starterHtml(lang));
    }
    else if (apiMode === "server") {
        writeFileSync(join(abs, "index.js"), STARTER_API_SERVER);
    }
    else {
        writeFileSync(join(abs, "hello.js"), STARTER_API);
    }
    console.log(s.createdFolder(dir));
}
async function chooseFolder(s, kind, explicit, savedPath, yes) {
    const fallback = kind === "site" ? "public" : "api";
    const chosen = explicit ?? savedPath;
    if (chosen)
        return chosen;
    // Se a pasta padrão já existe, usa direto sem perguntar.
    if (existsSync(resolve(fallback)) || yes)
        return fallback;
    return await askText(s, kind === "site" ? s.publicPath : s.apiPath, fallback, (value) => (value.trim() ? true : s.folderNotDir(value)));
}
/**
 * Decide via prompts se o fallback deve criar/completar/atualizar recursos
 * já existentes na conta Cloudflare. Em `--yes`, nunca pergunta: completa o
 * que faltar e nunca atualiza o que já existe (mesmo default seguro do
 * caminho programático).
 */
async function decideFallbackInteractively(s, inspection, yes) {
    const pagesExists = inspection.pagesProject.exists;
    const workerExists = inspection.workerScript.exists;
    let update = false;
    if (!yes) {
        if (pagesExists && workerExists) {
            update = await askConfirm(s, s.fallbackAskUpdate, false);
        }
        else if (pagesExists || workerExists) {
            const prompt = pagesExists ? s.fallbackAskCompleteWorker : s.fallbackAskCompletePages;
            const complete = await askConfirm(s, prompt, true);
            if (!complete) {
                throw new Error(s.fallbackIncompleteRefused);
            }
        }
    }
    return decideFallbackDecisions(inspection, update);
}
async function main() {
    let opts;
    try {
        opts = parseCliArgs(process.argv.slice(2));
    }
    catch (err) {
        console.log(HELP[detectLang(langFromArgv())]);
        throw err;
    }
    const lang = detectLang(opts.lang);
    const s = STRINGS[lang];
    if (opts.help) {
        console.log(HELP[lang]);
        return;
    }
    if (opts.version) {
        console.log(`cm-tunnel ${pkg.version}`);
        return;
    }
    if (opts.command === "doctor") {
        process.exitCode = await runDoctor(lang);
        return;
    }
    if (!process.stdin.isTTY && !opts.yes) {
        throw new Error(s.needTty);
    }
    if (process.stdout.isTTY && !opts.yes) {
        printBanner();
    }
    loadDotEnv();
    let saved = loadConfig();
    if (saved) {
        const useSaved = opts.yes || (await askConfirm(s, s.useSaved, true));
        if (!useSaved)
            saved = null;
    }
    const provider = opts.provider ?? saved?.provider ?? "cloudflare";
    const subdomain = provider === "localtunnel" ? opts.subdomain ?? saved?.subdomain : undefined;
    const rawNgrokDomain = provider === "ngrok" ? opts.ngrokDomain ?? saved?.ngrokDomain : undefined;
    const ngrokDomain = rawNgrokDomain
        ? normalizeDomain(rawNgrokDomain)
        : undefined;
    const ngrokToken = provider === "ngrok" ? process.env.NGROK_AUTHTOKEN || undefined : undefined;
    if (provider === "ngrok" && (opts.subdomain || saved?.subdomain)) {
        console.warn(s.ngrokSubdomainIgnored);
    }
    if (provider === "ngrok" && !ngrokToken) {
        console.warn(s.ngrokTokenMissing);
    }
    if (ngrokDomain && !isValidDomain(ngrokDomain)) {
        throw new Error(s.invalidDomain);
    }
    if (provider === "cloudflare") {
        const check = spawnSync("cloudflared", ["--version"], { stdio: "ignore" });
        if (check.error) {
            throw new Error(s.cloudflaredMissing);
        }
    }
    const defaultPublic = opts.public ?? saved?.public ?? "public";
    const defaultApi = opts.api ?? saved?.api ?? "api";
    const suggestedMode = guessMode(existsSync(resolve(defaultPublic)), existsSync(resolve(defaultApi)));
    let mode;
    let target;
    if (opts.target !== undefined) {
        target = opts.target;
        mode = opts.mode ?? saved?.mode ?? "both";
    }
    else if (saved?.target) {
        target = saved.target;
        mode = saved.mode;
    }
    else if (opts.mode) {
        mode = opts.mode;
    }
    else if (saved?.mode) {
        // Configuração salva aceita: não repergunta o modo.
        mode = saved.mode;
    }
    else if (opts.yes) {
        mode = suggestedMode;
    }
    else {
        const choice = await askSelect(s, s.whatPublish, [
            { title: s.modeSite, value: "site" },
            { title: s.modeApi, value: "api" },
            { title: s.modeBoth, value: "both" },
            { title: s.modeServer, value: "server" },
        ], ["site", "api", "both"].indexOf(suggestedMode));
        if (choice === "server") {
            target = await askServerPort(s, s.serverPortPrompt, 3000);
            mode = "both";
        }
        else {
            mode = choice;
        }
    }
    if (target !== undefined && !isValidPort(target)) {
        throw new Error(s.invalidPort);
    }
    const publicPath = target || mode === "api"
        ? undefined
        : await chooseFolder(s, "site", opts.public, saved?.public, opts.yes);
    const apiPath = target || mode === "site"
        ? undefined
        : await chooseFolder(s, "api", opts.api, saved?.api, opts.yes);
    let apiMode;
    let apiEntry;
    if (!target && mode !== "site" && apiPath) {
        const detectedEntry = ["index.js", "server.js", "app.js"]
            .map((file) => join(apiPath, file))
            .find((file) => existsSync(resolve(file)));
        const suggestedApiMode = detectedEntry ? "server" : "handlers";
        apiMode =
            opts.apiMode ??
                saved?.apiMode ??
                (opts.yes
                    ? suggestedApiMode
                    : await askSelect(s, s.apiModePrompt, [
                        { title: s.apiModeHandlers, value: "handlers" },
                        { title: s.apiModeServer, value: "server" },
                    ], suggestedApiMode === "server" ? 1 : 0));
        if (apiMode === "server") {
            const defaultEntry = opts.apiEntry ??
                saved?.apiEntry ??
                detectedEntry ??
                join(apiPath, "index.js");
            apiEntry =
                opts.apiEntry ??
                    saved?.apiEntry ??
                    (opts.yes
                        ? defaultEntry
                        : await askText(s, s.apiEntryPrompt, defaultEntry));
        }
    }
    if (!target) {
        await ensureFolder(s, lang, publicPath, "site", opts.yes, opts.dryRun, apiMode);
        await ensureFolder(s, lang, apiPath, "api", opts.yes, opts.dryRun, apiMode);
    }
    if (apiMode === "server" &&
        apiEntry &&
        !opts.dryRun &&
        !existsSync(resolve(apiEntry))) {
        throw new Error(s.apiEntryInvalid(apiEntry));
    }
    let publish;
    if (provider !== "cloudflare") {
        if (opts.domain || opts.token || saved?.publish === "domain") {
            console.warn(s.providerQuickOnly(provider));
        }
        publish = "quick";
    }
    else if (opts.quick) {
        publish = "quick";
    }
    else if (opts.domain || opts.token) {
        publish = "domain";
    }
    else if (saved?.publish) {
        publish = saved.publish;
    }
    else if (opts.yes) {
        publish = "quick";
    }
    else {
        publish = await askSelect(s, s.publishHow, [
            { title: s.publishQuick, value: "quick" },
            { title: s.publishDomain, value: "domain" },
        ], 0);
    }
    const fallbackApplicable = isFallbackApplicable(provider, publish);
    let fallbackPath;
    if (opts.fallback && !fallbackApplicable) {
        console.warn(s.fallbackWrongModeWarning(provider));
        if (!opts.yes) {
            const proceed = await askConfirm(s, s.fallbackWrongModeConfirm, true);
            if (!proceed) {
                console.log(s.cancelled);
                return;
            }
        }
    }
    let domain;
    let port;
    let token;
    if (publish === "domain") {
        const domainAnswer = opts.domain ??
            saved?.domain ??
            (opts.yes ? "" : await askText(s, s.domainPrompt, undefined, (value) => isValidDomain(normalizeDomain(value)) || s.invalidDomain));
        domain = normalizeDomain(domainAnswer);
        if (!isValidDomain(domain)) {
            throw new Error(s.invalidDomain);
        }
        token = opts.token || process.env.CLOUDFLARE_TOKEN;
        let promptedToken = false;
        if (!token && !opts.dryRun) {
            if (opts.yes)
                throw new Error(s.missingToken);
            token = await askPassword(s, s.tokenPrompt);
            promptedToken = true;
            if (!token)
                throw new Error(s.missingToken);
        }
        if (target) {
            port = target;
            if (!opts.dryRun && !(await isPortInUse(target))) {
                // Ainda não tem nada na porta: não cria o túnel apontando pro vazio
                // (isso é o que derrubava o processo mais tarde com um "connection
                // refused" não tratado). Espera ativamente, com timeout, em vez de
                // só avisar e seguir em frente torcendo pra dar certo.
                console.log(s.waitingForServer(target));
                const seconds = SERVER_WAIT_TIMEOUT_MS / 1000;
                const up = await waitForPortInUse(target, { timeoutMs: SERVER_WAIT_TIMEOUT_MS });
                if (!up) {
                    throw new Error(s.serverWaitTimeout(target, seconds));
                }
            }
        }
        else {
            port =
                opts.port ??
                    saved?.port ??
                    (opts.yes ? 3000 : await askPort(s, s.portPrompt, 3000));
            if (!isValidPort(port)) {
                throw new Error(s.invalidPort);
            }
            if (!opts.dryRun && !(await isPortFree(port))) {
                throw new Error(s.portInUse(port));
            }
        }
        if (promptedToken && token && opts.save && !opts.dryRun) {
            saveTokenToEnv(token);
            console.log(s.tokenSaved);
        }
        if (fallbackApplicable) {
            const explicitFallback = opts.fallback ?? saved?.fallback;
            if (explicitFallback) {
                const resolved = await resolveFallbackCandidate(s, explicitFallback, opts.yes);
                if (!resolved) {
                    throw new Error(s.fallbackFileMissing(explicitFallback));
                }
                fallbackPath = resolved;
            }
            else if (!opts.yes) {
                const wantsFallback = await askConfirm(s, s.fallbackPrompt, false);
                if (wantsFallback) {
                    let resolved;
                    while (!resolved) {
                        const typed = await askText(s, s.fallbackPathPrompt);
                        if (!typed.trim())
                            continue;
                        resolved = await resolveFallbackCandidate(s, typed, false);
                        if (!resolved) {
                            console.warn(s.fallbackFileMissing(typed));
                        }
                    }
                    fallbackPath = resolved;
                }
            }
        }
    }
    const plan = {
        mode,
        public: publicPath,
        api: apiPath,
        apiMode,
        apiEntry,
        apiPrefix: normalizePrefix(opts.apiPrefix ?? saved?.apiPrefix),
        publish,
        domain,
        provider,
        subdomain,
        ngrokDomain,
        target,
        port,
        fallback: fallbackPath,
    };
    console.log(`\n${s.summaryTitle}`);
    if (target) {
        console.log(`  ${s.summaryServer(target)}`);
    }
    else {
        if (mode !== "api" && publicPath) {
            console.log(`  ${s.summarySite(publicPath)}`);
        }
        if (mode !== "site" && apiPath) {
            console.log(`  ${apiMode === "server"
                ? s.summaryApiServer(apiPath, apiEntry ?? "")
                : s.summaryApi(apiPath, plan.apiPrefix)}`);
        }
    }
    console.log(`  ${publish === "quick"
        ? provider === "cloudflare"
            ? s.summaryPublishQuick
            : s.summaryPublishQuickWith(provider)
        : s.summaryPublishDomain(domain)}`);
    if (ngrokDomain) {
        console.log(`  ${s.summaryNgrokDomain(ngrokDomain)}`);
    }
    if (publish === "domain" && port && !target) {
        console.log(`  ${s.summaryPort(port)}`);
    }
    if (fallbackPath) {
        console.log(`  ${s.summaryFallback(fallbackPath)}`);
    }
    console.log();
    if (!opts.yes && !(await askConfirm(s, s.confirm, true))) {
        console.log(s.cancelled);
        return;
    }
    if (opts.dryRun) {
        console.log(s.dryRun);
        return;
    }
    if (fallbackPath) {
        const wranglerCheck = spawnSync("wrangler", ["--version"], { stdio: "ignore" });
        if (wranglerCheck.error) {
            throw new Error(s.fallbackWranglerMissing);
        }
        let apiToken = process.env.CLOUDFLARE_API_TOKEN;
        let accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
        let promptedCreds = false;
        if (!apiToken) {
            if (opts.yes)
                throw new Error(s.fallbackMissingCreds);
            apiToken = await askPassword(s, s.fallbackMissingCredsTokenPrompt);
            promptedCreds = true;
        }
        if (!accountId) {
            if (opts.yes)
                throw new Error(s.fallbackMissingCreds);
            accountId = await askText(s, s.fallbackMissingCredsAccountPrompt);
            promptedCreds = true;
        }
        if (!apiToken || !accountId) {
            throw new Error(s.fallbackMissingCreds);
        }
        const credentials = { apiToken, accountId };
        const inspection = await inspectFallback(domain, credentials);
        const decisions = await decideFallbackInteractively(s, inspection, opts.yes);
        const fallbackSummary = await applyFallback({ domain: domain, htmlFile: fallbackPath, credentials }, inspection, decisions);
        console.log(`\n${s.fallbackSummaryTitle}`);
        console.log(s.fallbackSummaryPages(fallbackSummary.pages === "created"
            ? s.fallbackOutcomeCreated
            : fallbackSummary.pages === "updated"
                ? s.fallbackOutcomeUpdated
                : s.fallbackOutcomeReused, fallbackSummary.pagesUrl));
        console.log(s.fallbackSummaryWorker(fallbackSummary.worker === "created"
            ? s.fallbackOutcomeCreated
            : fallbackSummary.worker === "updated"
                ? s.fallbackOutcomeUpdated
                : s.fallbackOutcomeReused));
        console.log(s.fallbackSummaryRoute(fallbackSummary.route === "created"
            ? s.fallbackOutcomeCreated
            : fallbackSummary.route === "updated"
                ? s.fallbackOutcomeUpdated
                : s.fallbackOutcomeReused));
        if (promptedCreds && opts.save) {
            saveFallbackCredsToEnv(apiToken, accountId);
            console.log(s.fallbackCredsSaved);
        }
    }
    const useDashboard = opts.command === "dashboard" && !!process.stdout.isTTY;
    const wantLogs = opts.logs || opts.command === "dashboard";
    const dashboard = useDashboard ? new Dashboard(lang, plan) : null;
    if (opts.command === "dashboard" && !process.stdout.isTTY) {
        console.log(s.dashboardNoTty);
    }
    const tunnelOptions = buildTunnelOptions(plan, token, ngrokToken);
    if (wantLogs) {
        const logSink = (chunk) => {
            if (dashboard) {
                dashboard.push(chunk);
            }
            else {
                process.stdout.write(chunk);
            }
        };
        tunnelOptions.onLog = logSink;
        if (tunnelOptions.serve) {
            tunnelOptions.serve.onLog = logSink;
        }
    }
    if (dashboard) {
        dashboard.start();
    }
    else {
        console.log(s.starting);
    }
    let t;
    try {
        t = await tunnel(tunnelOptions);
    }
    catch (err) {
        dashboard?.stop();
        throw err;
    }
    // Depois que o túnel já está de pé, o provider pode emitir "error" (ex:
    // a origem caiu e uma proxagem deu "connection refused"). EventEmitter
    // sem listener de "error" derruba o processo inteiro sem aviso — por
    // isso sempre tratamos aqui, em vez de deixar virar um crash não tratado.
    t.on("error", (err) => {
        const message = err instanceof Error ? err.message : String(err);
        const friendly = port ? s.originLost(port) : message;
        if (dashboard) {
            dashboard.push(`${friendly}\n`);
        }
        else {
            console.warn(friendly);
        }
    });
    if (dashboard) {
        dashboard.setLocalPort(t.port);
        dashboard.setUrl(t.url);
    }
    else {
        console.log(s.tunnelUrl(t.url));
        if (target) {
            console.log(`  ${s.summaryServer(target)}`);
        }
        else {
            if (mode !== "api" && publicPath) {
                console.log(`  ${s.siteServed(publicPath)}`);
            }
            if (mode !== "site" && apiPath) {
                console.log(`  ${apiMode === "server"
                    ? s.summaryApiServer(apiPath, apiEntry ?? "")
                    : s.apiServed(apiPath, plan.apiPrefix)}`);
            }
        }
        if (publish === "domain" && domain && port) {
            console.log(`  ${s.domainHint(domain, port)}`);
        }
        console.log(s.pressCtrlC);
    }
    // Só salva a configuração depois que o túnel subiu com sucesso.
    if (opts.save) {
        saveConfig(plan);
        if (!dashboard)
            console.log(s.savedConfig(CONFIG_FILE));
    }
    const stop = () => {
        dashboard?.stop();
        t.stop();
        process.exit(0);
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
}
main().catch((err) => {
    const lang = detectLang(langFromArgv());
    console.error(STRINGS[lang].error(err instanceof Error ? err.message : String(err)));
    process.exit(1);
});
