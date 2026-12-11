// Pulse Rings: concentric glowing rings driven by system audio.
// iChannel0 holds the audio spectrum: texture(iChannel0, vec2(freq, 0.25)).r, freq in 0..1.
float spectrum(float x) { return texture(iChannel0, vec2(x, 0.25)).r; }

void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = (fragCoord - 0.5 * iResolution.xy) / iResolution.y;
  float r = length(uv);
  float a = atan(uv.y, uv.x);
  float bass = spectrum(0.04) * 0.6 + spectrum(0.08) * 0.4;
  float t = iTime;
  vec3 col = vec3(0.01, 0.01, 0.03);
  for (int i = 0; i < 6; i++) {
    float fi = float(i);
    float s = spectrum(0.05 + fi * 0.12);
    float breathe = 0.01 * sin(t * 0.8 + fi);
    float radius = 0.12 + fi * 0.075 + s * 0.06 + bass * 0.04 + breathe;
    float wobble = 0.012 * sin(a * (3.0 + fi) + t * (1.0 + fi * 0.3)) * (0.4 + s * 2.0);
    float d = abs(r - radius - wobble);
    vec3 c = 0.5 + 0.5 * cos(vec3(0.0, 2.1, 4.2) + fi * 0.7 + t * 0.2);
    col += c * (0.0025 + 0.004 * s) / (d + 0.002);
  }
  col *= 0.35;
  col += vec3(0.3, 0.1, 0.5) * bass * exp(-r * 3.0);
  col = 1.0 - exp(-col);
  fragColor = vec4(col, 1.0);
}
