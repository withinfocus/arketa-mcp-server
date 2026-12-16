// Comparison cases. Each case calls the same tool on both servers and reduces
// the response to flat metrics (numbers, strings or id sets) so the two can be
// compared even where the response shapes differ. Metrics never include
// client names or contact details; id sets hold client ids only.

const num = (v) =>
    typeof v === "number" && Number.isFinite(v) ? v : (v ?? null);

/** `{ ids: [...] }` marks a metric compared as a set. */
const ids = (list) => ({ ids: [...new Set(list.filter(Boolean))].sort() });

/** Finds the first array of objects anywhere in `data` that has `key`. */
function findArray(data, key, depth = 0) {
    if (!data || typeof data !== "object" || depth > 4) return undefined;
    if (Array.isArray(data)) {
        if (data.some((x) => x && typeof x === "object" && key in x))
            return data;
        return undefined;
    }
    for (const value of Object.values(data)) {
        const found = findArray(value, key, depth + 1);
        if (found) return found;
    }
    return undefined;
}

const errorOf = (data) => (data && "error" in data ? data.error : undefined);

function kpiMetrics(data) {
    const out = {};
    const list = Array.isArray(data.metrics)
        ? data.metrics.map((m) => [m.key, m])
        : Object.entries(data.metrics ?? {});
    for (const [key, m] of list) {
        out[key] = num(m?.value);
        out[`${key}.previous`] = num(m?.previous);
    }
    return out;
}

function breakdownMetrics(prefix, b) {
    const out = {};
    if (!b) return out;
    if ("total" in b) out[`${prefix}.total`] = num(b.total);
    if ("previousTotal" in b)
        out[`${prefix}.previousTotal`] = num(b.previousTotal);
    if ("count" in b) out[`${prefix}.count`] = num(b.count);
    for (const row of b.rows ?? []) {
        out[`${prefix}[${row.key}].amount`] = num(row.amount);
        out[`${prefix}[${row.key}].count`] = num(row.count);
    }
    return out;
}

/** Row count and top-level aggregate totals from either run_report shape. */
function reportMetrics(data) {
    const out = {};
    out.rows = num(
        data.rowCount ?? data.totalRows ?? data.aggregates?.rowCount,
    );
    const totals = data.aggregates?.totals ?? data.aggregates ?? {};
    for (const [key, value] of Object.entries(totals)) {
        if (typeof value === "number") out[`agg.${key}`] = value;
    }
    return out;
}

export const RISK_REASONS = [
    "past_due",
    "past_due_lost",
    "cancel_pending",
    "contract_ending",
    "churn_risk",
    "lapsed_regular",
    "pack_expiring_unused",
    "intro_expiring",
    "intro_stalled",
    "intro_cold",
];

/**
 * The fixed cases. `ctx` has `month` ({ startDate, endDate } for the last full
 * month), `today` and `nextWeek` (studio-local YYYY-MM-DD).
 */
