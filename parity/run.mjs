// Compares this server with Arketa's hosted Reporting MCP for the same studio.
// See parity/README.md. Usage (from the repo root, after `pnpm run build`):
//
//   node --env-file=.env parity/run.mjs              # local vs hosted
//   node --env-file=.env parity/run.mjs --local-only # local only, no sign-in
//   node --env-file=.env parity/run.mjs --month 2026-11
//
// Writes parity/out/<timestamp>/{local,hosted}.json and report.md (metrics,
// ids and row field names only, no client names). Exits 1 when an unexplained difference is
// found, so it can gate a manual release check.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { CASES, reportIds, runReportCase } from "./cases.mjs";
import { connectHosted, connectLocal, HOSTED_URL } from "./lib/connect.mjs";
import { knownGap } from "./known-gaps.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const { values: opts } = parseArgs({
    options: {
        "local-only": { type: "boolean", default: false },
        month: { type: "string" },
        only: { type: "string" },
    },
});

const log = (...args) => console.error(...args);

/** YYYY-MM-DD for `date` in `timeZone`. */
function localDay(date, timeZone) {
    return new Intl.DateTimeFormat("en-CA", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
    }).format(date);
}

function monthRange(month) {
    const [y, m] = month.split("-").map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return {
        startDate: `${month}-01`,
        endDate: `${month}-${String(last).padStart(2, "0")}`,
    };
}

async function contextFor(local) {
    const { data } = await local.call("get_studio_context");
    const timeZone = data?.studio?.timezone ?? "UTC";
    const today = localDay(new Date(), timeZone);
    const nextWeek = localDay(new Date(Date.now() + 7 * 86_400_000), timeZone);
    let month = opts.month;
    if (!month) {
        const [y, m] = today.split("-").map(Number);
        const prev = new Date(Date.UTC(y, m - 2, 1));
        month = `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, "0")}`;
    }
    return {
        timeZone,
        today,
        nextWeek,
        monthLabel: month,
        month: monthRange(month),
    };
}

/** Runs every case on one server: tool list, report catalog, reports, answer tools. */
async function collect(server, name, ctx, reportList) {
    const out = {};
    const only = opts.only ? new RegExp(opts.only) : undefined;
    const tools = await server.listTools();
    out["tools"] = { names: { ids: [...tools].sort() } };
    for (const c of CASES) {
        if (only && !only.test(c.id)) continue;
        log(`  ${name}: ${c.id}`);
        try {
            out[c.id] = await c.run(server, ctx);
        } catch (error) {
            out[c.id] = { error: error?.message ?? String(error) };
        }
    }
    for (const id of reportList) {
        const caseId = `report:${id}`;
        if (only && !only.test(caseId)) continue;
        log(`  ${name}: ${caseId}`);
        out[caseId] = await runReportCase(server, id, ctx, name === "local");
    }
    return out;
}

const isIds = (v) => v && typeof v === "object" && Array.isArray(v.ids);

function same(a, b) {
    if (typeof a === "number" && typeof b === "number") {
        return (
            Math.abs(a - b) <= 0.005 + 1e-9 * Math.max(Math.abs(a), Math.abs(b))
        );
    }
    if (isIds(a) && isIds(b)) {
        return (
            a.ids.length === b.ids.length &&
            a.ids.every((x, i) => x === b.ids[i])
        );
    }
    return JSON.stringify(a) === JSON.stringify(b);
}

function show(v) {
    if (v === undefined) return "—";
    if (isIds(v)) return `${v.ids.length} ids`;
    if (typeof v === "number") return String(Math.round(v * 100) / 100);
    return String(v);
}

function setDetail(h, l) {
    const hs = new Set(h.ids);
    const ls = new Set(l.ids);
    const hostedOnly = h.ids.filter((x) => !ls.has(x));
    const localOnly = l.ids.filter((x) => !hs.has(x));
    return `${h.ids.length - hostedOnly.length} shared; hosted only: ${hostedOnly.join(", ") || "none"}; local only: ${localOnly.join(", ") || "none"}`;
}

const isField = (metric) => metric.startsWith("field:");
const hasFields = (out) => Object.keys(out).some(isField);

function compare(hosted, local) {
    const rows = [];
    const cases = [...new Set([...Object.keys(hosted), ...Object.keys(local)])];
    for (const caseId of cases) {
        const h = hosted[caseId] ?? {};
        const l = local[caseId] ?? {};
        // Field names can only be compared when both sides returned a row.
        const compareFields = hasFields(h) && hasFields(l);
        const metrics = [...new Set([...Object.keys(h), ...Object.keys(l)])];
        for (const metric of metrics) {
            if (metric === "range") continue;
            if (isField(metric) && !compareFields) continue;
            const hv = h[metric];
            const lv = l[metric];
            let status;
            if (hv !== undefined && lv !== undefined)
                status = same(hv, lv) ? "match" : "differs";
            else status = hv === undefined ? "local only" : "hosted only";
            if (status === "match") {
                rows.push({ caseId, metric, status, hv, lv });
                continue;
            }
            // Something only this server reports (a metric, or a report hosted
            // doesn't have) is an extra, not a gap.
            const extra =
                (status === "local only" && metric !== "error") ||
                (status === "hosted only" && metric === "error");
            const gap =
                caseId === "tools"
                    ? undefined
                    : extra
                      ? { note: "Extra: only this server reports it." }
                      : knownGap(caseId, metric);
            const detail =
                isIds(hv) && isIds(lv) ? setDetail(hv, lv) : undefined;
            rows.push({ caseId, metric, status, hv, lv, gap, detail });
        }
    }
    return rows;
}

