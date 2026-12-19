// DaffzHub server (msg) - one self-contained file (helpers are inside, nothing else to upload)
const __mods = {
"_limits": function (module, exports, require) {
// DaffzHub limits (shared by msg and chat). Counts live in Supabase (dh_usage, dh_usage_day), never on the phone.
// Needs the SQL functions dh_take, dh_take_target and dh_day_inc (service key only).
const LIMITS = {
  msg: { max: 65, window: 86400 },        // messages per 24 hours, ONE total for all rooms
  control: { max: 2, window: 86400 },     // different players you may control per 24 hours
  controlGap: { max: 1, window: 45 },     // cooldown: one Control Player start per 45 seconds
  chat: { max: 20, window: 86400 },       // ChatBot messages per 24 hours (base; tightened when the server is busy)
  strike: { max: 4, window: 172800 },     // 4 filter violations = 24 hour block
  strike2: { max: 8 },                    // 8 violations = 48 hour block, then the count is reset
  report: { max: 5, window: 86400 },
invite: { max: 7, window: 3600 },       // invites (Group or Private) per user per hour     // reports per user per 24 hours
fb: { max: 3, window: 86400 },          // feedback notes per user per 24 hours
  chatIp: { max: 60, window: 86400 },     // ChatBot messages per network (IP) per 24 hours, shared by everyone behind it
  chatYoung: 5,                           // ChatBot messages per 24 hours for an account younger than YOUNG_DAYS
};
const YOUNG_DAYS = 30;
const STRIKE_BAN_MS = 24 * 3600000;
const STRIKE_BAN2_MS = 48 * 3600000;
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
async histNote(n) { return rpc("dh_hist_note", { p_online: n }); },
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

module.exports = { LIMITS, STRIKE_BAN_MS, STRIKE_BAN2_MS, CHAT_DAY_MAX, YOUNG_DAYS, fmtWait, filterMessage, spamCheck, hasLink, normalize, make, chatTier, ipKey, isYoung };

},
"_guard": function (module, exports, require) {
// Extra protection for the Feedback box, in front of the message server: no links, the same note twice is thrown away
// quietly, 3 notes per user per 24 hours, 5 per network (IP) per hour. Everything else goes straight to the message server.
const LM = require("./_limits");
const hitsFb = new Map();
const seen = new Map();

function count(map, key, windowMs) {
  const now = Date.now();
  const list = (map.get(key) || []).filter((t) => now - t < windowMs);
  list.push(now);
  map.set(key, list);
  if (map.size > 5000) map.clear();
  return list.length;
}

module.exports = function guard(core) {
  return {
    handler: async (event) => {
      let b = null;
      try { b = JSON.parse(event.body || "{}"); } catch (e) { /* the core answers Bad JSON */ }
      if (!b || b.action !== "feedback" || event.httpMethod !== "POST") return core.handler(event);
      const send = (code, obj) => ({ statusCode: code, headers: { "Content-Type": "application/json" }, body: JSON.stringify(obj) });
      const h = event.headers || {};
      const ip = String(h["x-nf-client-connection-ip"] || h["x-forwarded-for"] || "unknown").split(",")[0].trim();
      if (count(hitsFb, ip, 3600000) > 5) return send(429, { error: "Too many feedback messages. Try again in a while." });
      const text = String(b.text == null ? "" : b.text);
      if (LM.hasLink(text)) return send(400, { error: "Links are not allowed in feedback" });
      const key = LM.normalize(text).replace(/[^a-z]/g, "").slice(0, 120);
      if (key.length >= 5) {
        const t = seen.get(key);
        if (t && Date.now() - t < 86400000) return send(200, { ok: true });   // same note again: no signal for a spammer
        seen.set(key, Date.now());
        if (seen.size > 2000) seen.clear();
      }
      const uid = Number.isInteger(b.uid) && b.uid > 0 ? b.uid : null;
      const sbUrl = process.env.SUPABASE_URL, sbKey = process.env.SUPABASE_SERVICE_KEY;
      if (uid && sbUrl && sbKey) {
        try {
          const lim = LM.make(sbUrl, { apikey: sbKey, Authorization: "Bearer " + sbKey, "Content-Type": "application/json" });
          const t = await lim.take(uid, "fb", LM.LIMITS.fb.max, LM.LIMITS.fb.window);
          if (!t.ok) return send(429, { error: "Feedback limit reached (" + LM.LIMITS.fb.max + " per 24 hours). Resets in " + LM.fmtWait(t.resetIn) + "." });
        } catch (e) { /* limit check down: the IP limit above still holds */ }
      }
      // the note is saved here together with the report details the hub adds (time, version, map, active features, last errors...)
      if (sbUrl && sbKey) {
        const one = (v, max) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
        const body = one(b.text, 600);
        if (body.length < 5) return send(400, { error: "Write a bit more (at least 5 characters)" });
        let ctx = null;
        if (typeof b.ctx === "string" && !LM.hasLink(b.ctx)) {
          ctx = b.ctx.replace(/\r/g, "").replace(/[^\x20-\x7E\n\u00A0-\uFFFF]/g, " ").replace(/[<>]/g, " ").split("\n").map((l) => l.replace(/[ \t]+/g, " ").trim().slice(0, 400)).filter((l) => l).slice(0, 20).join("\n").slice(0, 2400) || null;
        }
        const name = one(b.name, 40);
        const row = {
          kind: b.kind === "bug" || b.kind === "idea" ? b.kind : "other",
          body,
          ver: one(b.ver, 80),
          place: Number.isInteger(b.place) && b.place > 0 ? b.place : null,
          exec: one(b.exec, 40),
          device: one(b.device, 20),
          ctx,
          name: name || null,
          uid: uid && name ? uid : null,
        };
        try {
          const r = await fetch(sbUrl.replace(/\/+$/, "") + "/rest/v1/dh_feedback", { method: "POST", headers: { apikey: sbKey, Authorization: "Bearer " + sbKey, "Content-Type": "application/json", Prefer: "return=minimal" }, body: JSON.stringify(row) });
          if (!r.ok) return send(502, { error: "Could not save" });
          return send(200, { ok: true });
        } catch (e) { return send(502, { error: "Could not save" }); }
      }
      return core.handler(event);
    },
  };
};

},
"_msg_core": function (module, exports, require) {
// DaffzHub Message proxy v14 (Netlify function). v14: owner can switch the whole DaffzHub off (with a reason) and the hub shows a notice. v13: lookup also says whether the player is a DaffzHub user. v12 adds tamper detection (a copy that stays in the game after a kick is flagged and loses the online features until the owner clears it). v11 adds the Staff Panel (admins, kick, block, warn, announcements, appeals, switches, log). v10 adds apush / apull (avatars shared between DaffzHub users of the same server). Supabase URL and service key live ONLY in
// Netlify environment variables (SUPABASE_URL, SUPABASE_SERVICE_KEY), never in this file or in GitHub.
// Staff badges: OWNER_KEY (one secret) and ADMIN_KEYS (secrets separated by commas) are also Netlify environment variables.
// Rooms: s:<JobId> (server), m:<PlaceId> (map), g (global), p:<id>_<id> (private), c:<secret code> (group)
// Groups: max 5 members, max 3 groups per person. Joining gives a signed token (valid 7 days) that the hub sends with every group request.
const crypto = require("crypto");
const LM = require("./_limits");
const lastBody = new Map();
const hitsSend = new Map(); // best-effort limits per IP (reset when the function restarts)
const hitsGet = new Map();
const hitsPres = new Map();
const hitsTr = new Map();
const hitsStats = new Map();
const hitsGrp = new Map();
const hitsFb = new Map();
const hitsAvPush = new Map();
const hitsAvPull = new Map();
let statsCache = { t: 0, data: null };

// who is this key? Only the server knows the secrets. Wrong or missing key = no badge.
function roleOf(k) {
  if (typeof k !== "string" || k.length < 8 || k.length > 100) return null;
  if (process.env.OWNER_KEY && k === process.env.OWNER_KEY) return "owner";
  const list = String(process.env.ADMIN_KEYS || "").split(",").map((x) => x.trim()).filter((x) => x.length >= 8);
  return list.indexOf(k) >= 0 ? "admin" : null;
}

// group token = <expiry seconds>.<signature>. The secret is derived from the Supabase service key, so no new setting is needed.
function tokenSig(room, uid, exp) {
  return crypto.createHmac("sha256", "dh-group|" + String(process.env.SUPABASE_SERVICE_KEY || "")).update(room + "|" + uid + "|" + exp).digest("hex").slice(0, 32);
}
function makeToken(room, uid) {
  const exp = Math.floor((Date.now() + TOKEN_MS) / 1000);
  return { token: exp + "." + tokenSig(room, uid, exp), exp };
}
function checkToken(room, uid, token) {
  if (typeof token !== "string" || !Number.isInteger(uid) || uid <= 0) return false;
  const m = /^(\d{8,12})\.([0-9a-f]{32})$/.exec(token);
  if (!m) return false;
  const exp = parseInt(m[1], 10);
  if (exp * 1000 < Date.now()) return false;
  const want = Buffer.from(tokenSig(room, uid, exp));
  const got = Buffer.from(m[2]);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

function count(map, ip, windowMs) {
  const now = Date.now();
  const list = (map.get(ip) || []).filter((t) => now - t < windowMs);
  list.push(now);
  map.set(ip, list);
  if (map.size > 5000) map.clear();
  return list.length;
}

function clean(s, max) {
  return String(s == null ? "" : s)
    .replace(/[\u0000-\u001f\u007f<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

const ROOM_RE = /^(g|[smp]:[A-Za-z0-9_\-]{1,70}|c:[A-Za-z0-9]{10,16})$/;
const GROUP_RE = /^c:[A-Za-z0-9]{10,16}$/;
const GROUP_MAX_MEMBERS = 5;
const GROUP_MAX_PER_USER = 3;
const GROUP_ACTIVE_MS = 30 * 86400000; // somebody who did not show up for 30 days frees the place
const TOKEN_MS = 7 * 86400000;
const AV_MAX_JSON = 20000;      // biggest avatar look (as text); the table also checks this
const AV_ACTIVE_MS = 6 * 3600000; // a shared look older than this is ignored
const SERVER_RE = /^s:[A-Za-z0-9_\-]{1,70}$/;

// the look is plain data (numbers, short words, lists). Anything else is thrown away so nothing odd is stored.
function cleanLook(v, depth) {
  depth = depth || 0;
  if (depth > 5) return undefined;
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "boolean") return v;
  if (typeof v === "string") return /^[A-Za-z0-9_ .\-]{0,40}$/.test(v) ? v : undefined;
  if (Array.isArray(v)) {
    const out = [];
    for (const x of v.slice(0, 80)) { const c = cleanLook(x, depth + 1); if (c !== undefined) out.push(c); }
    return out;
  }
  if (v && typeof v === "object") {
    const out = {};
    let n = 0;
    for (const k of Object.keys(v)) {
      if (n++ >= 80) break;
      if (!/^[A-Za-z0-9_]{1,30}$/.test(k)) continue;
      const c = cleanLook(v[k], depth + 1);
      if (c !== undefined) out[k] = c;
    }
    return out;
  }
  return undefined;
}

// ---- v11 staff panel helpers (outside the handler) ----
const hitsStaff = new Map();
const hitsTicket = new Map();
// auto-off: when too many DaffzHub users are online or too many requests arrive, the whole hub is switched off by itself
// (flag "hub", by_name "auto") and switched on again when it is calm. A manual switch-off by the owner is never undone by this.
const AUTO_SOFT = Number(process.env.AUTO_SOFT) || 1500;    // users online (seen in the last 2 minutes): the online list is paused
const AUTO_USERS = Number(process.env.AUTO_USERS) || 4000;  // users online: the whole hub is paused
const AUTO_RPM = Number(process.env.AUTO_RPM) || 9000;      // requests per minute that one server instance sees
const AUTO_HOLD = 5 * 60000;                                // stays off at least 5 minutes
const autoState = { hits: [], last: 0 };
const STAFF_FLAGS = ["msg_server", "msg_map", "msg_global", "msg_private", "msg_group", "online", "control", "hub", "server"];
const KICK_LIMIT = 3;              // admin: kicks per 24 hours
const WARN_LIMIT = 3;              // warnings that trigger an automatic 1 day block
const INVITE_MS = 10 * 60000;
const ANNOUNCE_ADMIN_GAP = 60000;  // admin: one announcement per minute
const cacheFlags = { t: 0, data: {} };
const hubReason = { t: 0, v: "" };
const cacheBan = new Map();
const cacheStaff = new Map();
const ownerSeen = new Set();
const sha256 = (s) => crypto.createHash("sha256").update("dh-staff|" + String(s)).digest("hex");
const newKey = () => crypto.randomBytes(24).toString("base64url");
const isUid = (v) => Number.isInteger(v) && v > 0;

exports.handler = async (event) => {
  const send = (code, obj) => ({ statusCode: code, headers: { "Content-Type": "application/json" }, body: JSON.stringify(obj) });
  if (event.httpMethod !== "POST") return send(405, { error: "POST only" });
  const base = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!base || !key) return send(500, { error: "Server is not configured" });

  const h = event.headers || {};
  let ip = String(h["x-nf-client-connection-ip"] || h["x-forwarded-for"] || "unknown").split(",")[0].trim();

  let b;
  try { b = JSON.parse(event.body || "{}"); } catch (e) { return send(400, { error: "Bad JSON" }); }
  if (!b || typeof b !== "object") return send(400, { error: "Bad request" });

  // 3.2: limits count per person (ip + uid), not per network alone, so phones that share one carrier address do not block each other
  if (b.uid !== undefined && b.uid !== null) ip = ip + "|" + String(b.uid).replace(/[^0-9]/g, "").slice(0, 16);

  const sb = { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" };
  const url = base.replace(/\/+$/, "") + "/rest/v1/dh_messages";
  const purl = base.replace(/\/+$/, "") + "/rest/v1/dh_presence";
  const uurl = base.replace(/\/+$/, "") + "/rest/v1/dh_users";
  const kurl = base.replace(/\/+$/, "") + "/rest/v1/dh_known";
  const knownT = new Map();   // uid -> last time we wrote it (a write at most every 5 minutes per person)
  const gurl = base.replace(/\/+$/, "") + "/rest/v1/dh_group_members";
  const furl = base.replace(/\/+$/, "") + "/rest/v1/dh_feedback";
  const aurl = base.replace(/\/+$/, "") + "/rest/v1/dh_avatars";

  // read the newest messages of one room (after = last id the client already has)
  async function readRoom(room, after) {
    let q = url + "?select=id,name,body,uid,role,created_at,reply_to,reply_snip,kind,del_by,del_role&room=eq." + encodeURIComponent(room);
    if (after === null) q += "&order=id.desc&limit=30";
    else q += "&id=gt." + after + "&order=id.asc&limit=50";
    const r = await fetch(q, { headers: sb });
    if (!r.ok) throw new Error("read");
    let rows = await r.json();
    if (after === null) rows = rows.reverse();
    return rows;
  }
  const afterOf = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
  // the Group Admin = the oldest member of the group (the person who made it). Cached for 5 minutes.
  const gadminCache = new Map();
  async function groupAdminOf(room) {
    const c = gadminCache.get(room);
    if (c && Date.now() - c.t < 300000) return c.uid;
    let uid = null;
    try {
      const r = await fetch(gurl + "?select=uid&room=eq." + encodeURIComponent(room) + "&order=joined_at.asc&limit=1", { headers: sb });
      if (r.ok) { const rows = await r.json(); uid = rows[0] && Number.isInteger(rows[0].uid) ? rows[0].uid : null; }
    } catch (e) { /* none */ }
    gadminCache.set(room, { t: Date.now(), uid });
    if (gadminCache.size > 500) gadminCache.clear();
    return uid;
  }

  try {
    // ================= v11: staff panel =================
    const turl = (t) => base.replace(/\/+$/, "") + "/rest/v1/" + t;
    const enc = encodeURIComponent;
    const iso = (ms) => new Date(ms).toISOString();
    const sbm = Object.assign({}, sb, { Prefer: "return=minimal" });
    const sbr = Object.assign({}, sb, { Prefer: "return=representation" });
    const sbu = Object.assign({}, sb, { Prefer: "resolution=merge-duplicates,return=minimal" });
    const getRows = async (path) => {
      const r = await fetch(turl(path), { headers: sb });
      if (!r.ok) throw new Error("read " + path);
      return r.json();
    };

    const lim = LM.make(base, sb);
    // runs for every request (at most one check per 20 seconds)
    // Two levels. Level 1 (AUTO_SOFT users): only "online" (the users list and avatars, the heaviest part) is switched off.
    // Level 2 (AUTO_USERS users or AUTO_RPM requests): the whole hub is switched off. Each comes back by itself when it is calm.
    async function autoSet(key, off, reason, now) {
      await fetch(turl("dh_flags") + "?on_conflict=key", { method: "POST", headers: sbu, body: JSON.stringify({ key, off, by_name: "auto", updated_at: iso(now), reason: off ? reason : null }) });
      cacheFlags.t = 0; hubReason.t = 0;
    }
    async function autoGuard() {
      const now = Date.now();
      autoState.hits.push(now);
      while (autoState.hits.length && now - autoState.hits[0] > 60000) autoState.hits.shift();
      if (now - autoState.last < 20000) return;
      autoState.last = now;
      const pr = await fetch(turl("dh_presence?select=uid&seen_at=gte." + enc(iso(now - 120000))), { headers: Object.assign({ Prefer: "count=exact", Range: "0-0" }, sb) });
      const cr = pr.headers.get("content-range") || "";
      const online = Number(cr.split("/")[1]) || 0;
      const rpm = autoState.hits.length;
      const rows = await getRows("dh_flags?select=key,off,by_name,updated_at&key=in.(server,online)");
      const hubRow = rows.find((x) => x.key === "server"), onRow = rows.find((x) => x.key === "online");
      const calm = (row, hold) => row && row.off && row.by_name === "auto" && now - new Date(row.updated_at).getTime() > hold;
      const hard = online > AUTO_USERS || rpm > AUTO_RPM;
      const soft = online > AUTO_SOFT;
      if (hard && !(hubRow && hubRow.off)) {
        await autoSet("server", true, "Server features paused: " + (online > AUTO_USERS ? "too many users" : "too many requests") + " right now. Everything else in DaffzHub keeps working, and the server features come back by themselves when it is calm.", now);
      } else if (!hard && calm(hubRow, AUTO_HOLD) && online < AUTO_USERS * 0.7 && rpm < AUTO_RPM * 0.5) {
        await autoSet("server", false, null, now);
      }
      if (soft && !(onRow && onRow.off)) {
        await autoSet("online", true, "Auto-off: many users are online, so the online list is paused for a while.", now);
      } else if (!soft && calm(onRow, AUTO_HOLD) && online < AUTO_SOFT * 0.7) {
        await autoSet("online", false, null, now);
      }
    }

    // owner key or a legacy admin key (env) first, then an admin made in the panel (key is stored only as a hash, bound to the user id)
    async function roleOfReq(r) {
      const k = r && r.key;
      if (typeof k !== "string" || k.length < 8 || k.length > 100) return null;
      const r0 = roleOf(k);
      if (r0) return r0;
      const uid = isUid(r.uid) ? r.uid : null;
      if (!uid) return null;
      const want = sha256(k);
      const c = cacheStaff.get(uid);
      let hash;
      if (c && Date.now() - c.t < 30000) hash = c.hash;
      else {
        const rows = await getRows("dh_staff?select=key_hash&status=eq.active&uid=eq." + uid + "&limit=1");
        hash = rows[0] && rows[0].key_hash ? rows[0].key_hash : null;
        cacheStaff.set(uid, { t: Date.now(), hash });
        if (cacheStaff.size > 2000) cacheStaff.clear();
      }
      if (!hash || hash.length !== want.length) return null;
      return crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(want)) ? "admin" : null;
    }
    async function flagsOff() {
      if (Date.now() - cacheFlags.t < 10000) return cacheFlags.data;
      const rows = await getRows("dh_flags?select=key&off=eq.true");
      const set = {};
      for (const x of rows) set[x.key] = true;
      cacheFlags.t = Date.now();
      cacheFlags.data = set;
      return set;
    }
    async function activeBan(uid) {
      if (!isUid(uid)) return null;
      const c = cacheBan.get(uid);
      if (c && Date.now() - c.t < 20000) return c.ban;
      const rows = await getRows("dh_bans?select=id,reason,until,appeal_status,appeal_reply,created_at&uid=eq." + uid + "&active=eq.true&or=(until.is.null,until.gt." + enc(iso(Date.now())) + ")&order=id.desc&limit=1");
      const ban = rows[0] || null;
      cacheBan.set(uid, { t: Date.now(), ban });
      if (cacheBan.size > 3000) cacheBan.clear();
      return ban;
    }
    // a flagged copy (it stayed in the game after a kick) loses the online features for 3 days, or until the owner clears it
    const cacheTamper = new Map();
    async function isTampered(uid, fresh) {
      if (!isUid(uid)) return false;
      const c = cacheTamper.get(uid);
      if (!fresh && c && Date.now() - c.t < 30000) return c.v;
      const rows = await getRows("dh_kickwatch?select=uid&uid=eq." + uid + "&flagged=eq.true&flagged_at=gt." + enc(iso(Date.now() - 3 * 86400000)) + "&limit=1");
      const v = rows.length > 0;
      cacheTamper.set(uid, { t: Date.now(), v });
      if (cacheTamper.size > 3000) cacheTamper.clear();
      return v;
    }
    // DaffzBot speaks in the room: a short notice that everybody in the room can read
    async function botSay(room, text) {
      await fetch(url, { method: "POST", headers: Object.assign({ Prefer: "return=minimal" }, sb), body: JSON.stringify({ room, name: "DaffzBot", body: clean(text, 190), uid: null, role: "bot" }) }).catch(() => {});
    }
    async function slog(role, uid, name, action, tuid, tname, detail) {
      await fetch(turl("dh_stafflog"), { method: "POST", headers: sbm, body: JSON.stringify({
        actor_uid: isUid(uid) ? uid : null, actor_name: clean(name, 40) || null, actor_role: role, action,
        target_uid: isUid(tuid) ? tuid : null, target_name: clean(tname, 40) || null, detail: clean(detail, 300) || null }) }).catch(() => {});
    }
    async function targetStatus(tuid) {
      const rows = await getRows("dh_staff?select=status&status=in.(owner,active)&uid=eq." + tuid + "&limit=1");
      return rows[0] ? rows[0].status : null;
    }
    async function robloxFind(q) {
      q = clean(q, 40).replace(/^@/, "");
      if (!q) return null;
      try {
        if (/^\d{1,12}$/.test(q)) {
          const r = await fetch("https://users.roblox.com/v1/users/" + q);
          if (!r.ok) return null;
          const d = await r.json();
          return d && isUid(d.id) ? { uid: d.id, name: clean(d.displayName || d.name, 40), user: clean(d.name, 40) } : null;
        }
        const r = await fetch("https://users.roblox.com/v1/usernames/users", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ usernames: [q], excludeBannedUsers: false }) });
        if (!r.ok) return null;
        const d = await r.json();
        const u = d && Array.isArray(d.data) ? d.data[0] : null;
        return u && isUid(u.id) ? { uid: u.id, name: clean(u.displayName || u.name, 40), user: clean(u.name, 40) } : null;
      } catch (e) { return null; }
    }
    // how many kicks has this admin used in the last 24 hours (and when does the oldest one free up)
    async function kickQuota(uid) {
      const rows = await getRows("dh_stafflog?select=at&action=eq.kick&actor_uid=eq." + uid + "&at=gte." + enc(iso(Date.now() - 86400000)) + "&order=at.asc&limit=20");
      const left = Math.max(0, KICK_LIMIT - rows.length);
      return { left, next: left === 0 && rows[0] ? Date.parse(rows[0].at) + 86400000 : null };
    }
    const roomKey = (room) => {
      if (typeof room !== "string") return null;
      if (room === "g") return "msg_global";
      const p = room.slice(0, 2);
      return p === "s:" ? "msg_server" : p === "m:" ? "msg_map" : p === "p:" ? "msg_private" : p === "c:" ? "msg_group" : null;
    };

    // every request passes here: blocked people and switched-off features are turned away before anything else happens
    const gateAct = b.action;
    try { await autoGuard(); } catch (e) { /* the guard must never break a request */ }
    if (gateAct !== "staff" && gateAct !== "stats" && gateAct !== "translate" && gateAct !== "feedback") {
      const grole = typeof b.key === "string" ? await roleOfReq(b) : null;
      if (grole !== "owner") {
        if (isUid(b.uid) && (await activeBan(b.uid))) return send(403, { error: "You are blocked from DaffzHub", banned: true });
        if (isUid(b.uid) && (await isTampered(b.uid))) return send(403, { error: "This DaffzHub copy was modified, so the online features are off for you. Ask the owner to clear it.", tampered: true });
        const off = await flagsOff();
        if (off.hub) return send(503, { error: "DaffzHub is turned off right now", hubOff: true });
    if (off.server) return send(503, { error: "Server features are paused for a while. Everything else in DaffzHub keeps working.", serverOff: true });
        if (gateAct === "send" && off[roomKey(b.room)]) return send(503, { error: "This chat mode is turned off by staff", off: roomKey(b.room) });
        if (gateAct === "pull" && b.rooms && typeof b.rooms === "object") {
          const gone = [];
          for (const n of Object.keys(b.rooms)) {
            if (off[roomKey(b.rooms[n])]) { gone.push(n); delete b.rooms[n]; }
          }
          if (gone.length && !Object.keys(b.rooms).length) return send(200, { rooms: {}, denied: [], off: gone });
        }
        if ((gateAct === "apush" || gateAct === "apull") && off.online) return send(503, { error: "Online is turned off by staff", off: "online" });
        if ((gateAct === "gjoin" || gateAct === "gmembers" || gateAct === "gleave") && off.msg_group) return send(503, { error: "Groups are turned off by staff", off: "msg_group" });
      }
    }
    if (b.action === "send") {
      if (typeof b.room !== "string" || !ROOM_RE.test(b.room)) return send(400, { error: "Bad room" });
      const room = b.room;
      const gap = room === "g" ? 9000 : 2500;
      const recent = (hitsSend.get(ip) || []).filter((t) => Date.now() - t < gap);
      if (recent.length) return send(429, { error: "Too fast, wait a moment" });
      count(hitsSend, ip, 60000);
      const name = clean(b.name, 30);
      const body = clean(b.body, 200);
      if (!name || !body) return send(400, { error: "Empty message" });
      const uid = Number.isInteger(b.uid) && b.uid > 0 ? b.uid : null;
      if (GROUP_RE.test(room) && !checkToken(room, uid, b.token)) return send(403, { error: "Not a member of this group" });
      // reply: the quoted text is read from the saved message (never trusted from the phone)
      let replyTo = null, replySnip = null;
      if (Number.isInteger(b.reply) && b.reply > 0) {
        try {
          const rr = await fetch(url + "?select=name,body,kind&id=eq." + b.reply + "&room=eq." + encodeURIComponent(room) + "&limit=1", { headers: sb });
          const row = rr.ok ? (await rr.json())[0] : null;
          if (row) { replyTo = b.reply; replySnip = row.kind ? "(removed message)" : clean(row.name, 24) + ": " + clean(row.body, 40); }
        } catch (e) { /* no quote then, the message is still sent */ }
      }
      // @Everyone: staff any time, other people once every 30 minutes (and never in the global room)
      if (/(^|[^A-Za-z0-9_])@everyone(?![A-Za-z0-9_])/i.test(body)) {
        const er = await roleOfReq(b);
        if (!er) {
          if (room === "g") return send(400, { error: "@Everyone is not allowed in the Global room." });
          if (!uid) return send(400, { error: "Bad user" });
          const et = await lim.take(uid, "everyone", 1, 1800);
          if (!et.ok) return send(429, { error: "You can use @Everyone once every 30 minutes. Try again in " + LM.fmtWait(et.resetIn) + ".", limit: true });
        }
      }
      // nobody can speak as the bot
      if (LM.normalize(String(b.name || "")).replace(/[^a-z]/g, "").indexOf("daffzbot") >= 0) return send(400, { error: "That name is reserved" });
      // filter (rude words, selling accounts) and the 24 hour limit. Staff are not checked.
      let left = null;
      if (uid && !(await roleOfReq(b))) {
        const why = LM.filterMessage(body) || LM.spamCheck(body);
        // the same message again within 30 seconds is not sent (no warning for it)
        const dk = LM.normalize(body).replace(/[^a-z0-9]/g, "").slice(0, 80);
        const dl = uid ? lastBody.get(uid) : null;
        if (!why && dk.length >= 3 && dl && dl.k === dk && Date.now() - dl.t < 30000) return send(400, { error: "Message not sent: same message again.", filtered: true });
        if (uid && !why) { lastBody.set(uid, { k: dk, t: Date.now() }); if (lastBody.size > 3000) lastBody.clear(); }
        if (why) {
          const st = await lim.take(uid, "strike", 1000000, LM.LIMITS.strike.window);
          if (st.used >= LM.LIMITS.strike.max) {
            const big = st.used >= LM.LIMITS.strike2.max;
            const banHours = big ? 48 : 24;
            await fetch(turl("dh_bans"), { method: "POST", headers: sbm, body: JSON.stringify({ uid, name, reason: "Automatic: " + st.used + " blocked messages (" + why + ")", by_name: "auto", by_role: "system", until: iso(Date.now() + (big ? LM.STRIKE_BAN2_MS : LM.STRIKE_BAN_MS)) }) });
            if (big) await fetch(turl("dh_usage") + "?uid=eq." + uid + "&feature=eq.strike", { method: "DELETE", headers: sb }).catch(() => {});
            cacheBan.delete(uid);
            await botSay(room, name + " was blocked for " + banHours + " hours (" + why + ").");
            await slog("system", uid, name, "autoblock", uid, name, why);
            return send(403, { error: "You are blocked from DaffzHub for " + banHours + " hours (" + why + ")", banned: true });
          }
          // the message is not shown, but a small grey bubble stays so the chat still reads right
          await fetch(url, { method: "POST", headers: Object.assign({ Prefer: "return=minimal" }, sb), body: JSON.stringify({ room, name, body: clean(String(why), 60) || "removed", uid, role: null, kind: "flt" }) }).catch(() => {});
          await slog("system", uid, name, "autofilter", uid, name, why + " | warning " + st.used + "/" + LM.LIMITS.strike.max);
          return send(400, { error: "Message not sent: " + why + ". Warning " + st.used + "/" + LM.LIMITS.strike.max + ".", filtered: true });
        }
        const t = await lim.take(uid, "msg", LM.LIMITS.msg.max, LM.LIMITS.msg.window);
        if (!t.ok) return send(429, { error: "Message limit reached (" + LM.LIMITS.msg.max + " per 24 hours). Resets in " + LM.fmtWait(t.resetIn) + ".", limit: true });
        left = t.left;
      }
      const r = await fetch(url, { method: "POST", headers: Object.assign({ Prefer: "return=minimal" }, sb), body: JSON.stringify({ room, name, body, uid, role: await roleOfReq(b), reply_to: replyTo, reply_snip: replySnip }) });
      if (!r.ok) return send(502, { error: "Could not save" });
      // now and then delete messages older than 1 day so the table stays small
      if (Math.random() < 0.05) {
        const cutoff = new Date(Date.now() - 86400000).toISOString();
        fetch(url + "?created_at=lt." + encodeURIComponent(cutoff), { method: "DELETE", headers: sb }).catch(() => {});
      }
      return send(200, { ok: true, left });
    }

    // delete a message: the writer, the Owner / Admin of DaffzHub, or the Group Admin (in a group). The bubble stays: "deleted by".
    if (b.action === "delete") {
      if (count(hitsGet, ip, 60000) > 30) return send(429, { error: "Too many requests" });
      if (typeof b.room !== "string" || !ROOM_RE.test(b.room) || !Number.isInteger(b.id) || b.id < 1) return send(400, { error: "Bad message" });
      const room = b.room;
      const duid = Number.isInteger(b.uid) && b.uid > 0 ? b.uid : null;
      if (!duid) return send(400, { error: "Bad user" });
      if (GROUP_RE.test(room) && !checkToken(room, duid, b.token)) return send(403, { error: "Not a member of this group" });
      const rr = await fetch(url + "?select=id,name,uid,kind&id=eq." + b.id + "&room=eq." + encodeURIComponent(room) + "&limit=1", { headers: sb });
      const row = rr.ok ? (await rr.json())[0] : null;
      if (!row) return send(404, { error: "That message is gone" });
      if (row.kind) return send(200, { ok: true });
      let how = await roleOfReq(b);                       // "owner" | "admin" | null
      if (!how && row.uid && row.uid === duid) how = "self";
      if (!how && GROUP_RE.test(room) && (await groupAdminOf(room)) === duid) how = "gadmin";
      if (!how) return send(403, { error: "You cannot delete this message" });
      if (how === "self" || how === "gadmin") {
        const t = await lim.take(duid, "del", 20, 3600);
        if (!t.ok) return send(429, { error: "Too many deletes. Try again in " + LM.fmtWait(t.resetIn) + ".", limit: true });
      }
      const who = clean(b.name, 30) || "unknown";
      const up = await fetch(url + "?id=eq." + b.id + "&room=eq." + encodeURIComponent(room), { method: "PATCH", headers: Object.assign({ Prefer: "return=minimal" }, sb),
        body: JSON.stringify({ kind: "del", body: ".", del_by: who, del_role: how, reply_to: null, reply_snip: null }) });
      if (!up.ok) return send(502, { error: "Could not delete" });
      if (how !== "self") await slog(how, duid, who, "delmsg", row.uid, row.name, room);
      return send(200, { ok: true });
    }

    // usage: what is left (peek), or one use of Control Player on a target player (op "use")
    if (b.action === "usage") {
      if (count(hitsGet, ip, 60000) > 60) return send(429, { error: "Too many requests" });
      if (!isUid(b.uid)) return send(400, { error: "Bad user" });
      const urole = typeof b.key === "string" ? await roleOfReq(b) : null;
      if (b.op === "use" && b.feature === "control") {
        if (urole) return send(200, { ok: true, left: null });
        if (!isUid(b.target)) return send(400, { error: "Bad target" });
        const gap = await lim.take(b.uid, "controlgap", LM.LIMITS.controlGap.max, LM.LIMITS.controlGap.window);
        if (!gap.ok) return send(429, { error: "Wait 45 seconds before controlling another player.", limit: true });
        const t = await lim.takeTarget(b.uid, "control", b.target, LM.LIMITS.control.max, LM.LIMITS.control.window);
        if (!t.ok) return send(429, { error: "Control Player limit reached (" + LM.LIMITS.control.max + " players per 24 hours). Resets in " + LM.fmtWait(t.resetIn) + ".", limit: true });
        return send(200, { ok: true, left: t.left, resetIn: t.resetIn });
      }
      return send(200, { usage: await lim.peek(b.uid), staff: !!urole });
    }

    // pull: several rooms in ONE request  { rooms: {server:"s:..", map:"m:..."}, after: {server: 12} }
    if (b.action === "pull") {
      if (count(hitsGet, ip, 60000) > 40) return send(429, { error: "Too many requests" });
      if (!b.rooms || typeof b.rooms !== "object") return send(400, { error: "Bad rooms" });
      const names = Object.keys(b.rooms).slice(0, 8);
      const jobs = [];
      const denied = [];
      const puid = Number.isInteger(b.uid) && b.uid > 0 ? b.uid : null;
      for (const n of names) {
        const room = b.rooms[n];
        if (!/^[a-z]{1,10}$/.test(n) || typeof room !== "string" || !ROOM_RE.test(room)) return send(400, { error: "Bad room" });
        // group rooms: only people with a valid token can read. The others are skipped (the hub renews its token and tries again).
        if (GROUP_RE.test(room) && !checkToken(room, puid, b.tokens && typeof b.tokens === "object" ? b.tokens[n] : null)) { denied.push(n); continue; }
        const after = b.after && typeof b.after === "object" ? afterOf(b.after[n]) : null;
        jobs.push(readRoom(room, after).then((rows) => [n, rows]));
      }
      const out = {};
      for (const [n, rows] of await Promise.all(jobs)) out[n] = rows;
      // who made each group (the oldest member): the hub shows a Group Admin badge for that person
      const gadmins = {};
      for (const n of names) {
        const room = b.rooms[n];
        if (typeof room !== "string" || !GROUP_RE.test(room) || denied.indexOf(n) >= 0) continue;
        const gu = await groupAdminOf(room);
        if (gu) gadmins[n] = gu;
      }
      // deletions: the hub asks for deleted messages newer than the oldest one it shows (dmin)
      const dels = {};
      if (b.dmin && typeof b.dmin === "object") {
        for (const n of names) {
          const room = b.rooms[n];
          const dm = b.dmin[n];
          if (!Number.isInteger(dm) || dm < 1 || typeof room !== "string" || denied.indexOf(n) >= 0) continue;
          try {
            const dr = await fetch(url + "?select=id,del_by,del_role&kind=eq.del&room=eq." + encodeURIComponent(room) + "&id=gte." + dm + "&limit=60", { headers: sb });
            if (dr.ok) dels[n] = await dr.json();
          } catch (e) { /* next time */ }
        }
      }
      return send(200, { rooms: out, denied, gadmins, dels });
    }

    // presence: "I am here" + who else is here (only DaffzHub users that also ask are told)
    if (b.action === "presence") {
      if (count(hitsPres, ip, 60000) > 8) return send(429, { error: "Too many requests" });
      if (typeof b.room !== "string" || !/^s:[A-Za-z0-9_\-]{1,70}$/.test(b.room)) return send(400, { error: "Bad room" });
      const uid = Number.isInteger(b.uid) && b.uid > 0 ? b.uid : null;
      const name = clean(b.name, 30);
      if (!uid || !name) return send(400, { error: "Bad user" });
      const up = await fetch(purl + "?on_conflict=room,uid", {
        method: "POST",
        headers: Object.assign({}, sb, { Prefer: "resolution=merge-duplicates,return=minimal" }),
        body: JSON.stringify({ room: b.room, uid, name, role: await roleOfReq(b), seen_at: new Date().toISOString() }),
      });
      if (!up.ok) return send(502, { error: "Could not save" });
      // everyone who ever used DaffzHub (Staff Panel list): uid kept, name renewed, removed after 3 months without activity
      if (Date.now() - (knownT.get(uid) || 0) > 300000) {
        knownT.set(uid, Date.now());
        if (knownT.size > 5000) knownT.clear();
        fetch(kurl + "?on_conflict=uid", { method: "POST", headers: Object.assign({}, sb, { Prefer: "resolution=merge-duplicates,return=minimal" }),
          body: JSON.stringify({ uid, name, role: await roleOfReq(b), last_room: b.room, place_id: Number.isInteger(b.place) && b.place > 0 ? b.place : null, last_seen: new Date().toISOString() }) }).catch(() => {});
        if (Math.random() < 0.02) fetch(kurl + "?last_seen=lt." + encodeURIComponent(new Date(Date.now() - 90 * 86400000).toISOString()), { method: "DELETE", headers: sb }).catch(() => {});
      }
      const since = new Date(Date.now() - 45000).toISOString();
      const r = await fetch(purl + "?select=uid,name,role&limit=100&room=eq." + encodeURIComponent(b.room) + "&seen_at=gte." + encodeURIComponent(since), { headers: sb });
      if (!r.ok) return send(502, { error: "Could not read" });
      if (Math.random() < 0.05) {
        const old = new Date(Date.now() - 600000).toISOString();
        fetch(purl + "?seen_at=lt." + encodeURIComponent(old), { method: "DELETE", headers: sb }).catch(() => {});
      }
      const users = await r.json();
      // everyone online in DaffzHub (all servers) - only for clients that ask with all:true (they are online and visible too)
      if (b.all === true) {
        const ra = await fetch(purl + "?select=uid,name,role&order=seen_at.desc&limit=80&seen_at=gte." + encodeURIComponent(since), { headers: sb });
        if (ra.ok) {
          const rows = await ra.json();
          const seen = new Set();
          const all = [];
          for (const u of rows) {
            if (u && typeof u.uid === "number" && !seen.has(u.uid)) { seen.add(u.uid); all.push({ uid: u.uid, name: u.name, role: u.role || null }); }
          }
          return send(200, { users, all: all.slice(0, 50), online: all.length });
        }
      }
      return send(200, { users });
    }

    // known: Staff Panel list of everyone who used DaffzHub (staff only). { key, page } -> { rows, total, online }
    if (b.action === "known") {
      if (count(hitsGet, ip, 60000) > 30) return send(429, { error: "Too many requests" });
      const kr = await roleOfReq(b);
      if (!kr) return send(403, { error: "Staff only" });
      const off = Math.max(0, Math.min(5000, parseInt(b.offset, 10) || 0));
      const qn = typeof b.q === "string" ? b.q.replace(/[^A-Za-z0-9_ ]/g, "").slice(0, 30) : "";
      const filt = qn ? "&name=ilike.*" + encodeURIComponent(qn) + "*" : "";
      const r = await fetch(kurl + "?select=uid,name,role,last_room,place_id,last_seen&order=last_seen.desc&limit=30&offset=" + off + filt, { headers: Object.assign({ Prefer: "count=exact" }, sb) });
      if (!r.ok) return send(502, { error: "Could not read" });
      const total = parseInt(String(r.headers.get("content-range") || "").split("/")[1], 10) || 0;
      const rows = await r.json();
      const now = Date.now();
      return send(200, { rows: rows.map((x) => ({ uid: x.uid, name: x.name, role: x.role || null, room: x.last_room, place: x.place_id || null, ago: Math.max(0, Math.round((now - Date.parse(x.last_seen)) / 1000)), online: now - Date.parse(x.last_seen) < 120000 })), total });
    }

    // groups: join (also used to renew the token), leave, member count
    if (b.action === "gjoin" || b.action === "gleave" || b.action === "gmembers") {
      if (count(hitsGrp, ip, 60000) > 20) return send(429, { error: "Too many requests" });
      if (typeof b.room !== "string" || !GROUP_RE.test(b.room)) return send(400, { error: "Bad group code" });
      const uid = Number.isInteger(b.uid) && b.uid > 0 ? b.uid : null;
      if (!uid) return send(400, { error: "Bad user" });
      const room = b.room;
      const since = new Date(Date.now() - GROUP_ACTIVE_MS).toISOString();
      const activeOf = async (q) => {
        const qs = gurl + "?limit=20&last_seen=gte." + encodeURIComponent(since) + "&" + q;
        let r = await fetch(qs + "&select=room,uid,gname", { headers: sb });
        if (!r.ok) r = await fetch(qs + "&select=room,uid", { headers: sb }); // the gname column may not exist yet
        if (!r.ok) throw new Error("members");
        return r.json();
      };
      if (b.action === "gleave") {
        if (!checkToken(room, uid, b.token)) return send(403, { error: "Not a member of this group" });
        await fetch(gurl + "?room=eq." + encodeURIComponent(room) + "&uid=eq." + uid, { method: "DELETE", headers: sb });
        return send(200, { ok: true });
      }
      if (b.action === "gmembers") {
        if (!checkToken(room, uid, b.token)) return send(403, { error: "Not a member of this group" });
        const list = await activeOf("room=eq." + encodeURIComponent(room));
        return send(200, { members: list.length, max: GROUP_MAX_MEMBERS });
      }
      // gjoin
      const list = await activeOf("room=eq." + encodeURIComponent(room));
      const isMember = list.some((m) => m.uid === uid);
      if (!isMember) {
        if (list.length >= GROUP_MAX_MEMBERS) return send(409, { error: "This group is full (" + GROUP_MAX_MEMBERS + " members)" });
        const mine = await activeOf("uid=eq." + uid);
        if (mine.length >= GROUP_MAX_PER_USER) return send(409, { error: "You are already in " + GROUP_MAX_PER_USER + " groups" });
      }
      // the group name: the first person who gives one sets it for everybody, and nobody can change it later
      const known = (list.find((m) => typeof m.gname === "string" && m.gname) || {}).gname || null;
      const typed = clean(b.name, 20) || null;
      const gname = known || typed;
      const row = { room, uid, last_seen: new Date().toISOString() };
      if (!known && typed) row.gname = typed;
      const save = (r) => fetch(gurl + "?on_conflict=room,uid", {
        method: "POST",
        headers: Object.assign({}, sb, { Prefer: "resolution=merge-duplicates,return=minimal" }),
        body: JSON.stringify(r),
      });
      let up = await save(row);
      if (!up.ok && row.gname) { delete row.gname; up = await save(row); } // no gname column yet: still let the person in
      if (!up.ok) return send(502, { error: "Could not save" });
      if (Math.random() < 0.02) {
        const old = new Date(Date.now() - 45 * 86400000).toISOString();
        fetch(gurl + "?last_seen=lt." + encodeURIComponent(old), { method: "DELETE", headers: sb }).catch(() => {});
      }
      const t = makeToken(room, uid);
      return send(200, { token: t.token, exp: t.exp, members: isMember ? list.length : list.length + 1, max: GROUP_MAX_MEMBERS, gname: gname || null });
    }

    // translate: one short text -> target language (free public translate service, no key needed)
    if (b.action === "translate") {
      if (count(hitsTr, ip, 60000) > 40) return send(429, { error: "Too many requests" });
      const text = clean(b.text, 300);
      const to = typeof b.to === "string" ? b.to : "";
      const LANG_RE = /^[a-zA-Z]{2,3}(-[a-zA-Z]{2,4})?$/;
      if (!text || !LANG_RE.test(to)) return send(400, { error: "Bad text or language" });
      // optional source language: "auto" (or missing) = detect it
      const from = typeof b.from === "string" && LANG_RE.test(b.from) ? b.from : "auto";
      try {
        const r = await fetch("https://translate.googleapis.com/translate_a/single?client=gtx&dt=t&sl=" + encodeURIComponent(from) + "&tl=" + encodeURIComponent(to) + "&q=" + encodeURIComponent(text));
        if (r.ok) {
          const d = await r.json();
          if (Array.isArray(d) && Array.isArray(d[0])) {
            const out = d[0].map((p) => (Array.isArray(p) && typeof p[0] === "string" ? p[0] : "")).join("").slice(0, 600);
            if (out) return send(200, { text: out, src: typeof d[2] === "string" ? d[2] : from === "auto" ? "" : from });
          }
        }
      } catch (e) { /* try the backup below */ }
      try {
        const r2 = await fetch("https://api.mymemory.translated.net/get?q=" + encodeURIComponent(text) + "&langpair=" + encodeURIComponent((from === "auto" ? "Autodetect" : from) + "|" + to));
        if (r2.ok) {
          const d2 = await r2.json();
          const t = d2 && d2.responseData && d2.responseData.translatedText;
          if (typeof t === "string" && t) return send(200, { text: t.slice(0, 600), src: from === "auto" ? "" : from });
        }
      } catch (e) { /* give up */ }
      return send(502, { error: "Translate service unavailable" });
    }

    // feedback: a note from a user to the developer (bug, idea or other). Saved in dh_feedback, read it in the Supabase table editor.
    if (b.action === "feedback") {
      if (count(hitsFb, ip, 600000) > 3) return send(429, { error: "Too many feedback messages. Try again in a few minutes." });
      const kind = b.kind === "bug" || b.kind === "idea" ? b.kind : "other";
      const text = clean(b.text, 600);
      if (text.length < 5) return send(400, { error: "Write a bit more (at least 5 characters)" });
      const row = {
        kind,
        body: text,
        ver: clean(b.ver, 80),
        place: Number.isInteger(b.place) && b.place > 0 ? b.place : null,
        exec: clean(b.exec, 40),
        device: clean(b.device, 20),
        name: clean(b.name, 40) || null,
        uid: Number.isInteger(b.uid) && b.uid > 0 && clean(b.name, 40) ? b.uid : null,
      };
      const r = await fetch(furl, { method: "POST", headers: Object.assign({}, sb, { Prefer: "return=minimal" }), body: JSON.stringify(row) });
      if (!r.ok) return send(502, { error: "Could not save" });
      return send(200, { ok: true });
    }

    // apush: share MY look with the other DaffzHub users of this server ({look: null} = stop sharing / back to normal)
    if (b.action === "apush") {
      if (count(hitsAvPush, ip, 60000) > 12) return send(429, { error: "Too many requests" });
      if (typeof b.room !== "string" || !SERVER_RE.test(b.room)) return send(400, { error: "Bad room" });
      const uid = Number.isInteger(b.uid) && b.uid > 0 ? b.uid : null;
      const name = clean(b.name, 30);
      if (!uid || !name) return send(400, { error: "Bad user" });
      if (b.look === null) {
        const d = await fetch(aurl + "?room=eq." + encodeURIComponent(b.room) + "&uid=eq." + uid, { method: "DELETE", headers: sb });
        if (!d.ok) return send(502, { error: "Could not save" });
        return send(200, { ok: true, cleared: true });
      }
      if (!b.look || typeof b.look !== "object" || Array.isArray(b.look)) return send(400, { error: "Bad look" });
      const look = cleanLook(b.look);
      const text = JSON.stringify(look);
      if (!look || text.length < 2 || text.length > AV_MAX_JSON) return send(400, { error: "Look too big" });
      const up = await fetch(aurl + "?on_conflict=room,uid", {
        method: "POST",
        headers: Object.assign({}, sb, { Prefer: "resolution=merge-duplicates,return=minimal" }),
        body: JSON.stringify({ room: b.room, uid, name, look, updated_at: new Date().toISOString() }),
      });
      if (!up.ok) return send(502, { error: "Could not save" });
      if (Math.random() < 0.05) {
        const old = new Date(Date.now() - 86400000).toISOString();
        fetch(aurl + "?updated_at=lt." + encodeURIComponent(old), { method: "DELETE", headers: sb }).catch(() => {});
      }
      return send(200, { ok: true });
    }

    // apull: the shared looks of the DaffzHub users who are in this server right now.
    // Only somebody who is online in this server himself gets the list (same two-way rule as the user list).
    // have = {"<uid>": "<updated_at>"} of what the hub already has, so unchanged looks are not sent again.
    if (b.action === "apull") {
      if (count(hitsAvPull, ip, 60000) > 30) return send(429, { error: "Too many requests" });
      if (typeof b.room !== "string" || !SERVER_RE.test(b.room)) return send(400, { error: "Bad room" });
      const uid = Number.isInteger(b.uid) && b.uid > 0 ? b.uid : null;
      if (!uid) return send(400, { error: "Bad user" });
      const since = new Date(Date.now() - 45000).toISOString();
      const rp = await fetch(purl + "?select=uid,name,role&limit=100&room=eq." + encodeURIComponent(b.room) + "&seen_at=gte." + encodeURIComponent(since), { headers: sb });
      if (!rp.ok) return send(502, { error: "Could not read" });
      const here = await rp.json();
      if (!here.some((u) => u && u.uid === uid)) return send(200, { list: [], uids: [], here: false });
      const fresh = new Date(Date.now() - AV_ACTIVE_MS).toISOString();
      const ra = await fetch(aurl + "?select=uid,name,look,updated_at&limit=60&order=updated_at.desc&room=eq." + encodeURIComponent(b.room) + "&updated_at=gte." + encodeURIComponent(fresh), { headers: sb });
      if (!ra.ok) return send(502, { error: "Could not read" });
      const rows = await ra.json();
      const online = new Map();
      for (const u of here) if (u && typeof u.uid === "number") online.set(u.uid, u);
      const have = b.have && typeof b.have === "object" ? b.have : {};
      const list = [];
      const uids = [];
      for (const r of rows) {
        if (!r || typeof r.uid !== "number" || r.uid === uid || !online.has(r.uid)) continue;
        uids.push(r.uid);
        const u = online.get(r.uid);
        const row = { uid: r.uid, name: r.name, role: u.role || null, t: r.updated_at };
        if (have[String(r.uid)] !== r.updated_at) row.look = r.look;
        list.push(row);
      }
      // people who are here (DaffzHub users) but share nothing are listed too, for the participants list
      const people = [];
      for (const u of here) if (u && typeof u.uid === "number" && u.uid !== uid) people.push({ uid: u.uid, name: u.name, role: u.role || null });
      return send(200, { list, uids, people, here: true });
    }

    // stats: anonymous hub counter. The hub sends a random id (no Roblox id, no name). Returns how many hubs are alive.
    if (b.action === "stats") {
      if (count(hitsStats, ip, 60000) > 6) return send(429, { error: "Too many requests" });
      if (typeof b.id !== "string" || !/^[A-Za-z0-9]{16,40}$/.test(b.id)) return send(400, { error: "Bad id" });
      const now = Date.now();
      const up = await fetch(uurl + "?on_conflict=id", {
        method: "POST",
        headers: Object.assign({}, sb, { Prefer: "resolution=merge-duplicates,return=minimal" }),
        body: JSON.stringify({ id: b.id, last_seen: new Date(now).toISOString() }),
      });
      if (!up.ok) return send(502, { error: "Could not save" });
      if (b.boot === true) { try { await lim.dayInc("exec"); } catch (e) { /* counting must never break the ping */ } }
      // invites waiting for this person (and answers to the ones he sent) ride on the stats answer, so they cost no extra request
      const withInv = async (d) => {
        if (!(b.inv === true && isUid(b.uid))) return d;
        try {
          const fresh = enc(iso(now - 600000));
          const rows = await getRows("dh_invites?select=id,from_uid,from_name,to_uid,to_name,kind,code,status&created_at=gte." + fresh + "&or=(and(to_uid.eq." + b.uid + ",status.eq.pending),and(from_uid.eq." + b.uid + ",status.eq.accepted,seen.eq.false))&order=id.asc&limit=8");
          const incoming = rows.filter((r) => r.to_uid === b.uid && r.status === "pending").map((r) => ({ id: r.id, uid: r.from_uid, name: r.from_name, kind: r.kind, code: r.kind === "group" ? r.code : undefined }));
          const accepted = rows.filter((r) => r.from_uid === b.uid && r.status === "accepted").map((r) => ({ id: r.id, uid: r.to_uid, name: r.to_name, kind: r.kind }));
          if (accepted.length) await fetch(turl("dh_invites") + "?id=in.(" + accepted.map((x) => x.id).join(",") + ")", { method: "PATCH", headers: sbm, body: JSON.stringify({ seen: true }) });
          return Object.assign({}, d, { invites: { incoming, accepted } });
        } catch (e) { return d; }
      };
      if (statsCache.data && now - statsCache.t < 20000) return send(200, await withInv(statsCache.data));
      const countSince = async (ms) => {
        const q = ms > 0 ? "&last_seen=gte." + encodeURIComponent(new Date(now - ms).toISOString()) : "";
        const r = await fetch(uurl + "?select=id" + q, { method: "HEAD", headers: Object.assign({}, sb, { Prefer: "count=exact" }) });
        const n = parseInt(String(r.headers.get("content-range") || "").split("/")[1], 10);
        return Number.isFinite(n) ? n : 0;
      };
      const [online, day, week, month, total] = await Promise.all([countSince(360000), countSince(86400000), countSince(7 * 86400000), countSince(30 * 86400000), countSince(0)]);
      statsCache = { t: now, data: { online, day, week, month, total } };
      lim.histNote(online).catch(() => {});   // hourly history for the Monitor chart
      if (Math.random() < 0.02) {
        const old = new Date(now - 90 * 86400000).toISOString();
        fetch(uurl + "?last_seen=lt." + encodeURIComponent(old), { method: "DELETE", headers: sb }).catch(() => {});
      }
      return send(200, await withInv(statsCache.data));
    }


    // staff: one action with an "op". Open to everybody: poll, accept, decline, appeal. The rest needs a staff key.
    if (b.action === "staff") {
      if (count(hitsStaff, ip, 60000) > 120) return send(429, { error: "Too many requests" });
      const op = typeof b.op === "string" ? b.op : "";
      const uid = isUid(b.uid) ? b.uid : null;
      const myName = clean(b.name, 30);
      const role = await roleOfReq(b);
      const isOwner = role === "owner";
      const target = isUid(b.target) ? b.target : null;
      const tname = clean(b.tname, 40);
      const futureOk = (v) => { const t = Date.parse(v); return Number.isFinite(t) && t > Date.now() + 30000 && t < Date.now() + 3650 * 86400000 ? t : null; };

      if (op === "poll") {
        if (!uid) return send(400, { error: "Bad user" });
        if (isOwner && !ownerSeen.has(uid)) {
          ownerSeen.add(uid);
          await fetch(turl("dh_staff") + "?on_conflict=uid", { method: "POST", headers: sbu, body: JSON.stringify({ uid, name: myName || null, status: "owner", key_hash: null, expires_at: null }) }).catch(() => {});
        }
        const out = { role, flags: await flagsOff(), ban: isOwner ? null : await activeBan(uid), cmds: [], last: null };
        if (!isOwner && out.flags.hub) {
          if (Date.now() - hubReason.t > 10000) {
            const hr = (await getRows("dh_flags?select=reason&key=eq.hub&limit=1"))[0];
            hubReason.v = hr && hr.reason ? hr.reason : ""; hubReason.t = Date.now();
          }
          out.hubOff = { reason: hubReason.v };
        }
        const room = typeof b.room === "string" && SERVER_RE.test(b.room) ? b.room : null;
        // tamper check: a copy that got a kick, kept its place in the same server and still asks for commands a minute later did not run the kick
        if (!isOwner && Number.isInteger(b.after) && b.after >= 0) {
          const w = (await getRows("dh_kickwatch?select=cmd_id,delivered_at,flagged,room&uid=eq." + uid + "&limit=1"))[0];
          if (w && !w.flagged) {
            const age = Date.now() - Date.parse(w.delivered_at);
            if (age > 600000) {
              await fetch(turl("dh_kickwatch") + "?uid=eq." + uid, { method: "DELETE", headers: sb }).catch(() => {});
            } else if (age > 60000 && room && w.room === room && b.after >= w.cmd_id) {
              await fetch(turl("dh_kickwatch") + "?uid=eq." + uid, { method: "PATCH", headers: sbm, body: JSON.stringify({ flagged: true, flagged_at: iso(Date.now()) }) });
              cacheTamper.delete(uid);
              await slog("auto", 0, "server", "tamper", uid, myName, "stayed in the server after a kick (kick code removed?)");
            }
          }
        }
        const map = typeof b.map === "string" && /^m:[A-Za-z0-9_\-]{1,70}$/.test(b.map) ? b.map : null;
        const after = Number.isInteger(b.after) && b.after >= 0 ? b.after : null;
        const parts = ["uid.eq." + uid, "scope.eq.all"];
        if (room) parts.push("and(scope.eq.room,room.eq." + room + ")");
        if (map) parts.push("and(scope.eq.room,room.eq." + map + ")");
        let q = "dh_cmds?select=id,kind,payload,by_name&expires_at=gt." + enc(iso(Date.now())) + "&order=id.asc&limit=20&or=(" + parts.join(",") + ")";
        q += after !== null ? "&id=gt." + after : "&created_at=gt." + enc(iso(Date.now() - 90000));
        const cmds = await getRows(q);
        out.cmds = cmds.map((c) => ({ id: c.id, kind: c.kind, payload: c.payload, by: c.by_name }));
        if (cmds.length) out.last = cmds[cmds.length - 1].id;
        const kicks = cmds.filter((c) => c.kind === "kick");
        if (kicks.length && !isOwner) {
          await fetch(turl("dh_kickwatch") + "?on_conflict=uid", { method: "POST", headers: sbu, body: JSON.stringify({ uid, cmd_id: kicks[kicks.length - 1].id, delivered_at: iso(Date.now()), flagged: false, flagged_at: null, room }) }).catch(() => {});
        }
        const inv = await getRows("dh_staff?select=invited_by,expires_at&status=eq.invited&uid=eq." + uid + "&expires_at=gt." + enc(iso(Date.now())) + "&limit=1");
        if (inv[0]) out.invite = { from: inv[0].invited_by, exp: inv[0].expires_at };
        if (role === "admin") { const kq = await kickQuota(uid); out.kickLeft = kq.left; out.kickNext = kq.next; }
        if (role) { try { out.tickets = (await getRows("dh_tickets?select=id&status=eq.open&limit=50")).length; } catch (e) { } }
        return send(200, out);
      }

      if (op === "accept" || op === "decline") {
        if (!uid) return send(400, { error: "Bad user" });
        const inv = await getRows("dh_staff?select=uid&status=eq.invited&uid=eq." + uid + "&expires_at=gt." + enc(iso(Date.now())) + "&limit=1");
        if (!inv[0]) return send(410, { error: "The invitation is gone or expired" });
        if (op === "decline") {
          await fetch(turl("dh_staff") + "?status=eq.invited&uid=eq." + uid, { method: "DELETE", headers: sb });
          return send(200, { ok: true });
        }
        const key = newKey();
        const up = await fetch(turl("dh_staff") + "?status=eq.invited&uid=eq." + uid, { method: "PATCH", headers: sbm,
          body: JSON.stringify({ status: "active", key_hash: sha256(key), accepted_at: iso(Date.now()), expires_at: null, name: myName || null }) });
        if (!up.ok) return send(502, { error: "Could not save" });
        cacheStaff.delete(uid);
        await slog("admin", uid, myName, "accept", uid, myName, "accepted the admin invitation");
        return send(200, { key });
      }

      if (op === "appeal") {
        if (!uid) return send(400, { error: "Bad user" });
        const text = clean(b.text, 300);
        if (text.length < 5) return send(400, { error: "Write a bit more (at least 5 characters)" });
        const rows = await getRows("dh_bans?select=id,appeal_status&uid=eq." + uid + "&active=eq.true&or=(until.is.null,until.gt." + enc(iso(Date.now())) + ")&order=id.desc&limit=1");
        if (!rows[0]) return send(404, { error: "You are not blocked" });
        if (rows[0].appeal_status !== "none") return send(409, { error: "You already sent an appeal for this block" });
        const up = await fetch(turl("dh_bans") + "?id=eq." + rows[0].id, { method: "PATCH", headers: sbm, body: JSON.stringify({ appeal: text, appeal_at: iso(Date.now()), appeal_status: "pending" }) });
        if (!up.ok) return send(502, { error: "Could not save" });
        cacheBan.delete(uid);
        await slog("user", uid, myName, "appeal", uid, myName, text);
        return send(200, { ok: true });
      }

      // ---- report: a person reports a message (5 per 24 hours, one report per sender and target at a time) ----
      if (op === "rsend") {
        if (!uid) return send(400, { error: "Bad user" });
        const tuid = isUid(b.target) ? b.target : null;
        if (!tuid) return send(400, { error: "Bad target" });
        if (tuid === uid) return send(400, { error: "You cannot report yourself" });
        const reason = ["spam", "rude", "selling", "scam", "other"].indexOf(b.reason) >= 0 ? b.reason : "other";
        const dup = await getRows("dh_reports?select=id&reporter_uid=eq." + uid + "&target_uid=eq." + tuid + "&status=eq.open&limit=1");
        if (dup[0]) return send(409, { error: "You already reported this person. Staff will look at it.", limit: true });
        const t = await lim.take(uid, "report", LM.LIMITS.report.max, LM.LIMITS.report.window);
        if (!t.ok) return send(429, { error: "You can send " + LM.LIMITS.report.max + " reports per 24 hours. Try again in " + LM.fmtWait(t.resetIn) + ".", limit: true, left: 0, resetIn: t.resetIn });
        const ins = await fetch(turl("dh_reports"), { method: "POST", headers: sbm, body: JSON.stringify({
          reporter_uid: uid, reporter_name: myName || null, target_uid: tuid, target_name: tname || null,
          room: clean(b.room, 40) || null, body: clean(b.body, 200) || null, reason }) });
        if (!ins.ok) return send(502, { error: "Could not save" });
        return send(200, { ok: true, left: t.left });
      }

      // ---- invites: ask one DaffzHub user to a Private chat or to your Group (7 per hour). The other person must accept. ----
      if (op === "isend") {
        if (!uid) return send(400, { error: "Bad user" });
        const tuid = isUid(b.target) ? b.target : null;
        if (!tuid || tuid === uid) return send(400, { error: "Bad target" });
        const kind = b.kind === "group" || b.kind === "private" ? b.kind : null;
        if (!kind) return send(400, { error: "Bad invite" });
        const code = kind === "group" ? String(b.code || "") : null;
        if (kind === "group" && !/^[A-Za-z0-9]{10,16}$/.test(code)) return send(400, { error: "Bad group code" });
        const dup = await getRows("dh_invites?select=id&from_uid=eq." + uid + "&to_uid=eq." + tuid + "&kind=eq." + kind + "&status=eq.pending&created_at=gte." + enc(iso(Date.now() - 600000)) + "&limit=1");
        if (dup[0]) return send(409, { error: "You already invited this person. Wait for the answer.", limit: true });
        const t = await lim.take(uid, "invite", LM.LIMITS.invite.max, LM.LIMITS.invite.window);
        if (!t.ok) return send(429, { error: "You can send " + LM.LIMITS.invite.max + " invites per hour. Try again in " + LM.fmtWait(t.resetIn) + ".", limit: true, left: 0, resetIn: t.resetIn });
        const ins = await fetch(turl("dh_invites"), { method: "POST", headers: sbm, body: JSON.stringify({ from_uid: uid, from_name: myName || null, to_uid: tuid, to_name: tname || null, kind, code }) });
        if (!ins.ok) return send(502, { error: "Could not save" });
        if (Math.random() < 0.05) fetch(turl("dh_invites") + "?created_at=lt." + enc(iso(Date.now() - 86400000)), { method: "DELETE", headers: sbm }).catch(() => {});
        return send(200, { ok: true, left: t.left });
      }
      if (op === "iresp") {
        if (!uid) return send(400, { error: "Bad user" });
        const id = Number.isInteger(b.id) && b.id > 0 ? b.id : null;
        if (!id) return send(400, { error: "Bad invite" });
        const r = (await getRows("dh_invites?select=id,from_uid,from_name,kind,code,status,created_at&id=eq." + id + "&to_uid=eq." + uid + "&limit=1"))[0];
        if (!r || r.status !== "pending" || Date.parse(r.created_at) < Date.now() - 600000) return send(410, { error: "This invite is no longer valid." });
        const up = await fetch(turl("dh_invites") + "?id=eq." + id, { method: "PATCH", headers: sbm, body: JSON.stringify({ status: b.accept === true ? "accepted" : "declined" }) });
        if (!up.ok) return send(502, { error: "Could not save" });
        return send(200, { ok: true, kind: r.kind, uid: r.from_uid, name: r.from_name, code: r.kind === "group" ? r.code : undefined });
      }

      // ---- tickets: a person writes to the staff (one open ticket each, 60 seconds between messages, 300 letters) ----
      if (op === "tsend" || op === "tmine" || op === "tcloseme") {
        if (!uid) return send(400, { error: "Bad user" });
        const last = (await getRows("dh_tickets?select=id,status,created_at&uid=eq." + uid + "&order=id.desc&limit=1"))[0] || null;
        const cur = last && (last.status === "open" || Date.now() - Date.parse(last.created_at) < 7 * 86400000) ? last : null;
        const msgsOf = async (id) => (await getRows("dh_ticket_msgs?select=id,from_staff,author,body,created_at&ticket_id=eq." + id + "&order=id.asc&limit=60"))
          .map((m) => ({ id: m.id, staff: m.from_staff, by: m.author, text: m.body, at: m.created_at }));
        if (op === "tmine") {
          if (!cur) return send(200, { ticket: null, msgs: [] });
          return send(200, { ticket: { id: cur.id, status: cur.status }, msgs: await msgsOf(cur.id) });
        }
        if (op === "tcloseme") {
          if (!last || last.status !== "open") return send(404, { error: "No open ticket" });
          await fetch(turl("dh_tickets") + "?id=eq." + last.id, { method: "PATCH", headers: sbm, body: JSON.stringify({ status: "closed", closed_by: myName || "user", updated_at: iso(Date.now()) }) });
          return send(200, { ok: true });
        }
        const text = clean(b.text, 300);
        if (text.length < 2) return send(400, { error: "Write a bit more" });
        let tid = last && last.status === "open" ? last.id : null;
        if (tid) {
          const mine = await getRows("dh_ticket_msgs?select=created_at&ticket_id=eq." + tid + "&from_staff=eq.false&order=id.desc&limit=40");
          if (mine.length >= 40) return send(429, { error: "This ticket is full. Close it and open a new one." });
          if (mine[0] && Date.now() - Date.parse(mine[0].created_at) < 60000) return send(429, { error: "Wait 60 seconds between messages" });
        } else {
          if (count(hitsTicket, ip, 600000) > 5) return send(429, { error: "Too many tickets. Try again later." });
          const r = await fetch(turl("dh_tickets"), { method: "POST", headers: sbr, body: JSON.stringify({ uid, name: myName || null }) });
          if (!r.ok) return send(502, { error: "Could not save" });
          const j = await r.json();
          tid = j && j[0] ? j[0].id : null;
          if (!tid) return send(502, { error: "Could not save" });
        }
        const ins = await fetch(turl("dh_ticket_msgs"), { method: "POST", headers: sbm, body: JSON.stringify({ ticket_id: tid, from_staff: false, author: myName || null, body: text }) });
        if (!ins.ok) return send(502, { error: "Could not save" });
        await fetch(turl("dh_tickets") + "?id=eq." + tid, { method: "PATCH", headers: sbm, body: JSON.stringify({ updated_at: iso(Date.now()) }) }).catch(() => {});
        return send(200, { ok: true, id: tid });
      }

      // ---- everything below needs owner or admin ----
      if (!role) return send(403, { error: "Not allowed" });
      if (!uid) return send(400, { error: "Bad user" });
      const actor = { role, uid, name: myName || "staff" };
      const deny = (msg) => send(403, { error: msg });
      // who may be touched: nobody touches the owner or himself; an admin cannot touch another admin
      async function touchable(tuid) {
        if (tuid === uid) return "You cannot do this to yourself";
        const st = await targetStatus(tuid);
        if (st === "owner") return "The owner cannot be touched";
        if (st === "active" && !isOwner) return "Admins cannot do this to another admin";
        return null;
      }

      if (op === "lookup") {
        let f = target ? { uid: target, name: tname || String(target), user: "" } : await robloxFind(b.q);
        if (!f) return send(404, { error: "User not found" });
        const [ban, warns, st] = await Promise.all([
          activeBan(f.uid),
          getRows("dh_warns?select=id&cleared=eq.false&uid=eq." + f.uid),
          targetStatus(f.uid),
        ]);
        const hp = (await getRows("dh_presence?select=seen_at&uid=eq." + f.uid + "&order=seen_at.desc&limit=1"))[0];
        const hm = hp ? null : (await getRows("dh_messages?select=created_at&uid=eq." + f.uid + "&order=id.desc&limit=1"))[0];
        const hl = hp ? hp.seen_at : hm ? hm.created_at : null;
        const hub = hl ? { last: hl, ago: Math.max(0, Math.floor((Date.now() - Date.parse(hl)) / 1000)), online: !!hp && Date.parse(hp.seen_at) > Date.now() - 180000 } : false;
        return send(200, { uid: f.uid, name: f.name, user: f.user, ban, warns: warns.length, staff: st, tampered: await isTampered(f.uid, true), hub });
      }

      if (op === "ban") {
        if (!target) return send(400, { error: "Bad target" });
        const why = await touchable(target);
        if (why) return deny(why);
        let until = null;
        if (b.until) { until = futureOk(b.until); if (!until) return send(400, { error: "The end time must be in the future" }); }
        const reason = clean(b.reason, 120) || "No reason given";
        await fetch(turl("dh_bans") + "?uid=eq." + target + "&active=eq.true", { method: "PATCH", headers: sbm, body: JSON.stringify({ active: false, ended_at: iso(Date.now()), ended_by: actor.name }) });
        const ins = await fetch(turl("dh_bans"), { method: "POST", headers: sbm, body: JSON.stringify({ uid: target, name: tname || null, reason, by_uid: uid, by_name: actor.name, by_role: role, until: until ? iso(until) : null }) });
        if (!ins.ok) return send(502, { error: "Could not save" });
        cacheBan.delete(target);
        await slog(role, uid, actor.name, "ban", target, tname, (until ? "until " + iso(until) : "permanent") + " | " + reason);
        return send(200, { ok: true });
      }
      if (op === "unban") {
        if (!target) return send(400, { error: "Bad target" });
        await fetch(turl("dh_bans") + "?uid=eq." + target + "&active=eq.true", { method: "PATCH", headers: sbm, body: JSON.stringify({ active: false, ended_at: iso(Date.now()), ended_by: actor.name }) });
        cacheBan.delete(target);
        await slog(role, uid, actor.name, "unban", target, tname, "");
        return send(200, { ok: true });
      }
      if (op === "bans") {
        const rows = await getRows("dh_bans?select=id,uid,name,reason,until,by_name,by_role,created_at,appeal_status&active=eq.true&or=(until.is.null,until.gt." + enc(iso(Date.now())) + ")&order=id.desc&limit=50");
        return send(200, { bans: rows });
      }

      if (op === "warn") {
        if (!target) return send(400, { error: "Bad target" });
        const why = await touchable(target);
        if (why) return deny(why);
        const reason = clean(b.reason, 120) || "No reason given";
        const ins = await fetch(turl("dh_warns"), { method: "POST", headers: sbm, body: JSON.stringify({ uid: target, name: tname || null, reason, by_uid: uid, by_name: actor.name, by_role: role }) });
        if (!ins.ok) return send(502, { error: "Could not save" });
        const open = await getRows("dh_warns?select=id&cleared=eq.false&uid=eq." + target);
        await fetch(turl("dh_cmds"), { method: "POST", headers: sbm, body: JSON.stringify({ kind: "warn", uid: target, scope: "user", payload: { reason, count: open.length, limit: WARN_LIMIT }, by_name: actor.name, expires_at: iso(Date.now() + 120000) }) });
        await slog(role, uid, actor.name, "warn", target, tname, reason + " (" + open.length + "/" + WARN_LIMIT + ")");
        let auto = false;
        if (open.length >= WARN_LIMIT) {
          auto = true;
          await fetch(turl("dh_warns") + "?cleared=eq.false&uid=eq." + target, { method: "PATCH", headers: sbm, body: JSON.stringify({ cleared: true }) });
          await fetch(turl("dh_bans") + "?uid=eq." + target + "&active=eq.true", { method: "PATCH", headers: sbm, body: JSON.stringify({ active: false, ended_at: iso(Date.now()), ended_by: "auto" }) });
          await fetch(turl("dh_bans"), { method: "POST", headers: sbm, body: JSON.stringify({ uid: target, name: tname || null, reason: WARN_LIMIT + " warnings", by_name: "auto", by_role: "auto", until: iso(Date.now() + 86400000) }) });
          cacheBan.delete(target);
          await slog("auto", null, "auto", "ban", target, tname, "1 day, " + WARN_LIMIT + " warnings");
        }
        return send(200, { ok: true, count: auto ? WARN_LIMIT : open.length, limit: WARN_LIMIT, auto });
      }
      if (op === "warns") {
        if (!target) return send(400, { error: "Bad target" });
        const rows = await getRows("dh_warns?select=id,reason,by_name,created_at&cleared=eq.false&uid=eq." + target + "&order=id.desc&limit=20");
        return send(200, { warns: rows });
      }
      if (op === "clearwarns") {
        if (!isOwner) return deny("Only the owner can clear warnings");
        if (!target) return send(400, { error: "Bad target" });
        await fetch(turl("dh_warns") + "?cleared=eq.false&uid=eq." + target, { method: "PATCH", headers: sbm, body: JSON.stringify({ cleared: true }) });
        await slog(role, uid, actor.name, "clearwarns", target, tname, "");
        return send(200, { ok: true });
      }

      if (op === "untamper") {
        if (!isOwner) return deny("Only the owner can clear a modified-copy flag");
        if (!target) return send(400, { error: "Bad target" });
        await fetch(turl("dh_kickwatch") + "?uid=eq." + target, { method: "DELETE", headers: sb });
        cacheTamper.delete(target);
        await slog(role, uid, actor.name, "untamper", target, tname, "");
        return send(200, { ok: true });
      }

      if (op === "kick") {
        if (!target) return send(400, { error: "Bad target" });
        const why = await touchable(target);
        if (why) return deny(why);
        let left = null;
        if (!isOwner) {
          const kq = await kickQuota(uid);
          if (kq.left <= 0) return send(429, { error: "No kicks left", kickLeft: 0, kickNext: kq.next });
          left = kq.left - 1;
        }
        const msg = clean(b.msg, 150);
        const ins = await fetch(turl("dh_cmds"), { method: "POST", headers: sbm, body: JSON.stringify({ kind: "kick", uid: target, scope: "user", payload: { msg }, by_name: actor.name, expires_at: iso(Date.now() + 60000) }) });
        if (!ins.ok) return send(502, { error: "Could not save" });
        await slog(role, uid, actor.name, "kick", target, tname, msg);
        return send(200, { ok: true, kickLeft: left });
      }

      if (op === "announce") {
        const text = clean(b.text, 200);
        if (text.length < 3) return send(400, { error: "Write a bit more (at least 3 characters)" });
        const scope = b.scope === "all" || b.scope === "map" ? b.scope : "server";
        if (scope === "all" && !isOwner) return deny("Only the owner can announce to everybody");
        if (scope === "map" && !isOwner) return deny("Only the owner can announce to a whole map");
        const room = scope === "map" ? b.room : scope === "server" ? b.room : null;
        if (scope === "server" && !(typeof room === "string" && SERVER_RE.test(room))) return send(400, { error: "Bad server" });
        if (scope === "map" && !(typeof room === "string" && /^m:[A-Za-z0-9_\-]{1,70}$/.test(room))) return send(400, { error: "Bad map" });
        if (!isOwner) {
          const last = await getRows("dh_stafflog?select=at&action=eq.announce&actor_uid=eq." + uid + "&at=gte." + enc(iso(Date.now() - ANNOUNCE_ADMIN_GAP)) + "&limit=1");
          if (last[0]) return send(429, { error: "Wait a minute between announcements" });
        }
        const ins = await fetch(turl("dh_cmds"), { method: "POST", headers: sbm, body: JSON.stringify({ kind: "announce", uid: null, scope: scope === "all" ? "all" : "room", room: scope === "all" ? null : room, payload: { text }, by_name: actor.name, expires_at: iso(Date.now() + 600000) }) });
        if (!ins.ok) return send(502, { error: "Could not save" });
        await slog(role, uid, actor.name, "announce", null, scope, text);
        return send(200, { ok: true });
      }

      // ---- owner only ----
      if (op === "tlist") {
        const ts = await getRows("dh_tickets?select=id,uid,name,created_at,updated_at&status=eq.open&order=updated_at.asc&limit=30");
        const last = {};
        if (ts.length) {
          const ms = await getRows("dh_ticket_msgs?select=ticket_id,from_staff,body&ticket_id=in.(" + ts.map((t) => t.id).join(",") + ")&order=id.desc&limit=300");
          for (const m of ms) if (!last[m.ticket_id]) last[m.ticket_id] = { staff: m.from_staff, text: m.body };
        }
        return send(200, { tickets: ts.map((t) => ({ id: t.id, uid: t.uid, name: t.name, at: t.updated_at, last: last[t.id] || null })) });
      }
      if (op === "tget") {
        const id = Number.isInteger(b.id) && b.id > 0 ? b.id : null;
        if (!id) return send(400, { error: "Bad ticket" });
        const msgs = await getRows("dh_ticket_msgs?select=id,from_staff,author,body,created_at&ticket_id=eq." + id + "&order=id.asc&limit=60");
        return send(200, { msgs: msgs.map((m) => ({ id: m.id, staff: m.from_staff, by: m.author, text: m.body, at: m.created_at })) });
      }
      if (op === "treply" || op === "tclose") {
        const id = Number.isInteger(b.id) && b.id > 0 ? b.id : null;
        if (!id) return send(400, { error: "Bad ticket" });
        const t = (await getRows("dh_tickets?select=id,uid,name,status&id=eq." + id + "&limit=1"))[0];
        if (!t) return send(404, { error: "Ticket not found" });
        if (op === "tclose") {
          await fetch(turl("dh_tickets") + "?id=eq." + id, { method: "PATCH", headers: sbm, body: JSON.stringify({ status: "closed", closed_by: actor.name, updated_at: iso(Date.now()) }) });
          await slog(role, uid, actor.name, "ticket_close", t.uid, t.name, "");
          return send(200, { ok: true });
        }
        if (t.status !== "open") return send(409, { error: "This ticket is closed" });
        const text = clean(b.text, 300);
        if (text.length < 1) return send(400, { error: "Write something" });
        const ins = await fetch(turl("dh_ticket_msgs"), { method: "POST", headers: sbm, body: JSON.stringify({ ticket_id: id, from_staff: true, author: actor.name + (role === "owner" ? " (Owner)" : " (Admin)"), body: text }) });
        if (!ins.ok) return send(502, { error: "Could not save" });
        await fetch(turl("dh_tickets") + "?id=eq." + id, { method: "PATCH", headers: sbm, body: JSON.stringify({ updated_at: iso(Date.now()) }) }).catch(() => {});
        await slog(role, uid, actor.name, "ticket_reply", t.uid, t.name, text);
        return send(200, { ok: true });
      }
      // ---- report queue (Owner and Admin): grouped by the reported person, reports older than 7 days are deleted ----
      if (op === "rlist") {
        if (Math.random() < 0.2) fetch(turl("dh_reports") + "?created_at=lt." + enc(iso(Date.now() - 7 * 86400000)), { method: "DELETE", headers: sbm }).catch(() => {});
        const rows = await getRows("dh_reports?select=id,reporter_name,target_uid,target_name,room,body,reason,created_at&status=eq.open&created_at=gt." + enc(iso(Date.now() - 7 * 86400000)) + "&order=id.desc&limit=200");
        const by = new Map();
        for (const r of rows) {
          let g = by.get(r.target_uid);
          if (!g) { g = { uid: r.target_uid, name: r.target_name, count: 0, last: r.created_at, items: [] }; by.set(r.target_uid, g); }
          g.count++;
          if (g.items.length < 5) g.items.push({ by: r.reporter_name, reason: r.reason, text: r.body, room: r.room, at: r.created_at });
        }
        return send(200, { reports: Array.from(by.values()).sort((x, y) => y.count - x.count || Date.parse(y.last) - Date.parse(x.last)).slice(0, 40) });
      }
      if (op === "rdone") {
        if (!target) return send(400, { error: "Bad target" });
        const up = await fetch(turl("dh_reports") + "?target_uid=eq." + target + "&status=eq.open", { method: "PATCH", headers: sbm, body: JSON.stringify({ status: b.accept === true ? "actioned" : "dismissed", done_by: actor.name, done_at: iso(Date.now()) }) });
        if (!up.ok) return send(502, { error: "Could not save" });
        await slog(role, uid, actor.name, "report_done", target, tname, b.accept === true ? "action taken" : "dismissed");
        return send(200, { ok: true });
      }
      if (!isOwner) return deny("Only the owner can do this");

      if (op === "flag") {
        const k = typeof b.flag === "string" ? b.flag : "";
        if (STAFF_FLAGS.indexOf(k) < 0) return send(400, { error: "Bad switch" });
        const off = b.off === true;
        const fr = k === "hub" && off ? (clean(b.reason, 150) || null) : null;
        const up = await fetch(turl("dh_flags") + "?on_conflict=key", { method: "POST", headers: sbu, body: JSON.stringify({ key: k, off, by_name: actor.name, updated_at: iso(Date.now()), reason: fr }) });
        if (!up.ok) return send(502, { error: "Could not save" });
        cacheFlags.t = 0;
        hubReason.t = 0;
        await slog(role, uid, actor.name, "flag", null, k, (off ? "OFF" : "ON") + (fr ? " | " + fr : ""));
        return send(200, { ok: true, flags: await flagsOff() });
      }
      if (op === "invite") {
        const f = target ? { uid: target, name: tname || String(target) } : await robloxFind(b.q);
        if (!f) return send(404, { error: "User not found" });
        if (f.uid === uid) return send(400, { error: "That is you" });
        const st = await targetStatus(f.uid);
        if (st === "owner") return send(400, { error: "That is the owner" });
        if (st === "active") return send(409, { error: f.name + " is already an admin" });
        const up = await fetch(turl("dh_staff") + "?on_conflict=uid", { method: "POST", headers: sbu, body: JSON.stringify({ uid: f.uid, name: f.name, status: "invited", key_hash: null, invited_by: actor.name, invited_at: iso(Date.now()), expires_at: iso(Date.now() + INVITE_MS), accepted_at: null }) });
        if (!up.ok) return send(502, { error: "Could not save" });
        await slog(role, uid, actor.name, "invite", f.uid, f.name, "admin invitation (10 min)");
        return send(200, { ok: true, uid: f.uid, name: f.name, exp: iso(Date.now() + INVITE_MS) });
      }
      if (op === "uninvite" || op === "unadmin") {
        if (!target) return send(400, { error: "Bad target" });
        const st = op === "unadmin" ? "active" : "invited";
        await fetch(turl("dh_staff") + "?status=eq." + st + "&uid=eq." + target, { method: "DELETE", headers: sb });
        cacheStaff.delete(target);
        await slog(role, uid, actor.name, op, target, tname, "");
        return send(200, { ok: true });
      }
      if (op === "admins") {
        const rows = await getRows("dh_staff?select=uid,name,status,expires_at,accepted_at&status=in.(invited,active)&order=invited_at.desc&limit=60");
        return send(200, { admins: rows });
      }
      if (op === "appeals") {
        const rows = await getRows("dh_bans?select=id,uid,name,reason,appeal,appeal_at&appeal_status=eq.pending&active=eq.true&order=appeal_at.asc&limit=30");
        return send(200, { appeals: rows });
      }
      if (op === "review") {
        const id = Number.isInteger(b.id) && b.id > 0 ? b.id : null;
        if (!id) return send(400, { error: "Bad appeal" });
        const rows = await getRows("dh_bans?select=id,uid,name&appeal_status=eq.pending&id=eq." + id + "&limit=1");
        if (!rows[0]) return send(404, { error: "Appeal not found" });
        const accept = b.accept === true;
        const reply = clean(b.reply, 150);
        const patch = { appeal_status: accept ? "accepted" : "rejected", appeal_reply: reply || null };
        if (accept) { patch.active = false; patch.ended_at = iso(Date.now()); patch.ended_by = actor.name; }
        const up = await fetch(turl("dh_bans") + "?id=eq." + id, { method: "PATCH", headers: sbm, body: JSON.stringify(patch) });
        if (!up.ok) return send(502, { error: "Could not save" });
        cacheBan.delete(rows[0].uid);
        await slog(role, uid, actor.name, accept ? "appeal_accept" : "appeal_reject", rows[0].uid, rows[0].name, reply);
        return send(200, { ok: true });
      }
      if (op === "log") {
        let q = "dh_stafflog?select=at,actor_name,actor_role,action,target_name,detail&order=id.desc&limit=100";
        if (target) q += "&or=(actor_uid.eq." + target + ",target_uid.eq." + target + ")";
        return send(200, { log: await getRows(q) });
      }
      return send(400, { error: "Bad op" });
    }

    return send(400, { error: "Bad action" });
  } catch (e) {
    return send(502, { error: "Upstream error" });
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
const core = require("./lib/_guard")(require("./lib/_msg_core"));
const S = require("./lib/_slots");
const FREE = { staff: 1, stats: 1, translate: 1, feedback: 1 };
// LITE (3.0): this server is only for reports and numbers: how many are online, reports, tickets and feedback.
// No chat, no groups and no Staff Panel here (those live on the other servers).
const LITE = { usage: 1, staff: 1, stats: 1, feedback: 1 };
const REPORT_OPS = { poll: 1, rsend: 1, tsend: 1, tmine: 1, tcloseme: 1 };
const out = (code, o) => ({ statusCode: code, headers: { "Content-Type": "application/json" }, body: JSON.stringify(o) });

exports.handler = (({
  handler: async (event) => {
    let b = null;
    try { b = JSON.parse(event.body || "{}"); } catch (e) { }
    const act = b && typeof b.action === "string" ? b.action : "";
    if (b && !LITE[act]) return out(503, { error: "Backup server: this feature is paused for now", lite: true });
    if (b && act === "staff" && !REPORT_OPS[b.op]) return out(503, { error: "Staff Panel is not on this server", lite: true });
    if (b && !FREE[act]) {
      const g = await S.gate(b);
      if (g) return out(503, { error: S.FULL_MSG, seatFull: true, retryIn: S.RETRY });
    }
    const r = await core.handler(event);
    try {
      if (b && act === "send" && r.statusCode === 200) {
        const j = JSON.parse(r.body);
        if (j && j.left === 0) await S.spent(b.uid);
      }
      if (b && act === "staff" && b.op === "poll" && r.statusCode === 200) {
        await S.flagCopy(b);
        const j = JSON.parse(r.body);
        j.server = await S.status(b.uid);
        return Object.assign({}, r, { body: JSON.stringify(j) });
      }
    } catch (e) { }
    return r;
  },
}).handler);

})(module, exports, __mkreq());
