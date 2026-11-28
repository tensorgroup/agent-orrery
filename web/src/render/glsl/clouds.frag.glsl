// The cloud sphere, at 1.02 planet radii, with live noise. Put noise.glsl and eclipse.glsl first.
// Domain warp, flow over the surface, cyclone swirls and lightning on the night side.
// Normal alpha blending, and the color stays at or below 1, so clouds never bloom.
// A lightning flash is at most 0.95.
uniform float uTime;
uniform float uSeed;
uniform int uOct;
uniform float uCoverage;
uniform float uFlow;
uniform int uCyclones;
uniform vec4 uCyc[4]; // object-space center (xyz) and twist (w, sign is the turn direction)
uniform vec4 uBolt; // object-space flash center (xyz) and strength 0..1 (w)
uniform float uAmbient;
uniform float uDim; // 1 is normal; waiting and idle make it smaller
varying vec3 vObj;
varying vec3 vWorld;
varying vec3 vNormal;

float fbmN(vec3 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 6; i++) {
    if (i >= uOct) break;
    s += a * snoise(p);
    p = p * 2.03 + vec3(3.1, 1.7, -2.3);
    a *= 0.5;
  }
  return s;
}

/** Turn v about the unit axis k by the angle a. */
vec3 turn(vec3 v, vec3 k, float a) {
  float c = cos(a);
  float s = sin(a);
  return v * c + cross(k, v) * s + k * dot(k, v) * (1.0 - c);
}

void main() {
  vec3 p0 = normalize(vObj);
  // Flow: the clouds drift about the axis as one layer. A drift that changes with latitude
  // shears the noise into streaks after a minute, so the noise changes in time instead.
  vec3 p = turn(p0, vec3(0.0, 1.0, 0.0), uTime * uFlow);
  float eye = 1.0;
  for (int i = 0; i < 4; i++) {
    if (i >= uCyclones) break;
    vec3 c = uCyc[i].xyz;
    vec3 dv = p - c;
    float d2 = dot(dv, dv);
    float w = exp(-d2 * 30.0);
    p = turn(p, c, uCyc[i].w * w * 4.5);
    eye *= mix(1.0, smoothstep(0.0, 0.004, d2), w);
  }
  vec3 q = p * 2.2 + vec3(uSeed);
  vec3 warp = 0.4 * vec3(snoise(q * 0.7), snoise(q * 0.7 + 5.2), snoise(q * 0.7 - 9.7));
  float n = 0.5 + 0.5 * fbmN(q + warp + vec3(0.0, 0.0, uTime * uFlow * 0.25));
  float edge = 1.0 - uCoverage;
  float dens = smoothstep(edge, edge + 0.22, n) * eye;

  vec3 nrm = normalize(vNormal);
  vec3 toSun = uSun.xyz - vWorld;
  vec3 L = toSun / max(length(toSun), 1e-6);
  float ndl = dot(nrm, L);
  float diff = clamp(ndl, 0.0, 1.0) * 0.9 + 0.1 * smoothstep(-0.1, 0.15, ndl);
  float sh = shadowFactor(vWorld);
  vec3 col = vec3(0.94) * (diff * sh + uAmbient);
  float alpha = dens * 0.8;

  // Lightning: a short flash in thick cloud, seen on the night side.
  if (uBolt.w > 0.0) {
    vec3 db = p0 - uBolt.xyz;
    float b2 = dot(db, db);
    float night = 1.0 - smoothstep(-0.2, 0.05, ndl);
    float core = exp(-b2 * 120.0) + 0.4 * exp(-b2 * 25.0);
    // Full strength in thick cloud. Thin haze still shows a weaker glow.
    float flash = clamp(uBolt.w * core * night * mix(0.4, 1.0, smoothstep(0.03, 0.3, dens)), 0.0, 1.0);
    col += vec3(0.8, 0.86, 1.0) * flash;
    alpha = max(alpha, flash);
  }
  gl_FragColor = vec4(min(col, vec3(0.95)) * clamp(uDim, 0.0, 1.0), clamp(alpha, 0.0, 1.0));
}
