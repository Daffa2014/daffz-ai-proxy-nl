// DaffzHub server (chat) - one self-contained file (helpers are inside, nothing else to upload)
const __mods = {
"_limits": function (module, exports, require) {
// DaffzHub limits (shared by msg and chat). Counts live in Supabase (dh_usage, dh_usage_day), never on the phone.
// Needs the SQL functions dh_take, dh_take_target and dh_day_inc (service key only).
const LIMITS = {
  msg: { max: 80, window: 86400 },        // messages per 24 hours
  control: { max: 2, window: 86400 },     // different players you may control per 24 hours
  chat: { max: 20, window: 86400 },       // ChatBot messages per 24 hours (base; tightened when the server is busy)
  strike: { max: 4, window: 86400 },      // 4 filter violations in 24 hours = 2 hour block
  fb: { max: 3, window: 86400 },          // feedback notes per user per 24 hours
  chatIp: { max: 60, window: 86400 },     // ChatBot messages per network (IP) per 24 hours, shared by everyone behind it
  chatYoung: 5,                           // ChatBot messages per 24 hours for an account younger than YOUNG_DAYS
};
const YOUNG_DAYS = 30;
const STRIKE_BAN_MS = 2 * 3600000;
const CHAT_DAY_MAX = Number(process.env.CHAT_DAY_MAX) || 1000;   // whole-server ChatBot messages per day (set it to about 80% of your Gemini quota)

function fmtWait(sec) {
  const h = Math.floor(sec / 3600), m = Math.ceil((sec % 3600) / 60);
  return h > 0 ? h + "h " + (m % 60) + "m" : Math.max(1, m) + "m";
}

// ---------------- message filter ----------------
const RUDE_LONG = ["anjing", "anjink", "bangsat", "bajingan", "kontol", "memek", "ngentot", "ngentod", "goblok", "tolol", "brengsek", "keparat", "pepek", "jancok", "jancuk", "fuck", "bitch", "nigger", "nigga", "cunt", "bastard", "asshole", "motherfucker", "whore", "slut"];
const RUDE_WORD = ["asu", "babi", "dick", "shit", "kntl", "mmk", "ajg", "anjg", "bgst", "tlol", "pussy", "fck"];
const SELL_VERB = ["jual", "jualan", "dijual", "wts", "sell", "selling", "sale", "beli", "wtb", "buy", "buying", "trade", "tuker", "jasa", "joki", "topup", "murah", "cheap"];
const SELL_NOUN = ["akun", "account", "acc", "robux", "rbx", "limited", "limiteds", "ugc", "gamepass", "rbxs", "cookie", "cookies", "item", "pet", "pets", "bahan", "nitro", "discord", "voucher"];
const MAP = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s", "!": "i" };

function normalize(text) {
  let t = String(text || "").toLowerCase();
  t = t.replace(/[01345 7@$!]/g, (c) => (MAP[c] !== undefined ? MAP[c] : c));
  t = t.replace(/(.)\1{2,}/g, "$1$1");           // aaaa -> aa
  return t;
}

// ---------------- links ----------------
const TLDS = "com|net|org|gg|xyz|io|ly|link|cc|tk|ml|ga|cf|gq|top|info|club|vip|site|online|shop|store|app|dev|ru|tv|sh|gl";
const LINK_RES = [
  /\bhttps?:\/\//, /\bwww\./, /\bwa\.me\b/, /\bt\.me\b/, /\bdiscord\.(gg|com)\b/, /\bgg\/[a-z0-9]{3,}/,
  new RegExp("\\b[a-z0-9-]{2,}\\.(" + TLDS + ")\\b"),
];
// true if the text has a link. roblox.com links are allowed. "site dot com" and "site (.) com" are caught too.
function hasLink(text) {
  let t = String(text || "").toLowerCase().replace(/\b([a-z0-9-]+\.)*roblox\.com\b/g, " ");
  const plain = (x) => LINK_RES.some((re) => re.test(x));
  if (plain(t)) return true;
  t = t.replace(/\s*[\(\[\{]\s*(dot|\.)\s*[\)\]\}]\s*/g, ".").replace(new RegExp("\\s+dot\\s+(?=(" + TLDS + ")\\b)", "g"), ".").replace(/\s*\.\s*(?=(com|gg|xyz|link)\b)/g, ".");
  return plain(t);
}

// returns null if the message is fine, or a short reason
function filterMessage(text) {
  const raw = String(text || "");
  if (hasLink(raw)) return "links are not allowed";
  const t = normalize(raw);
  const squashed = t.replace(/[^a-z]/g, "");     // "a n j i n g" and "a.n.j.i.n.g" are caught too
  for (const w of RUDE_LONG) {
    if (squashed.indexOf(w) >= 0) return "rude words";
  }
  const words = t.split(/[^a-z]+/).filter(Boolean);
  for (const w of words) {
    if (RUDE_WORD.indexOf(w) >= 0) return "rude words";
  }
  const hasVerb = words.some((w) => SELL_VERB.indexOf(w) >= 0);
  const hasNoun = words.some((w) => SELL_NOUN.indexOf(w) >= 0);
  const nums = /(\d+\s*(k|rb|ribu|rbx|robux|idr|rp)\b)|(\brp\s*\d)/i.test(raw);
  if (hasVerb && hasNoun) return "selling or buying accounts or items";
  if (hasNoun && nums && words.some((w) => ["akun", "account", "acc"].indexOf(w) >= 0)) return "selling or buying accounts or items";
  return null;
}

// the "DaffzBot" guard for the Message tab: text shapes that are spam or made to freeze other phones. Returns a short reason or null.
function spamCheck(text) {
  const raw = String(text || "");
  if (/(.)\1{11,}/u.test(raw)) return "spam text";
  if ((raw.match(/[\u200B-\u200F\u2028-\u202F\u2060-\u206F\uFEFF]/g) || []).length >= 3) return "hidden characters";
  if ((raw.match(/[\u0300-\u036F\u0483-\u0489\u1AB0-\u1AFF\u1DC0-\u1DFF\u20D0-\u20FF]/g) || []).length >= 8) return "spam text";
  if (/\S{46,}/.test(raw)) return "spam text";
  const words = raw.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length >= 8) {
    const c = {};
    let top = 0;
    for (const w of words) { c[w] = (c[w] || 0) + 1; if (c[w] > top) top = c[w]; }
    if (top >= 6 && top / words.length >= 0.6) return "repeated words";
  }
  return null;
}

// ---------------- Supabase helpers ----------------
function make(base, sb) {
  const root = base.replace(/\/+$/, "") + "/rest/v1/";
  async function rpc(fn, args) {
    const r = await fetch(root + "rpc/" + fn, { method: "POST", headers: sb, body: JSON.stringify(args) });
    if (!r.ok) throw new Error("rpc " + fn + " " + r.status);
    return r.json();
  }
  const first = (rows) => (Array.isArray(rows) ? rows[0] : rows);
  return {
    // one use of a feature. { ok, used, left, resetIn }
    async take(uid, feature, max, window) {
      const r = first(await rpc("dh_take", { p_uid: uid, p_feature: feature, p_max: max, p_window: window }));
      return { ok: !!r.ok, used: r.used, left: Math.max(0, max - r.used), resetIn: r.reset_in };
    },
    async takeTarget(uid, feature, target, max, window) {
      const r = first(await rpc("dh_take_target", { p_uid: uid, p_feature: feature, p_target: target, p_max: max, p_window: window }));
      return { ok: !!r.ok, used: r.used, left: Math.max(0, max - r.used), resetIn: r.reset_in };
    },
    async dayInc(feature) { return rpc("dh_day_inc", { p_feature: feature }); },
    async dayGet(feature) {
      const d = new Date().toISOString().slice(0, 10);
      const r = await fetch(root + "dh_usage_day?select=count&day=eq." + d + "&feature=eq." + encodeURIComponent(feature) + "&limit=1", { headers: sb });
      if (!r.ok) throw new Error("day");
      const rows = await r.json();
      return rows[0] ? rows[0].count : 0;
    },
    // what is left for this user (without using anything)
    async peek(uid) {
      const r = await fetch(root + "dh_usage?select=feature,window_start,count&uid=eq." + uid, { headers: sb });
      if (!r.ok) throw new Error("peek");
      const rows = await r.json();
      const out = {};
      for (const name of ["msg", "control", "chat"]) {
        const L = LIMITS[name];
        const row = rows.find((x) => x.feature === name);
        const resetAt = row ? new Date(row.window_start).getTime() + L.window * 1000 : 0;
        const live = row && resetAt > Date.now();
        out[name] = { max: L.max, left: live ? Math.max(0, L.max - row.count) : L.max, resetIn: live ? Math.ceil((resetAt - Date.now()) / 1000) : 0 };
      }
      return out;
    },
  };
}

// a number for an IP address, so the same per-user counter (dh_take) can count per network
function ipKey(ip) {
  return parseInt(require("crypto").createHash("sha256").update("dh-ip|" + String(ip)).digest("hex").slice(0, 10), 16);
}

// is this Roblox account younger than YOUNG_DAYS? (cached; if Roblox does not answer, the account counts as normal)
const ageCache = new Map();
async function isYoung(uid) {
  const c = ageCache.get(uid);
  if (c && Date.now() - c.t < 6 * 3600000) return c.young;
  let young = false;
  try {
    const r = await fetch("https://users.roblox.com/v1/users/" + uid, { signal: AbortSignal.timeout(2500) });
    if (r.ok) {
      const d = await r.json();
      const made = Date.parse(d && d.created);
      if (made) young = Date.now() - made < YOUNG_DAYS * 86400000;
    }
  } catch (e) { return false; }
  if (ageCache.size > 5000) ageCache.clear();
  ageCache.set(uid, { young, t: Date.now() });
  return young;
}

// ChatBot limit for one user depends on how full the whole server's day is
function chatTier(dayCount) {
  const f = dayCount / CHAT_DAY_MAX;
  if (f >= 0.98) return { off: true, max: 0 };
  if (f >= 0.8) return { off: false, max: 5 };
  if (f >= 0.5) return { off: false, max: 10 };
  return { off: false, max: LIMITS.chat.max };
}

module.exports = { LIMITS, STRIKE_BAN_MS, CHAT_DAY_MAX, YOUNG_DAYS, fmtWait, filterMessage, spamCheck, hasLink, normalize, make, chatTier, ipKey, isYoung };

},
"_chat_core": function (module, exports, require) {
// DaffzHub AI proxy (Netlify function). The Gemini key lives ONLY in the
// GEMINI_API_KEY environment variable on Netlify, never in this file or in GitHub.
const LM = require("./_limits");
const gapUid = new Map(); // best-effort: one ChatBot message per 5 seconds per user
const MODELS = ["gemini-flash-lite-latest", "gemini-flash-latest"];
const hits = new Map(); // best-effort rate limit per IP (resets when the function restarts)

function limited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 60000);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return list.length > 12; // max 12 requests per minute per IP
}

