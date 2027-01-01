// Google Play Developer API, no dependencies. Service account JSON: android/play-service-account.json (gitignored).
// node tool/play_publish.mjs <sa.json> <package> tracks
// node tool/play_publish.mjs <sa.json> <package> upload <aab> <track> <notes-dir with en-US.txt, id.txt> [status]
import { createSign } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
const [saPath, pkg, cmd, ...args] = process.argv.slice(2);
const sa = JSON.parse(readFileSync(saPath, "utf8"));
const b64 = (x) => Buffer.from(x).toString("base64url");
async function token() {
  const now = Math.floor(Date.now() / 1000);
  const head = b64(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64(JSON.stringify({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/androidpublisher", aud: sa.token_uri, iat: now, exp: now + 3600 }));
  const sig = createSign("RSA-SHA256").update(`${head}.${claim}`).sign(sa.private_key, "base64url");
  const r = await fetch(sa.token_uri, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${head}.${claim}.${sig}` });
  const j = await r.json(); if (!j.access_token) throw new Error(JSON.stringify(j)); return j.access_token;
}
const T = await token();
const API = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${pkg}`;
async function call(method, path, body, raw) {
  const r = await fetch(path.startsWith("http") ? path : API + path, { method, headers: { authorization: `Bearer ${T}`, ...(raw ? { "content-type": "application/octet-stream" } : body ? { "content-type": "application/json" } : {}) }, body: raw ?? (body ? JSON.stringify(body) : undefined), duplex: raw ? "half" : undefined });
  const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = text; }
  if (!r.ok) throw new Error(`${method} ${path.slice(0, 80)} -> ${r.status} ${typeof j === "string" ? j.slice(0, 300) : JSON.stringify(j.error ?? j).slice(0, 500)}`);
  return j;
}
const edit = (await call("POST", "/edits")).id;
try {
  if (cmd === "check" || cmd === "tracks") {
    const tracks = await call("GET", `/edits/${edit}/tracks`);
    for (const t of tracks.tracks ?? []) console.log(t.track, JSON.stringify((t.releases ?? []).map((r) => ({ name: r.name, status: r.status, codes: r.versionCodes, frac: r.userFraction }))));
    const d = await call("GET", `/edits/${edit}/details`).catch((e) => ({ err: e.message }));
    console.log("details", JSON.stringify(d).slice(0, 200));
    await call("DELETE", `/edits/${edit}`);
  } else if (cmd === "upload") {
    const [aab, track, notesDir, status = "completed"] = args;
    const up = await call("POST", `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${pkg}/edits/${edit}/bundles?uploadType=media`, null, readFileSync(aab));
    console.log("uploaded versionCode", up.versionCode);
    const notes = ["en-US", "id"].filter((l) => existsSync(`${notesDir}/${l}.txt`)).map((language) => ({ language, text: readFileSync(`${notesDir}/${language}.txt`, "utf8").trim() }));
    await call("PUT", `/edits/${edit}/tracks/${track}`, { track, releases: [{ versionCodes: [String(up.versionCode)], status, releaseNotes: notes }] });
    const c = await call("POST", `/edits/${edit}:commit`);
    console.log("committed edit", c.id);
  }
} catch (e) { await call("DELETE", `/edits/${edit}`).catch(() => {}); throw e; }
