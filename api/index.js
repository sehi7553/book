import { Pool } from "pg";
import { attachDatabasePool } from "@neon/functions";
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCb);
const ALPH = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
attachDatabasePool(pool);

const ROOM = "friends";
const ready = pool.query(`
  create table if not exists room (
    id text primary key,
    doc jsonb not null default '{"cols":{},"names":{}}'::jsonb
  );
  insert into room (id) values ('${ROOM}') on conflict do nothing;
  create table if not exists account (
    code text primary key,
    uid text not null unique,
    hash text not null
  );
`);

function cors(res) {
  res.headers.set("Access-Control-Allow-Origin", "*");
  res.headers.set("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.headers.set("Access-Control-Allow-Headers", "Content-Type");
  return res;
}

function json(body, status = 200) {
  return cors(Response.json(body, { status }));
}

function makeCode(n, used) {
  for (let t = 0; t < 30; t++) {
    let s = "";
    for (let i = 0; i < n; i++) s += ALPH[Math.floor(Math.random() * ALPH.length)];
    if (!used.has(s)) return s;
  }
  return "";
}

async function hashPass(password) {
  const salt = randomBytes(16).toString("hex");
  const hash = (await scrypt(password, salt, 32)).toString("hex");
  return salt + ":" + hash;
}

async function checkPass(password, stored) {
  const [salt, hash] = String(stored || "").split(":");
  if (!salt || !hash) return false;
  const next = (await scrypt(password, salt, 32)).toString("hex");
  const a = Buffer.from(hash, "hex");
  const b = Buffer.from(next, "hex");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

async function roomDoc(client = pool) {
  const r = await client.query("select doc from room where id=$1", [ROOM]);
  return r.rows[0].doc;
}

function normLogin(s) {
  return String(s || "").trim().toLowerCase();
}

function validLogin(s) {
  return /^[a-z0-9_가-힣]{3,20}$/.test(s);
}

async function signup(body) {
  const name = String(body.name || "").trim().slice(0, 20);
  const code = normLogin(body.login || body.code);
  const password = String(body.password || "");
  if (!name) return { error: "name", status: 400 };
  if (!validLogin(code)) return { error: "id", status: 400 };
  if (password.length < 4 || password.length > 32) return { error: "pw", status: 400 };
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const doc = await roomDoc(client);
    const used = new Set();
    Object.values((doc.cols && doc.cols.members) || {}).forEach((m) => { if (m && m.code) used.add(String(m.code).toLowerCase()); });
    const taken = await client.query("select code from account");
    taken.rows.forEach((row) => used.add(String(row.code).toLowerCase()));
    if (used.has(code)) {
      await client.query("ROLLBACK");
      return { error: "taken", status: 409 };
    }
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const hash = await hashPass(password);
    await client.query("insert into account(code, uid, hash) values ($1,$2,$3)", [code, id, hash]);
    const member = { pos: {}, st: 0, t: Date.now(), code, pass: true };
    await client.query(
      `update room set doc = jsonb_set(doc, '{names}', coalesce(doc->'names','{}'::jsonb) || jsonb_build_object($1::text, $2::text), true) where id=$3`,
      [id, name, ROOM]
    );
    await client.query(
      `update room set doc = jsonb_set(doc, $1::text[], $2::jsonb, true) where id=$3`,
      [["cols", "members", id], JSON.stringify(member), ROOM]
    );
    await client.query("COMMIT");
    return { id, name, code };
  } catch (e) {
    await client.query("ROLLBACK");
    if (e && e.code === "23505") return { error: "taken", status: 409 };
    throw e;
  } finally {
    client.release();
  }
}

async function login(body) {
  const code = normLogin(body.login || body.code);
  const password = String(body.password || "");
  if (!validLogin(code) || password.length < 4) return null;
  const row = await pool.query("select uid, hash, code from account where lower(code)=$1", [code]);
  if (!row.rows[0] || !(await checkPass(password, row.rows[0].hash))) return null;
  const doc = await roomDoc();
  const id = row.rows[0].uid;
  const name = (doc.names && doc.names[id]) || "친구";
  return { id, name, code: row.rows[0].code };
}

async function setpass(body) {
  const id = String(body.id || "");
  const code = normLogin(body.code);
  const password = String(body.password || "");
  if (!/^[\w-]{1,40}$/.test(id) || !validLogin(code)) return { error: "who", status: 403 };
  if (password.length < 4 || password.length > 32) return { error: "pw", status: 400 };
  const doc = await roomDoc();
  const member = doc.cols && doc.cols.members && doc.cols.members[id];
  if (!member || String(member.code || "").toLowerCase() !== code) return { error: "who", status: 403 };
  const acc = await pool.query("select hash from account where lower(code)=$1", [code]);
  if (acc.rows[0]) {
    if (!(await checkPass(String(body.old || ""), acc.rows[0].hash))) return { error: "login", status: 401 };
    await pool.query("update account set hash=$1 where lower(code)=$2", [await hashPass(password), code]);
  } else {
    await pool.query("insert into account(code, uid, hash) values ($1,$2,$3)", [String(member.code), id, await hashPass(password)]);
  }
  const next = { ...member, pass: true };
  await pool.query(
    `update room set doc = jsonb_set(doc, $1::text[], $2::jsonb, true) where id=$3`,
    [["cols", "members", id], JSON.stringify(next), ROOM]
  );
  return { ok: true };
}

function parts(path) {
  const i = String(path || "").lastIndexOf("/");
  if (i <= 0) return null;
  const col = path.slice(0, i);
  const id = path.slice(i + 1);
  if (!/^[\w./-]{1,80}$/.test(col) || !/^[\w-]{1,40}$/.test(id)) return null;
  return [col, id];
}

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") return cors(new Response(null, { status: 204 }));
    try {
      await ready;
      if (request.method === "GET") {
        const r = await pool.query("select doc from room where id=$1", [ROOM]);
        return json(r.rows[0].doc);
      }
      if (request.method !== "POST") return json({ error: "method" }, 405);
      const body = await request.json();
      if (body.op === "signup") {
        const out = await signup(body);
        return json(out.error ? { error: out.error } : out, out.status || 200);
      }
      if (body.op === "login") {
        const out = await login(body);
        if (!out) return json({ error: "login" }, 401);
        return json(out);
      }
      if (body.op === "setpass") {
        const out = await setpass(body);
        if (out.error) return json({ error: out.error }, out.status || 400);
        return json({ ok: true });
      }
      if (body.op === "set" || body.op === "del") {
        const pair = parts(body.path);
        if (!pair) return json({ error: "bad path" }, 400);
        const [col, id] = pair;
        const data = JSON.stringify(body.data ?? {}).slice(0, 90000);
        if (body.op === "set") {
          await pool.query(
            `update room set doc = jsonb_set(
               doc, $1::text[],
               coalesce(doc->'cols'->$2, '{}'::jsonb) || jsonb_build_object($3::text, $4::jsonb),
               true) where id = $5`,
            [["cols", col], col, id, data, ROOM]
          );
        } else {
          await pool.query(
            `update room set doc = jsonb_set(
               doc, $1::text[],
               coalesce(doc->'cols'->$2, '{}'::jsonb) - $3,
               true) where id = $4`,
            [["cols", col], col, id, ROOM]
          );
        }
      } else if (body.op === "name") {
        const id = String(body.id || "");
        const name = String(body.name || "친구").slice(0, 20);
        if (!/^[\w-]{1,40}$/.test(id)) return json({ error: "bad id" }, 400);
        await pool.query(
          `update room set doc = jsonb_set(
             doc, '{names}',
             coalesce(doc->'names', '{}'::jsonb) || jsonb_build_object($1::text, $2::text),
             true) where id = $3`,
          [id, name, ROOM]
        );
      } else return json({ error: "bad op" }, 400);
      const r = await pool.query("select doc from room where id=$1", [ROOM]);
      return json(r.rows[0].doc);
    } catch (e) {
      return json({ error: "fail" }, 500);
    }
  }
};
