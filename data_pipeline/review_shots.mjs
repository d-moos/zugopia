/**
 * Pictures of what the game really draws, straight from above, for comparing with the aerial photos
 * (review_spots.py --compare puts them side by side). Needs Chrome and the dev server (npm.cmd run dev in app/).
 *
 *   node data_pipeline/review_shots.mjs <shots.json> <out folder> [http://localhost:5173] [map]
 *
 * shots.json: [{"name", "x", "z", "yaw", "half", "from"?: [dx, dy, dz], "hide"?: ["name part"]}]: a square of +-half metres
 * round (x, z), its right side along yaw. "from" looks from that offset instead of from above; "game": {"camDistance",
 * "camYaw"} takes a plain screenshot with the game's own camera and interface.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [, , listFile, outDir, base = "http://localhost:5173", map = "zug"] = process.argv;
const shots = JSON.parse(readFileSync(listFile, "utf8"));
mkdirSync(outDir, { recursive: true });
const port = 9300 + Math.floor(Math.random() * 500);
const exe = process.env.CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const chrome = spawn(exe, [
  "--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), "shots-"))}`, "--window-size=1000,1000",
  "--no-first-run", "--mute-audio", "--hide-scrollbars", "--force-device-scale-factor=1", "--use-angle=d3d11", "about:blank",
], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let tab;
for (let i = 0; i < 60 && !tab; i++) {
  await sleep(250);
  tab = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((t) => t.type === "page"), () => null);
}
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let next = 0;
const waiting = new Map();
const logs = [];
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id) (waiting.get(d.id)?.(d), waiting.delete(d.id));
  else if (d.method === "Runtime.consoleAPICalled") logs.push(d.params.args.map((a) => a.value ?? a.description ?? "").join(" "));
  else if (d.method === "Runtime.exceptionThrown") logs.push(`EXCEPTION ${d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text}`);
};
const send = (method, params = {}) => new Promise((r) => { waiting.set(++next, r); ws.send(JSON.stringify({ id: next, method, params })); });
const run = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? "page error");
  return r.result?.result?.value;
};

try {
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: shots[0].game ? 1280 : 1000, height: shots[0].game ? 800 : 1000, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url: `${base}/?map=${map}&x=${shots[0].x}&z=${shots[0].z}&camDistance=60&camYaw=0&time=day&weather=clear` });
  for (let i = 0; i < 240; i++) {
    await sleep(500);
    if (await run(`!!window.__zugopia && !!window.__zugopia.scene.getObjectByName("layer:tlmWater")`).catch(() => false)) break;
  }
  await sleep(2500);
  await run(`(async () => {
    const { rpgEvents } = await import("/src/rpg/core/events.ts");
    const z = window.__zugopia, Cam = z.camera.constructor;
    const frames = (n) => new Promise((r) => { const f = () => (n-- > 0 ? requestAnimationFrame(f) : r()); f(); });
    window.shoot = async (s, moved) => {
      if (moved) { rpgEvents.emit("teleport_requested", { x: s.x, z: s.z, camDistance: 60 }); await new Promise((r) => setTimeout(r, s.wait ?? 900)); }
      await frames(8);
      const y = z.sampler.sampleRenderedMesh(s.x, s.z, 500);
      const cam = new Cam(20, 1, 1, 3000), ux = Math.cos(s.yaw ?? 0), uz = -Math.sin(s.yaw ?? 0);
      if (s.from) {
        cam.fov = s.fov ?? 40; cam.near = 0.3; cam.far = 4000; cam.up.set(0, 1, 0);
        cam.position.set(s.x + s.from[0], y + s.from[1], s.z + s.from[2]); cam.lookAt(s.x, y + (s.aim ?? 1.2), s.z);
      } else {
        const h = 500;
        cam.fov = (2 * Math.atan(s.half / h) * 180) / Math.PI; cam.near = h - 90; cam.far = h + 60;
        cam.up.set(uz, 0, -ux); cam.position.set(s.x, y + h, s.z); cam.lookAt(s.x, y, s.z);
      }
      cam.updateProjectionMatrix(); cam.updateMatrixWorld(true);
      const fog = z.scene.fog, hidden = [];
      z.scene.fog = null;
      if (s.hide) z.scene.traverse((o) => { if (o.visible && s.hide.some((n) => o.name.includes(n))) { o.visible = false; hidden.push(o); } });
      z.renderer.render(z.scene, cam);
      const url = z.renderer.domElement.toDataURL("image/jpeg", 0.92);
      hidden.forEach((o) => (o.visible = true));
      z.scene.fog = fog;
      return url;
    };
  })()`);
  let last = null;
  for (const [i, s] of shots.entries()) {
    const moved = !last || Math.hypot(last.x - s.x, last.z - s.z) > 1;
    if (s.game) {
      await run(`(async () => { const { rpgEvents } = await import("/src/rpg/core/events.ts"); rpgEvents.emit("teleport_requested", ${JSON.stringify({ x: s.x, z: s.z, ...s.game })}); })()`);
      await sleep(s.wait ?? 2200);
      const png = await send("Page.captureScreenshot", { format: "jpeg", quality: 90 });
      writeFileSync(join(outDir, `${s.name}.jpg`), Buffer.from(png.result.data, "base64"));
    } else {
      const url = await run(`shoot(${JSON.stringify(s)}, ${moved})`);
      writeFileSync(join(outDir, `${s.name}.jpg`), Buffer.from(url.split(",")[1], "base64"));
    }
    last = s;
    if ((i + 1) % 40 === 0) console.log(`${i + 1}/${shots.length}`);
  }
  console.log(`${shots.length} pictures in ${outDir}`);
  for (const l of logs.filter((q) => /EXCEPTION|error|warn|tlmSports|fountains|playgrounds/i.test(q)).slice(0, 12)) console.log("  page:", l.slice(0, 300));
} finally {
  ws.close();
  chrome.kill();
}
