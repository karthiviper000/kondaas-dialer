/** Dialer switch: start the database, the switching engine, the recording sync and the web server. */
import { networkInterfaces } from "node:os";
import { hashPassword, verifyPassword } from "./auth";
import { config, envFile } from "./config";
import { addLog, db, unlockNumbers } from "./db";
import { keyFile, keyIsNew } from "./secret";
import { startEngine } from "./engine";
import { syncRouting } from "./routing";
import { handle, setIpResolver } from "./server";
import { startSync } from "./sync";


if (process.argv.includes("--unlock-numbers")) {
  console.log(`${unlockNumbers()} staff mobile number(s) are readable again. Now start the older version.`);
  process.exit(0);
}
if (keyIsNew) console.log(`\nStaff mobile numbers are now stored encrypted. The key is in ${keyFile}\nKeep a copy of that file somewhere safe, away from the database.\n`);

console.log(`Dialer switch v5.0 (chat, announcements, everyone can use the app)\nTap-to-call: ${config.outbound.allowInternetCallback ? "ON" : "OFF (set ALLOW_INTERNET_CALLBACK=true)"}\nSettings: ${envFile ?? "no .env found"}\nData: ${config.dataDir}`);

// The admin account always uses ADMIN_USERNAME / ADMIN_PASSWORD from .env (change them there and restart).
const adminName = config.adminUsername.toLowerCase();
const existing = db.query("SELECT id, password_hash FROM staff WHERE username = ?").get(adminName) as { id: number; password_hash: string } | null;
if (!config.adminPassword) {
  if (!existing) console.error("\nNo admin account yet. Set ADMIN_PASSWORD in .env and start again.");
} else if (!existing) {
  db.query("INSERT INTO staff(name, username, password_hash, role) VALUES (?,?,?,'admin')").run(
    "Administrator",
    adminName,
    await hashPassword(config.adminPassword),
  );
  addLog("info", `Created admin account "${adminName}"`);
} else if (!(await verifyPassword(config.adminPassword, existing.password_hash))) {
  db.query("UPDATE staff SET password_hash = ?, role = 'admin', active = 1 WHERE id = ?").run(await hashPassword(config.adminPassword), existing.id);
  db.query("DELETE FROM sessions WHERE staff_id = ?").run(existing.id);
  addLog("info", `Admin password for "${adminName}" updated from .env`);
}
console.log(`Admin sign-in: username "${adminName}", password as set in ADMIN_PASSWORD (${config.adminPassword.length} characters)`);

let server: ReturnType<typeof Bun.serve>;
try {
  server = Bun.serve({ port: config.port, hostname: "0.0.0.0", fetch: handle, idleTimeout: 60, maxRequestBodySize: 2 * 1024 * 1024 });
} catch (e) {
  if (!/in use|EADDRINUSE/i.test(String((e as any)?.code ?? "") + String(e))) throw e;
  console.error(`\nThe switch is already running on this PC (port ${config.port} is in use). You can close this window.`);
  await Bun.sleep(8000);
  process.exit(3);
}
setIpResolver((r) => server.requestIP(r)?.address ?? null);
const ips = Object.values(networkInterfaces())
  .flat()
  .filter((n) => n && n.family === "IPv4" && !n.internal)
  .map((n) => n!.address);
console.log(`\nDashboard:  http://localhost:${config.port}`);
for (const ip of ips) console.log(`Android app server address:  http://${ip}:${config.port}`);
console.log("");

syncRouting();
startEngine();
startSync();
