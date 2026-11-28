// The base planet surface, baked once per planet into a cube target. Put noise.glsl before this file.
// One shader for all families. uKind picks the surface type:
// 0 ice, 1 ocean with continents, 2 banded gas giant, 3 crystal with faults, 4 rocky desert.
// Output: rgb is sqrt(albedo), so 8 bits keep the dark tones. a is a mask in linear units:
// specular for ice and water, glow for crystal faults, 0 for the others.
uniform int uKind;
uniform vec3 uColA;
uniform vec3 uColB;
uniform vec3 uColC;
uniform float uSeed;
varying vec3 vDir;

float fbm(vec3 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 5; i++) {
    s += a * snoise(p);
    p = p * 2.07 + vec3(1.7, -3.1, 2.3);
    a *= 0.5;
  }
  return s;
}

/** 1 on the thin lines between cells, 0 inside the cells. */
float cracks(vec3 p, float width) {
  vec2 c = cellular(p);
  return 1.0 - smoothstep(0.0, width, c.y - c.x);
}

vec4 ice(vec3 p, vec3 o) {
  float n = fbm(p * 2.5 + o);
  vec3 col = mix(uColA, uColC, clamp(0.5 + 0.7 * n, 0.0, 1.0));
  float big = cracks(p * 5.0 + o, 0.07);
  float fine = cracks(p * 13.0 + o * 1.3, 0.05);
  float k = clamp(big * 0.85 + fine * 0.35, 0.0, 1.0);
  col = mix(col, uColB, k);
  return vec4(col, 1.0 - k);
}

vec4 ocean(vec3 p, vec3 o) {
  float h = fbm(p * 1.6 + o) + 0.3 * fbm(p * 5.0 - o);
  float land = smoothstep(0.06, 0.1, h);
  vec3 shallow = uColA * 2.2 + vec3(0.0, 0.05, 0.07);
  vec3 sea = mix(uColA, shallow, smoothstep(-0.25, 0.08, h));
  float t = clamp(smoothstep(0.1, 0.5, h) + 0.25 * fbm(p * 11.0 + o), 0.0, 1.0);
  vec3 ground = mix(uColB, uColC, t);
  float cap = smoothstep(0.8, 0.87, abs(p.y) + 0.06 * fbm(p * 4.0 + o));
  vec3 col = mix(mix(sea, ground, land), vec3(0.82, 0.86, 0.9), cap);
  return vec4(col, (1.0 - land) * (1.0 - cap));
}

vec4 gas(vec3 p, vec3 o) {
  float warp = 0.1 * fbm(vec3(p.x * 2.0, p.y * 7.0, p.z * 2.0) + o);
  float b = p.y + warp;
  float bands = 0.5 + 0.5 * sin(b * 19.0 + uSeed);
  float wide = 0.5 + 0.5 * sin(b * 6.5 + 1.3 + uSeed);
  vec3 col = mix(uColB, uColA, bands);
  col = mix(col, uColC, smoothstep(0.55, 1.0, wide) * 0.7);
  col *= 0.9 + 0.1 * sin(b * 61.0);
  // One storm oval in the south.
  vec3 c = normalize(vec3(cos(uSeed), -0.35, sin(uSeed)));
  vec3 d = p - c;
  float e = length(vec2(length(d.xz) * 0.6, d.y * 1.4));
  float oval = 1.0 - smoothstep(0.08, 0.13, e);
  col = mix(col, uColB * 1.25, oval * 0.85);
  return vec4(col, 0.0);
}

vec4 crystal(vec3 p, vec3 o) {
  vec2 c = cellular(p * 5.0 + o);
  // Glassy facets: each cell shades from its center to its edge.
  vec3 col = mix(uColB, uColA, smoothstep(0.0, 0.9, c.x));
  float edge = 1.0 - smoothstep(0.0, 0.12, c.y - c.x);
  col = mix(col, uColC, edge * 0.5);
  // Faults: large cracks and ridged noise lines. They glow in the lit shader.
  float big = cracks(p * 2.2 + o * 0.7, 0.045);
  float ridge = 1.0 - abs(snoise(p * 2.8 - o));
  float fault = clamp(big + smoothstep(0.955, 0.99, ridge), 0.0, 1.0);
  col = mix(col, uColA * 0.6, fault);
  return vec4(col, fault);
}

vec4 desert(vec3 p, vec3 o) {
  float n = fbm(p * 3.0 + o);
  vec3 col = mix(uColA, uColB, clamp(0.5 + 0.8 * n, 0.0, 1.0));
  // Dune ridges, bent by noise.
  float dunes = 0.5 + 0.5 * sin(p.x * 26.0 + p.z * 9.0 + 6.0 * fbm(p * 1.5 - o));
  col *= 0.88 + 0.12 * dunes;
  // Dark plains and craters.
  col = mix(col, uColC, smoothstep(0.1, 0.4, fbm(p * 1.2 - o)) * 0.6);
  vec2 cr = cellular(p * 7.0 + o);
  float bowl = smoothstep(0.0, 0.3, cr.x);
  float rim = smoothstep(0.25, 0.32, cr.x) * (1.0 - smoothstep(0.32, 0.42, cr.x));
  col *= mix(0.72, 1.0, bowl);
  col += uColB * 0.25 * rim;
  return vec4(col, 0.0);
}

void main() {
  vec3 p = normalize(vDir);
  vec3 o = vec3(uSeed, uSeed * 1.37, -uSeed * 0.71);
  vec4 s;
  if (uKind == 0) s = ice(p, o);
  else if (uKind == 1) s = ocean(p, o);
  else if (uKind == 2) s = gas(p, o);
  else if (uKind == 3) s = crystal(p, o);
  else s = desert(p, o);
  gl_FragColor = vec4(sqrt(clamp(s.rgb, 0.0, 1.0)), clamp(s.a, 0.0, 1.0));
}