exports.handler = async (event) => {
  const send = (code, obj) => ({ statusCode: code, headers: { "Content-Type": "application/json" }, body: typeof obj === "string" ? obj : JSON.stringify(obj) });
  if (event.httpMethod !== "POST") return send(405, { error: { message: "POST only" } });
  const key = process.env.GEMINI_API_KEY;
  if (!key) return send(500, { error: { message: "Server is not configured" } });

  const h = event.headers || {};
  const ip = String(h["x-nf-client-connection-ip"] || h["x-forwarded-for"] || "unknown").split(",")[0].trim();
  if (limited(ip)) return send(429, { error: { message: "Too many requests" } });

  let b;
  try { b = JSON.parse(event.body || "{}"); } catch (e) { return send(400, { error: { message: "Bad JSON" } }); }
  if (!b || !Array.isArray(b.contents)) return send(400, { error: { message: "Missing contents" } });

  // ChatBot limit per user per 24 hours. It gets tighter when the whole server is busy today. Owner and admin keys are not limited.
  const uid = Number.isInteger(b.uid) && b.uid > 0 ? b.uid : null;
  const adminKeys = [process.env.OWNER_KEY].concat(String(process.env.ADMIN_KEYS || "").split(",")).map((x) => (x || "").trim()).filter((x) => x.length >= 8);
  const staff = typeof b.key === "string" && adminKeys.indexOf(b.key) >= 0;
  let lim = null;
  if (!staff) {
    if (!uid) return send(429, { error: { message: "Update DaffzHub to use the ChatBot (limit)." } });
    const sbUrl = process.env.SUPABASE_URL, sbKey = process.env.SUPABASE_SERVICE_KEY;
    if (!sbUrl || !sbKey) return send(500, { error: { message: "Server is not configured" } });
    const now = Date.now();
    if (now - (gapUid.get(uid) || 0) < 5000) return send(429, { error: { message: "Wait a few seconds before the next ChatBot message (limit)." } });
    gapUid.set(uid, now);
    if (gapUid.size > 5000) gapUid.clear();
    try {
      lim = LM.make(sbUrl, { apikey: sbKey, Authorization: "Bearer " + sbKey, "Content-Type": "application/json" });
      const tier = LM.chatTier(await lim.dayGet("chat"));
      if (!tier.off && await LM.isYoung(uid)) tier.young = true;
      if (tier.off) return send(429, { error: { message: "The ChatBot is full for today (limit). Try again tomorrow, or use your own API key in AI source." } });
      // one network (IP) may not use more than chatIp per day, however many accounts it has
      if (ip && ip !== "unknown") {
        const ti = await lim.take(LM.ipKey(ip), "chatip", LM.LIMITS.chatIp.max, LM.LIMITS.chatIp.window);
        if (!ti.ok) return send(429, { error: { message: "Too many ChatBot messages from this network today (limit). Try again later, or use your own API key in AI source." } });
      }
      // a new Roblox account gets a small ChatBot limit
      if (tier.young) tier.max = Math.min(tier.max, LM.LIMITS.chatYoung);
      const t = await lim.take(uid, "chat", tier.max, LM.LIMITS.chat.window);
      if (!t.ok) return send(429, { error: { message: (tier.young ? "New accounts have a smaller ChatBot limit. " : "") + "ChatBot limit reached (" + tier.max + " per 24 hours right now). Resets in " + LM.fmtWait(t.resetIn) + ", or use your own API key in AI source." } });
    } catch (e) {
      return send(503, { error: { message: "Limit check failed, try again." } });
    }
  }

  // keep only plain text, last 16 messages, each limited in length
  const contents = [];
  for (const m of b.contents.slice(-16)) {
    const role = m && m.role === "model" ? "model" : "user";
    const text = m && m.parts && m.parts[0] && typeof m.parts[0].text === "string" ? m.parts[0].text.slice(0, 4000) : "";
    if (!text) continue;
    contents.push({ role, parts: [{ text }] });
  }
  // too much history: drop the oldest messages until it fits, the newest one always stays
  let total = contents.reduce((n, m) => n + m.parts[0].text.length, 0);
  while (contents.length > 1 && total > 12000) total -= contents.shift().parts[0].text.length;
  while (contents.length > 1 && contents[0].role !== "user") contents.shift();
  if (!contents.length) return send(400, { error: { message: "Empty message" } });

  const sys = b.systemInstruction && b.systemInstruction.parts && b.systemInstruction.parts[0] && b.systemInstruction.parts[0].text;
  const model = MODELS.includes(b.model) ? b.model : MODELS[0];
  const out = { contents, generationConfig: { temperature: 0.8, maxOutputTokens: 2048 } };
  if (typeof sys === "string") out.systemInstruction = { parts: [{ text: sys.slice(0, 3000) }] };

  try {
    const r = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent",
      { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key }, body: JSON.stringify(out) }
    );
    const text = await r.text();
    if (lim && r.status === 200) lim.dayInc("chat").catch(() => {});   // counts only answers that worked
    return send(r.status, text);
  } catch (e) {
    return send(502, { error: { message: "Upstream error" } });
  }
};

},
"_slots": function (module, exports, require) {
// Seat system: the server serves SLOT_MAX players at the same time. Others still use DaffzHub, only the server features wait.
const crypto = require("crypto");
const SLOT_MAX = Number(process.env.SLOT_MAX) || 300;
const SLOT_IDLE = Number(process.env.SLOT_IDLE) || 300;   // seconds without any request = seat is free
const TOUCH_MS = 20000;
const RETRY = 60;
const seat = new Map();      // uid -> { t, ok }
const staffC = new Map();    // uid -> { t, v }
let peekC = { t: 0, used: 0 };

const isUid = (v) => Number.isInteger(v) && v > 0;
function mk() {
  const base = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_KEY;
  if (!base || !key) return null;
  const root = String(base).replace(/\/+$/, "") + "/rest/v1/";
  const hd = { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" };
  return {
    async rpc(fn, args) {
      const r = await fetch(root + "rpc/" + fn, { method: "POST", headers: hd, body: JSON.stringify(args) });
      if (!r.ok) throw new Error("rpc " + fn);
      return r.json();
    },
    async insert(table, row) {
      await fetch(root + table, { method: "POST", headers: Object.assign({ Prefer: "return=minimal" }, hd), body: JSON.stringify(row) });
    },
    async rows(path) {
      const r = await fetch(root + path, { headers: hd });
      if (!r.ok) throw new Error("rows");
      return r.json();
    },
  };
}

async function isStaff(db, uid, k) {
  if (typeof k !== "string" || k.length < 8 || k.length > 100) return false;
  const env = [process.env.OWNER_KEY].concat(String(process.env.ADMIN_KEYS || "").split(",")).map((x) => (x || "").trim()).filter((x) => x.length >= 8);
  if (env.indexOf(k) >= 0) return true;
  if (!isUid(uid)) return false;
  const c = staffC.get(uid);
  let hash;
  if (c && Date.now() - c.t < 30000) hash = c.v;
  else {
    const rows = await db.rows("dh_staff?select=key_hash&status=eq.active&uid=eq." + uid + "&limit=1");
    hash = rows[0] && rows[0].key_hash ? rows[0].key_hash : null;
    staffC.set(uid, { t: Date.now(), v: hash });
    if (staffC.size > 2000) staffC.clear();
  }
  const want = crypto.createHash("sha256").update("dh-staff|" + k).digest("hex");
  return !!hash && hash.length === want.length && crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(want));
}

// returns null when the request may go on, or { seatFull: true } when this player has no seat
async function gate(b) {
  const db = mk();
  if (!db || !b || !isUid(b.uid)) return null;
  try {
    if (await isStaff(db, b.uid, b.key)) return null;
    const c = seat.get(b.uid);
    if (c && c.ok && Date.now() - c.t < TOUCH_MS) return null;
    if (c && !c.ok && Date.now() - c.t < 15000) return { seatFull: true };
    const r = await db.rpc("dh_slot", { p_uid: b.uid, p_max: SLOT_MAX, p_idle: SLOT_IDLE });
    seat.set(b.uid, { t: Date.now(), ok: r === "ok" });
    if (seat.size > 5000) seat.clear();
    return r === "ok" ? null : { seatFull: true };
  } catch (e) { return null; }   // a database problem never locks players out
}

async function spent(uid) {
  const db = mk();
  if (!db || !isUid(uid)) return;
  try { await db.rpc("dh_slot_spent", { p_uid: uid }); } catch (e) { }
}

async function status(uid) {
  const db = mk();
  if (!db) return null;
  try {
    const r = await db.rpc("dh_slot_peek", { p_uid: isUid(uid) ? uid : 0, p_idle: SLOT_IDLE });
    const used = Number(r && r.used) || 0;
    const mine = !!(r && r.mine);
    const state = used >= SLOT_MAX ? "full" : used >= SLOT_MAX * 0.8 ? "busy" : "normal";
    return { state, mine, waiting: state === "full" && !mine, used, max: SLOT_MAX };
  } catch (e) { return null; }
}

// a copy that is not the official file is only written to the staff log, nobody is blocked
const copyC = new Map();
async function flagCopy(b) {
  try {
    if (!b || !isUid(b.uid) || Number(b.v) < 2 || b.official === true || !(Number(b.up) > 120)) return;
    const t = copyC.get(b.uid);
    if (t && Date.now() - t < 6 * 3600000) return;
    copyC.set(b.uid, Date.now());
    if (copyC.size > 3000) copyC.clear();
    const db = mk();
    if (!db || (await isStaff(db, b.uid, b.key))) return;
    await db.insert("dh_stafflog", { actor_role: "auto", actor_name: "server", action: "copy", target_uid: b.uid, detail: "not the official DaffzHub file (version " + String(b.v).slice(0, 10) + ")" });
  } catch (e) { }
}

const FULL_MSG = "The DaffzHub server is full right now. Everything else in DaffzHub still works. Your turn comes when a seat frees up.";
module.exports = { gate, spent, status, flagCopy, SLOT_MAX, RETRY, FULL_MSG };

},
};
const __cache = {};
function __load(k) {
  if (__cache[k]) return __cache[k].exports;
  const m = { exports: {} };
  __cache[k] = m;
  __mods[k](m, m.exports, __mkreq());
  return m.exports;
}
function __mkreq() {
  return function (n) {
    if (n.startsWith("./")) return __load(n.replace(/^\.\/(lib\/)?/, "").replace(/\.js$/, ""));
    return require(n);
  };
}
(function (module, exports, require) {
const core = require("./lib/_chat_core");
const S = require("./lib/_slots");
const out = (code, o) => ({ statusCode: code, headers: { "Content-Type": "application/json" }, body: JSON.stringify(o) });

exports.handler = (({
  handler: async (event) => {
    let b = null;
    try { b = JSON.parse(event.body || "{}"); } catch (e) { }
    if (b) {
      const g = await S.gate(b);
      if (g) return out(503, { error: { message: S.FULL_MSG }, seatFull: true, retryIn: S.RETRY });
    }
    const r = await core.handler(event);
    try {
      if (b && r.statusCode === 429 && /limit reached/.test(String(r.body))) await S.spent(b.uid);
    } catch (e) { }
    return r;
  },
}).handler);

})(module, exports, __mkreq());
