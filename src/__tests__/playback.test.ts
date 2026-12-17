import assert from "node:assert/strict";
import test from "node:test";
import { advancePlaybackFrame, resolvePlayStartFrame } from "../shared/playback.js";

test("resolvePlayStartFrame auto-rewinds to 0 when forward playback starts at or past durationFrames", () => {
  assert.equal(resolvePlayStartFrame(37, 37, 1), 0);
  assert.equal(resolvePlayStartFrame(45, 37, 1.5), 0);
  assert.equal(resolvePlayStartFrame(0, 37, 1), 0);
  assert.equal(resolvePlayStartFrame(14, 37, 1), 14);
});

test("resolvePlayStartFrame handles reverse speed and zero-duration clips", () => {
  assert.equal(resolvePlayStartFrame(0, 37, -1), 37);
  assert.equal(resolvePlayStartFrame(18, 37, -1), 18);
  assert.equal(resolvePlayStartFrame(0, 0, 1), null);
  assert.equal(resolvePlayStartFrame(0, -5, 1), null);
});

test("advancePlaybackFrame stops cleanly at durationFrames when loop is false", () => {
  assert.deepEqual(advancePlaybackFrame(10, 1, 37, false), { frame: 11, reachedEnd: false });
  assert.deepEqual(advancePlaybackFrame(36, 1, 37, false), { frame: 37, reachedEnd: true });
  assert.deepEqual(advancePlaybackFrame(36, 3, 37, false), { frame: 37, reachedEnd: true });
  assert.deepEqual(advancePlaybackFrame(1, -2, 37, false), { frame: 0, reachedEnd: true });
});

test("advancePlaybackFrame wraps circularly over 0..durationFrames-1 without duplicate seam frame", () => {
  assert.deepEqual(advancePlaybackFrame(35, 1, 37, true), { frame: 36, reachedEnd: false });
  assert.deepEqual(advancePlaybackFrame(36, 1, 37, true), { frame: 0, reachedEnd: false });
  assert.deepEqual(advancePlaybackFrame(37, 1, 37, true), { frame: 1, reachedEnd: false });
  assert.deepEqual(advancePlaybackFrame(0, -1, 37, true), { frame: 36, reachedEnd: false });
});