export const CASES = [
    {
        id: "studio_context",
        run: async (s) => {
            const { data } = await s.call("get_studio_context");
            if (errorOf(data)) return { error: errorOf(data) };
            const studio = data.studio ?? data;
            return {
                name: studio.name ?? null,
                timezone: studio.timezone ?? null,
                currency: studio.currency ?? null,
                locations: num(data.locations?.length ?? null),
                instructors: num(
                    data.instructors?.length ?? data.staff?.length,
                ),
            };
        },
    },
    {
        id: "studio_kpis",
        run: async (s) => {
            const { data } = await s.call("studio_kpis", {
                period: "last_month",
            });
            return errorOf(data) ? { error: errorOf(data) } : kpiMetrics(data);
        },
    },
    {
        id: "sales_summary",
        run: async (s) => {
            const { data } = await s.call("sales_summary", {
                period: "last_month",
            });
            if (errorOf(data)) return { error: errorOf(data) };
            const b = data.breakdowns ?? {};
            return {
                ...breakdownMetrics("category", b.category),
                ...breakdownMetrics("pricingOption", b.pricingOption),
                ...breakdownMetrics("source", b.source),
                ...breakdownMetrics("refunds", b.refunds),
                ...breakdownMetrics("tips", b.tips),
            };
        },
    },
    {
        id: "clients_at_risk",
        run: async (s) => {
            const out = {};
            for (const reason of RISK_REASONS) {
                const { data } = await s.call("clients_at_risk", {
                    reasons: [reason],
                    limit: 25,
                });
                if (errorOf(data)) {
                    out[`${reason}.count`] =
                        `error: ${String(errorOf(data)).slice(0, 80)}`;
                    continue;
                }
                const count = Array.isArray(data.byReason)
                    ? data.byReason.find((r) => r.reason === reason)?.count
                    : data.totals?.[reason];
                const people = data.clients ?? data.people ?? [];
                out[`${reason}.count`] = num(count ?? null);
                out[`${reason}.clientIds`] = ids(people.map((p) => p.clientId));
            }
            return out;
        },
    },
    {
        id: "studio_brief",
        run: async (s) => {
            const { data } = await s.call("studio_brief");
            if (errorOf(data)) return { error: errorOf(data) };
            const out = {};
            for (const f of data.findings ?? []) {
                out[`${f.reason}.clients`] = num(
                    f.clients ?? f.count ?? f.people,
                );
            }
            return out;
        },
    },
    {
        id: "schedule_attention",
        run: async (s) => {
            const { data } = await s.call("schedule_attention", { days: 3 });
            if (errorOf(data)) return { error: errorOf(data) };
            const c = data.counts ?? {};
            return {
                classes: num(c.classes ?? data.classesChecked),
                underFilled: num(c.underFilled),
                waitlisted: num(c.waitlisted),
                noTeacher: num(c.noHost ?? c.noTeacher),
                underFilledIds: ids(
                    (data.underFilled ?? []).map((x) => x.classId ?? x.id),
                ),
            };
        },
    },
    {
        id: "get_schedule",
        run: async (s, ctx) => {
            const { data } = await s.call("get_schedule", {
                startDate: ctx.today,
                endDate: ctx.nextWeek,
                limit: 500,
            });
            if (errorOf(data)) return { error: errorOf(data) };
            const classes = data.classes ?? findArray(data, "name") ?? [];
            return {
                classes: num(data.classCount ?? classes.length),
                booked: classes.reduce(
                    (sum, c) => sum + (c.totalBooked ?? c.booked ?? 0),
                    0,
                ),
                capacity: classes.reduce(
                    (sum, c) => sum + (c.maxCapacity ?? c.capacity ?? 0),
                    0,
                ),
                classIds: ids(classes.map((c) => c.classId ?? c.id)),
            };
        },
    },
    {
        id: "catalog",
        run: async (s) => {
            const out = {};
            for (const [tool, key] of [
                ["list_services", "services"],
                ["list_forms", "forms"],
                ["list_offerings", "offerings"],
            ]) {
                const { data } = await s.call(tool);
                out[key] = errorOf(data)
                    ? `error: ${String(errorOf(data)).slice(0, 80)}`
                    : num(data[key]?.length ?? null);
            }
            return out;
        },
    },
];

/** Report ids from a list_reports response (either server's shape). */
export function reportIds(data) {
    const found = new Set();
    const walk = (v, depth = 0) => {
        if (!v || typeof v !== "object" || depth > 5) return;
        if (Array.isArray(v)) {
            for (const item of v) {
                if (
                    item &&
                    typeof item.id === "string" &&
                    ("title" in item || "domain" in item)
                ) {
                    found.add(item.id);
                } else walk(item, depth + 1);
            }
            return;
        }
        for (const value of Object.values(v)) walk(value, depth + 1);
    };
    walk(data);
    return [...found].sort();
}

/** The first row of a run_report response (either server's shape). */
const firstRow = (data) =>
    Array.isArray(data?.rows) &&
    data.rows[0] &&
    typeof data.rows[0] === "object"
        ? data.rows[0]
        : undefined;

/**
 * Row field names as `field:<name>` metrics, so a renamed or missing field
 * shows up as a difference. Only names are kept, never values. `aliases`
 * (local only, from describe_report's fieldAliases) are names run_report
 * also accepts, so they count as present.
 */
function fieldMetrics(row, aliases = {}) {
    const out = {};
    if (!row) return out;
    for (const key of Object.keys(row)) out[`field:${key}`] = "present";
    for (const [alias, target] of Object.entries(aliases)) {
        if (target in row) out[`field:${alias}`] = "present";
    }
    return out;
}

/**
 * Runs one report for the month, falling back to no date range when the
 * report rejects one (snapshot reports). With `withAliases`, also reads the
 * report's fieldAliases from describe_report (this server's extension).
 */
export async function runReportCase(s, report, ctx, withAliases = false) {
    let { data } = await s.call("run_report", {
        report,
        ...ctx.month,
        limit: 1,
    });
    let range = "month";
    if (errorOf(data)) {
        const retry = await s.call("run_report", { report, limit: 1 });
        if (!errorOf(retry.data)) {
            data = retry.data;
            range = "all";
        }
    }
    if (errorOf(data)) return { error: String(errorOf(data)).slice(0, 160) };
    let aliases = {};
    if (withAliases) {
        const described = await s.call("describe_report", { report });
        aliases = described.data?.fieldAliases ?? {};
    }
    return {
        range,
        ...reportMetrics(data),
        ...fieldMetrics(firstRow(data), aliases),
    };
}
