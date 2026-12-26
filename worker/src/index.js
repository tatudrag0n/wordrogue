/**
 * Wordrogue API
 *
 * Endpoints:
 *   POST /api/submit                     { type: "word"|"bug", payload, turnstileToken? }
 *   GET  /api/submissions?type=&status=&limit=&offset=   (X-Admin-Token)
 *   GET  /api/health
 *
 * Storage: D1 (binding DB)
 * Spam protection: Cloudflare Turnstile (verified when a token is supplied)
 * Notifications: 受け取ったフィードバックを管理者へメール通知する
 *                (Cloudflare Email Service の send_email バインディング)
 */

const ALLOWED_TYPES = new Set(["word", "bug"]);

function corsHeaders(origin, env) {
  const allowed = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  let ok = allowed.includes(origin) ? origin : null;
  if (!ok && origin) {
    // 自プロジェクトの Pages デプロイ URL (<hash>.wordrogue.pages.dev) だけを許可する。
    // 他人の *.pages.dev や任意ポートの localhost は許可しない。
    try {
      const u = new URL(origin);
      if (u.protocol === "https:" && u.hostname.endsWith(".wordrogue.pages.dev")) {
        ok = origin;
      }
    } catch (e) {}
  }
  // 許可外オリジンには ACAO を返さない (ブラウザ側でブロックされる)。
  if (!ok) return { Vary: "Origin" };
  return {
    "Access-Control-Allow-Origin": ok,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Admin-Token",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function json(data, status = 200, origin = null, env = null) {
  const headers = { "Content-Type": "application/json; charset=utf-8" };
  if (origin && env) Object.assign(headers, corsHeaders(origin, env));
  return new Response(JSON.stringify(data), { status, headers });
}

async function verifyTurnstile(token, ip, env) {
  if (!token) return false;
  const form = new FormData();
  form.append("secret", env.TURNSTILE_SECRET);
  form.append("response", token);
  if (ip) form.append("remoteip", ip);
  let res;
  try {
    res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body: form,
    });
  } catch (e) {
    return false;
  }
  if (!res.ok) return false;
  const data = await res.json().catch(() => null);
  return !!(data && data.success);
}

