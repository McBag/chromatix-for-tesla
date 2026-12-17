/**
 * Lightweight, zero-dependency colour math matching chroma-js's sRGB, D65 CIE Lab/LCh,
 * and WCAG 2.0 relative luminance / contrast formulas.
 */

export type RGBA = [number, number, number, number];
type RGB = [number, number, number];
export type Lab = [number, number, number];

const NAMED_COLORS: Record<string, string> = {
  black: '#000000',
  white: '#ffffff',
  red: '#ff0000',
  green: '#008000',
  blue: '#0000ff',
  yellow: '#ffff00',
  cyan: '#00ffff',
  magenta: '#ff00ff',
  gray: '#808080',
  grey: '#808080',
  orange: '#ffa500',
  purple: '#800080',
  pink: '#ffc0cb',
  silver: '#c0c0c0',
  navy: '#000080',
  teal: '#008080',
  lime: '#00ff00',
  maroon: '#800000',
  olive: '#808000',
  aqua: '#00ffff',
  fuchsia: '#ff00ff',
};

const clampByte = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

const hex2 = (n: number): string => clampByte(n).toString(16).padStart(2, '0');

/** Parses a CSS hex (#rgb, #rgba, #rrggbb, #rrggbbaa) or basic named colour into [r, g, b, a]. */
export const parseColor = (input: string): RGBA => {
  let s = input.trim().toLowerCase();
  if (NAMED_COLORS[s]) s = NAMED_COLORS[s];
  if (s.startsWith('#')) s = s.slice(1);
  if (s.length === 3 || s.length === 4) {
    const r = parseInt(s[0] + s[0], 16);
    const g = parseInt(s[1] + s[1], 16);
    const b = parseInt(s[2] + s[2], 16);
    const a = s.length === 4 ? parseInt(s[3] + s[3], 16) / 255 : 1;
    return [r, g, b, a];
  }
  if (s.length === 6 || s.length === 8) {
    const r = parseInt(s.slice(0, 2), 16);
    const g = parseInt(s.slice(2, 4), 16);
    const b = parseInt(s.slice(4, 6), 16);
    const a = s.length === 8 ? parseInt(s.slice(6, 8), 16) / 255 : 1;
    return [r, g, b, a];
  }
  throw new Error(`Unsupported colour format: ${input}`);
};

/** Formats an RGB tuple as a lowercase 6-digit hex string (#rrggbb). */
export const rgbToHex = (r: number, g: number, b: number): string => `#${hex2(r)}${hex2(g)}${hex2(b)}`;

/** Normalises any supported colour string to a lowercase 6-digit hex string (#rrggbb). */
export const toHex = (color: string): string => {
  const [r, g, b] = parseColor(color);
  return rgbToHex(r, g, b);
};

// WCAG 2.0 relative luminance (matches chroma-js threshold 0.03928)
const lumChannel = (x: number): number => {
  const v = x / 255;
  return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
};

/** Computes WCAG 2.0 relative luminance from RGB channels (0..255). */
export const rgbLuminance = (r: number, g: number, b: number): number =>
  0.2126 * lumChannel(r) + 0.7152 * lumChannel(g) + 0.0722 * lumChannel(b);

/** Computes WCAG 2.0 relative luminance of a colour string. */
export const luminance = (color: string): number => {
  const [r, g, b] = parseColor(color);
  return rgbLuminance(r, g, b);
};

/** Computes WCAG 2.0 contrast ratio between two luminances. */
export const contrastLum = (l1: number, l2: number): number =>
  l1 > l2 ? (l1 + 0.05) / (l2 + 0.05) : (l2 + 0.05) / (l1 + 0.05);

/** Computes WCAG 2.0 contrast ratio between two colour strings. */
export const contrast = (a: string, b: string): number => contrastLum(luminance(a), luminance(b));

/** Linearly mixes two colours in sRGB space and returns a 6-digit hex string. */
export const mixRgb = (a: string, b: string, ratio: number): string => {
  const [r1, g1, b1] = parseColor(a);
  const [r2, g2, b2] = parseColor(b);
  return rgbToHex(r1 + (r2 - r1) * ratio, g1 + (g2 - g1) * ratio, b1 + (b2 - b1) * ratio);
};

