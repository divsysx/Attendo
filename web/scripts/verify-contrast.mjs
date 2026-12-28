// Run with node web/scripts/verify-contrast.mjs. Check the authored palettes,
// independent of device wallpaper, and compare the actual Android and Web tokens.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const css = read('../src/index.css');
const android = read('../../app/src/main/kotlin/com/attendo/ui/theme/Color.kt');
const colors = Object.fromEntries(
  [...android.matchAll(/val (\w+) = Color\(0xFF([0-9A-F]{6})\)/g)].map(([, key, hex]) => [key, '#' + hex]),
);

function channels(hex) {
  assert.match(hex, /^#[0-9a-f]{6}$/i);
  return hex.slice(1).match(/../g).map(c => parseInt(c, 16));
}

function over(foreground, background, alpha) {
  const bg = channels(background);
  return '#' + channels(foreground).map((c, i) =>
    Math.round(c * alpha + bg[i] * (1 - alpha)).toString(16).padStart(2, '0'),
  ).join('');
}

function luminance(hex) {
  const [r, g, b] = channels(hex).map(c => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(fg, bg) {
  const [a, b] = [luminance(fg), luminance(bg)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

for (const theme of ['Light', 'Dark']) {
  const section = css.split(`[data-theme="${theme.toLowerCase()}"] {`)[1].split('}')[0];
  const tokens = Object.fromEntries([...section.matchAll(/--([\w-]+): ([^;]+);/g)].map(([, k, v]) => [k, v]));
  const palette = theme === 'Light' ? 'WarmPaper' : 'Obsidian';
  const pairs = { text: [], ui: [] };
  function match(web, kotlin) {
    assert.ok(colors[kotlin], kotlin);
    assert.equal(tokens[web], colors[kotlin], `${theme}: ${web} differs from ${kotlin}`);
    return tokens[web];
  }
  function check(kind, fg, bg, role) {
    const value = ratio(fg, bg);
    pairs[kind].push(value);
    const min = kind === 'text' ? 4.5 : 3;
    assert.ok(value >= min, `${theme} ${role} ${fg} on ${bg}: ${value.toFixed(3)} < ${min}`);
  }

  const canvas = match('bg-canvas', palette + 'Canvas');
  const surface = match('bg-surface', palette + 'Surface');
  const well = match('bg-surface-subtle', palette + 'SurfaceSubtle');
  const hover = match('bg-surface-interactive', palette + 'SurfaceInteractive');
  const ink = match('ink-primary', palette + 'InkPrimary');
  const muted = match('ink-muted', palette + 'InkMuted');
  const border = match('border-strong', palette + 'BorderStrong');
  const separator = match('border-hairline', palette + 'Hairline');
  const tint = match('accent-tint', 'MonochromeTint' + theme);
  const primary = match('accent-primary', 'MonochromePrimary' + theme);
  const inverse = match('accent-on-primary', 'MonochromeOnPrimary' + theme);
  const error = match('error-fg', 'Error' + theme);
  const errorBg = match('error-container', 'ErrorContainer' + theme);
  const surfaces = [canvas, surface, well, hover, tint];

  check('text', inverse, primary, 'button');
  check('text', match('accent-on-tint', 'MonochromeOnTint' + theme), tint, 'selected');
  check('text', match('error-on-container', 'OnErrorContainer' + theme), errorBg, 'alert');
  check('text', colors['OnError' + theme], error, 'Android error button');
  check('text', error, errorBg, 'destructive hover');
  check('ui', over(inverse, primary, 0.55), primary, 'Android slider ticks');
  for (const bg of surfaces) {
    for (const fg of [ink, muted, error, tokens['band-no-class-fg']]) check('text', fg, bg, 'label');
    for (const fg of [border, tokens['focus-ring'], primary]) check('ui', fg, bg, 'control');
    check('ui', over(tokens['band-awaiting-text'], bg, 0.75), bg, 'Android live dot minimum');
  }

  for (const [band, name] of Object.entries({
    full: 'Full', partial: 'Partial', absent: 'Absent', awaiting: 'Pending',
    cancelled: 'Cancelled', 'not-counted': 'NotCounted',
  })) {
    const bg = match(`band-${band}-bg`, name + 'Container' + theme);
    const fg = match(`band-${band}-fg`, name + 'OnContainer' + theme);
    const text = match(`band-${band}-text`, name + 'Fg' + theme);
    check('text', fg, bg, band);
    check('ui', tokens['focus-ring'], bg, band + ' focus');
    for (const base of surfaces) {
      check('text', text, base, band + ' label');
      check('ui', fg, base, band + ' outline');
    }
    if (band === 'cancelled') {
      const [r, g, b, alpha] = tokens['band-cancelled-hatch'].match(/[\d.]+/g).map(Number);
      assert.deepEqual([r, g, b], channels(fg));
      check('text', fg, over(fg, bg, alpha), 'label over hatch');
    }
    if (band === 'awaiting') check('text', over(fg, bg, 0.88), bg, 'Android backlog');
    if (band === 'partial') check('text', over(fg, bg, 0.9), bg, 'batch hint');
    if (band === 'full') check('text', fg, over(bg, well, 0.55), 'Android disabled hour');
    if (band === 'full' || band === 'absent') check('ui', canvas, text, 'target notch edge');
  }

  for (const [kind, results] of Object.entries(pairs)) {
    console.log(`${theme} ${kind}: ${results.length} pairs, minimum ${Math.min(...results).toFixed(2)}:1`);
  }
  // WCAG 1.4.11 applies to meaningful boundaries, not decorative row dividers.
  console.log(`${theme} decorative separator on card: ${ratio(separator, surface).toFixed(2)}:1`);
}
