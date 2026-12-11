// Drifting Clouds: domain-warped fbm over a sky gradient.
float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash(i);
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 6; i++) {
    v += amp * noise(p);
    p = m * p;
    amp *= 0.5;
  }
  return v;
}

void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / iResolution.xy;
  vec2 p = (fragCoord - 0.5 * iResolution.xy) / iResolution.y;
  float t = iTime * 0.03;
  vec3 col = mix(vec3(0.62, 0.80, 0.96), vec3(0.16, 0.38, 0.76), uv.y);
  vec2 q = p * 1.6 + vec2(t * 2.0, 0.0);
  float n = fbm(q + fbm(q + vec2(t, -t)) * 0.8);
  float cover = smoothstep(0.42, 0.78, n);
  float shade = fbm(q * 1.3 + 3.0);
  vec3 cloud = mix(vec3(0.70, 0.75, 0.84), vec3(1.0), smoothstep(0.3, 0.8, shade));
  col = mix(col, cloud, cover * 0.95);
  col += vec3(1.0, 0.9, 0.7) * 0.35 * exp(-length(p - vec2(0.55, 0.32)) * 3.0);
  fragColor = vec4(col, 1.0);
}
