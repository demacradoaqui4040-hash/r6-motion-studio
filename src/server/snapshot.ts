import fs from "node:fs";
import path from "node:path";
import { STUDIO_ROOT, sanitizeClipName } from "./clipStore.js";

function findBrowserExecutable(): string | undefined {
  const candidates = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ];
  return candidates.find((p) => fs.existsSync(p));
}

async function urlReachable(url: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 350);
  try {
    const res = await fetch(url, { method: "GET", signal: controller.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function resolveStudioUrl(explicit?: string): Promise<string> {
  if (explicit) return explicit;
  const daemonPort = process.env.ANIM_STUDIO_PORT ?? "4177";
  const viteUrl = "http://127.0.0.1:5173";
  const daemonUrl = `http://127.0.0.1:${daemonPort}`;
  if (await urlReachable(viteUrl)) return viteUrl;
  if (await urlReachable(daemonUrl)) return daemonUrl;
  throw new Error(
    `Studio HTTP UI is not reachable on ${viteUrl} or ${daemonUrl}. Start \`npm run dev\` or \`npm run server\` first.`
  );
}

export interface SnapshotStripOptions {
  clipName: string;
  frames: number[];
  studioUrl?: string;
  outPath?: string;
}

/** Captures a 4-angle (3/4, Front, Side, Top) PNG contact sheet across requested frames via headless Chrome/Edge. */
export async function captureMultiAngleStrip(opts: SnapshotStripOptions): Promise<{ path: string; bytes: number }> {
  const { chromium } = await import("playwright-core");
  const executablePath = findBrowserExecutable();
  if (!executablePath) {
    throw new Error("Neither Chrome nor Edge executable found on host for visual snapshot.");
  }

  const studioUrl = await resolveStudioUrl(opts.studioUrl);
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"],
  });

  try {
    const cleanClipName = sanitizeClipName(opts.clipName);
    const framesQuery = opts.frames.join(",");
    const url = `${studioUrl}/?snapshot=1&clip=${encodeURIComponent(cleanClipName)}&frames=${encodeURIComponent(framesQuery)}`;
    const width = 1440;
    const height = Math.max(270, opts.frames.length * 270);
    const page = await browser.newPage({ viewport: { width, height } });
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15000 });
    await page.waitForSelector("[data-snapshot-ready='1']", { timeout: 25000 });

    const outPath = opts.outPath
      ? path.resolve(opts.outPath)
      : path.join(STUDIO_ROOT, "snapshots", `${cleanClipName}-strip.png`);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    await page.screenshot({ path: outPath, fullPage: true });
    const stat = fs.statSync(outPath);
    return { path: outPath, bytes: stat.size };
  } finally {
    await browser.close();
  }
}
