export function tally(runs) {
  const count = (status) => runs.filter((r) => r.status === status).length;
  return {
    pass: count("pass"),
    fail: count("fail"),
    unverified: count("unverified"),
    error: count("error"),
    n: runs.length,
    passRate: runs.length ? count("pass") / runs.length : null,
  };
}
export function promptSummary(runs) {
  const grouped = (key) =>
    Object.entries(Object.groupBy(runs, (row) => row[key]));
  return {
    overall: tally(runs),
    firstAttempt: tally(
      runs.map((r) => (r.priorErrors?.length ? { ...r, status: "error" } : r)),
    ),
    categories: Object.fromEntries(
      grouped("category").map(([k, rs]) => [k, tally(rs)]),
    ),
    cases: Object.fromEntries(
      grouped("id").map(([k, rs]) => [
        k,
        {
          ...tally(rs),
          flaky:
            rs.some((r) => r.status === "pass") &&
            rs.some((r) => r.status === "fail"),
        },
      ]),
    ),
  };
}
export const intervals = {
  speechEndToFinalTranscript: ["speechEnd", "transcript"],
  transcriptToVehicleCommand: ["transcript", "command"],
  actionResultToFirstReplyAudio: ["actionResult", "replyAudio"],
  announcementToFirstWarningAudio: ["announcement", "warningAudio"],
};
export function latencySummary(runs) {
  return Object.fromEntries(
    Object.keys(intervals).map((name) => {
      const values = runs
        .map((r) => r.ms[name])
        .filter(Number.isFinite)
        .sort((a, b) => a - b);
      const quantile = (q) => values[Math.ceil(q * values.length) - 1] ?? null;
      return [
        name,
        { n: values.length, p50: quantile(0.5), p90: quantile(0.9) },
      ];
    }),
  );
}
