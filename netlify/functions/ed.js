// DaffzHub server (ed) - one self-contained file (helpers are inside, nothing else to upload)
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
"_ed_core": function (module, exports, require) {
// DaffzHub Exploiter Detector judge. Gemini rates a summary made only of NUMBERS and short labels about one flagged player
// (no names, no user ids of the player). The Gemini key lives only in the GEMINI_API_KEY environment variable.
const LM = require("./_limits");
const MODELS = ["gemini-flash-lite-latest", "gemini-flash-latest"];
const ED_MAX = Number(process.env.ED_MAX) || 40;        // judgments per account per 24 hours
const hits = new Map();                                  // best-effort per IP
const KINDS = ["speed", "fly", "tp", "noclip", "fling", "emote", "anim", "tploop"];

function limited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 60000);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return list.length > 20;
}
function num(v, lo, hi) {
  v = Number(v);
  if (!isFinite(v)) return 0;
  return Math.max(lo, Math.min(hi, Math.round(v * 10) / 10));
}

const SYSTEM = "You are a careful helper inside a Roblox anti-cheat hint tool. You get numbers about ONE player, measured over about 10 seconds by another player's game client, so they can be noisy and can be caused by lag, vehicles, sprint, teleport pads, morphs, knockback or game features. " +
  "Say how likely it is that the player is using an exploit. Reply with JSON only: {\"verdict\":\"likely\"|\"unsure\"|\"unlikely\",\"reason\":\"at most 60 characters\"}. " +
  "Use likely only when the numbers clearly cannot come from normal play in this kind of game. Use unlikely when the game features explain the numbers. Otherwise unsure.";

exports.handler = async (event) => {
  const send = (code, obj) => ({ statusCode: code, headers: { "Content-Type": "application/json" }, body: JSON.stringify(obj) });
  if (event.httpMethod !== "POST") return send(405, { error: "POST only" });
  const key = process.env.GEMINI_API_KEY;
  if (!key) return send(500, { error: "Server is not configured" });
  const h = event.headers || {};
  const ip = String(h["x-nf-client-connection-ip"] || h["x-forwarded-for"] || "unknown").split(",")[0].trim();
  if (limited(ip)) return send(429, { error: "Too many requests" });

  let b;
  try { b = JSON.parse(event.body || "{}"); } catch (e) { return send(400, { error: "Bad JSON" }); }
  if (!b || typeof b !== "object" || !b.p || typeof b.p !== "object") return send(400, { error: "Missing data" });

  // one account may ask ED_MAX times per 24 hours; owner and admin keys are free
  const uid = Number.isInteger(b.uid) && b.uid > 0 ? b.uid : null;
  const adminKeys = [process.env.OWNER_KEY].concat(String(process.env.ADMIN_KEYS || "").split(",")).map((x) => (x || "").trim()).filter((x) => x.length >= 8);
  const staff = typeof b.key === "string" && adminKeys.indexOf(b.key) >= 0;
  if (!staff) {
    if (!uid) return send(429, { error: "Update DaffzHub to use the ED AI check.", limit: true });
    const sbUrl = process.env.SUPABASE_URL, sbKey = process.env.SUPABASE_SERVICE_KEY;
    if (!sbUrl || !sbKey) return send(500, { error: "Server is not configured" });
    try {
      const lim = LM.make(sbUrl, { apikey: sbKey, Authorization: "Bearer " + sbKey, "Content-Type": "application/json" });
      const t = await lim.take(uid, "ed", ED_MAX, 86400);
      if (!t.ok) return send(429, { error: "ED AI limit reached (" + ED_MAX + " per 24 hours). Resets in " + LM.fmtWait(t.resetIn) + ".", limit: true });
    } catch (e) {
      return send(503, { error: "Limit check failed, try again." });
    }
  }

  // only known fields, clamped; nothing the player typed is ever passed on
  const p = b.p, g = b.g && typeof b.g === "object" ? b.g : {};
  const kinds = (Array.isArray(p.kinds) ? p.kinds : []).filter((k) => KINDS.indexOf(k) >= 0).slice(0, 8);
  if (!kinds.length) return send(400, { error: "Nothing to judge" });
  const facts = {
    flagged_for: kinds,
    seconds_recorded: num(p.secs, 0, 30),
    top_speed_studs_per_s: num(p.top, 0, 5000),
    average_speed: num(p.avg, 0, 5000),
    height_range_studs: num(p.height, 0, 100000),
    position_jumps: num(p.jumps, 0, 100),
    custom_animations_playing: num(p.anims, 0, 100),
    animation_starts: num(p.starts, 0, 100),
    confirmed_again_after_recheck: num(p.rounds, 0, 20),
    other_players_top_speed_average: num(p.otherTop, 0, 5000),
    other_players_watched: num(p.others, 0, 200),
    game_has: ["sprint", "fly", "tp", "morph", "combat", "lowg", "jump"].filter((k) => g[k] === true),
  };
  const out = {
    systemInstruction: { parts: [{ text: SYSTEM }] },
    contents: [{ role: "user", parts: [{ text: JSON.stringify(facts) }] }],
    generationConfig: { temperature: 0.2, maxOutputTokens: 200, responseMimeType: "application/json" },
  };
  for (const model of MODELS) {
    try {
      const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent",
        { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key }, body: JSON.stringify(out) });
      if (r.status !== 200) continue;
      const j = JSON.parse(await r.text());
      const txt = j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts && j.candidates[0].content.parts[0] && j.candidates[0].content.parts[0].text;
      const o = JSON.parse(String(txt || "").replace(/^```json|```$/g, "").trim());
      const verdict = ["likely", "unsure", "unlikely"].indexOf(o.verdict) >= 0 ? o.verdict : "unsure";
      return send(200, { verdict, reason: String(o.reason || "").replace(/[^\x20-\x7e]/g, "").slice(0, 70) });
    } catch (e) { /* try the next model */ }
  }
  return send(502, { error: "AI is busy, try later" });
};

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
exports.handler = require("./lib/_ed_core").handler;

})(module, exports, __mkreq());
