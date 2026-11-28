// Tune values for the renderer. Simulation values stay in sim/constants.ts.

export const R = {
  // Pixel ratio.
  PIXEL_RATIO_MAX: 2,
  FRAME_WINDOW: 60,
  SLOW_MS: 18,
  FAST_MS: 14,
  RAISE_AFTER_MS: 5000,
  RATIO_STEP: 0.25,

  // Post processing.
  BLOOM_THRESHOLD: 1.2,
  BLOOM_STRENGTH: 1.1,
  BLOOM_RADIUS: 0.4,
  MSAA_SAMPLES: 4,

  // Camera.
  FOV_DEG: 45,
  FAR_PER_FIT: 4, // far plane = fitted radius times this
  FIT_MIN_RADIUS: 6,
  FIT_ELEVATION: 0.7, // rad, the start view looks down on the orbit plane
  FIT_MARGIN: 1.08, // fit distance times this
  MAX_DIST_PER_FIT: 6, // the user can zoom out to the fitted radius times this
  DRAG_PX: 5, // a pointer move larger than this is a drag, not a click
  CAMERA_RATE: 2.5, // 1/s, lerp rate for fit and follow
  FOLLOW_DIST_PER_R: 9, // follow distance = body radius times this
  FOLLOW_DIST_MIN: 2.5,

  // Sky.
  STARS: 6000,
  STAR_SEED: 20261127,
  SKY_CUBE_SIZE: 512,

  // Sun.
  SUN_GLOW: 1.5, // HDR gain of the sun surface; only the sun passes the bloom threshold
  CORONA_SCALE: 3.2, // corona size in sun radii
  FLARES: 5, // prominences at the limb
  FLARE_SEED: 7331,
  FLARE_GLOW: 1.8, // HDR peak, so a flare can pass the bloom threshold
  SUN_LIGHT: 3.0,
  AMBIENT: 0.06,

  // Placeholder bodies.
  GREY: 0x8a8f99,
}