function toolRows(hosted, local) {
    const reference = JSON.parse(
        readFileSync(
            path.join(root, "reference", "reporting-mcp-tools.json"),
            "utf8",
        ),
    );
    const unmirrored = new Set(
        reference.tools.filter((t) => t.mirrored === "no").map((t) => t.name),
    );
    const h = new Set(hosted.tools?.names?.ids ?? []);
    const l = new Set(local.tools?.names?.ids ?? []);
    return {
        missing: [...h]
            .filter((t) => !l.has(t))
            .map((t) => ({ tool: t, known: unmirrored.has(t) })),
        extra: [...l].filter((t) => !h.has(t)),
    };
}

function markdown(ctx, rows, tools, stamp) {
    const lines = [
        `# Parity report ${stamp}`,
        "",
        `Hosted: ${HOSTED_URL}. Month compared: ${ctx.monthLabel} (${ctx.month.startDate} to ${ctx.month.endDate}), studio timezone ${ctx.timeZone}. Answer tools that look at "now" ran at ${new Date().toISOString()}.`,
        "",
    ];
    const count = (s) => rows.filter(s).length;
    lines.push(
        `- Matching metrics: ${count((r) => r.status === "match")}`,
        `- Known differences: ${count((r) => r.status !== "match" && r.gap)}`,
        `- **New differences: ${count((r) => r.status !== "match" && !r.gap)}**`,
        `- Hosted tools missing locally: ${tools.missing.map((t) => `${t.tool}${t.known ? "" : " (NEW)"}`).join(", ") || "none"}`,
        `- Local-only tools: ${tools.extra.join(", ") || "none"}`,
        "",
    );
    const table = (title, list, withNote) => {
        if (!list.length) return;
        lines.push(
            `## ${title}`,
            "",
            `| Case | Metric | Hosted | Local | ${withNote ? "Note" : "Detail"} |`,
            "| --- | --- | --- | --- | --- |",
        );
        for (const r of list) {
            const note = withNote ? r.gap.note : (r.detail ?? r.status);
            lines.push(
                `| ${r.caseId} | ${r.metric} | ${show(r.hv)} | ${show(r.lv)} | ${String(note).replaceAll("|", "\\|")} |`,
            );
        }
        lines.push("");
    };
    table(
        "New differences",
        rows.filter(
            (r) => r.status !== "match" && !r.gap && r.caseId !== "tools",
        ),
        false,
    );
    table(
        "Known differences",
        rows.filter((r) => r.status !== "match" && r.gap),
        true,
    );
    // Matching field names are counted above but not listed.
    table(
        "Matches",
        rows.filter(
            (r) =>
                r.status === "match" &&
                r.caseId !== "tools" &&
                !isField(r.metric),
        ),
        false,
    );
    return lines.join("\n");
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const outDir = path.join(root, "parity", "out", stamp);
mkdirSync(outDir, { recursive: true });

log("Connecting to the local server (dist/index.js) ...");
const local = await connectLocal();
const ctx = await contextFor(local);
log(`Comparing ${ctx.monthLabel}; studio timezone ${ctx.timeZone}.`);

let hostedServer;
if (!opts["local-only"]) {
    log(`Connecting to ${HOSTED_URL} ...`);
    hostedServer = await connectHosted();
}

const localReports = reportIds((await local.call("list_reports")).data);
const hostedReports = hostedServer
    ? reportIds((await hostedServer.call("list_reports")).data)
    : [];
const reportList = [...new Set([...hostedReports, ...localReports])].sort();

log("Collecting local results ...");
const localOut = await collect(local, "local", ctx, reportList);
writeFileSync(
    path.join(outDir, "local.json"),
    JSON.stringify(localOut, null, 2),
);
await local.close();

if (!hostedServer) {
    log(`Local results written to ${path.relative(root, outDir)}/local.json`);
    process.exit(0);
}

log("Collecting hosted results ...");
const hostedOut = await collect(hostedServer, "hosted", ctx, reportList);
writeFileSync(
    path.join(outDir, "hosted.json"),
    JSON.stringify(hostedOut, null, 2),
);
await hostedServer.close();

const rows = compare(hostedOut, localOut);
const tools = toolRows(hostedOut, localOut);
writeFileSync(
    path.join(outDir, "report.md"),
    markdown(ctx, rows, tools, stamp),
);

const fresh = rows.filter(
    (r) => r.status !== "match" && !r.gap && r.caseId !== "tools",
);
const newTools = tools.missing.filter((t) => !t.known);
console.log(
    `matches ${rows.filter((r) => r.status === "match").length}, known differences ${rows.filter((r) => r.status !== "match" && r.gap).length}, new differences ${fresh.length}, new hosted tools ${newTools.length}`,
);
for (const r of fresh) {
    console.log(
        `  NEW ${r.caseId} ${r.metric}: hosted ${show(r.hv)}, local ${show(r.lv)}${r.detail ? ` (${r.detail})` : ""}`,
    );
}
for (const t of newTools) console.log(`  NEW hosted tool: ${t.tool}`);
console.log(`Report: ${path.relative(root, path.join(outDir, "report.md"))}`);
process.exit(fresh.length || newTools.length ? 1 : 0);
