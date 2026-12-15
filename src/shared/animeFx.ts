import { add3, quatFromEulerXYZDeg, quatMul, quatRotateVec3 } from "./math3d.js";
import type { AnimeFxCue, EvaluatedPart, JointName, Quat, RigClip, Vec3 } from "./types.js";

export interface ActiveFlashState {
  mode: "bw_invert" | "crimson" | "custom";
  bgHex: string;
  rigHex: string;
  rimHex: string;
  speedLines: boolean;
  intensity: number;
  progress: number;
}

export interface ActiveShockwaveState {
  cue: AnimeFxCue;
  progress: number;
  radius: number;
  opacity: number;
  color: string;
  secondaryColor: string;
  worldPos: Vec3;
  rotDeg: Vec3;
  thickness: number;
}

export interface ActiveSmearState {
  cue: AnimeFxCue;
  progress: number;
  radius: number;
  arcDeg: number;
  thickness: number;
  opacity: number;
  color: string;
  secondaryColor: string;
  worldPos: Vec3;
  worldQuat: Quat;
}

export interface EvaluatedAnimeFx {
  flash: ActiveFlashState | null;
  shockwaves: ActiveShockwaveState[];
  smears: ActiveSmearState[];
  cameraImpulse: {
    fovOffset: number;
    shakeOffset: Vec3;
    rollDeg: number;
  };
}

/** Evaluates all active anime Impact Frames, shockwaves, smear arcs, and camera punches at `frame`. */
export function evaluateAnimeFxAtFrame(
  clip: RigClip,
  frame: number,
  fk?: Record<JointName, EvaluatedPart>
): EvaluatedAnimeFx {
  const cues = clip.fx ?? [];
  let flash: ActiveFlashState | null = null;
  const shockwaves: ActiveShockwaveState[] = [];
  const smears: ActiveSmearState[] = [];
  let fovOffset = 0;
  let shakeX = 0;
  let shakeY = 0;
  let shakeZ = 0;
  let rollDeg = 0;

  for (const cue of cues) {
    const dur = Math.max(1, cue.durationFrames);
    const localF = frame - cue.frame;
    if (localF < 0 || localF >= dur) continue;

    const progress = Math.max(0, Math.min(1, localF / dur));
    const intensity = Math.max(0.1, Math.min(3, cue.intensity ?? 1));

    if (cue.kind === "impact_flash") {
      const mode = cue.flashMode ?? "bw_invert";
      let bgHex = cue.primaryColor ?? "#F4F6FA";
      let rigHex = cue.secondaryColor ?? "#040507";
      let rimHex = "#000000";

      if (mode === "bw_invert") {
        // Classic multi-frame anime impact frames strobe white-sky/pitch-ink -> inverted obsidian/chalk-white
        const isOddSubFrame = Math.floor(localF) % 2 === 1;
        if (isOddSubFrame && !cue.primaryColor && !cue.secondaryColor) {
          bgHex = "#07080C";
          rigHex = "#F4F6FA";
          rimHex = "#E5484D";
        }
      } else if (mode === "crimson") {
        bgHex = cue.primaryColor ?? "#09040A";
        rigHex = cue.secondaryColor ?? "#140309";
        rimHex = "#FF2D55";
      } else {
        bgHex = cue.primaryColor ?? "#FFFFFF";
        rigHex = cue.secondaryColor ?? "#08090C";
        rimHex = cue.primaryColor ?? "#FFFFFF";
      }

      flash = {
        mode,
        bgHex,
        rigHex,
        rimHex,
        speedLines: cue.speedLines ?? true,
        intensity,
        progress,
      };
    } else if (cue.kind === "shockwave") {
      const anchorPart = cue.joint && fk ? fk[cue.joint] : undefined;
      const offset = cue.offset ?? (anchorPart ? [0, 0, 0] : [0, 0.08, -1.5]);
      const worldPos: Vec3 = anchorPart
        ? add3(anchorPart.tipWorld, quatRotateVec3(anchorPart.rotationQuat, offset))
        : offset;
      const maxR = Math.max(0.4, cue.radius ?? 3.6);
      const expandEase = 1 - Math.pow(1 - progress, 2);
      shockwaves.push({
        cue,
        progress,
        radius: maxR * (0.32 + 0.68 * expandEase),
        opacity: Math.max(0, (1 - progress * 0.9) * Math.min(1, intensity)),
        color: cue.primaryColor ?? "#FFFFFF",
        secondaryColor: cue.secondaryColor ?? "#E5484D",
        worldPos,
        rotDeg: cue.rotDeg ?? [0, 0, 0],
        thickness: Math.max(0.04, cue.thickness ?? 0.22),
      });
    } else if (cue.kind === "smear_arc") {
      const anchorPart = cue.joint && fk ? fk[cue.joint] : fk?.Torso;
      const offset = cue.offset ?? [0, 0, -0.4];
      const localQuat = quatFromEulerXYZDeg(cue.rotDeg ?? [0, 0, 0]);
      const worldPos: Vec3 = anchorPart
        ? add3(anchorPart.center, quatRotateVec3(anchorPart.rotationQuat, offset))
        : offset;
      const worldQuat = anchorPart ? quatMul(anchorPart.rotationQuat, localQuat) : localQuat;

      smears.push({
        cue,
        progress,
        radius: Math.max(0.5, cue.radius ?? 2.1),
        arcDeg: Math.max(30, Math.min(340, cue.arcDeg ?? 145)),
        thickness: Math.max(0.06, cue.thickness ?? 0.34),
        opacity: Math.max(0, (1 - progress * 0.85) * Math.min(1, intensity)),
        color: cue.primaryColor ?? "#64D2FF",
        secondaryColor: cue.secondaryColor ?? "#FFFFFF",
        worldPos,
        worldQuat,
      });
    } else if (cue.kind === "camera_punch") {
      const decay = Math.exp(-3.2 * progress);
      const seed = cue.frame * 1.37 + localF * 2.13;
      const amp = (cue.shake ?? 0.35) * decay * intensity;
      fovOffset += (cue.fovDelta ?? 8) * decay;
      shakeX += Math.sin(seed * 7.1) * amp * 0.45;
      shakeY += Math.cos(seed * 9.3) * amp * 0.35;
      shakeZ += Math.sin(seed * 5.7) * amp * 0.25;
      rollDeg += (cue.rollDeg ?? 0) * decay * Math.cos(seed * 4.1);
    }
  }

  return {
    flash,
    shockwaves,
    smears,
    cameraImpulse: {
      fovOffset,
      shakeOffset: [shakeX, shakeY, shakeZ],
      rollDeg,
    },
  };
}
