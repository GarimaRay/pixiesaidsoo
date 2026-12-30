// Orders, customer accounts and the owner's panel. Every request arrives at handleApi().
import type { D1Database, R2Bucket } from "@cloudflare/workers-types";
import { POSTERS, STICKERS } from "./catalog";

export type ShopEnv = { DB?: D1Database; STORAGE?: R2Bucket };
type Ctx = { db: D1Database; r2: R2Bucket; request: Request; url: URL; now: number };

// SHA-256 of the one-time owner setup code. The code itself is never in the source.
// Replacing this hash makes the panel ask for a new password.
const SETUP_HASH = "84e1e0e8860fa2a62298aa797c69836dfdd1cf411a42e151bec81927673b8dc4";
const ADMIN = "admin:" + SETUP_HASH.slice(0, 12);

const DAY = 86_400_000;
const HOUR = 3_600_000;
const SESSION_DAYS = 60;
const MAX_PHOTO = 9 * 1024 * 1024;
const MAX_POSTERS = 60;
// Every district in Nepal; keep in step with the order form in index.html
const AREAS = [
  "Kathmandu",
  "Lalitpur",
  "Bhaktapur",
  "Achham",
  "Arghakhanchi",
  "Baglung",
  "Baitadi",
  "Bajhang",
  "Bajura",
  "Banke",
  "Bara",
  "Bardiya",
  "Bhojpur",
  "Chitwan",
  "Dadeldhura",
  "Dailekh",
  "Dang",
  "Darchula",
  "Dhading",
  "Dhankuta",
  "Dhanusha",
  "Dolakha",
  "Dolpa",
  "Doti",
  "Gorkha",
  "Gulmi",
  "Humla",
  "Ilam",
  "Jajarkot",
  "Jhapa",
  "Jumla",
  "Kailali",
  "Kalikot",
  "Kanchanpur",
  "Kapilvastu",
  "Kaski",
  "Kavrepalanchok",
  "Khotang",
  "Lamjung",
  "Mahottari",
  "Makwanpur",
  "Manang",
  "Morang",
  "Mugu",
  "Mustang",
  "Myagdi",
  "Nawalpur",
  "Nuwakot",
  "Okhaldhunga",
  "Palpa",
  "Panchthar",
  "Parasi",
  "Parbat",
  "Parsa",
  "Pyuthan",
  "Ramechhap",
  "Rasuwa",
  "Rautahat",
  "Rolpa",
  "Rukum East",
  "Rukum West",
  "Rupandehi",
  "Salyan",
  "Sankhuwasabha",
  "Saptari",
  "Sarlahi",
  "Sindhuli",
  "Sindhupalchok",
  "Siraha",
  "Solukhumbu",
  "Sunsari",
  "Surkhet",
  "Syangja",
  "Tanahun",
  "Taplejung",
  "Terhathum",
  "Udayapur",
];
const STATUSES = ["new", "contacted", "printing", "delivered", "cancelled"];
const LAYOUTS = [
  "Free style",
  "Trio",
  "Twins",
  "Windmill",
  "Steps",
  "Balanced",
  "Cascade",
  "Grid",
  "Big cloud",
];

class Problem extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

/* ---------- helpers ---------- */

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...headers,
    },
  });

const enc = new TextEncoder();
const hex = (b: ArrayBuffer | Uint8Array) =>
  [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (s: string) => new Uint8Array((s.match(/../g) ?? []).map((x) => parseInt(x, 16)));
const sha = async (s: string) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const token = () => hex(crypto.getRandomValues(new Uint8Array(32)));

function same(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function derive(password: string, salt: Uint8Array) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations: 100_000 },
    key,
    256,
  );
  return hex(bits);
}

async function hashPassword(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `${hex(salt)}.${await derive(password, salt)}`;
}

async function checkPassword(password: string, stored: string) {
  const [salt, hash] = stored.split(".");
  return same(await derive(password, unhex(salt)), hash);
}

async function body(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.length > 60_000) throw new Problem("That is too much at once.", 413);
  try {
    const v: unknown = JSON.parse(text);
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* falls through to the error below */
  }
  throw new Problem("Something went wrong. Please try again.");
}