// CIE Lab D65 constants matching chroma-js
const KN = 18;
const XN = 0.95047;
const ZN = 1.08883;
const KE = 216.0 / 24389.0;
const KK = 24389.0 / 27.0;

const srgbToLinear = (c: number): number => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
};

const linearToSrgb = (v: number): number => {
  const sign = Math.sign(v);
  const abs = Math.abs(v);
  const companded = abs <= 0.0031308 ? 12.92 * abs : 1.055 * Math.pow(abs, 1 / 2.4) - 0.055;
  return companded * sign * 255;
};

/** Converts sRGB (0..255) to CIE Lab (D65). */
export const rgbToLab = (r: number, g: number, b: number): Lab => {
  const rl = srgbToLinear(r);
  const gl = srgbToLinear(g);
  const bl = srgbToLinear(b);

  const xr = (rl * 0.4124564390896922 + gl * 0.357576077643909 + bl * 0.18043748326639894) / XN;
  const yr = rl * 0.21267285140562253 + gl * 0.715152155287818 + bl * 0.07217499330655958;
  const zr = (rl * 0.0193338955823293 + gl * 0.11919202588130297 + bl * 0.9503040785363679) / ZN;

  const fx = xr > KE ? Math.cbrt(xr) : (KK * xr + 16.0) / 116.0;
  const fy = yr > KE ? Math.cbrt(yr) : (KK * yr + 16.0) / 116.0;
  const fz = zr > KE ? Math.cbrt(zr) : (KK * zr + 16.0) / 116.0;

  return [116.0 * fy - 16.0, 500.0 * (fx - fy), 200.0 * (fy - fz)];
};

/** Converts CIE Lab (D65) to clamped sRGB (0..255). */
export const labToRgb = (L: number, a: number, b: number): RGB => {
  const fy = (L + 16.0) / 116.0;
  const fx = fy + a / 500.0;
  const fz = fy - b / 200.0;

  const fx3 = fx * fx * fx;
  const fz3 = fz * fz * fz;

  const x = (fx3 > KE ? fx3 : (116.0 * fx - 16.0) / KK) * XN;
  const y = L > 8.0 ? fy * fy * fy : L / KK;
  const z = (fz3 > KE ? fz3 : (116.0 * fz - 16.0) / KK) * ZN;

  const r = linearToSrgb(x * 3.2404541621141045 - y * 1.5371385127977166 - z * 0.498531409556016);
  const g = linearToSrgb(-x * 0.9692660305051868 + y * 1.8760108454466942 + z * 0.041556017530349834);
  const bl = linearToSrgb(x * 0.055643430959114726 - y * 0.2040259135167538 + z * 1.0572251882231791);

  return [clampByte(r), clampByte(g), clampByte(bl)];
};

/** Shifts a Lab colour's lightness by delta * KN (positive = brighten, negative = darken) and returns hex. */
export const shiftLabHex = (lab: Lab, delta: number): string => {
  const [r, g, b] = labToRgb(lab[0] + KN * delta, lab[1], lab[2]);
  return rgbToHex(r, g, b);
};

/** Darkens and desaturates a Lab colour (matching chroma.darken(d).desaturate(s)). */
export const darkenDesaturateHex = (lab: Lab, darkenAmount: number, desaturateAmount: number): string => {
  const L = lab[0] - KN * darkenAmount;
  const a = lab[1];
  const b = lab[2];
  const c = Math.hypot(a, b);
  const nextC = Math.max(0, c - KN * desaturateAmount);
  const scale = c > 0 ? nextC / c : 0;
  const [r, g, bl] = labToRgb(L, a * scale, b * scale);
  return rgbToHex(r, g, bl);
};

/** Returns the CIE LCh hue angle in degrees (0..360) for a colour string. */
export const lchHue = (color: string): number => {
  const [r, g, b] = parseColor(color);
  const [, a, bLab] = rgbToLab(r, g, b);
  const h = (Math.atan2(bLab, a) * 180) / Math.PI;
  return h < 0 ? h + 360 : h;
};
