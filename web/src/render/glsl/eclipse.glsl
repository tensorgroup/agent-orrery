// Analytic sphere shadows with umbra and penumbra from the sun's finite size.
// This is the twin of shadowFactor in eclipse.ts. Change both together.
// uOcc: up to 4 occluders (xyz center, w radius), uOccN of them are set. uSun: xyz center, w radius.
#define ECL_EPS 1e-6
uniform vec4 uOcc[4];
uniform int uOccN;
uniform vec4 uSun;

float oneShadow(vec3 p, vec3 s, float sunR, vec3 c, float r) {
  vec3 ds = s - p;
  vec3 dc = c - p;
  float ls = length(ds);
  float lo = length(dc);
  float d0 = dot(ds, dc);
  // The occluder must be between p and the sun. p inside a sphere gets no shadow.
  if (ls <= max(sunR, ECL_EPS) || lo <= max(r, ECL_EPS) || d0 <= 0.0 || lo >= ls) return 1.0;
  float as = asin(min(sunR / ls, 1.0));
  float ao = asin(min(r / lo, 1.0));
  // The angle between the two directions. atan keeps small angles exact.
  float d = atan(length(cross(ds, dc)), d0);
  if (d >= as + ao) return 1.0;
  float inner = abs(as - ao);
  float k = ao / max(as, ECL_EPS);
  float least = ao >= as ? 0.0 : 1.0 - k * k;
  if (d <= inner) return least;
  float x = clamp((d - inner) / max(as + ao - inner, ECL_EPS), 0.0, 1.0);
  return least + (1.0 - least) * x * x * (3.0 - 2.0 * x);
}

/** The sun light that reaches the world point p: 1 lit, 0 umbra. */
float shadowFactor(vec3 p) {
  float f = 1.0;
  for (int i = 0; i < 4; i++) {
    if (i >= uOccN) break;
    f *= oneShadow(p, uSun.xyz, uSun.w, uOcc[i].xyz, uOcc[i].w);
  }
  return f;
}