function str(v: unknown, min: number, max: number, problem: string) {
  const s = typeof v === "string" ? v.trim() : "";
  if (s.length < min || s.length > max) throw new Problem(problem);
  return s;
}

function password(v: unknown, min: number) {
  if (typeof v !== "string" || v.length < min || v.length > 100)
    throw new Problem(`Use a password with at least ${min} characters.`);
  return v;
}

function email(v: unknown) {
  const e = str(v, 5, 120, "Type your email.").toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Problem("Type your email.");
  return e;
}

/** Nepal mobile number, stored as its 10 digits. */
function phone(v: unknown) {
  const p = String(v ?? "")
    .replace(/[\s()-]/g, "")
    .replace(/^(\+|00)?977/, "");
  if (!/^9[678]\d{8}$/.test(p))
    throw new Problem("Type your 10-digit mobile number, like 98XXXXXXXX.");
  return p;
}

async function limit(c: Ctx, name: string, max: number, windowMs: number) {
  const slot = Math.floor(c.now / windowMs);
  const row = await c.db
    .prepare(
      "INSERT INTO hits (key, n, expires) VALUES (?1, 1, ?2) ON CONFLICT(key) DO UPDATE SET n = n + 1 RETURNING n",
    )
    .bind(`${name}:${slot}`, (slot + 1) * windowMs)
    .first<{ n: number }>();
  if ((row?.n ?? 0) > max)
    throw new Problem("Too many tries. Please wait a little and try again.", 429);
}

async function limitAddress(c: Ctx, name: string, max: number, windowMs: number) {
  const ip = c.request.headers.get("cf-connecting-ip");
  // Without an address everyone shares one counter, so that counter is wider.
  await limit(c, `${name}:${ip ? (await sha(ip)).slice(0, 20) : "all"}`, ip ? max : max * 20, windowMs);
}

/* ---------- sessions ---------- */

const COOKIE = { user: "__Host-pixie", admin: "__Host-pixie-admin" };

const cookie = (name: string, value: string, seconds: number) =>
  `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${seconds}`;

function readCookie(request: Request, name: string) {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [k, v] = part.trim().split("=");
    if (k === name && /^[0-9a-f]{64}$/.test(v ?? "")) return v;
  }
  return null;
}

async function startSession(c: Ctx, name: string, who: string) {
  const t = token();
  await c.db
    .prepare("INSERT INTO sessions (token, who, expires) VALUES (?, ?, ?)")
    .bind(await sha(t), who, c.now + SESSION_DAYS * DAY)
    .run();
  return { "set-cookie": cookie(name, t, SESSION_DAYS * 86_400) };
}

async function endSession(c: Ctx, name: string) {
  const t = readCookie(c.request, name);
  if (t) await c.db.prepare("DELETE FROM sessions WHERE token = ?").bind(await sha(t)).run();
  return { "set-cookie": cookie(name, "", 0) };
}

async function sessionWho(c: Ctx, name: string) {
  const t = readCookie(c.request, name);
  if (!t) return null;
  const row = await c.db
    .prepare("SELECT who FROM sessions WHERE token = ? AND expires > ?")
    .bind(await sha(t), c.now)
    .first<{ who: string }>();
  return row?.who ?? null;
}

type User = { id: string; name: string; phone: string };

async function currentUser(c: Ctx): Promise<User | null> {
  const who = await sessionWho(c, COOKIE.user);
  if (!who) return null;
  return c.db.prepare("SELECT id, name, phone FROM users WHERE id = ?").bind(who).first<User>();
}

async function needUser(c: Ctx) {
  const u = await currentUser(c);
  if (!u) throw new Problem("Please log in first.", 401);
  return u;
}

async function needAdmin(c: Ctx) {
  if ((await sessionWho(c, COOKIE.admin)) !== ADMIN) throw new Problem("Please log in.", 401);
}

/* ---------- prices: the same sums as the page, worked out again here ---------- */

const SIZES: Record<string, [number, number]> = {
  A5: [14.8, 21],
  A4: [21, 29.7],
  A3: [29.7, 42],
  A2: [42, 59.4],
};
const STICKER: Record<string, number> = { big: 60, small: 40 };
const DESIGN = 20;

