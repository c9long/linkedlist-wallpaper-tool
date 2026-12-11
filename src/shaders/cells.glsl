// Glass Cells: animated Voronoi cells, lit by the mouse cursor.
vec2 hash2(vec2 p) {
  p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
  return fract(sin(p) * 43758.5453);
}

void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = (fragCoord - 0.5 * iResolution.xy) / iResolution.y;
  vec2 p = uv * 5.0;
  vec2 ip = floor(p);
  vec2 fp = fract(p);
  float d1 = 8.0;
  float d2 = 8.0;
  vec2 cellId = vec2(0.0);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 o = hash2(ip + g);
      o = 0.5 + 0.45 * sin(iTime * 0.6 + 6.2831 * o);
      vec2 r = g + o - fp;
      float d = dot(r, r);
      if (d < d1) { d2 = d1; d1 = d; cellId = ip + g; }
      else if (d < d2) { d2 = d; }
    }
  }
  float edge = sqrt(d2) - sqrt(d1);
  vec3 base = 0.55 + 0.45 * cos(6.2831 * (hash2(cellId).x + vec3(0.0, 0.33, 0.67)) + iTime * 0.15);
  vec3 col = base * (0.45 + 0.55 * smoothstep(0.9, 0.0, sqrt(d1)));
  col = mix(vec3(0.02, 0.02, 0.04), col, smoothstep(0.0, 0.06, edge));
  vec2 m = (iMouse.xy - 0.5 * iResolution.xy) / iResolution.y;
  col += vec3(0.45, 0.5, 0.7) * 0.45 * exp(-length(uv - m) * 4.0);
  fragColor = vec4(col, 1.0);
}
