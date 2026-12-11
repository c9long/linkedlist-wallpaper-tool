// Neon Plasma: layered sine fields with a cosine palette.
vec3 palette(float t) {
  vec3 a = vec3(0.5, 0.5, 0.5);
  vec3 b = vec3(0.5, 0.5, 0.5);
  vec3 c = vec3(1.0, 1.0, 1.0);
  vec3 d = vec3(0.00, 0.33, 0.67);
  return a + b * cos(6.28318 * (c * t + d));
}

void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = (fragCoord - 0.5 * iResolution.xy) / iResolution.y;
  float t = iTime * 0.25;
  float v = 0.0;
  v += sin(uv.x * 3.0 + t * 2.0);
  v += sin((uv.y * 3.0 + t) * 1.3);
  v += sin(uv.x * 2.0 + uv.y * 2.0 + t * 1.7);
  vec2 c = uv + vec2(sin(t * 0.9), cos(t * 1.1)) * 0.6;
  v += sin(length(c) * 6.0 - t * 3.0);
  v *= 0.25;
  vec3 col = palette(v + t * 0.2);
  col *= 0.75 + 0.25 * sin(v * 6.28318);
  col = pow(col, vec3(1.2));
  float vig = smoothstep(1.4, 0.3, length(uv));
  fragColor = vec4(col * vig, 1.0);
}