function sizeOf(z: unknown): [number, number] {
  if (typeof z === "string") {
    if (Object.hasOwn(SIZES, z)) return SIZES[z];
    const m = /^(\d{2}(?:\.\d{1,2})?)x(\d{2}(?:\.\d{1,2})?)$/.exec(z);
    if (m) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      // 61 so that 24 inches and 2 feet (60.96 cm) fit
      if (a >= 10 && a <= 61 && b >= 10 && b <= 61) return [a, b];
    }
  }
  throw new Problem("One of the poster sizes is not right. Please check your wall.");
}

const price = (z: unknown, own: boolean) => {
  const [a, b] = sizeOf(z);
  return Math.round(((own ? 60 : 40) + (40 * a * b) / 623.7) / 5) * 5;
};

type Line = {
  kind: "poster" | "sticker" | "ownsticker" | "own" | "design" | "wallposter";
  title: string;
  size: string;
  n: number;
  each: number;
  key?: string;
  photo?: string;
  help?: boolean;
  sideways?: boolean;
};

function readCart(cart: unknown): Line[] {
  if (!cart || typeof cart !== "object") return [];
  return Object.entries(cart).map(([k, n]) => {
    const [t, key, size] = k.split("/");
    if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > 99)
      throw new Problem("One of the amounts is not right.");
    const list = t === "p" ? POSTERS : STICKERS;
    const okSize = t === "p" ? size === "A4" || size === "A3" : Object.hasOwn(STICKER, size ?? "");
    if (!["p", "s"].includes(t) || !Object.hasOwn(list, key ?? "") || !okSize)
      throw new Problem("One of the designs is no longer sold. Please remove it and try again.");
    return {
      kind: t === "p" ? "poster" : "sticker",
      title: list[key],
      size,
      n: n as number,
      each: t === "p" ? price(size, false) : STICKER[size],
      key,
    };
  });
}

const SHAPES = ["circle", "square", "heart", "star", "flower"];

/** Stickers made from a customer's photo cost DESIGN more than ready-made ones. */
function readStickers(items: unknown): Line[] {
  if (!Array.isArray(items)) return [];
  if (items.length > 30) throw new Problem("One order can have up to 30 different own stickers.");
  return items.map((s: Record<string, unknown>) => {
    const size = String(s?.size);
    const shape = String(s?.shape);
    const n = Number(s?.n);
    if (
      !Object.hasOwn(STICKER, size) ||
      !SHAPES.includes(shape) ||
      typeof s.photo !== "string" ||
      !Number.isInteger(n) ||
      n < 1 ||
      n > 99
    )
      throw new Problem("One of your own stickers is not right. Please remove it and add it again.");
    return {
      kind: "ownsticker",
      title: `Own photo, ${shape} shape`,
      size,
      n,
      each: STICKER[size] + DESIGN,
      photo: s.photo,
    };
  });
}

function readWall(items: unknown): Line[] {
  if (!Array.isArray(items)) return [];
  if (items.length > MAX_POSTERS)
    throw new Problem(`One wall can have up to ${MAX_POSTERS} posters.`);
  return items.map((p: Record<string, unknown>) => {
    const base = { size: String(p?.z), n: 1, sideways: !!p?.l };
    if (typeof p?.photo === "string")
      return {
        ...base,
        kind: "own",
        title: "Their own picture",
        each: price(p.z, true) + (p.d ? DESIGN : 0),
        photo: p.photo,
        help: !!p.d,
      };
    if (p?.s === "ask")
      return { ...base, kind: "design", title: "Design it for them", each: price(p.z, true) + DESIGN };
    if (typeof p?.s !== "string" || !Object.hasOwn(POSTERS, p.s))
      throw new Problem("One of the designs is no longer sold. Please remove it and try again.");
    return {
      ...base,
      kind: "wallposter",
      title: POSTERS[p.s],
      each: price(p.z, false),
      key: p.s,
    };
  });
}

/* ---------- customers ---------- */

async function visit(c: Ctx, userId: string | null) {
  await c.db
    .prepare("INSERT INTO visits (id, user_id, at) VALUES (?, ?, ?)")
    .bind(crypto.randomUUID(), userId, c.now)
    .run();
}

async function enter(c: Ctx) {
  await limitAddress(c, "enter", 60, HOUR);
  const u = await currentUser(c);
  await visit(c, u?.id ?? null);
  return json({ user: u && { name: u.name, phone: u.phone } });
}

