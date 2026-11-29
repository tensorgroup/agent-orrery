// Tune values for the renderer. Simulation values stay in sim/constants.ts.

export const R = {
  // Pixel ratio.
  PIXEL_RATIO_MAX: 2,
  FRAME_WINDOW: 60,
  SLOW_MS: 20,
  FAST_MS: 17.2,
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

  // Planets.
  PLANET_BAKE_SIZE: 512, // cube face size of the baked surface
  PLANET_SEGMENTS: [64, 48] as const,
  CLOUD_SCALE: 1.02, // cloud sphere radius in planet radii
  ATMO_SCALE: 1.06, // atmosphere rim radius in planet radii
  PLANET_AMBIENT: 0.02, // light on the night side
  MAX_OCCLUDERS: 4,
  LIGHTNING_RATE: 2.5, // flash slots per second; the spec allows at most 3 flashes a second
  LIGHTNING_CHANCE: 0.5, // part of the slots that flash
  CYCLONE_TWIST: [0.8, 1.4] as const, // twist range of one cyclone

  // Moons.
  MOON_BAKE_SIZE: 256, // cube face size of the baked terrain (half float: color and height)
  MOON_SEGMENTS: [48, 32] as const,
  MOON_MARCH_MIN_PX: 12, // the horizon shadow march runs only on a moon at least this large on screen

  // Reading layer: gauge rings, trails, labels.
  GAUGE_SCALE: 1.25, // ring radius in body radii
  GAUGE_MIN_PX: 11, // the ring never gets smaller than this on screen, so a tiny body stays readable
  GAUGE_PAD_PX: 12, // room for the ticks around the ring
  GAUGE_COLOR: [0.55, 0.82, 1.0] as const, // all gauge colors stay below the bloom threshold
  GAUGE_MOON_FAR_OPACITY: 0.35, // a moon ring in the overview, so it does not crowd the planet ring
  GAUGE_HOT: [1.0, 0.7, 0.3] as const,
  TRAIL_SEGMENTS: 56,
  TRAIL_COLOR: [0.6, 0.78, 1.0] as const,
  TRAIL_GAIN: 1.0, // peak trail brightness, below the bloom threshold
  LABEL_GAP_PX: 8, // space between the ring and its label
  LABEL_HALF_H_PX: 15,

  // Placeholder bodies.
  GREY: 0x8a8f99,
}
