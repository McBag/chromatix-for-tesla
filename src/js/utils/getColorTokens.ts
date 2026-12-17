import {
  contrast,
  contrastLum,
  darkenDesaturateHex,
  mixRgb,
  parseColor,
  rgbLuminance,
  rgbToHex,
  rgbToLab,
  shiftLabHex,
} from './colorMath';
import decimalMultiplier from './decimalMultiplier';
import decimalToHex from './decimalToHex';

/** The user's contrast setting. */
export type ColorContrast = 'default' | 'medium' | 'high';
type ColorTinting = 'auto' | 'darken' | 'lighten';

/** A theme's three base colours, plus the contrast and tinting settings to build its tokens with. */
export interface ColorTokensInput {
  background: string;
  text: string;
  core: string;
  contrast: ColorContrast;
  tinting: ColorTinting;
}

interface ColorTokens {
  tokens: Record<string, string | number>;
  isLightTheme: boolean;
  isLightText: boolean;
}

interface ContrastLevel {
  surfaceMultiplier: number;
  chromaMultiplierLow: number;
  chromaMultiplierHigh: number;
  opacityMultiplier: number;
  coreTextContrast: number;
  focusContrast: number;
  itemAccentContrast: number;
  hoverContrast: number;
}

/** Every value that changes with the contrast setting, per level. Also read by the colour audit. */
export const contrastLevels: Record<ColorContrast, ContrastLevel> = {
  default: {
    surfaceMultiplier: 1.1,
    chromaMultiplierLow: 1.1,
    chromaMultiplierHigh: 1.1,
    opacityMultiplier: 1,
    coreTextContrast: 3,
    focusContrast: 3,
    itemAccentContrast: 2.5,
    hoverContrast: 1.15,
  },
  medium: {
    surfaceMultiplier: 1.2,
    chromaMultiplierLow: 1.3,
    chromaMultiplierHigh: 1.4,
    opacityMultiplier: 1.5,
    coreTextContrast: 4,
    focusContrast: 3.5,
    itemAccentContrast: 2.75,
    hoverContrast: 1.2,
  },
  high: {
    surfaceMultiplier: 1.3,
    chromaMultiplierLow: 1.5,
    chromaMultiplierHigh: 1.7,
    opacityMultiplier: 2,
    coreTextContrast: 4.5,
    focusContrast: 4,
    itemAccentContrast: 3,
    hoverContrast: 1.25,
  },
};

/**
 * Generates the theme's CSS custom properties from its three base colours, scaled by the contrast
 * setting. Tinting decides whether surfaces darken or lighten; `auto` picks from the background
 * colour.
 */
