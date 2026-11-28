// The atmosphere rim, at 1.06 planet radii: a Fresnel glow on the day side, and auroras at
// the poles on the night side. Put noise.glsl and eclipse.glsl first.
// Normal alpha blending with a color at or below 1, so the rim never blooms.
uniform float uTime;
uniform vec3 uRim;
uniform float uAurora;
uniform float uDim; // 1 is normal; waiting and idle make it smaller
varying vec3 vObj;
varying vec3 vWorld;
varying vec3 vNormal;

// mu at the planet limb, seen through a shell of radius 1.06: sqrt(1 - 1 / 1.06^2).
#define LIMB_MU 0.3317

void main() {
  vec3 nrm = normalize(vNormal);
  vec3 toEye = cameraPosition - vWorld;
  vec3 V = toEye / max(length(toEye), 1e-6);
  float mu = abs(dot(nrm, V));
  // Strong just outside the limb, and weaker over the disk.
  float g;
  if (mu < LIMB_MU) {
    float x = mu / LIMB_MU;
    g = x * x;
  } else {
    g = exp(-(mu - LIMB_MU) * 4.0) * 0.6;
  }
  vec3 toSun = uSun.xyz - vWorld;
  vec3 L = toSun / max(length(toSun), 1e-6);
  float ndl = dot(nrm, L);
  float day = smoothstep(-0.3, 0.35, ndl) * shadowFactor(vWorld);
  float aRim = g * day * 0.55;

  float aAur = 0.0;
  if (uAurora > 0.5) {
    vec3 p = normalize(vObj);
    float lat = abs(p.y);
    float u = (lat - 0.9) * 22.0;
    float band = exp(-u * u);
    // atan(0, 0) is undefined at the pole, so keep the x argument away from 0.
    float lon = atan(p.z, abs(p.x) < 1e-6 && abs(p.z) < 1e-6 ? 1e-6 : p.x);
    float c = 0.5 + 0.5 * snoise(vec3(lon * 4.0, lat * 12.0, uTime * 0.3));
    float night = 1.0 - smoothstep(-0.3, 0.0, ndl);
    aAur = band * c * c * night * 0.45;
  }
  float a = clamp(aRim + aAur, 0.0, 0.7);
  vec3 col = mix(uRim, vec3(0.25, 1.0, 0.55), aAur / max(aRim + aAur, 1e-4));
  gl_FragColor = vec4(min(col, vec3(1.0)) * clamp(uDim, 0.0, 1.0), a);
}
