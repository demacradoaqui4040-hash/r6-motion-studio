import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const STUDIO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

test("Compiled MCP stdio server handles tools/list and tool calls at low latency", async () => {
  const serverJs = path.join(STUDIO_DIR, "dist", "server", "mcp", "server.js");
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverJs],
    cwd: STUDIO_DIR,
    env: { ...process.env, ANIM_STUDIO_DAEMON_URL: "http://127.0.0.1:41999" },
  });

  const client = new Client({ name: "mcp-test-client", version: "1.0.0" });
  const t0 = performance.now();
  await client.connect(transport);
  const connectMs = performance.now() - t0;

  try {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    assert.ok(names.includes("anim_list_clips"));
    assert.ok(names.includes("anim_playbook"));
    assert.ok(names.includes("anim_set_pose"));
    assert.ok(names.includes("anim_batch_keyframes"));
    assert.ok(names.includes("anim_edit_keyframes"));
    assert.ok(names.includes("anim_edit_clip_meta"));
    assert.ok(names.includes("anim_pin_feet"));
    assert.ok(names.includes("anim_duplicate_clip"));
    assert.ok(names.includes("anim_rename_clip"));
    assert.ok(names.includes("anim_delete_clip"));
    assert.ok(names.includes("anim_inspect_telemetry"));
    assert.ok(names.includes("anim_capture_strip"));
    assert.ok(names.includes("anim_export"));

    const pbRes = await client.callTool({ name: "anim_playbook", arguments: { topic: "locomotion_and_juice" } });
    const pbText = (pbRes.content as Array<{ type: string; text: string }>)[0]?.text ?? "";
    assert.ok(
      pbText.includes("Sumo Push") && pbText.includes("KeyframeSequence") && pbText.includes("FOVKick"),
      "Expected locomotion_and_juice playbook with Sumo recipes & KeyframeMarker standards"
    );

    const tCall0 = performance.now();
    const res = await client.callTool({
      name: "anim_inspect_telemetry",
      arguments: { clip: "jab-right", sampleStep: 1 },
    });
    const callMs = performance.now() - tCall0;

    const first = (res.content as Array<{ type: string; text: string }>)[0]?.text ?? "";
    assert.ok(first.includes('CLIP "jab-right"'), "Expected telemetry digest");
    assert.ok(first.includes("WARNINGS: NONE"), `Unexpected warnings: ${first}`);
    assert.ok(callMs < 500, `Expected fast MCP call, took ${callMs.toFixed(1)}ms`);

    // Exercise clip duplicate -> edit_meta -> set_pose (Constant + torsoFollow + pole) -> pin_feet -> edit_keyframes -> rename -> delete
    const tmpName = "__mcp_suite_tmp";
    const renamed = "__mcp_suite_tmp_renamed";
    try {
      await client.callTool({ name: "anim_duplicate_clip", arguments: { clip: "baki-torso-slip", saveAs: tmpName } });
      await client.callTool({
        name: "anim_edit_clip_meta",
        arguments: { clip: tmpName, addMarkers: [{ frame: 10, label: "SlipPeak" }] },
      });
      const callChecked = async (name: string, args: Record<string, unknown>) => {
        const resCall = await client.callTool({ name, arguments: args });
        assert.ok(
          !resCall.isError,
          `Tool ${name} returned error: ${JSON.stringify(resCall.content)}`
        );
        return resCall;
      };

      await callChecked("anim_set_pose", {
        clip: tmpName,
        frame: 12,
        easing: "Constant",
        style: {
          leftKneeTuck: 0.6,
          rightElbowFold: -0.7,
          contraTwist: 0.5,
          torsoBend: 0.4,
          shoulderClearance: true,
        },
        ik: { rightHandTarget: [0.6, 3.3, -2.0], rightArmPole: [1, 0, 0], torsoFollow: 0.4, pinFeet: "both" },
      });
      const pinRes = await callChecked("anim_pin_feet", {
        clip: tmpName,
        startFrame: 0,
        endFrame: 26,
        mode: "both",
        anchorFrame: 0,
      });
      const pinText = (pinRes.content as Array<{ type: string; text: string }>)[0]?.text ?? "";
      assert.ok(pinText.includes("maxFootSkate="), `Expected maxFootSkate metric after anim_pin_feet: ${pinText}`);

      await callChecked("anim_edit_keyframes", {
        clip: tmpName,
        action: "insert_overshoot",
        frame: 12,
        overshootFrames: 2,
        settleFrames: 3,
      });
      await callChecked("anim_edit_keyframes", {
        clip: tmpName,
        action: "insert_hitstop",
        frame: 12,
        holdFrames: 3,
        markerLabel: "HitFrame",
      });
      await callChecked("anim_edit_keyframes", {
        clip: tmpName,
        action: "moving_hold",
        startFrame: 0,
        endFrame: 8,
        mode: "tremble",
      });
      await callChecked("anim_edit_keyframes", {
        clip: tmpName,
        action: "stepped_bake",
        startFrame: 12,
        endFrame: 20,
        stepFrames: 2,
      });
      await callChecked("anim_edit_keyframes", {
        clip: tmpName,
        action: "subdivide_keys",
        startFrame: 20,
        endFrame: 30,
        subdivisions: 1,
      });
      await callChecked("anim_edit_keyframes", {
        clip: tmpName,
        action: "stagger",
        offsets: { Torso: 0, Head: 1, "Right Arm": 2 },
        startFrame: 1,
      });
      await callChecked("anim_edit_keyframes", {
        clip: tmpName,
        action: "copy_pose",
        fromFrame: 0,
        toFrames: [0],
        clearMarginFrames: 1,
      });
      await callChecked("anim_edit_keyframes", {
        clip: tmpName,
        action: "set_easing",
        startFrame: 0,
        endFrame: 8,
        joints: ["Right Arm"],
        easing: "Spline",
      });
      await callChecked("anim_edit_clip_meta", {
        clip: tmpName,
        addFx: [
          {
            kind: "impact_flash",
            frame: 12,
            durationFrames: 2,
            flashMode: "bw_invert",
            speedLines: true,
            label: "TestFlash",
          },
          {
            kind: "camera_punch",
            frame: 12,
            durationFrames: 5,
            fovDelta: 9,
            shake: 0.35,
            rollDeg: 3,
            label: "PunchCam",
          },
        ],
      });
      const tmpLuauPath = path.join(os.tmpdir(), `${tmpName}.luau`);
      try {
        const luauRes = await callChecked("anim_export", { clip: tmpName, format: "luau", outPath: tmpLuauPath });
        const luauText = (luauRes.content as Array<{ type: string; text: string }>)[0]?.text ?? "";
        assert.ok(luauText.includes("Exported luau ->"), `MCP Luau export confirmation missing: ${luauText}`);
        const luauFile = fs.readFileSync(tmpLuauPath, "utf8");
        assert.ok(
          luauFile.includes("FX = {") &&
            luauFile.includes("SampleFX(") &&
            luauFile.includes("TestFlash") &&
            luauFile.includes("PunchCam"),
          "MCP exported .luau file must include FX table, SampleFX helper, and Anime FX cues"
        );
      } finally {
        fs.rmSync(tmpLuauPath, { force: true });
      }
      const pbRes = await callChecked("anim_playbook", { topic: "anime_fx" });
      const pbText = (pbRes.content as Array<{ type: string; text: string }>)[0]?.text ?? "";
      assert.ok(pbText.includes("impact_flash"), "MCP anime_fx playbook topic must return FX docs");
      await callChecked("anim_rename_clip", { clip: tmpName, newName: renamed });
    } finally {
      await client.callTool({ name: "anim_delete_clip", arguments: { clip: renamed } }).catch(() => {});
      await client.callTool({ name: "anim_delete_clip", arguments: { clip: tmpName } }).catch(() => {});
    }
    console.log(`MCP benchmark: connect=${connectMs.toFixed(1)}ms, inspect=${callMs.toFixed(1)}ms`);
  } finally {
    await client.close();
  }
});
