import fs from "node:fs";
import path from "node:path";
import {
  applyPoseToStoredClip,
  exportStoredClip,
  importRbxmxBuffer,
  inspectStoredClip,
  listClips,
  mirrorStoredClip,
} from "../server/clipOps.js";
import type { EasingDirection, EasingStyle, JointName } from "../shared/types.js";

const DAEMON_URL = process.env.ANIM_STUDIO_DAEMON_URL ?? "http://127.0.0.1:4177";

async function notifyDaemon(method: string, route: string, body?: unknown): Promise<boolean> {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), 300);
  try {
    const r = await fetch(`${DAEMON_URL}${route}`, {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    return r.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}

async function main() {
  const [, , cmd, ...args] = process.argv;
  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log(
      [
        "R6 Animation Studio CLI",
        "  list",
        "  inspect <clip> [step]",
        "  set-pose <clip> <frame> '<json_fk_or_ik>' [easing] [direction]",
        "  mirror <clip> [saveAs]",
        "  export <clip> <luau|rbxanim|rbxmx> [outPath]",
        "  import-rbxmx <filePath> [saveAs]",
        "  focus <clip> <frame>",
      ].join("\n")
    );
    return;
  }

  if (cmd === "list") {
    console.log(JSON.stringify(listClips(), null, 2));
    return;
  }
  if (cmd === "inspect") {
    const clip = args[0] ?? "jab-right";
    const step = Number(args[1] ?? 1);
    console.log(inspectStoredClip(clip, step).text);
    return;
  }
  if (cmd === "set-pose") {
    const [clip, frameStr, jsonStr, easing = "Sine", direction = "Out"] = args;
    const frame = Number(frameStr);
    const parsed = JSON.parse(jsonStr) as { fk?: Record<JointName, { pos?: [number, number, number]; rotDeg?: [number, number, number] }>; ik?: Record<string, unknown> };
    const req = {
      frame,
      fk: parsed.fk,
      ik: parsed.ik as never,
      easing: easing as EasingStyle,
      direction: direction as EasingDirection,
    };
    const pushed = await notifyDaemon("POST", `/api/clips/${encodeURIComponent(clip)}/pose`, req);
    if (!pushed) {
      const res = applyPoseToStoredClip(clip, req);
      console.log(res.summaryText);
    } else {
      console.log(`Updated live via Studio daemon & saved ${clip} @ frame ${frame}`);
    }
    return;
  }
  if (cmd === "mirror") {
    const [clip, saveAs] = args;
    const res = mirrorStoredClip(clip, saveAs);
    await notifyDaemon("POST", `/api/focus`, { clip: res.clip.name, frame: 0 });
    console.log(res.summaryText);
    return;
  }
  if (cmd === "export") {
    const [clip, format = "luau", outPath] = args;
    const res = exportStoredClip(clip, format as "luau" | "rbxanim" | "rbxmx", outPath);
    console.log(`Exported ${res.format} -> ${res.outPath} (${res.bytes} bytes)`);
    return;
  }
  if (cmd === "import-rbxmx") {
    const [filePath, saveAs] = args;
    if (!filePath) throw new Error("Usage: import-rbxmx <filePath> [saveAs]");
    const absPath = path.resolve(filePath);
    const baseName = saveAs ?? path.basename(absPath, path.extname(absPath));
    const imported = importRbxmxBuffer(baseName, fs.readFileSync(absPath));
    await notifyDaemon("POST", "/api/focus", { clip: imported.name, frame: 0 });
    console.log(inspectStoredClip(imported.name, 2).text);
    return;
  }
  if (cmd === "focus") {
    const [clip, frameStr] = args;
    const ok = await notifyDaemon("POST", "/api/focus", { clip, frame: Number(frameStr) });
    console.log(ok ? `Focused ${clip} @ frame ${frameStr}` : "Daemon offline");
    return;
  }
  throw new Error(`Unknown command: ${cmd}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