function hashIp(ip) {
  // Lightweight, non-reversible-ish bucketing for rate limiting / dedup.
  if (!ip) return null;
  // Use a simple FNV-1a over the ip + a salt-ish constant; not cryptographic.
  let h = 2166136261;
  const s = ip + "|wordrogue";
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

function clientIp(request) {
  return request.headers.get("CF-Connecting-IP") || request.headers.get("x-forwarded-for") || "";
}

async function handleHealth(request, env, origin) {
  return json({
    ok: true,
    service: "wordrogue-api",
    time: new Date().toISOString(),
    // 通知メールが「設定されているか」だけを返す。宛先そのものは出さない。
    feedback_email: {
      configured: !!(env.EMAIL && env.FEEDBACK_EMAIL_TO && env.FEEDBACK_EMAIL_FROM),
    },
  }, 200, origin, env);
}

// ── フィードバックのメール通知 ────────────────────────────────────────────

const TYPE_LABEL = { word: "語の投稿", bug: "不具合報告" };

/**
 * 通知メールの 1 時間あたりの上限。
 * IP を分散されても受信箱と送信ドメインの評価を焼かないための歯止め。
 * 上限を超えてもフィードバック自体は保存される (通知だけ止まる)。
 */
const EMAIL_HOURLY_LIMIT = 30;

function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** payload を「項目名 → 値」の並びに落とす。空の項目は後で捨てる。 */
function feedbackFields(type, payload) {
  if (type === "word") {
    return [
      ["語", payload.word],
      ["分類", payload.category],
      ["属性", payload.element],
      ["メモ", payload.note],
      ["投稿者", payload.name],
    ];
  }
  return [
    ["タイトル", payload.title],
    ["詳細", payload.description],
    ["環境", payload.environment],
    ["報告者", payload.name],
    ["User-Agent", payload.userAgent],
  ];
}

function adminUrl(env) {
  const base = (env.SITE_URL || "https://wordrogue.pages.dev").replace(/\/+$/, "");
  return base + "/admin.html";
}

function buildFeedbackEmail(env, detail) {
  const label = TYPE_LABEL[detail.type] || detail.type;
  const id = String(detail.id == null ? "-" : detail.id);
  const fields = feedbackFields(detail.type, detail.payload)
    .filter(([, v]) => v != null && String(v).trim() !== "");

  const text = [
    `${label}を受け取りました (ID: ${id})`,
    "",
    ...fields.map(([k, v]) => `${k}: ${v}`),
    "",
    `ボット確認: ${detail.turnstileOk ? "通過" : "なし"}`,
    `受信時刻: ${new Date().toISOString()}`,
    `管理画面: ${adminUrl(env)}`,
  ].join("\n");

  const rows = fields.map(([k, v]) =>
    '<tr><th align="left" style="padding:2px 12px 2px 0;vertical-align:top">' + escapeHtml(k) + "</th>" +
    '<td style="padding:2px 0;white-space:pre-wrap">' + escapeHtml(v) + "</td></tr>"
  ).join("");

  const html = [
    '<div style="font-family:system-ui,sans-serif;font-size:14px;line-height:1.6">',
    `<p style="margin:0 0 8px"><strong>${escapeHtml(label)}</strong> (ID: ${escapeHtml(id)})</p>`,
    `<table style="border-collapse:collapse">${rows}</table>`,
    `<p style="margin:12px 0 0;color:#666;font-size:12px">管理画面: ` +
      `<a href="${escapeHtml(adminUrl(env))}">admin.html</a> (ID ${escapeHtml(id)})</p>`,
    "</div>",
  ].join("");

  return {
    to: env.FEEDBACK_EMAIL_TO,
    from: { email: env.FEEDBACK_EMAIL_FROM, name: env.FEEDBACK_EMAIL_FROM_NAME || "Wordrogue" },
    subject: `[Wordrogue] ${label} #${id}`,
    text,
    html,
  };
}

/**
 * 直近 1 時間の受付が上限を超えていないか。
 * 数えられないときは通知する側に倒す (通知は二次的な副作用なので、止めるより出す)。
 */
async function overHourlyLimit(env) {
  try {
    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS c FROM submissions WHERE created_at > datetime('now','-1 hour')"
    ).first();
    return !!(row && row.c >= EMAIL_HOURLY_LIMIT);
  } catch (e) {
    return false;
  }
}

/**
 * フィードバックを管理者へメール通知する。
 * 呼び出し側が待たなくてもいいように、例外を投げずに結果を返す。
 */
async function notifyByEmail(env, detail) {
  if (!env.EMAIL || !env.FEEDBACK_EMAIL_TO || !env.FEEDBACK_EMAIL_FROM) {
    return { sent: false, reason: "not_configured" };
  }
  if (await overHourlyLimit(env)) {
    return { sent: false, reason: "hourly_limit" };
  }
  let message;
  try {
    message = buildFeedbackEmail(env, detail);
  } catch (e) {
    return { sent: false, reason: "build_failed", message: e && e.message };
  }
  try {
    const res = await env.EMAIL.send(message);
    return { sent: true, messageId: (res && res.messageId) || null };
  } catch (e) {
    // E_SENDER_NOT_VERIFIED / E_RECIPIENT_NOT_ALLOWED / E_RATE_LIMIT_EXCEEDED など。
    return { sent: false, reason: (e && e.code) || "send_failed", message: e && e.message };
  }
}

/**
 * 通知は「送れたら送る」。送信の成否でフィードバックの受付を落とさない。
 */
function scheduleNotify(env, ctx, detail) {
  const job = notifyByEmail(env, detail).then((r) => {
    if (!r.sent && r.reason !== "not_configured") {
      console.error("feedback email failed:", r.reason, r.message || "");
    }
    return r;
  });
  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(job);
    return null;
  }
  return job;
}

// ── フィードバック ────────────────────────────────────────────────────────

