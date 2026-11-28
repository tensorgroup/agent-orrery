// The sun surface. Put noise.glsl before this file.
// Granulation: bright cells with dark lanes, and a slow flow. Limb darkening at the edge.
// The output is HDR (above 1), so the sun alone passes the bloom threshold.
uniform float uTime;
uniform float uGlow;
varying vec3 vPos;
varying vec3 vNormal;
varying vec3 vView;

float fbm(vec3 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    s += a * snoise(p);
    p *= 2.03;
    a *= 0.5;
  }
  return s;
}

void main() {
  vec3 p = normalize(vPos);
  vec3 drift = vec3(0.0, uTime * 0.04, uTime * 0.02);
  vec3 warp = p * 7.0 + drift + 0.35 * vec3(snoise(p * 3.0 + drift), snoise(p * 3.0 + 17.0), snoise(p * 3.0 - 11.0));
  vec2 cell = cellular(warp);
  float lanes = smoothstep(0.0, 0.3, cell.y - cell.x);
  float flow = fbm(p * 2.5 + uTime * 0.03);
  float fine = snoise(p * 30.0 + uTime * 0.25);
  float g = 0.62 + 0.36 * lanes + 0.1 * flow + 0.04 * fine;

  float mu = clamp(dot(normalize(vNormal), normalize(vView)), 0.0, 1.0);
  float k = 1.0 - mu;
  float limb = 1.0 - 0.5 * k - 0.2 * k * k;

  vec3 hot = vec3(1.0, 0.94, 0.84);
  vec3 cool = vec3(1.0, 0.6, 0.3);
  vec3 col = mix(cool, hot, smoothstep(0.2, 1.0, limb)) * g * limb * uGlow;
  gl_FragColor = vec4(col, 1.0);
}
