import { Pool } from "pg";
import { attachDatabasePool } from "@neon/functions";

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
attachDatabasePool(pool);

const ROOM = "friends";
const ready = pool.query(`
  create table if not exists room (
    id text primary key,
    doc jsonb not null default '{"cols":{},"names":{}}'::jsonb
  );
  insert into room (id) values ('${ROOM}') on conflict do nothing;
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
      if (body.op === "set" || body.op === "del") {
        const pair = parts(body.path);
        if (!pair) return json({ error: "bad path" }, 400);
        const [col, id] = pair;
        const data = JSON.stringify(body.data ?? {}).slice(0, 8000);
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