async function signup(c: Ctx) {
  await limitAddress(c, "signup", 20, HOUR);
  const b = await body(c.request);
  const name = str(b.name, 2, 60, "Type your name.");
  const ph = phone(b.phone);
  const pass = await hashPassword(password(b.password, 6));
  const id = crypto.randomUUID();
  const made = await c.db
    .prepare(
      "INSERT INTO users (id, name, phone, pass, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(phone) DO NOTHING",
    )
    .bind(id, name, ph, pass, c.now)
    .run();
  if (!made.meta.changes)
    throw new Problem("This number already has an account. Press Log in instead.", 409);
  await visit(c, id);
  return json({ user: { name, phone: ph } }, 200, await startSession(c, COOKIE.user, id));
}

async function login(c: Ctx) {
  const b = await body(c.request);
  // Customers log in with a phone number; an email address can only be the owner.
  if (String(b.phone).includes("@")) return ownerLogin(c, b.phone, b.password);
  const ph = phone(b.phone);
  await limitAddress(c, "login", 40, HOUR / 4);
  await limit(c, `login-phone:${ph}`, 10, HOUR / 4);
  const row = await c.db
    .prepare("SELECT id, name, phone, pass FROM users WHERE phone = ?")
    .bind(ph)
    .first<User & { pass: string }>();
  const given = typeof b.password === "string" ? b.password.slice(0, 100) : "";
  if (!row || !(await checkPassword(given, row.pass)))
    throw new Problem("That login and password do not match.", 401);
  await visit(c, row.id);
  return json(
    { user: { name: row.name, phone: row.phone } },
    200,
    await startSession(c, COOKIE.user, row.id),
  );
}

async function addPhoto(c: Ctx) {
  const u = await needUser(c);
  await limit(c, `photo:${u.id}`, 150, HOUR);
  if (Number(c.request.headers.get("content-length") ?? 0) > MAX_PHOTO)
    throw new Problem("That picture is too big.", 413);
  const bytes = new Uint8Array(await c.request.arrayBuffer());
  if (bytes.length > MAX_PHOTO) throw new Problem("That picture is too big.", 413);
  if (bytes.length < 100 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff)
    throw new Problem("That file is not a picture we can print.");
  const id = crypto.randomUUID();
  await c.r2.put(`photos/${id}.jpg`, bytes, { httpMetadata: { contentType: "image/jpeg" } });
  await c.db
    .prepare("INSERT INTO photos (id, user_id, bytes, created_at) VALUES (?, ?, ?, ?)")
    .bind(id, u.id, bytes.length, c.now)
    .run();
  return json({ id });
}

