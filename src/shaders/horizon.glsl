// Retro Horizon: striped sun, mountains and a scrolling neon grid.
float hash(float n) { return fract(sin(n) * 43758.5453); }

float ridge(float x) {
  return 0.10 * sin(x * 2.1 + 1.3) + 0.06 * sin(x * 4.7 + 0.4) + 0.03 * sin(x * 11.3 + 2.0);
}

void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = (fragCoord - 0.5 * iResolution.xy) / iResolution.y;
  float horizon = -0.08;
  vec3 col;
  if (uv.y > horizon) {
    float h = uv.y - horizon;
    col = mix(vec3(1.0, 0.42, 0.45), vec3(0.10, 0.03, 0.22), smoothstep(0.0, 0.6, h));
    // twinkling stars
    vec2 cell = floor(fragCoord / 3.0);
    float s = hash(cell.x * 17.0 + cell.y * 131.0);
    col += vec3(step(0.9985, s)) * smoothstep(0.15, 0.5, h) * (0.6 + 0.4 * sin(iTime * 3.0 + s * 100.0));
    // sun with horizontal cuts that thicken towards the bottom
    vec2 sp = uv - vec2(0.0, 0.12);
    float r = length(sp);
    vec3 sunCol = mix(vec3(1.0, 0.86, 0.32), vec3(1.0, 0.22, 0.56), smoothstep(0.25, -0.25, sp.y));
    float sun = smoothstep(0.26, 0.255, r);
    float lines = fract(sp.y * 26.0 + iTime * 0.35);
    float thickness = clamp(-sp.y * 2.2, 0.0, 0.6);
    float cut = sp.y < 0.0 ? step(lines, thickness) : 0.0;
    col = mix(col, sunCol, sun * (1.0 - cut));
    col += vec3(1.0, 0.3, 0.5) * 0.25 * exp(-r * 4.0);
    // mountains
    float m = horizon + 0.07 + ridge(uv.x * 1.5) * 0.8;
    float inside = smoothstep(m + 0.002, m - 0.002, uv.y);
    col = mix(col, vec3(0.07, 0.02, 0.14), inside);
    col += vec3(0.9, 0.25, 0.8) * 0.5 * smoothstep(0.004, 0.0, abs(uv.y - m));
  } else {
    float d = horizon - uv.y;
    float z = 0.35 / d;
    vec2 g = vec2(uv.x * z, z + iTime * 1.2);
    vec2 dist = abs(fract(g - 0.5) - 0.5);
    vec2 fw = fwidth(g) * 1.5;
    vec2 l = 1.0 - smoothstep(vec2(0.0), fw, dist);
    float grid = max(l.x, l.y);
    col = vec3(0.05, 0.0, 0.10);
    col += vec3(1.0, 0.2, 0.85) * grid * (0.3 + 0.7 * smoothstep(0.0, 0.3, d));
    col += vec3(1.0, 0.35, 0.6) * 0.35 * exp(-d * 18.0);
  }
  fragColor = vec4(col, 1.0);
}