async function handleSubmit(request, env, origin, ctx) {
  let body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ ok: false, error: "invalid_json" }, 400, origin, env);
  }
  const type = body && body.type;
  if (!ALLOWED_TYPES.has(type)) {
    return json({ ok: false, error: "invalid_type" }, 400, origin, env);
  }
  const payload = body && body.payload;
  if (!payload || typeof payload !== "object") {
    return json({ ok: false, error: "invalid_payload" }, 400, origin, env);
  }

  // ハニーポット。bot が埋めたら成功したふりをして捨てる。
  if (typeof body.hp === "string" && body.hp.trim() !== "") {
    return json({ ok: true, id: 0 }, 201, origin, env);
  }

  // Basic validation per type
  if (type === "word") {
    const word = String(payload.word || "").trim();
    if (!word || word.length > 20) {
      return json({ ok: false, error: "invalid_word" }, 400, origin, env);
    }
  } else {
    const title = String(payload.title || "").trim();
    if (!title || title.length > 200) {
      return json({ ok: false, error: "invalid_title" }, 400, origin, env);
    }
  }

  const ip = clientIp(request);
  const ipHash = hashIp(ip);

  // Turnstile は「取れたときだけ必須」。取れない環境でも送信できるようにする。
  const token = body.turnstileToken;
  let turnstileOk = false;
  if (token) {
    turnstileOk = await verifyTurnstile(token, ip, env);
    if (!turnstileOk) {
      return json({ ok: false, error: "turnstile_failed" }, 403, origin, env);
    }
  }

  // Turnstile なしの送信は厳しめに絞る (1 時間 5 件)。
  const windowLimit = turnstileOk ? 20 : 5;
  if (ipHash) {
    const recent = await env.DB.prepare(
      "SELECT COUNT(*) AS c FROM submissions WHERE ip_hash = ? AND created_at > datetime('now','-1 hour')"
    ).bind(ipHash).first();
    if (recent && recent.c >= windowLimit) {
      return json({ ok: false, error: "rate_limited" }, 429, origin, env);
    }
  }

  const payloadStr = JSON.stringify(payload);
  if (payloadStr.length > 20000) {
    return json({ ok: false, error: "payload_too_large" }, 413, origin, env);
  }

  const stmt = env.DB.prepare(
    "INSERT INTO submissions (type, payload, turnstile_ok, ip_hash) VALUES (?, ?, ?, ?)"
  ).bind(type, payloadStr, turnstileOk ? 1 : 0, ipHash);
  const result = await stmt.run();
  const id = result && result.meta && result.meta.last_row_id;

  // 管理者へのメール通知。保存は済んでいるので、失敗しても受付は成功で返す。
  const pending = scheduleNotify(env, ctx, { id, type, payload, turnstileOk });
  if (pending) await pending;

  return json({ ok: true, id }, 201, origin, env);
}

async function handleList(request, env, origin) {
  const token = request.headers.get("X-Admin-Token");
  if (!token || token !== env.ADMIN_TOKEN) {
    return json({ ok: false, error: "unauthorized" }, 401, origin, env);
  }
  const url = new URL(request.url);
  const type = url.searchParams.get("type");
  const status = url.searchParams.get("status");
  const limit = Math.min(parseInt(url.searchParams.get("limit") || "50", 10) || 50, 200);
  const offset = Math.max(parseInt(url.searchParams.get("offset") || "0", 10) || 0, 0);

  let sql = "SELECT id, type, payload, status, turnstile_ok, ip_hash, created_at FROM submissions";
  const conds = [];
  const binds = [];
  if (type) { conds.push("type = ?"); binds.push(type); }
  if (status) { conds.push("status = ?"); binds.push(status); }
  if (conds.length) sql += " WHERE " + conds.join(" AND ");
  sql += " ORDER BY id DESC LIMIT ? OFFSET ?";
  binds.push(limit, offset);

  const stmt = env.DB.prepare(sql).bind(...binds);
  const rows = await stmt.all();
  const items = (rows.results || []).map((r) => ({
    id: r.id,
    type: r.type,
    payload: safeParse(r.payload),
    status: r.status,
    turnstile_ok: !!r.turnstile_ok,
    created_at: r.created_at,
  }));
  return json({ ok: true, items, limit, offset }, 200, origin, env);
}

function safeParse(s) {
  try { return JSON.parse(s); } catch (e) { return s; }
}

