// Stand-in Vonage for the screen test. POST /live replaces the live calls; GET /moves lists what the switch asked for.
let live: any[] = []; const moves: any[] = [];
Bun.serve({ port: 19095, async fetch(req) {
  const u = new URL(req.url);
  if (u.pathname === "/live") { live = await req.json(); return Response.json({}); } if (u.pathname === "/moves") return Response.json(moves);
  if (u.pathname.endsWith("/token")) return Response.json({ access_token: "t", expires_in: 86400 });
  if (u.pathname.endsWith("/calls") && req.method === "GET") return Response.json(live);
  if (/\/calls\/[^/]+$/.test(u.pathname) && req.method === "PUT") { const id = u.pathname.split("/").pop()!; moves.push({ id, ...(await req.json() as any) }); live = live.filter((c) => c.call_id !== id); return Response.json({}); }
  if (u.pathname.includes("/extensions")) return Response.json([464, 415, 457, 401].map((e, i) => ({ extension_number: String(e), user: { id: i }, dids: [{ phone_number: "9189258710" + (10 + i) }] })));
  if (u.pathname.includes("/users")) return Response.json(["YAZHINI TNTELESALES", "REEGAN ASM TN", "NIVETHA TN TS", "SUJITHA AMC"].map((n, i) => ({ id: i, first_name: n, last_name: "", login_name: "u" + i })));
  return Response.json([]);
} });
