// The faint nebula. It is baked once into a cube render target. Put noise.glsl before this file.
varying vec3 vDir;

float fbm(vec3 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 5; i++) {
    s += a * snoise(p);
    p *= 2.07;
    a *= 0.5;
  }
  return s;
}

void main() {
  vec3 d = normalize(vDir);
  // Domain warp gives soft, cloudy shapes.
  vec3 q = vec3(fbm(d * 1.6), fbm(d * 1.6 + 5.2), fbm(d * 1.6 - 3.7));
  float n = fbm(d * 2.2 + 1.8 * q);
  float dust = smoothstep(-0.1, 0.7, n);
  // More nebula near a band across the sky.
  float b = dot(d, normalize(vec3(0.3, 1.0, 0.2))) * 2.2; // can be negative: square it with a product
  float band = exp(-b * b);
  vec3 violet = vec3(0.10, 0.05, 0.16);
  vec3 teal = vec3(0.03, 0.08, 0.12);
  vec3 col = mix(teal, violet, smoothstep(-0.4, 0.4, q.x)) * dust * (0.25 + 0.75 * band);
  gl_FragColor = vec4(col * 0.3, 1.0);
}