const getColorTokens = ({ background, text, core, contrast: contrastKey, tinting }: ColorTokensInput): ColorTokens => {
  const [cr, cg, cb] = parseColor(core);
  const [tr, tg, tb] = parseColor(text);
  const [br, bg, bb] = parseColor(background);

  const colorCore = rgbToHex(cr, cg, cb);
  const colorText = rgbToHex(tr, tg, tb);
  const colorPrimaryBg = rgbToHex(br, bg, bb);

  const lumCore = rgbLuminance(cr, cg, cb);
  const lumText = rgbLuminance(tr, tg, tb);
  const lumPrimaryBg = rgbLuminance(br, bg, bb);

  const labCore = rgbToLab(cr, cg, cb);
  const labText = rgbToLab(tr, tg, tb);
  const labPrimaryBg = rgbToLab(br, bg, bb);

  const {
    surfaceMultiplier,
    chromaMultiplierLow,
    chromaMultiplierHigh,
    opacityMultiplier,
    coreTextContrast,
    focusContrast,
    itemAccentContrast,
    hoverContrast,
  } = contrastLevels[contrastKey] ?? contrastLevels.default;

  const isLightTheme = contrastLum(lumPrimaryBg, 0) >= contrastLum(lumPrimaryBg, 1);
  const isLightText = contrastLum(lumText, 0) >= contrastLum(lumText, 1);
  const isActualLightTheme = tinting === 'darken' || (tinting === 'auto' && isLightTheme);

  const scaledOpacity = (opacity: number): number => decimalMultiplier(opacityMultiplier, opacity);
  const textOpacity = (opacity: number): string => colorText + decimalToHex(scaledOpacity(opacity));
  const flattenText = (bgHex: string, opacity: number): string => mixRgb(bgHex, colorText, scaledOpacity(opacity));

  const contrastAgainst = (colorHex: string, backgrounds: string[]): number => {
    let min = Infinity;
    for (let i = 0; i < backgrounds.length; i++) {
      const c = contrast(colorHex, backgrounds[i]);
      if (c < min) min = c;
    }
    return min;
  };

  const searchAtContrast = (
    make: (amount: number) => string,
    max: number,
    backgrounds: string[],
    target: number
  ): number => {
    let low = 0;
    let high = max;
    for (let step = 0; step < 12; step++) {
      const middle = (low + high) / 2;
      if (contrastAgainst(make(middle), backgrounds) >= target) high = middle;
      else low = middle;
    }
    return high;
  };

  const mixAtContrast = (bgHex: string, towards: string, target: number, current: string): string => {
    if (contrast(current, bgHex) >= target) return current;
    if (contrast(towards, bgHex) <= target) return towards;
    const mix = (amount: number): string => mixRgb(bgHex, towards, amount);
    return mix(searchAtContrast(mix, 1, [bgHex], target));
  };

  const shiftAtContrast = (
    colorHex: string,
    lab: [number, number, number],
    lum: number,
    backgrounds: string[],
    target: number
  ): string => {
    if (contrastAgainst(colorHex, backgrounds) >= target) return colorHex;
    const dir = lum > lumText ? -1 : 1;
    const shift = (amount: number): string => shiftLabHex(lab, dir * amount);
    if (contrastAgainst(shift(6), backgrounds) < target) {
      return contrastAgainst(colorText, backgrounds) > contrastAgainst(colorHex, backgrounds) ? colorText : colorHex;
    }
    return shift(searchAtContrast(shift, 6, backgrounds, target));
  };

  // CORE
  const coreShiftDir = isActualLightTheme ? -1 : 1;
  const shiftCore = (amount: number): string => shiftLabHex(labCore, coreShiftDir * amount);
  const coreHoverStart = 0.25 * chromaMultiplierLow;
  const coreHoverShift =
    contrast(shiftCore(coreHoverStart), colorCore) >= hoverContrast
      ? coreHoverStart
      : searchAtContrast(shiftCore, 6, [colorCore], hoverContrast);
  const colorCoreHover = shiftCore(coreHoverShift);
  const colorCoreBorder = shiftCore(Math.max(0.5 * chromaMultiplierLow, 1.5 * coreHoverShift));

  const contrastTextOnCore = contrastLum(lumText, lumCore);
  const textReadsBetterOnCore = (bgHex: string): boolean => contrastTextOnCore > contrast(bgHex, colorCore);
  const coreTextTarget =
    contrastTextOnCore >= coreTextContrast ? coreTextContrast : contrastLevels.default.coreTextContrast;
  const isUnreadableOnCore = (bgHex: string): boolean =>
    contrast(bgHex, colorCore) < coreTextTarget && textReadsBetterOnCore(bgHex);

  // SURFACES
  let colorBlackout: string;
  let colorSecondaryBg: string;
  let colorSecondaryBorder: string;
  let colorSecondaryHover: string;
  let colorSecondaryActive: string;
  let colorTertiaryBg: string;
  let colorTertiaryBorder: string;
  let colorTertiaryHover: string;

  if (isActualLightTheme) {
    colorBlackout = shiftLabHex(labPrimaryBg, -0.2 * chromaMultiplierHigh) + decimalToHex(scaledOpacity(0.9));

    colorSecondaryBg = shiftLabHex(labPrimaryBg, -0.2 * surfaceMultiplier);
    colorSecondaryBorder = shiftLabHex(labPrimaryBg, -0.6 * chromaMultiplierHigh);
    colorSecondaryHover = shiftLabHex(labPrimaryBg, -0.4 * chromaMultiplierHigh);
    colorSecondaryActive = shiftLabHex(labPrimaryBg, -0.6 * chromaMultiplierHigh);

    colorTertiaryBg = shiftLabHex(labPrimaryBg, -0.6 * surfaceMultiplier);
    colorTertiaryBorder = shiftLabHex(labPrimaryBg, -0.9 * chromaMultiplierHigh);
    colorTertiaryHover = shiftLabHex(labPrimaryBg, -0.8 * chromaMultiplierHigh);
  } else {
    colorBlackout =
      darkenDesaturateHex(labPrimaryBg, 0.5 * chromaMultiplierHigh, 0.35) + decimalToHex(scaledOpacity(0.8));

    colorSecondaryBg = shiftLabHex(labPrimaryBg, 0.4 * surfaceMultiplier);
    colorSecondaryBorder = shiftLabHex(labPrimaryBg, 0.8 * chromaMultiplierHigh);
    colorSecondaryHover = shiftLabHex(labPrimaryBg, 0.6 * chromaMultiplierHigh);
    colorSecondaryActive = shiftLabHex(labPrimaryBg, 0.75 * chromaMultiplierHigh);

    colorTertiaryBg = shiftLabHex(labPrimaryBg, 0.9 * surfaceMultiplier);
    colorTertiaryBorder = shiftLabHex(labPrimaryBg, 1.2 * chromaMultiplierHigh);
    colorTertiaryHover = shiftLabHex(labPrimaryBg, 1.1 * chromaMultiplierHigh);
  }

  colorSecondaryHover = mixAtContrast(colorSecondaryBg, colorSecondaryBorder, hoverContrast, colorSecondaryHover);
  colorTertiaryHover = mixAtContrast(colorTertiaryBg, colorTertiaryBorder, hoverContrast, colorTertiaryHover);

  // BUTTONS
  const shouldSwitchCoreText =
    (isUnreadableOnCore(colorPrimaryBg) || isUnreadableOnCore(colorSecondaryBg)) &&
    textReadsBetterOnCore(colorPrimaryBg) &&
    textReadsBetterOnCore(colorSecondaryBg);
  const coreText = (bgHex: string): string => (shouldSwitchCoreText || isUnreadableOnCore(bgHex) ? colorText : bgHex);

  const monoDir = lumText > lumPrimaryBg ? -1 : 1;
  const colorButtonMonoBg = shiftLabHex(labText, monoDir * 0.6 * chromaMultiplierHigh);
  const colorButtonMonoHover = shiftLabHex(labText, monoDir * 0.3 * chromaMultiplierHigh);

  const colorButtonOnPrimaryBorder = mixAtContrast(colorSecondaryHover, colorText, 1.05, colorSecondaryBorder);
  const colorButtonOnSecondaryBorder = mixAtContrast(colorTertiaryHover, colorText, 1.05, colorTertiaryBorder);

  // CARDS
  const colorCardGhostOnSecondaryHoverBorder = isActualLightTheme ? colorSecondaryBorder : colorTertiaryBorder;

  // CONTROLS AND FIELDS
  const focusBorder = (bgHex: string): string =>
    mixAtContrast(bgHex, colorText, focusContrast, flattenText(bgHex, 0.3));

  const colorControlOnSecondaryBg = isActualLightTheme ? colorPrimaryBg : colorTertiaryBg;
  const colorControlOnSecondaryBorder = isActualLightTheme ? colorSecondaryBorder : colorTertiaryBorder;
  const colorControlOnSecondaryHover = isActualLightTheme ? colorSecondaryBg : colorTertiaryHover;
  const colorControlOnSecondaryFocusBorder = focusBorder(colorControlOnSecondaryBg);

  const colorFieldOnPrimaryFocusBorder = focusBorder(colorSecondaryBg);

  // CORE ACCENTS
  const colorCoreAccentOnPrimary = shiftAtContrast(colorCore, labCore, lumCore, [colorPrimaryBg], focusContrast);
  const colorCoreAccentOnSecondary = shiftAtContrast(colorCore, labCore, lumCore, [colorSecondaryBg], focusContrast);
  const colorCoreAccentOnPrimaryItem = shiftAtContrast(
    colorCore,
    labCore,
    lumCore,
    [colorPrimaryBg, colorSecondaryBg],
    itemAccentContrast
  );
  const colorCoreAccentOnSecondaryItem = shiftAtContrast(
    colorCore,
    labCore,
    lumCore,
    [colorSecondaryBg, colorSecondaryHover, colorSecondaryActive],
    itemAccentContrast
  );

  // CHECKBOXES
  const colorCheckboxOnPrimaryBorder = flattenText(colorPrimaryBg, 0.5);
  const colorCheckboxOnPrimaryCheckedTick = colorPrimaryBg;

  // DISABLED
  const opacityDisabled = 0.4;
  const opacityDisabledIcon = 0.6;
  const colorDisabledText = colorText + decimalToHex(0.4);
  const colorButtonDisabledText = colorText + decimalToHex(0.3);
  const colorButtonDisabledBg = colorText + decimalToHex(0.05);

  // SHADOWS
  const shadowLg = isActualLightTheme ? '0 4px 20px rgba(0, 0, 0, 0.1)' : '0 2px 20px rgba(0, 0, 0, 0.35)';
  const shadowMd = isActualLightTheme ? '0 4px 8px rgba(0, 0, 0, 0.1)' : '0 2px 10px rgba(0, 0, 0, 0.35)';
  const shadowSm = isActualLightTheme ? '0 2px 4px rgba(0, 0, 0, 0.05)' : '0 2px 6px rgba(0, 0, 0, 0.2)';

  const tokens: Record<string, string | number> = {
    '--color-core-main': colorCore,
    '--color-core-border': colorCoreBorder,
    '--color-core-hover': colorCoreHover,
    '--color-core-on-primary-text': coreText(colorPrimaryBg),
    '--color-core-on-secondary-text': coreText(colorSecondaryBg),

    '--color-text': colorText,
    '--color-blackout': colorBlackout,

    '--color-primary-bg': colorPrimaryBg,

    '--color-secondary-bg': colorSecondaryBg,
    '--color-secondary-border': colorSecondaryBorder,
    '--color-secondary-release-bg': colorSecondaryBorder,

    '--color-tertiary-bg': colorTertiaryBg,
    '--color-tertiary-border': colorTertiaryBorder,

    '--color-button-mono-bg': colorButtonMonoBg,
    '--color-button-mono-border': colorText,
    '--color-button-mono-hover': colorButtonMonoHover,
    '--color-button-mono-text': colorPrimaryBg,

    '--color-button-on-primary-bg': colorSecondaryBg,
    '--color-button-on-primary-border': colorButtonOnPrimaryBorder,
    '--color-button-on-primary-hover': colorSecondaryHover,
    '--color-button-on-primary-text': colorText,

    '--color-button-on-secondary-bg': colorTertiaryBg,
    '--color-button-on-secondary-border': colorButtonOnSecondaryBorder,
    '--color-button-on-secondary-hover': colorTertiaryHover,
    '--color-button-on-secondary-text': colorText,

    '--color-button-outline-on-primary-border': colorSecondaryBorder,
    '--color-button-outline-on-primary-hover': colorSecondaryBg,
    '--color-button-outline-on-primary-text': colorText,

    '--color-button-outline-on-secondary-border': colorTertiaryBorder,
    '--color-button-outline-on-secondary-hover': colorTertiaryBg,
    '--color-button-outline-on-secondary-text': colorText,

    '--color-button-disabled-bg': colorButtonDisabledBg,
    '--color-button-disabled-text': colorButtonDisabledText,

    '--color-card-on-primary-bg': colorSecondaryBg,
    '--color-card-on-primary-border': colorSecondaryBorder,
    '--color-card-on-primary-hover': colorTertiaryBg,
    '--color-card-on-primary-hover-border': colorTertiaryBorder,

    '--color-card-ghost-on-primary-hover': colorSecondaryBg,
    '--color-card-ghost-on-primary-hover-border': colorSecondaryBorder,

    '--color-card-ghost-on-secondary-hover': colorTertiaryBg,
    '--color-card-ghost-on-secondary-hover-border': colorCardGhostOnSecondaryHoverBorder,

    '--color-control-on-secondary-bg': colorControlOnSecondaryBg,
    '--color-control-on-secondary-border': colorControlOnSecondaryBorder,
    '--color-control-on-secondary-hover': colorControlOnSecondaryHover,
    '--color-control-on-secondary-focus-border': colorControlOnSecondaryFocusBorder,
    '--color-control-on-secondary-text': colorText,

    '--color-field-on-primary-bg': colorSecondaryBg,
    '--color-field-on-primary-border': colorSecondaryBorder,
    '--color-field-on-primary-focus-border': colorFieldOnPrimaryFocusBorder,
    '--color-field-on-primary-text': colorText,

    '--color-field-on-secondary-bg': colorControlOnSecondaryBg,
    '--color-field-on-secondary-border': colorControlOnSecondaryBorder,
    '--color-field-on-secondary-focus-border': colorControlOnSecondaryFocusBorder,
    '--color-field-on-secondary-text': colorText,

    '--color-checkbox-on-primary-border': colorCheckboxOnPrimaryBorder,
    '--color-checkbox-on-primary-checked-bg': colorCoreAccentOnPrimary,
    '--color-checkbox-on-primary-checked-tick': colorCheckboxOnPrimaryCheckedTick,

    '--color-slider-on-primary-fill': colorCoreAccentOnPrimary,
    '--color-slider-on-secondary-fill': colorCoreAccentOnSecondary,

    '--color-select-on-secondary-checked-text': colorCoreAccentOnSecondaryItem,

    '--color-disabled-text': colorDisabledText,

    '--color-item-on-core-hover': colorCoreHover,
    '--color-item-on-primary-hover': colorSecondaryBg,
    '--color-item-on-primary-active-text': colorCoreAccentOnPrimaryItem,
    '--color-item-on-secondary-hover': colorSecondaryHover,
    '--color-item-on-secondary-active': colorSecondaryActive,
    '--color-item-on-secondary-active-text': colorCoreAccentOnSecondaryItem,
    '--color-item-on-tertiary-hover': colorTertiaryHover,

    '--color-opacity-0025': textOpacity(0.025),
    '--color-opacity-005': textOpacity(0.05),
    '--color-opacity-01': textOpacity(0.1),
    '--color-opacity-015': textOpacity(0.15),
    '--color-opacity-02': textOpacity(0.2),
    '--color-opacity-025': textOpacity(0.25),
    '--color-opacity-03': textOpacity(0.3),
    '--color-opacity-04': textOpacity(0.4),
    '--color-opacity-05': textOpacity(0.5),
    '--color-opacity-06': textOpacity(0.6),
    '--color-opacity-07': textOpacity(0.7),

    '--opacity-02': scaledOpacity(0.2),
    '--opacity-025': scaledOpacity(0.25),
    '--opacity-03': scaledOpacity(0.3),
    '--opacity-04': scaledOpacity(0.4),
    '--opacity-05': scaledOpacity(0.5),
    '--opacity-06': scaledOpacity(0.6),

    '--opacity-disabled': opacityDisabled,
    '--opacity-disabled-icon': opacityDisabledIcon,

    '--shadow-lg': shadowLg,
    '--shadow-md': shadowMd,
    '--shadow-sm': shadowSm,
  };

  return { tokens, isLightTheme: isActualLightTheme, isLightText };
};

export default getColorTokens;
