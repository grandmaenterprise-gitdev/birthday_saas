'use strict';

/**
 * In-process telemetry for the Super Admin security + health screens.
 *
 * No external dependency: the dashboard only needs a rolling view of traffic,
 * rate-limit rejections, response times and error counts. Everything resets on
 * restart, which is honest for an in-memory limiter (the limits themselves also
 * reset on restart - see docs/API_DOCUMENTATION.md).
 */

const MAX_VIOLATIONS = 100;
const MAX_IPS = 5000;

function createRateTelemetry() {
  const startedAt = Date.now();
  const requestsByIp = new Map(); // ip -> [{at, path}]
  const violations = []; // newest first
  const responseTimes = []; // last 2000 ms values
  const hourly = new Map(); // yyyy-mm-ddThh -> count
  const dayKey = () => new Date().toISOString().slice(0, 13);
  let totalRequests = 0;
  let totalErrors = 0;

  function pruneIp(ip, now) {
    const cutoff = now - 60 * 60 * 1000;
    const rows = (requestsByIp.get(ip) || []).filter((row) => row.at >= cutoff);
    if (rows.length) requestsByIp.set(ip, rows);
    else requestsByIp.delete(ip);
    return rows;
  }

  function recordRequest(req) {
    totalRequests += 1;
    const now = Date.now();
    const ip = String((req && req.ip) || 'unknown');
    const rows = pruneIp(ip, now);
    rows.push({ at: now, path: String((req && req.originalUrl) || req.url || '').slice(0, 180) });
    if (rows.length > 3000) rows.splice(0, rows.length - 3000);
    requestsByIp.set(ip, rows);
    const key = dayKey();
    hourly.set(key, (hourly.get(key) || 0) + 1);
    if (hourly.size > 48) {
      const keys = [...hourly.keys()].sort();
      for (const old of keys.slice(0, hourly.size - 24)) hourly.delete(old);
    }
    if (requestsByIp.size > MAX_IPS) {
      const cutoff = now - 60 * 60 * 1000;
      for (const [entry, list] of requestsByIp) {
        if (!list.length || list[list.length - 1].at < cutoff) requestsByIp.delete(entry);
      }
    }
  }

  function recordResponse(res, elapsedMs) {
    if (Number.isFinite(elapsedMs) && elapsedMs >= 0) {
      responseTimes.push(elapsedMs);
      if (responseTimes.length > 2000) responseTimes.splice(0, responseTimes.length - 2000);
    }
    if (res && Number(res.statusCode) >= 500) totalErrors += 1;
  }

  function violation(ip, endpoint, reason = 'rate_limit') {
    violations.unshift({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      ip: String(ip || 'unknown'),
      endpoint: String(endpoint || '').slice(0, 180),
      reason: String(reason || 'rate_limit').slice(0, 80),
      at: new Date().toISOString(),
    });
    if (violations.length > MAX_VIOLATIONS) violations.length = MAX_VIOLATIONS;
  }

  function topIps(limit = 10) {
    const now = Date.now();
    return [...requestsByIp.entries()]
      .map(([ip, rows]) => {
        const fresh = rows.filter((row) => row.at >= now - 60 * 60 * 1000);
        return { ip, count: fresh.length, lastPath: fresh[fresh.length - 1]?.path || '' };
      })
      .filter((row) => row.count > 0)
      .sort((a, b) => b.count - a.count)
      .slice(0, limit);
  }

  function hourlySeries(hours = 24) {
    const out = [];
    const now = new Date();
    for (let index = hours - 1; index >= 0; index -= 1) {
      const date = new Date(now.getTime() - index * 60 * 60 * 1000);
      const key = date.toISOString().slice(0, 13);
      out.push({ hour: `${key}:00Z`, count: hourly.get(key) || 0 });
    }
    return out;
  }

  function p95() {
    if (!responseTimes.length) return 0;
    const sorted = [...responseTimes].sort((a, b) => a - b);
    return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]);
  }

  function snapshot() {
    return {
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      totalRequests,
      totalErrors,
      errorRate: totalRequests ? Math.round((totalErrors / totalRequests) * 10000) / 100 : 0,
      p95Ms: p95(),
      memory: process.memoryUsage(),
      node: process.version,
      startedAt: new Date(startedAt).toISOString(),
    };
  }

  return {
    recordRequest,
    recordResponse,
    violation,
    topIps,
    hourlySeries,
    p95,
    snapshot,
    getViolations: () => violations.slice(0, MAX_VIOLATIONS),
    clear: () => {
      requestsByIp.clear();
      violations.length = 0;
      responseTimes.length = 0;
      hourly.clear();
    },
  };
}

module.exports = { createRateTelemetry };
