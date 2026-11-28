// The base moon surface, baked once per moon into a half float cube target.
// Put noise.glsl before this file. One shader for all families; the preset uniforms set the look.
// Output: rgb is linear albedo. a is the height in body radii (negative in bowls and rilles).
uniform vec3 uColA;
uniform vec3 uColB;
uniform vec3 uColC;
uniform float uPlains;
uniform float uCraters;
uniform float uRilles;
uniform float uSeed;
varying vec3 vDir;

float mfbm(vec3 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 5; i++) {
    s += a * snoise(p);
    p = p * 2.03 + vec3(1.3, -2.7, 3.1);
    a *= 0.5;
  }
  return s;
}

// A hash with no sin, so it is the same on all GPUs. Output in [0, 1).
vec3 hash33(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}

// One layer of craters. Each cell of a 3D grid can hold one crater with a hashed center,
// radius and age. The result: x height in body radii, y ray brightness, z fresh ejecta.
// A crater center is 0.2 to 0.8 into its cell, so a crater two cells away is at least
// 1.2 cells from p. Every effect stays within 1.15 cells of its center, so the 3x3x3
// search sees every crater that touches p. The relief stops at 2.2 crater radii (at most
// 0.99 cells). The rays of young craters reach out to 1.15 cells.
vec3 craterLayer(vec3 p, float scale, float density, float salt) {
  vec3 q = p * scale + vec3(uSeed + salt, uSeed * 0.61 - salt, salt * 1.7);
  vec3 ci = floor(q);
  vec3 f = q - ci;
  float h = 0.0;
  float ray = 0.0;
  float fresh = 0.0;
  for (int x = -1; x <= 1; x++) {
    for (int y = -1; y <= 1; y++) {
      for (int z = -1; z <= 1; z++) {
        vec3 g = vec3(float(x), float(y), float(z));
        vec3 ha = hash33(ci + g);
        vec3 hb = hash33(ci + g + 17.17);
        // A soft cut, so a crater that lies across a change of density fades and is not cut in two.
        float w = 1.0 - smoothstep(density - 0.08, density, hb.x);
        if (w <= 0.0) continue;
        vec3 dv = f - (g + 0.2 + 0.6 * ha);
        float rad = mix(0.16, 0.45, hb.y * hb.y);
        float dist = length(dv);
        if (dist >= 1.15) continue;
        float u = dist / rad;
        float age = hb.z; // 1 is young
        float big = smoothstep(0.32, 0.42, rad);
        float depth = 0.42 * rad * mix(0.35, 1.0, age);
        // Bowl: zero at the rim. A large crater has a flat floor.
        float floorK = mix(1.0, 0.55, big);
        float bowl = -depth * clamp((1.0 - u * u) / floorK, 0.0, 1.0);
        // Raised rim, and ejecta that falls off outside.
        float e = (u - 1.0) / 0.22;
        float rim = 0.12 * rad * exp(-e * e);
        float ejecta = 0.05 * rad * smoothstep(0.95, 1.1, u) * (1.0 - smoothstep(1.0, 2.2, u));
        // Central peak on large craters.
        float pk = u / 0.16;
        float peak = big * 0.16 * rad * exp(-pk * pk);
        float fade = 1.0 - smoothstep(1.8, 2.2, u);
        h += (bowl + rim + ejecta + peak) * fade * w;
        // Rays on young craters: streaks outward by the angle around the center.
        float young = smoothstep(0.8, 0.95, age);
        // Only young craters have rays. Skip the ray noise for the others, which is most of them.
        if (young > 0.0) {
          vec3 dir = dv / max(dist, 1e-5);
          float streak = smoothstep(0.3, 0.8, snoise(dir * 7.0 + ha * 40.0));
          float reach = (1.0 - smoothstep(0.2, 1.15, dist)) * smoothstep(0.7, 1.05, u);
          ray = max(ray, w * young * streak * reach);
          fresh = max(fresh, w * young * (1.0 - smoothstep(0.9, 1.4, u)));
        }
      }
    }
  }
  return vec3(h / scale, ray, fresh); // grid units to body radii
}

// Rilles: narrow sinuous channels on the lines of ridged noise, only in some regions.
// Returns 1 in a channel. The lines stay about 2 texels wide at the 256 bake.
float rilles(vec3 p, vec3 o) {
  vec3 w = p * 1.6 + 0.35 * vec3(snoise(p * 2.0 + o), snoise(p * 2.0 - o), snoise(p * 2.0 + o.zxy));
  float r = 1.0 - abs(snoise(w + o * 0.3));
  float line = smoothstep(0.93, 0.985, r);
  float region = smoothstep(0.78 - uRilles * 0.3, 0.88 - uRilles * 0.3, snoise(p * 1.1 + o * 0.5) * 0.5 + 0.5);
  return line * region;
}

void main() {
  vec3 p = normalize(vDir);
  vec3 o = vec3(uSeed, uSeed * 1.37, -uSeed * 0.71);

  // Base ground and dark plains (low, smooth).
  float n = mfbm(p * 2.2 + o);
  float plains = smoothstep(0.62 - uPlains, 0.82 - uPlains, mfbm(p * 0.9 - o) * 0.5 + 0.5);
  float h = 0.012 * n - 0.012 * plains;
  vec3 col = mix(uColA, uColB, clamp(plains * 0.85 + 0.25 * n, 0.0, 1.0));

  // Craters at three scales. The plains have fewer of them.
  float dens = uCraters * (1.0 - 0.5 * plains);
  vec3 c1 = craterLayer(p, 2.6, dens * 0.7, 3.1);
  vec3 c2 = craterLayer(p, 6.0, dens, 7.7);
  vec3 c3 = craterLayer(p, 13.0, dens, 11.3);
  float ch = c1.x + c2.x + c3.x;
  h += ch;
  float ray = max(c1.y, max(c2.y, c3.y));
  float fresh = max(c1.z, max(c2.z, c3.z));
  // Old bowls are a little darker. Fresh ejecta and rays are bright.
  col *= 1.0 - clamp(-ch * 6.0, 0.0, 0.25);
  col = mix(col, uColC, clamp(ray * 0.8 + fresh * 0.5, 0.0, 1.0));

  // Rilles.
  float rl = rilles(p, o);
  h -= 0.008 * rl;
  col = mix(col, uColB * 0.8, rl * 0.6);

  gl_FragColor = vec4(clamp(col, 0.0, 1.0), clamp(h, -0.5, 0.5));
}