async function placeOrder(c: Ctx) {
  const u = await needUser(c);
  await limit(c, `order:${u.id}`, 15, HOUR);
  const b = await body(c.request);
  const ref = str(b.ref, 36, 36, "Something went wrong. Please try again.");
  const name = str(b.name, 2, 60, "Type your name.");
  const ph = phone(b.phone);
  if (!AREAS.includes(String(b.area)))
    throw new Problem("Choose your district.");
  const address = str(b.address, 3, 200, "Type your full address: city, and street or landmark.");
  const note = str(b.note, 0, 1000, "Your note is too long.");

  const before = await c.db
    .prepare("SELECT id, total FROM orders WHERE ref = ? AND user_id = ?")
    .bind(ref, u.id)
    .first<{ id: number; total: number }>();
  if (before) return json({ order: before.id, total: before.total });

  const lines = [...readCart(b.cart), ...readStickers(b.stickers), ...readWall(b.wall)];
  if (!lines.length) throw new Problem("Your order is empty. Add something first.");
  const total = lines.reduce((t, l) => t + l.n * l.each, 0);
  if (total !== b.total)
    throw new Problem("The prices have changed. Refresh the page and check your order again.", 409);

  const wallPhoto = typeof b.wallPhoto === "string" ? b.wallPhoto : "";
  const ids = [...new Set([...lines.flatMap((l) => l.photo ?? []), ...(wallPhoto ? [wallPhoto] : [])])];
  if (ids.length) {
    const found = await c.db
      .prepare(
        `SELECT COUNT(*) AS n FROM photos WHERE user_id = ? AND order_id IS NULL AND id IN (${ids.map(() => "?").join()})`,
      )
      .bind(u.id, ...ids)
      .first<{ n: number }>();
    if (found?.n !== ids.length)
      throw new Problem("A picture did not arrive. Please press Place order again.");
  }
  const layout = LAYOUTS[Number(b.layout)] ?? LAYOUTS[0];
  const wall = JSON.stringify({ layout, photo: wallPhoto });
  const made = await c.db
    .prepare(
      `INSERT INTO orders (ref, user_id, name, phone, area, address, note, lines, wall, total, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    .bind(ref, u.id, name, ph, String(b.area), address, note, JSON.stringify(lines), wall, total, c.now)
    .first<{ id: number }>();
  if (!made) throw new Problem("The order was not saved. Please try again.", 500);
  if (ids.length)
    await c.db
      .prepare(`UPDATE photos SET order_id = ? WHERE id IN (${ids.map(() => "?").join()})`)
      .bind(made.id, ...ids)
      .run();
  return json({ order: made.id, total });
}

/* ---------- the owner's panel ---------- */

async function adminState(c: Ctx) {
  const set = await c.db.prepare("SELECT 1 AS x FROM settings WHERE key = ?").bind(ADMIN).first();
  return json({ ready: !!set, in: (await sessionWho(c, COOKIE.admin)) === ADMIN });
}

async function adminSetup(c: Ctx) {
  await limit(c, "admin-setup", 20, HOUR);
  const b = await body(c.request);
  if (!same(await sha(String(b.code ?? "")), SETUP_HASH))
    throw new Problem("This setup link is not right. Open the full link again.", 403);
  const owner = JSON.stringify({
    email: email(b.email),
    pass: await hashPassword(password(b.password, 8)),
  });
  const made = await c.db
    .prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING")
    .bind(ADMIN, owner)
    .run();
  if (!made.meta.changes)
    throw new Problem("The password is already set, so this link no longer works. Log in instead.", 409);
  return json({ ok: true }, 200, await startSession(c, COOKIE.admin, ADMIN));
}

async function ownerLogin(c: Ctx, givenEmail: unknown, givenPassword: unknown) {
  await limitAddress(c, "admin-login", 10, HOUR / 4);
  const row = await c.db
    .prepare("SELECT value FROM settings WHERE key = ?")
    .bind(ADMIN)
    .first<{ value: string }>();
  const owner = row && (JSON.parse(row.value) as { email: string; pass: string });
  const right = owner && (await checkPassword(String(givenPassword ?? "").slice(0, 100), owner.pass));
  if (!right || !same(String(givenEmail).trim().toLowerCase(), owner.email))
    throw new Problem("That login and password do not match.", 401);
  return json({ admin: true }, 200, await startSession(c, COOKIE.admin, ADMIN));
}

async function adminLogin(c: Ctx) {
  const b = await body(c.request);
  return ownerLogin(c, b.email, b.password);
}

/** Pictures sent for an order that was never placed, and old counters. */
async function sweep(c: Ctx) {
  const old = await c.db
    .prepare("SELECT id FROM photos WHERE order_id IS NULL AND created_at < ? LIMIT 50")
    .bind(c.now - 2 * DAY)
    .all<{ id: string }>();
  for (const p of old.results) {
    await c.r2.delete(`photos/${p.id}.jpg`);
    await c.db.prepare("DELETE FROM photos WHERE id = ? AND order_id IS NULL").bind(p.id).run();
  }
  await c.db.prepare("DELETE FROM hits WHERE expires < ?").bind(c.now).run();
  await c.db.prepare("DELETE FROM sessions WHERE expires < ?").bind(c.now).run();
}

async function adminOrders(c: Ctx) {
  await needAdmin(c);
  await sweep(c);
  const rows = await c.db
    .prepare(
      "SELECT id, name, phone, area, address, note, lines, wall, total, status, created_at FROM orders ORDER BY id DESC LIMIT 500",
    )
    .all<Record<string, unknown>>();
  return json({
    orders: rows.results.map((o) => ({
      ...o,
      lines: JSON.parse(String(o.lines)),
      wall: JSON.parse(String(o.wall)),
    })),
  });
}

async function adminPeople(c: Ctx) {
  await needAdmin(c);
  const people = await c.db
    .prepare(
      `SELECT u.id, u.name, u.phone, u.created_at,
        (SELECT COUNT(*) FROM visits v WHERE v.user_id = u.id) AS visits,
        (SELECT MAX(at) FROM visits v WHERE v.user_id = u.id) AS last,
        (SELECT COUNT(*) FROM orders o WHERE o.user_id = u.id) AS orders
       FROM users u ORDER BY last DESC LIMIT 1000`,
    )
    .all();
  const guests = await c.db
    .prepare(
      "SELECT COUNT(*) AS week, COALESCE(SUM(at > ?), 0) AS day FROM visits WHERE user_id IS NULL AND at > ?",
    )
    .bind(c.now - DAY, c.now - 7 * DAY)
    .first();
  return json({ people: people.results, guests });
}

async function adminStatus(c: Ctx) {
  await needAdmin(c);
  const b = await body(c.request);
  if (!STATUSES.includes(String(b.status))) throw new Problem("Unknown status.");
  await c.db
    .prepare("UPDATE orders SET status = ? WHERE id = ?")
    .bind(String(b.status), Number(b.id))
    .run();
  return json({ ok: true });
}

async function adminNewPassword(c: Ctx) {
  await needAdmin(c);
  const b = await body(c.request);
  const id = str(b.id, 36, 36, "Unknown customer.");
  const temp = "pixie-" + token().slice(0, 8);
  const done = await c.db
    .prepare("UPDATE users SET pass = ? WHERE id = ?")
    .bind(await hashPassword(temp), id)
    .run();
  if (!done.meta.changes) throw new Problem("Unknown customer.", 404);
  await c.db.prepare("DELETE FROM sessions WHERE who = ?").bind(id).run();
  return json({ password: temp });
}

async function adminPhoto(c: Ctx, id: string) {
  await needAdmin(c);
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Problem("Not found.", 404);
  const file = await c.r2.get(`photos/${id}.jpg`);
  if (!file) throw new Problem("Not found.", 404);
  const headers: Record<string, string> = {
    "content-type": "image/jpeg",
    "cache-control": "private, max-age=3600",
    "x-content-type-options": "nosniff",
  };
  if (c.url.searchParams.has("save"))
    headers["content-disposition"] = `attachment; filename="pixie-${id.slice(0, 8)}.jpg"`;
  return new Response(file.body as unknown as ReadableStream, { headers });
}

/* ---------- entry ---------- */

const POST: Record<string, (c: Ctx) => Promise<Response>> = {
  enter,
  signup,
  login,
  logout: async (c) => json({ ok: true }, 200, await endSession(c, COOKIE.user)),
  photo: addPhoto,
  order: placeOrder,
  "admin/setup": adminSetup,
  "admin/login": adminLogin,
  "admin/logout": async (c) => json({ ok: true }, 200, await endSession(c, COOKIE.admin)),
  "admin/status": adminStatus,
  "admin/new-password": adminNewPassword,
};
const GET: Record<string, (c: Ctx) => Promise<Response>> = {
  "admin/state": adminState,
  "admin/orders": adminOrders,
  "admin/people": adminPeople,
};

export async function handleApi(request: Request, env: ShopEnv): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\//, "");
  try {
    if (!env.DB || !env.STORAGE) throw new Problem("The shop is not ready yet.", 503);
    const c: Ctx = { db: env.DB, r2: env.STORAGE, request, url, now: Date.now() };
    if (request.method === "POST") {
      // Only this site's own pages can send these: other sites cannot add the header.
      const from = request.headers.get("sec-fetch-site");
      if (request.headers.get("x-pixie") !== "1" || (from && from !== "same-origin"))
        throw new Problem("Please use the website to do this.", 403);
      if (Object.hasOwn(POST, path)) return await POST[path](c);
    } else if (request.method === "GET") {
      if (path.startsWith("admin/photo/")) return await adminPhoto(c, path.slice(12));
      if (Object.hasOwn(GET, path)) return await GET[path](c);
    }
    throw new Problem("Not found.", 404);
  } catch (e) {
    if (e instanceof Problem) return json({ error: e.message }, e.status);
    console.error("shop api", path, e instanceof Error ? e.message : "unknown");
    return json({ error: "Something went wrong on our side. Please try again." }, 500);
  }
}