// ── ランキング ────────────────────────────────────────────────────────────

const int = (v, min, max, dflt) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.max(min, Math.min(max, Math.round(n)));
};

async function handleScore(request, env, origin) {
  let body;
  try { body = await request.json(); } catch (e) {
    return json({ ok: false, error: "invalid_json" }, 400, origin, env);
  }
  if (!body || typeof body !== "object") return json({ ok: false, error: "invalid_body" }, 400, origin, env);
  // ハニーポット。
  if (typeof body.hp === "string" && body.hp.trim() !== "") return json({ ok: true, id: 0 }, 201, origin, env);

  const stage = int(body.stage, 1, 99, 0);
  const score = int(body.score, 0, 1e9, -1);
  if (!stage || score < 0) return json({ ok: false, error: "invalid_score" }, 400, origin, env);
  const dmg = int(body.dmg, 0, 1e9, 0);
  const kills = int(body.kills, 0, 1e6, 0);
  const level = int(body.level, 1, 999, 1);
  const cleared = body.cleared ? 1 : 0;
  const name = String(body.name || "名無し").trim().slice(0, 20) || "名無し";

  let weapons = [];
  if (Array.isArray(body.weapons)) {
    weapons = body.weapons.slice(0, 6).map((w) => ({
      name: String(w && w.name || "").slice(0, 40),
      dmg: int(w && w.dmg, 0, 1e9, 0),
    })).filter((w) => w.name);
  }

  const ipHash = hashIp(clientIp(request));
  if (ipHash) {
    const recent = await env.DB.prepare(
      "SELECT COUNT(*) AS c FROM scores WHERE ip_hash = ? AND created_at > datetime('now','-10 seconds')"
    ).bind(ipHash).first();
    if (recent && recent.c >= 1) return json({ ok: false, error: "rate_limited" }, 429, origin, env);
  }

  const result = await env.DB.prepare(
    "INSERT INTO scores (name, stage, score, dmg, kills, level, cleared, weapons, ip_hash) VALUES (?,?,?,?,?,?,?,?,?)"
  ).bind(name, stage, score, dmg, kills, level, cleared, JSON.stringify(weapons), ipHash).run();
  const id = result && result.meta && result.meta.last_row_id;

  const rankRow = await env.DB.prepare("SELECT COUNT(*) AS c FROM scores WHERE score > ?").bind(score).first();
  return json({ ok: true, id, rank: (rankRow ? rankRow.c : 0) + 1 }, 201, origin, env);
}

async function handleLeaderboard(request, env, origin) {
  const url = new URL(request.url);
  const stage = int(url.searchParams.get("stage"), 1, 99, 0);
  const limit = int(url.searchParams.get("limit"), 1, 100, 20);
  const rows = stage
    ? await env.DB.prepare(
        "SELECT name, stage, score, dmg, kills, level, cleared, created_at FROM scores WHERE stage = ? ORDER BY score DESC LIMIT ?"
      ).bind(stage, limit).all()
    : await env.DB.prepare(
        "SELECT name, stage, score, dmg, kills, level, cleared, created_at FROM scores ORDER BY score DESC LIMIT ?"
      ).bind(limit).all();
  return json({ ok: true, rows: (rows && rows.results) || [] }, 200, origin, env);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");

    if (request.method === "OPTIONS") {
      const headers = origin ? corsHeaders(origin, env) : {};
      return new Response(null, { status: 204, headers });
    }

    // Route
    if (url.pathname === "/api/health" && request.method === "GET") {
      return handleHealth(request, env, origin);
    }
    if (url.pathname === "/api/submit" && request.method === "POST") {
      return handleSubmit(request, env, origin, ctx);
    }
    if (url.pathname === "/api/submissions" && request.method === "GET") {
      return handleList(request, env, origin);
    }
    if (url.pathname === "/api/score" && request.method === "POST") {
      return handleScore(request, env, origin);
    }
    if (url.pathname === "/api/leaderboard" && request.method === "GET") {
      return handleLeaderboard(request, env, origin);
    }

    return json({ ok: false, error: "not_found" }, 404, origin, env);
  },
};
