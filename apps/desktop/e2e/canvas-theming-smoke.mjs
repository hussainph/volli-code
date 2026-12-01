/**
 * End-to-end acceptance smoke for the CANVAS theming system (the arc theming
 * migration). Replaces `theming-smoke.mjs`, which
 * entered every one of its 27 cases through the theme picker that migration
 * deleted — the assertions mostly survived, the harness did not.
 *
 * What changed, and what did not:
 *
 *   • ENTRY. There is no picker and no theme catalogue. A scope stores a
 *     `Canvas` (1–3 positioned stops + vibrancy + grain) and an `Appearance`
 *     (light | dark | auto), each independently overridable per workspace. So
 *     the canvas is seeded by AUTHORING one through the real editor on
 *     Settings → Appearance (hex, vibrancy, grain, a dragged stop), and the
 *     appearance by the Mode control beside it.
 *   • THE WINDOW BACKGROUND IS NOT `--background` ANY MORE. It is the canvas's
 *     BASE FILL (`windowBackground` → `baseFillHex`), and with a canvas armed
 *     the two differ deliberately — the card's rung is no longer what Chromium
 *     paints at the window edge. Checks 3/7 assert both halves of that: equal to
 *     the base fill, AND different from `--background`.
 *   • BOTH MODES SHIP. `class="dark"` is unpinned, so every token table is now
 *     two tables, and `color-scheme` has to move with them or native form
 *     controls stay dark on a light canvas.
 *   • FIRST PAINT IS A HINT, NOT A MEDIA QUERY. Main reads the `first-paint`
 *     row synchronously at window construction, sets `BrowserWindow`'s
 *     background from it, and passes the resolved mode to preload via
 *     `additionalArguments`; preload stamps the class before any page script.
 *     Check 14 boots with that hint at `light` and samples the first ~20 frames
 *     for a dark one.
 *   • AND NEITHER IS `auto`. The renderer cannot read the system's mode at all:
 *     Chromium resolves `prefers-color-scheme` against the root element's used
 *     `color-scheme`, which this app stamps, so the query answers with the mode
 *     already painted. `nativeTheme` in main is the source — over
 *     `additionalArguments` for the first answer and over an event for every
 *     one after. Checks 24/25 are the two halves of that: main and the window
 *     agree on `auto`, and a forced `themeSource` repaints the live window.
 *
 * The eleven ghostty / relaunch / scope-precedence assertions are carried over
 * from the deleted smoke close to verbatim — those surfaces were meant to
 * survive the migration untouched, so proving they did is the point.
 *
 * CORE E2E in CI (needs the built app + macOS display); targeted local run:
 *
 *   pnpm -w run build
 *   node apps/desktop/e2e/canvas-theming-smoke.mjs
 */
import { promises as fs } from "node:fs";
import { join } from "node:path";

import { APCA_VECTORS } from "../../../packages/shared/src/theme/apca-reference.ts";
import { apcaLc } from "../../../packages/shared/src/theme/color.ts";
import {
  assertProfileIsolated,
  createRunner,
  launch,
  makeGitRepo,
  makeScratch,
  pathExists,
  readFileSafe,
  readSeededProjects,
  seedProjects,
  sleep,
  waitUntil,
} from "./lib/smoke-kit.mjs";
import { openSettingsWindow } from "./lib/settings-window.mjs";

/**
 * The canvas pipeline's output for the SHIPPED DEFAULT canvas
 * (`DEFAULT_CANVAS` — the three-stop Ember mesh, vibrancy 0.6, grain 0.15), in
 * each mode. The THIRD independent pin on these values: `derive.test.ts` pins
 * them against the color math, `globals.css` authors them for first paint, and
 * this table proves the running app actually renders them. All three move
 * together or one of them fails.
 *
 * Since the tinted-neutrals work (VC-1129) the neutral rungs — rail, popover,
 * muted, sidebar, the borders, the secondary ink, the veils — carry the
 * canvas's light tint (`tintCanvasNeutral`), so they are no longer flat
 * greys, and the light semantic-foreground poles re-solved to the black pole.
 * Label ink is not one of them: `deriveLabelInk` keeps the neutral body
 * chroma and hue in both modes, so it stays grey — only its lightness moves,
 * following the re-solved secondary tier. Transcribed from the regenerated
 * `globals.css`, as ever.
 *
 * Veils are included because `applyThemeTokens` writes them in the same pass —
 * a veil left behind freezes the sidebar on the previous canvas's rung.
 */
const DARK = {
  "--rail": "#34241e",
  "--background": "#1e1e1e",
  "--card": "#1e1e1e",
  "--popover": "#34241e",
  "--muted": "#34241e",
  "--accent": "#3e2920",
  "--sidebar": "#34241e",
  "--foreground": "#ededed",
  "--muted-foreground": "#ead5cc",
  "--sidebar-foreground": "#ededed",
  "--border": "#4f3e37",
  "--border-strong": "#6a5750",
  "--sidebar-border": "#4f3e37",
  "--primary": "#cd4d00",
  "--primary-foreground": "#ffffff",
  "--primary-text": "#ffc8b2",
  "--ring": "#ffc8b2",
  "--destructive": "#ffa5a0",
  "--destructive-foreground": "#290b0b",
  "--positive": "#29d597",
  "--positive-foreground": "#001c10",
  "--attention": "#ffab33",
  "--attention-foreground": "#221200",
  "--info": "#68c7ff",
  "--info-foreground": "#001827",
  "--sidebar-veil": "rgb(52 36 30 / 0.1)",
  "--sidebar-accent-veil": "rgb(152 86 50 / 0.1)",
  "--sidebar-border-veil": "rgb(255 255 255 / 0.1)",
  "--canvas-ink": "#fbf1ed",
  "--canvas-ink-label": "#ece2de",
  "--canvas-ink-muted": "#e1d8d4",
  "--lift-1": "transparent",
  "--lift-2": "rgb(251 241 237 / 0.03)",
  "--label-ink": "#e0e0e0",
};

const LIGHT = {
  "--rail": "#fde4db",
  "--background": "#ffffff",
  "--card": "#ffffff",
  "--popover": "#fff9f6",
  "--muted": "#fde4db",
  "--accent": "#fdf1ec",
  "--sidebar": "#fde4db",
  "--foreground": "#272727",
  "--muted-foreground": "#5a463f",
  "--sidebar-foreground": "#272727",
  "--border": "#e4ccc3",
  "--border-strong": "#c0aaa1",
  "--sidebar-border": "#e4ccc3",
  "--primary": "#cd4d00",
  "--primary-foreground": "#ffffff",
  "--primary-text": "#862f00",
  "--ring": "#862f00",
  "--destructive": "#d85959",
  "--destructive-foreground": "#000000",
  "--positive": "#009567",
  "--positive-foreground": "#000000",
  "--attention": "#b77400",
  "--attention-foreground": "#000000",
  "--info": "#008bc5",
  "--info-foreground": "#000000",
  "--sidebar-veil": "rgb(253 228 219 / 0.1)",
  "--sidebar-accent-veil": "rgb(253 255 255 / 0.1)",
  "--sidebar-border-veil": "rgb(3 0 0 / 0.1)",
  "--canvas-ink": "#1c110d",
  "--canvas-ink-label": "#271b17",
  "--canvas-ink-muted": "#2d211d",
  "--lift-1": "transparent",
  "--lift-2": "rgb(255 255 255 / 0.175)",
  "--label-ink": "#3e3e3e",
};

/** The default canvas's base fill per mode — what the WINDOW edge is painted. */
const BASE_FILL = { dark: "#45291e", light: "#f6d4c6" };

/**
 * Swatches from the editor's own palette.
 *
 * All three live on `CANVAS_SWATCH_PAGES[1]`, the page the ember default sits
 * on — and that is a requirement, not a convenience: the swatch grid FOLLOWS the
 * primary, so a hex from the other page is simply not on screen and its locator
 * would never resolve. Each is far enough round the wheel from the last that
 * every derived token moves visibly.
 */
const AUTHORED_HEX = "#2e6f8e"; // global, authored in check 12
const WORKSPACE_HEX = "#4a7d5b"; // workspace A's override, check 16
const REGLOBAL_HEX = "#c53d43"; // the app-wide change of check 20
const AUTHORED_VIBRANCY = "0.9";
const AUTHORED_GRAIN = "0.4";

/**
 * Typed into the hex field and then Escaped, in check 13 — deliberately NOT one
 * of the swatches above, and far enough from the authored primary that a canvas
 * still wearing it is unmistakable.
 */
const ABANDONED_HEX = "#7a2ea8";

/**
 * The overlay write is proven through FONT SIZE, not the theme (VC-413).
 *
 * The terminal theme row used to be a picker over a vendored theme catalog, and
 * picking from it was the write this smoke drove. The catalog is gone and the
 * row reports rather than picks, so the write goes through the other control on
 * the same pane that edits the same file by the same path
 * (`theme.writeGlobalOverlay` → `applyOverlayEdits`). What checks 9 and 11 are
 * actually about — Volli writes its OWN overlay, never the user's config, and a
 * write preserves everything already in the file — is untouched by which key
 * carries it.
 *
 * The user's config sets `font-size = 13`, so the first step writes 14.
 */
const OVERLAY_FONT_SIZE = 14;

/** Keep the no-scope-change check recording long enough to catch a delayed, unwanted swap. */
const NO_SCOPE_CHANGE_OBSERVE_MS = 700;

/**
 * `--theme-scope-crossfade` at rest and under reduced motion (globals.css).
 * Read back off the RUNNING pseudo-element animations rather than off the custom
 * property, so a half of the swap that armed against some timing of its own
 * instead of the shared one fails here.
 */
const CROSSFADE = { ms: 300, css: "0.3s" };
// Reduced motion bypasses snapshot capture entirely, rather than shortening it.

/**
 * The user's own ghostty config — seeded, then asserted byte-identical (#67).
 *
 * `theme` names a file that does not exist on this machine, which is now a
 * supported state rather than a broken one: with no bundled catalog the name
 * resolves to nothing, the terminal wears Volli's token-derived palette, and
 * the key stays exactly where the user put it. Check 10 is what proves that
 * last part.
 */
const USER_GHOSTTY_CONFIG = `# The user's own ghostty config. Volli must NEVER write this file.
theme = a-theme-this-machine-does-not-have
font-size = 13
cursor-style = bar
`;

const hexToRgb = (hex) => [
  Number.parseInt(hex.slice(1, 3), 16),
  Number.parseInt(hex.slice(3, 5), 16),
  Number.parseInt(hex.slice(5, 7), 16),
];

/**
 * APCA Lc, from `@volli/shared` — the product's own metric (VC-412).
 *
 * This was `apca-w3` until that package was removed: it pulls `colorparsley`,
 * whose manifest declares AGPL v3, and this project ships as commercial OSS
 * downstream. What the oracle bought here was the guarantee that the number
 * this file measures the RUNNING APP with is a real APCA score rather than
 * whatever the generator currently believes. That guarantee is kept by `assertMetricIsPinned()` below
 * instead — and what these checks are actually for is untouched, because the
 * subject was never the metric: it is the whole pipeline from a stored canvas,
 * through the generator, into the stylesheet, onto the live DOM. Every value
 * fed to `lc` here is read back out of a running Chromium.
 */
const lc = (textHex, bgHex) => apcaLc(textHex, bgHex);

/**
 * Refuse to measure anything until the metric reproduces the frozen vectors
 * `packages/shared/src/theme/apca-reference.ts` holds — the table captured
 * from, and verified against, the departed oracle.
 *
 * Cheap, and it runs before the app is launched: a floor check that silently
 * measured with a broken metric would report PASS on an illegible theme, which
 * is the one failure this smoke must never produce.
 */
function assertMetricIsPinned() {
  const drift = APCA_VECTORS.filter(
    ([text, background, expected]) => Math.abs(lc(text, background) - expected) > 5e-4,
  );
  if (drift.length > 0) {
    throw new Error(
      `APCA metric does not match its frozen reference vectors — refusing to measure contrast ` +
        `floors with it. First drift: ${drift[0][0]} on ${drift[0][1]} scored ` +
        `${lc(drift[0][0], drift[0][1]).toFixed(4)}, table says ${drift[0][2]}.`,
    );
  }
  console.log(`APCA metric pinned against ${APCA_VECTORS.length} reference vectors.\n`);
}

/** One sRGB channel, linearized. */
const linearize = (channel) => {
  const v = channel / 255;
  return v <= 0.040_45 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

/** OKLCH lightness, for the border floor (APCA low-clips below Lc ~10 and cannot see a border). */
function oklchL(hex) {
  const [r, g, b] = hexToRgb(hex).map(linearize);
  const l = Math.cbrt(0.412_221_470_8 * r + 0.536_332_536_3 * g + 0.051_445_992_9 * b);
  const m = Math.cbrt(0.211_903_498_2 * r + 0.680_699_545_1 * g + 0.107_396_956_6 * b);
  const s = Math.cbrt(0.088_302_461_9 * r + 0.281_718_837_6 * g + 0.629_978_700_5 * b);
  return 0.210_454_255_3 * l + 0.793_617_785 * m - 0.004_072_046_8 * s;
}

/**
 * The best Lc ANY ink can score on `surface` — pure black or pure white,
 * whichever wins.
 *
 * A floor can be capped by its surface's physical ceiling. Requiring the
 * ceiling in that case still catches a shortfall unrelated to physics.
 */
const ceilingOn = (surface) => Math.max(lc("#000000", surface), lc("#ffffff", surface));

/**
 * One custom property, in a form the golden tables can be compared against.
 *
 * Two normalizations, and both are answering the same fact: the tables above are
 * transcribed from `globals.css`, which is GENERATED and then run through the
 * repo formatter, while the values read back here are what the pipeline wrote at
 * runtime. `vp fmt` trims trailing zeros in CSS numbers, so the stylesheet says
 * `0.03` where the pipeline emits `0.0300` — the same CSS value, printed twice.
 * Whitespace inside a value is the same story. Normalizing both sides compares
 * the COLOR rather than the spelling; a token that actually moved still fails.
 */
const normalizeToken = (value) =>
  value
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\d*\.\d+/g, (number) => String(Number(number)));

/** Every named custom property, as the running document computes it. */
async function readAppliedTokens(page, names) {
  const raw = await page.evaluate((tokenNames) => {
    const styles = getComputedStyle(document.documentElement);
    const out = {};
    for (const name of tokenNames) out[name] = styles.getPropertyValue(name);
    return out;
  }, names);
  return Object.fromEntries(
    Object.entries(raw).map(([name, value]) => [name, normalizeToken(value)]),
  );
}

/** Polls one custom property until it reaches `expected` (or times out), returning what it settled on. */
async function waitForToken(page, name, expected, { timeout = 5000 } = {}) {
  await waitUntil(
    `${name} → ${expected}`,
    async () => (await readAppliedTokens(page, [name]))[name] === expected,
    { timeout },
  ).catch(() => {});
  return (await readAppliedTokens(page, [name]))[name];
}

/** Every diff between the golden table and what the document actually renders. */
function tokenDrift(table, applied) {
  return Object.entries(table)
    .filter(([name, expected]) => applied[name] !== expected)
    .map(([name, expected]) => `${name}: expected ${expected}, got ${applied[name] || "(unset)"}`);
}

/**
 * The base fill of whatever gradient is on screen — the LAST hex in `--canvas`.
 *
 * `canvasBackground` emits `<grain?>, <pool gradients…>, <base fill>`, and the
 * grain layer is a percent-encoded data URI that contains no literal `#rrggbb`,
 * so the last match is unambiguously the fill. Read rather than assumed so the
 * window-background checks keep working against an AUTHORED canvas, whose fill
 * no table here could know.
 */
function baseFillOf(canvasValue) {
  return canvasValue.match(/#[0-9a-f]{6}/g)?.at(-1) ?? null;
}

/** `<html>`'s mode class and the `color-scheme` that must move with it. */
const readMode = (page) =>
  page.evaluate(() => ({
    classes: [...document.documentElement.classList],
    colorScheme: getComputedStyle(document.documentElement).colorScheme,
  }));

/**
 * `nativeTheme.shouldUseDarkColors` — what the SYSTEM is asking for, read in
 * main.
 *
 * The only honest reading of it. Chromium resolves the renderer's
 * `matchMedia("(prefers-color-scheme: dark)")` against the root element's used
 * `color-scheme`, and this app stamps that itself, so in the renderer that query
 * reports the mode already painted. Measured on a Dark-mode Mac with the root in
 * light: this said `true`, the renderer's query said `false` — which is what
 * made `auto` resolve to whatever was already on screen, forever.
 */
const systemPrefersDark = (app) =>
  app.evaluate(({ nativeTheme }) => nativeTheme.shouldUseDarkColors);

/** The renderer's own query — kept only as the evidence that it cannot be trusted. */
const rendererMediaQuery = (page) =>
  page.evaluate(() => window.matchMedia("(prefers-color-scheme: dark)").matches);

/**
 * Drives a real OS appearance flip.
 *
 * `nativeTheme.themeSource` is the documented override, and setting it moves
 * `shouldUseDarkColors` AND fires `updated` — the same event a user flipping
 * System Settings produces, which is the whole path under test. `"system"` puts
 * the app back on the host's own answer.
 */
const forceThemeSource = (app, source) =>
  app.evaluate(({ nativeTheme }, value) => {
    nativeTheme.themeSource = value;
    return nativeTheme.shouldUseDarkColors;
  }, source);

/**
 * One window's own edge color, as Chromium paints it before/around the
 * document. `role` is explicit because the smoke now has two native windows:
 * the workbench and the independent Settings BrowserWindow.
 */
const readWindowBackground = (app, role = "main") =>
  app
    .evaluate(({ BrowserWindow }, wanted) => {
      // Serialized into Electron main; cannot capture the outer helper.
      // oxlint-disable-next-line unicorn/consistent-function-scoping
      const isSettings = (window) => {
        try {
          return new URL(window.webContents.getURL()).hash === "#settings";
        } catch {
          return false;
        }
      };
      const window = BrowserWindow.getAllWindows().find(
        (candidate) => (wanted === "settings") === isSettings(candidate),
      );
      if (window === undefined) throw new Error(`no ${wanted} BrowserWindow`);
      return window.getBackgroundColor();
    }, role)
    .then((value) => value.toLowerCase());

/**
 * The window edge once it has caught up with `expected`.
 *
 * Main repaints it from the `first-paint` hint the renderer writes after every
 * paint, so the edge trails the document by one IPC round trip. Polling rather
 * than sleeping keeps the check about the value and not about the latency —
 * and it still fails, on the value it settled on, if the write never arrives.
 */
const settledWindowBackground = (app, expected, role = "main") =>
  waitUntil(
    `the ${role} window edge → ${expected}`,
    async () => ((await readWindowBackground(app, role)) === expected ? expected : null),
    { timeout: 6000 },
  ).catch(() => readWindowBackground(app, role));

/**
 * Settings is a plain native pane (VC-1228): its own document wears generated
 * system greys, and its native edge is that palette's sidebar rung — never the
 * authored canvas. The authored canvas shows there only as the Appearance
 * pane's own preview, the Edit canvas swatch.
 */
const settingsPlainEdge = async (settings) =>
  (await readAppliedTokens(settings, ["--sidebar"]))["--sidebar"].toLowerCase();

/**
 * The Settings window once BOTH halves have reached `mode`: its document wears
 * the mode, and its native edge equals that document's `--sidebar`.
 *
 * The two halves move at different moments, and in the order opposite to the
 * workbench-only `settledWindowBackground` above. A mode picked in Settings
 * is a pointer-origin change, so Settings eases it: the token swap runs inside
 * the view transition's update callback, at the window's next rendering
 * opportunity, while the store records the first-paint hint — which is what
 * repaints the native edge — synchronously (`stores/theme.ts` `repaint`). So
 * the native edge can already be in the new mode while the document still
 * computes the old mode's `--sidebar`. Reading the token once and then waiting
 * for the edge to match it pinned the edge to the PREVIOUS mode's grey for as
 * long as that read raced the crossfade (VC-1258). Not visible to a user: the
 * document covers the whole edge while it crossfades.
 *
 * So the token is re-read on every poll, and the wait also requires the
 * document's mode, so a document still in the old mode never satisfies it.
 */
async function settledSettingsEdge(app, settings, mode) {
  const other = mode === "light" ? "dark" : "light";
  const read = async () => ({
    mode: await readMode(settings),
    plainEdge: await settingsPlainEdge(settings),
    edge: await readWindowBackground(app, "settings"),
  });
  const settled = (state) =>
    state.mode.classes.includes(mode) &&
    !state.mode.classes.includes(other) &&
    state.mode.colorScheme === mode &&
    state.edge === state.plainEdge;
  return waitUntil(
    `the Settings document and edge → ${mode}`,
    async () => {
      const state = await read();
      return settled(state) ? state : null;
    },
    { timeout: 6000 },
  )
    .catch(() => read())
    .then((state) => ({ ...state, settled: settled(state) }));
}
const canvasPreview = (settings) =>
  settings
    .locator('[aria-label="Edit canvas"]')
    .first()
    .evaluate((el) => el.style.background);

// ---- navigation -------------------------------------------------------------

/**
 * The one rail Settings and Configure share. Its scope switch sits at the top:
 * "All projects" pressed is the app-wide scope, unpressed is the project's.
 */
const settingsRail = (page) => page.getByRole("navigation", { name: "Settings categories" });

/** Opens Settings → Appearance from the workbench sidebar footer. */
async function openAppearanceSettings(page) {
  const settings = await openSettingsWindow(app, page);
  const nav = settingsRail(settings);
  // Settings reopens on the last page shown, which can be a project's
  // Appearance; the app-wide one is in the other scope.
  await nav.getByRole("button", { name: "All projects", exact: true }).click();
  await nav.getByRole("button", { name: "All projects", pressed: true }).waitFor();
  await nav.getByRole("button", { name: "Appearance", exact: true }).click();
  // Assert on a CONTROL, never on helper copy — the copy is free to be rewritten
  // (and this branch already stripped a pass of it).
  await settings.getByTestId("appearance-mode").waitFor();
  return settings;
}

/** Settings → Project → Appearance for whichever project the workbench selected. */
async function openProjectAppearance(page, projectName = null) {
  const settings = await openSettingsWindow(app, page);
  const nav = settingsRail(settings);
  // The Settings window follows the workbench selection through its open IPC;
  // wait for that project to land in the scope switch before choosing it.
  if (projectName !== null)
    await nav.getByRole("button", { name: projectName, exact: true }).waitFor();
  await nav
    .locator('[aria-label="Settings scope"] button[aria-pressed]')
    .filter({ hasNotText: "All projects" })
    .click();
  await nav.getByRole("button", { name: "All projects", pressed: false }).waitFor();
  await nav.getByRole("button", { name: "Appearance", exact: true }).click();
  // Present in every state of the pane, and only once this project's scope has
  // hydrated (it renders a loading note with a Retry button until then). The
  // mode chip floats on the always-mounted editor pad post-VC-111.
  await settings.getByTestId("project-appearance-mode").waitFor();
  return settings;
}

/** One segmented control's button for `choice` (`data-choice` on the segment). */
const segment = (page, testId, choice) =>
  page.getByTestId(testId).locator(`[data-choice="${choice}"]`);

/**
 * The per-project canvas override, post-VC-111.
 *
 * The Inherit/Custom segmented pair is gone, and so is the "Give this project
 * its own" gate that briefly replaced it. The editor mounts on the project's
 * EFFECTIVE canvas; the FIRST EDIT is what creates the override (the commit
 * writes the project row), "inherit" is a click on the revert, and "is it
 * overridden" is whether the revert row is there at all.
 */
const canvasRevert = (page) =>
  page
    .getByTestId("project-appearance-canvas-row")
    .getByRole("button", { name: /^Reset Canvas to the global value/ });

/** The revert opens a small popover; its one action is what clears the row. */
async function revertCanvas(page) {
  await canvasRevert(page).click();
  await page.getByRole("button", { name: "Revert to global default", exact: true }).click();
}

/** One step up on the Terminal section's font-size stepper — one overlay write. */
async function stepTerminalFontSize(page) {
  await page.getByRole("button", { name: "Increase terminal font size" }).click();
}

// ---- the canvas editor ------------------------------------------------------

/**
 * Sets one of the editor's 0–1 dials (Vibrancy, Grain) to an exact value and
 * settles it.
 *
 * The dials are ARIA sliders driven from the keyboard: Home/End jump to 0/1 and
 * each arrow moves one hundredth, which is the only way to land on an exact
 * value — a drag lands wherever the pointer geometry puts it, and the assertion
 * would have to be a tolerance instead of a number. The drag gesture itself is
 * exercised on the PAD, where position is the thing being tested.
 *
 * Arrows are held (repeated keydowns, one keyup) so the dial previews every
 * step and writes once: the dial settles on keyup and on blur.
 */
async function setSlider(page, label, value) {
  const slider = page.getByRole("slider", { name: label, exact: true });
  const target = Math.round(Number(value) * 100);
  const fromTop = target >= 50;
  const arrow = fromTop ? "ArrowDown" : "ArrowUp";
  const steps = fromTop ? 100 - target : target;
  await slider.scrollIntoViewIfNeeded();
  await slider.focus();
  await page.keyboard.press(fromTop ? "End" : "Home");
  if (steps > 0) {
    for (let i = 0; i < steps; i += 1) await page.keyboard.down(arrow);
    await page.keyboard.up(arrow);
  }
  await slider.blur();
}

/**
 * Commits a primary colour through the editor's hex field as ONE discrete edit.
 *
 * The value and the Enter that settles it are dispatched in the same task, so
 * the preview and the write land inside one style recalc — the same property a
 * single click on a colour has, which check 21's paint trace relies on.
 */
async function openAccentEditor(page) {
  const field = page.getByRole("textbox", { name: "Primary colour hex" });
  if (await field.isVisible()) return;
  if (await page.locator('[data-slot="popover-content"][data-state="open"]').count())
    await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Custom accent colour", exact: true }).click();
  await field.waitFor({ state: "visible" });
}

async function commitPrimaryHex(page, hex) {
  await openAccentEditor(page);
  const field = page.getByRole("textbox", { name: "Primary colour hex" });
  await field.scrollIntoViewIfNeeded();
  await field.evaluate((element, next) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(element, next);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  }, hex);
}

/**
 * Authors a canvas through the REAL editor: the primary hex and both dials.
 *
 * Grain and vibrancy are matching dials beside the pad. Both unit values go
 * through `setSlider`: previews on every step, one write on settle.
 */
async function authorCanvas(page, { hex, vibrancy, grain }) {
  await commitPrimaryHex(page, hex);
  await waitUntil(`the canvas to adopt ${hex}`, async () => {
    const stored = await storedGlobalCanvas(page);
    return stored?.stops[stored.primaryIndex]?.hex === hex;
  });

  await page.keyboard.press("Escape"); // close Custom, not Settings
  await setSlider(page, "Vibrancy", vibrancy);
  await setSlider(page, "Grain", grain);
  await waitUntil("both controls to persist", async () => {
    const stored = await storedGlobalCanvas(page);
    return (
      stored !== null &&
      Math.abs(stored.vibrancy - Number(vibrancy)) < 0.005 &&
      Math.abs(stored.grain - Number(grain)) < 0.005
    );
  });
}

/**
 * Drags the primary orb across the pad.
 *
 * Scrolled into view first because `boundingBox()` reports viewport coordinates
 * whether or not the element is ON screen — the terminal rows above pushed this
 * pane down, and a synthetic press at a negative y lands on nothing at all.
 *
 * Several moves rather than one: nothing happens until the pointer has cleared
 * `CLICK_SLOP`, and a single jump is reported as a CLICK (which promotes the
 * stop instead of moving it).
 */
async function dragPrimaryStop(page, { dx, dy }) {
  const orb = page.getByTestId("canvas-stop-orb-0");
  if (!(await orb.isVisible()))
    await page.getByRole("button", { name: "Edit canvas", exact: true }).click();
  await orb.scrollIntoViewIfNeeded();
  const box = await orb.boundingBox();
  if (box === null) throw new Error("the primary orb has no box");
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await sleep(80);
  for (const fraction of [0.25, 0.6, 1]) {
    await page.mouse.move(from.x + dx * fraction, from.y + dy * fraction, { steps: 6 });
    await sleep(60);
  }
  await page.mouse.up();
}

// ---- stored state -----------------------------------------------------------

/**
 * What is actually IN the database, straight from main — independent of
 * whatever the renderer currently believes. The canvas and appearance ride the
 * bootstrap payload (there is deliberately no `canvas.state()` read), the global
 * pair as `app_state` rows and a workspace's as columns on its `projects` row.
 */
const storedTheme = (page) =>
  page.evaluate(async () => {
    const boot = await window.api.data.bootstrap();
    if (!boot.ok) throw new Error(`bootstrap: ${boot.error}`);
    // Cannot be hoisted, whatever the rule believes: this whole callback is
    // serialized and evaluated inside the RENDERER, so it can reference nothing
    // declared outside itself (same constraint as smoke-kit's readDocumentLine).
    // oxlint-disable-next-line unicorn/consistent-function-scoping
    const parse = (raw) => {
      if (raw === undefined || raw === null || raw.length === 0) return null;
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    };
    const projects = {};
    for (const project of boot.data.projects) {
      projects[project.id] = {
        canvas: project.themeCanvas ?? null,
        appearance: project.themeAppearance ?? null,
      };
    }
    const selectedRaw = boot.data.appState["volli:projects-ui"];
    return {
      canvas: parse(boot.data.appState.theme),
      appearance: boot.data.appState.appearance ?? null,
      firstPaint: parse(boot.data.appState["first-paint"]),
      projects,
      selectedProjectId: parse(selectedRaw)?.selectedProjectId ?? null,
    };
  });

const storedGlobalCanvas = (page) => storedTheme(page).then((state) => state.canvas);

// ---- the crossfade ----------------------------------------------------------

/**
 * Arms an in-page recorder for the scope crossfade, from now until it is read.
 *
 * The swap is a VIEW TRANSITION (renderer/src/theme/scope-transition.ts): the
 * tokens move once, inside the update callback, and what animates afterwards is
 * two captures of the window crossfading on the compositor. So there is no
 * attribute to observe any more — the honest evidence is the engine's own, and
 * there are two independent readings of it:
 *
 *   • `:root:active-view-transition` matches for exactly as long as one is
 *     running, so a rising edge is one swap. Counting edges is what tells a
 *     single flip from a flip that armed twice, which used to read as a stutter.
 *   • `document.getAnimations()` reports the pseudo-element animations Chromium
 *     built, with their RESOLVED durations. `--theme-scope-crossfade` is
 *     resolved nowhere else, so this is the only honest reading of the
 *     reduced-motion collapse — and every animation on the swap is checked, not
 *     just one, because the fades and Chromium's own `plus-lighter` blend all
 *     take their timing from the same author rule and a half that kept the UA's
 *     0.25s would show as a dip near the end of every swap.
 *
 * A poll would be racing a ~300ms window, so the sampler runs on
 * `requestAnimationFrame` — roughly eighteen samples inside the shortest swap
 * this can be asked about, and seven inside the reduced-motion one.
 *
 * IT WAITS FOR THE DOCUMENT TO BE AT REST FIRST, and that is a correctness fix
 * rather than tidiness. Consecutive checks flip the mode ~400ms apart while the
 * crossfade is 300ms, so a recorder installed the instant the previous check
 * finished could otherwise catch the tail of that flip and grade it as this
 * one's.
 */
async function watchScopeRepaint(page) {
  await page.waitForFunction(
    () => !document.documentElement.matches(":active-view-transition"),
    undefined,
    { timeout: 5000 },
  );
  await page.evaluate(() => {
    cancelAnimationFrame(window.volliRepaint?.raf ?? 0);
    const started = performance.now();
    const state = { runs: [], anims: [], frames: 0 };
    let wasActive = false;
    const tick = () => {
      state.frames += 1;
      const active = document.documentElement.matches(":active-view-transition");
      // The rising edge only: one entry per swap, however many frames it spans.
      if (active && !wasActive) state.runs.push(Math.round(performance.now() - started));
      wasActive = active;
      for (const animation of document.getAnimations()) {
        const pseudo = animation.effect?.pseudoElement ?? "";
        if (!pseudo.includes("view-transition")) continue;
        const key = `${pseudo}|${animation.animationName}`;
        if (state.anims.some((entry) => entry.key === key)) continue;
        state.anims.push({
          key,
          pseudo,
          name: animation.animationName,
          duration: animation.effect.getTiming().duration,
        });
      }
      window.volliRepaint.raf = requestAnimationFrame(tick);
    };
    window.volliRepaint = { state, raf: requestAnimationFrame(tick) };
  });
}

/** The crossfade trace since {@link watchScopeRepaint}, plus what is running now. */
const readScopeRepaint = (page) =>
  page.evaluate(() => {
    const state = window.volliRepaint?.state ?? { runs: [], anims: [] };
    const oldHalf = getComputedStyle(document.documentElement, "::view-transition-old(root)");
    const newHalf = getComputedStyle(document.documentElement, "::view-transition-new(root)");
    return {
      runs: state.runs,
      anims: state.anims,
      active: document.documentElement.matches(":active-view-transition"),
      // The declared side of the same facts, which survives the swap being over.
      resolved: {
        oldDuration: oldHalf.animationDuration,
        newDuration: newHalf.animationDuration,
        oldTiming: oldHalf.animationTimingFunction,
        newTiming: newHalf.animationTimingFunction,
        oldBlend: oldHalf.mixBlendMode,
        newBlend: newHalf.mixBlendMode,
      },
    };
  });

/** Wait for the RAF sampler, not just the token write inside the update callback. */
async function observedScopeRepaint(page) {
  await page.waitForFunction(() => (window.volliRepaint?.state.runs.length ?? 0) > 0, undefined, {
    timeout: 5000,
  });
  return readScopeRepaint(page);
}

/** Wait for engine teardown and a fresh sampled frame; a stuck transition still fails. */
async function settledScopeRepaint(page, { observeMs = 0 } = {}) {
  const boundary = await page.evaluate(
    (ms) => ({ frames: window.volliRepaint.state.frames, deadline: performance.now() + ms }),
    observeMs,
  );
  await page.waitForFunction(
    ({ frames, deadline }) =>
      window.volliRepaint.state.frames > frames &&
      performance.now() >= deadline &&
      !document.documentElement.matches(":active-view-transition"),
    boundary,
    { timeout: 5000 },
  );
  return readScopeRepaint(page);
}

/** Did the swap actually run a view transition? */
const crossfaded = (trace) => trace.runs.length >= 1;

/**
 * …and exactly ONE. A flip that armed twice would land the second crossfade as
 * the first finished, which reads as a stutter — the defect the old
 * attribute-counting check existed to catch, in the one form the engine can
 * still be asked about directly.
 */
const crossfadedOnce = (trace) => trace.runs.length === 1;

/**
 * Every animation the swap built, at the shared duration.
 *
 * Not a count: how many pseudo-elements Chromium animates for a root-only
 * transition is an engine detail (measured in Electron 43: the two fades, the
 * group, and a `plus-lighter` blend on each half — five). What must hold for
 * every one of them is that it took its timing from `--theme-scope-crossfade`;
 * a second timing anywhere fails here however many animations there were.
 */
const crossfadeRanFor = (trace, expected) =>
  trace.anims.length >= 1 &&
  trace.anims.every((entry) => entry.duration === expected.ms) &&
  trace.resolved.oldDuration === expected.css &&
  trace.resolved.newDuration === expected.css;

/**
 * The blend is load-bearing, not decoration: the two captures are stacked, so
 * ordinary compositing dips the whole window toward the backdrop at the
 * midpoint. Additive blending sums two ramps that are complements of the same
 * eased progress, so the sum is exactly 1 at every frame.
 */
const crossfadeBlendsAdditively = (trace) =>
  trace.resolved.oldBlend === "plus-lighter" && trace.resolved.newBlend === "plus-lighter";

/**
 * Records every value `--canvas` settles on from now until it is read.
 *
 * `theme/apply.ts` writes the whole token set onto the root's inline style, so a
 * MutationObserver on that attribute sees every repaint — a bounce through
 * another canvas and back cannot slip between two polls, which is exactly what
 * the #123 regression looked like from the outside.
 */
async function watchCanvasPaints(page) {
  await page.evaluate(() => {
    window.volliPaintObserver?.disconnect();
    const paints = [];
    window.volliPaints = paints;
    const record = () => {
      const value = document.documentElement.style
        .getPropertyValue("--canvas")
        .trim()
        .toLowerCase()
        // Same normalization as readAppliedTokens; this callback is serialized
        // into the renderer and cannot close over normalizeToken above.
        .replace(/\s+/g, " ")
        .replace(/\d*\.\d+/g, (number) => String(Number(number)));
      // Deduped against the last entry: one repaint writes every token, so the
      // observer fires many times for a single swap.
      if (value !== "" && paints.at(-1) !== value) paints.push(value);
    };
    const observer = new MutationObserver(record);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
    window.volliPaintObserver = observer;
    record();
  });
}

const readCanvasPaints = (page) => page.evaluate(() => window.volliPaints ?? []);

// ---- first paint ------------------------------------------------------------

/**
 * Samples the mode class and `--background` on the first ~20 animation frames
 * of the NEXT document load in this page.
 *
 * Installed as an init script, which Chromium evaluates at document-start —
 * before any page script, and long before the first paint (which cannot happen
 * until the stylesheet has loaded and layout has run). So frame 0's reading is a
 * genuine "what did the very first frame carry", and the whole point of the
 * `first-paint` hint is that it already says `light`.
 *
 * An empty `--background` is NOT a failure: it means the stylesheet has not
 * applied yet, and what the user sees in that gap is `BrowserWindow`'s own
 * background color, which main set from the same hint (asserted separately). A
 * DARK `--background` in any frame is the flash.
 */
async function armFirstPaintTrace(page) {
  await page.addInitScript(() => {
    const frames = [];
    window.volliFirstPaint = frames;
    const record = () => {
      const root = document.documentElement;
      frames.push({
        classes: root === null ? [] : [...root.classList],
        background: (root === null ? "" : getComputedStyle(root).getPropertyValue("--background"))
          .trim()
          .toLowerCase(),
      });
    };
    record();
    let n = 0;
    const tick = () => {
      record();
      n += 1;
      if (n < 20) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

const readFirstPaintTrace = (page) => page.evaluate(() => window.volliFirstPaint ?? []);

// ---- per-project scope ------------------------------------------------------

/**
 * The two seeded workspaces. Names chosen to be DISTINCT — the rail tile's
 * accessible name is the project's name (its monogram is only the painted
 * text), so two projects that shared a name would make the tile locator
 * ambiguous.
 */
const PROJECT_A = { id: "smoke-canvas-a", name: "Alpha", prefix: "ALP" };
const PROJECT_B = { id: "smoke-canvas-b", name: "Beta", prefix: "BET" };

/**
 * One workspace's rail tile. `.and(a real <button>)` because dnd-kit's sortable
 * wrapper ALSO carries `role="button"` and inherits the tile's accessible name,
 * so the name alone matches two elements — and the wrapper does nothing on click.
 */
const projectTile = (page, project) =>
  page.getByRole("button", { name: project.name, exact: true }).and(page.locator("button"));

const selectProject = async (page, project) => {
  // Settings is nonmodal and lives in its own window; selecting a workspace in
  // the workbench never closes it. The next Settings entry carries the new
  // project id to that window.
  await projectTile(page, project).click();
};

// ---- run --------------------------------------------------------------------

const { scratch, userDataDir, dbPath, cleanup } = await makeScratch("volli-canvas-theming-smoke-");
const home = join(scratch, "home");
const ghosttyDir = join(home, ".config", "ghostty");
await fs.mkdir(ghosttyDir, { recursive: true });
const userConfigPath = join(ghosttyDir, "config");
await fs.writeFile(userConfigPath, USER_GHOSTTY_CONFIG);
const userConfigBefore = await fs.readFile(userConfigPath, "utf8");

const overlayPath = join(userDataDir, "volli", "ghostty", "config");

const { check, attempt, summarize } = createRunner();

console.log("scratch:", scratch, "\n");
assertMetricIsPinned();

const env = { HOME: home, XDG_CONFIG_HOME: join(home, ".config") };
let app = await launch({ dbPath, userDataDir, extraEnv: env });
let page = await app.firstWindow();
await assertProfileIsolated(app, userDataDir);
await page.waitForLoadState("domcontentloaded");
await sleep(1200);

let settings = null;
try {
  // ---- 1. the generated canvas token set, in DARK --------------------------
  // The appearance is pinned explicitly rather than left on `auto`: `auto`
  // resolves against the DEVELOPER'S system, so a table asserted under it would
  // pass or fail depending on whose Mac ran the smoke.
  settings = await openAppearanceSettings(page);
  await segment(settings, "appearance-mode", "dark").click();
  await waitForToken(page, "--background", DARK["--background"]);

  await attempt(1, "every generated token reaches the live DOM in dark", async () => {
    const applied = await readAppliedTokens(page, Object.keys(DARK));
    const drift = tokenDrift(DARK, applied);
    return { ok: drift.length === 0, detail: drift.slice(0, 6).join(" · ") };
  });

  await attempt(2, "APCA/ΔL floors hold on the applied dark values", async () => {
    const t = await readAppliedTokens(page, Object.keys(DARK));
    const failures = [];
    const floor = (label, actual, min) => {
      if (actual < min) failures.push(`${label} ${actual.toFixed(1)} < ${min}`);
    };
    floor("foreground Lc", lc(t["--foreground"], t["--background"]), 90);
    floor("muted-foreground Lc", lc(t["--muted-foreground"], t["--background"]), 60);
    floor("sidebar-foreground Lc", lc(t["--sidebar-foreground"], t["--sidebar"]), 75);
    floor("primary-foreground Lc", lc(t["--primary-foreground"], t["--primary"]), 60);
    floor("primary-text Lc", lc(t["--primary-text"], t["--background"]), 60);
    floor("canvas-ink Lc", lc(t["--canvas-ink"], t["--card"]), 60);
    floor("border ΔL", Math.abs(oklchL(t["--border"]) - oklchL(t["--background"])), 0.02);
    floor("rail ΔL", Math.abs(oklchL(t["--rail"]) - oklchL(t["--background"])), 0.015);
    return { ok: failures.length === 0, detail: failures.join(" · ") };
  });

  await attempt(3, "the window edge follows the canvas BASE FILL, not --background", async () => {
    const { "--canvas": canvas, "--background": background } = await readAppliedTokens(page, [
      "--canvas",
      "--background",
    ]);
    const fill = baseFillOf(canvas);
    // The edge is repainted from the first-paint hint the renderer writes on
    // every paint, so this waits on the round trip rather than sampling it —
    // and in doing so also proves that write reaches main.
    const windowBg = await settledWindowBackground(app, fill);
    const settingsEdge = await settledSettingsEdge(app, settings, "dark");
    return {
      // Both halves: the window IS the fill, AND the fill is genuinely not the
      // card rung — with a canvas armed those differ deliberately, and a check
      // that only asserted equality would still pass if the canvas collapsed.
      // Settings keeps its plain edge (VC-1228), whatever the canvas.
      ok:
        fill === BASE_FILL.dark &&
        windowBg === fill &&
        windowBg !== background &&
        settingsEdge.settled &&
        settingsEdge.plainEdge !== fill,
      detail: `main=${windowBg} settings=${settingsEdge.edge} settings --sidebar=${settingsEdge.plainEdge} settings mode=${JSON.stringify(settingsEdge.mode)} fill=${fill} --background=${background}`,
    };
  });

  // ---- 2. the other mode ---------------------------------------------------
  await attempt(4, "Light paints the whole window, class and color-scheme with it", async () => {
    await segment(settings, "appearance-mode", "light").click();
    const applied = await waitForToken(page, "--background", LIGHT["--background"]);
    const mode = await readMode(page);
    const tokens = await readAppliedTokens(page, Object.keys(LIGHT));
    const drift = tokenDrift(LIGHT, tokens);
    return {
      ok:
        applied === LIGHT["--background"] &&
        mode.classes.includes("light") &&
        !mode.classes.includes("dark") &&
        // Without this, every native form control (range inputs, scrollbars,
        // the caret) keeps rendering dark on a light canvas.
        mode.colorScheme === "light" &&
        drift.length === 0,
      detail: `classes=${JSON.stringify(mode.classes)} color-scheme=${mode.colorScheme} drift=${drift.slice(0, 4).join(" · ") || "none"}`,
    };
  });

  await attempt(5, "APCA/ΔL floors hold on the applied light values", async () => {
    const t = await readAppliedTokens(page, Object.keys(LIGHT));
    const failures = [];
    // Honor a physical ceiling without accepting an avoidable shortfall.
    const floor = (label, text, surface, min) => {
      const actual = lc(t[text], t[surface]);
      if (actual >= min) return;
      const ceiling = ceilingOn(t[surface]);
      if (actual >= ceiling - 0.5) return;
      failures.push(`${label} ${actual.toFixed(1)} < ${min} (ceiling ${ceiling.toFixed(1)})`);
    };
    floor("foreground", "--foreground", "--background", 90);
    floor("muted-foreground", "--muted-foreground", "--background", 60);
    floor("sidebar-foreground", "--sidebar-foreground", "--sidebar", 75);
    floor("primary-foreground", "--primary-foreground", "--primary", 60);
    floor("primary-text", "--primary-text", "--background", 60);
    floor("canvas-ink", "--canvas-ink", "--card", 60);
    const borderDelta = Math.abs(oklchL(t["--border"]) - oklchL(t["--background"]));
    const railDelta = Math.abs(oklchL(t["--rail"]) - oklchL(t["--background"]));
    if (borderDelta < 0.02) failures.push(`border ΔL ${borderDelta.toFixed(4)} < 0.02`);
    if (railDelta < 0.015) failures.push(`rail ΔL ${railDelta.toFixed(4)} < 0.015`);
    return {
      ok: failures.length === 0,
      detail:
        failures.join(" · ") ||
        `sidebar Lc ${lc(t["--sidebar-foreground"], t["--sidebar"]).toFixed(1)} at ceiling ${ceilingOn(t["--sidebar"]).toFixed(1)}`,
    };
  });

  await attempt(6, "the window edge follows the LIGHT base fill", async () => {
    const { "--canvas": canvas, "--background": background } = await readAppliedTokens(page, [
      "--canvas",
      "--background",
    ]);
    const fill = baseFillOf(canvas);
    const windowBg = await settledWindowBackground(app, fill);
    const settingsEdge = await settledSettingsEdge(app, settings, "light");
    return {
      ok:
        fill === BASE_FILL.light &&
        windowBg === fill &&
        windowBg !== background &&
        settingsEdge.settled &&
        settingsEdge.plainEdge !== fill,
      detail: `main=${windowBg} settings=${settingsEdge.edge} settings --sidebar=${settingsEdge.plainEdge} settings mode=${JSON.stringify(settingsEdge.mode)} fill=${fill} --background=${background}`,
    };
  });

  // ---- 3. the crossfade ----------------------------------------------------
  await attempt(
    7,
    "a mode flip crossfades once in Settings, and the workbench follows",
    async () => {
      await watchScopeRepaint(settings);
      await segment(settings, "appearance-mode", "dark").click();
      await waitForToken(settings, "--background", DARK["--background"]);
      const during = await observedScopeRepaint(settings);
      const after = await settledScopeRepaint(settings);
      // The product window paints only the committed appearance; the crossfade
      // assertion stays on the surface whose control made the change.
      await waitForToken(page, "--background", DARK["--background"]);
      return {
        ok:
          crossfaded(during) &&
          // The engine owns the teardown, and this is where that claim is kept
          // honest: nothing may still be running once the swap has settled.
          after.active === false &&
          crossfadedOnce(after) &&
          crossfadeRanFor(after, CROSSFADE) &&
          crossfadeBlendsAdditively(after),
        detail: `runs=${JSON.stringify(after.runs)} active=${after.active} anims=${JSON.stringify(after.anims)} resolved=${JSON.stringify(after.resolved)}`,
      };
    },
  );

  await attempt(
    8,
    "reduced motion repaints immediately without a snapshot or residual animation",
    async () => {
      await settings.emulateMedia({ reducedMotion: "reduce" });
      await watchScopeRepaint(settings);
      await segment(settings, "appearance-mode", "light").click();
      await waitForToken(settings, "--background", LIGHT["--background"]);
      const after = await settledScopeRepaint(settings, { observeMs: NO_SCOPE_CHANGE_OBSERVE_MS });
      await settings.emulateMedia({ reducedMotion: null });
      await waitForToken(page, "--background", LIGHT["--background"]);
      return {
        ok: !crossfaded(after) && after.anims.length === 0 && after.active === false,
        detail: `runs=${JSON.stringify(after.runs)} anims=${JSON.stringify(after.anims)} active=${after.active}`,
      };
    },
  );

  // ---- 4. the ghostty surfaces, which were meant to survive untouched -------
  await attempt(9, "committing a terminal setting writes Volli's own overlay", async () => {
    settings = await openAppearanceSettings(page);
    await stepTerminalFontSize(settings);
    const written = await waitUntil("overlay written", () => pathExists(overlayPath)).then(
      () => true,
      () => false,
    );
    const text = (await readFileSafe(overlayPath)) ?? "";
    return {
      ok: written && text.includes(`font-size = ${OVERLAY_FONT_SIZE}`),
      detail: written ? text.split("\n").at(-2) : "overlay never appeared",
    };
  });

  await attempt(10, "the user's own ghostty config is byte-identical (#67)", async () => {
    const after = await fs.readFile(userConfigPath, "utf8");
    return {
      ok: after === userConfigBefore,
      detail: after === userConfigBefore ? "unchanged" : "MUTATED — decision #67 violated",
    };
  });

  await attempt(11, "a Volli write preserves hand-written keys and comments (#68)", async () => {
    const handEdited = `${(await readFileSafe(overlayPath)) ?? ""}
# my own note
cursor-style = block
`;
    await fs.writeFile(overlayPath, handEdited);

    const next = OVERLAY_FONT_SIZE + 1;
    settings = await openAppearanceSettings(page);
    await stepTerminalFontSize(settings);
    await waitUntil("overlay rewritten", async () =>
      ((await readFileSafe(overlayPath)) ?? "").includes(`font-size = ${next}`),
    );

    const text = (await readFileSafe(overlayPath)) ?? "";
    const keptComment = text.includes("# my own note");
    const keptKey = text.includes("cursor-style = block");
    const setOnce =
      text.split("\n").filter((line) => line.trim().startsWith("font-size =")).length === 1;
    return {
      ok: keptComment && keptKey && setOnce,
      detail: `comment=${keptComment} key=${keptKey} fontSizeSetOnce=${setOnce}`,
    };
  });

  // ---- 5. authoring a canvas through the real editor ------------------------
  await attempt(
    12,
    "the canvas editor previews in Settings, persists, and repaints the workbench",
    async () => {
      settings = await openAppearanceSettings(page);
      const before = await readAppliedTokens(page, ["--canvas", "--primary", "--background"]);
      const beforeSettings = await readAppliedTokens(settings, [
        "--canvas",
        "--primary",
        "--background",
      ]);
      const previewBefore = await canvasPreview(settings);
      await authorCanvas(settings, {
        hex: AUTHORED_HEX,
        vibrancy: AUTHORED_VIBRANCY,
        grain: AUTHORED_GRAIN,
      });
      const beforeDrag = await storedGlobalCanvas(page);
      const originX = beforeDrag.stops[beforeDrag.primaryIndex].x;
      await dragPrimaryStop(settings, { dx: -90, dy: 40 });

      const stored = await waitUntil("the dragged stop to persist", async () => {
        const canvas = await storedGlobalCanvas(page);
        const stop = canvas?.stops[canvas.primaryIndex];
        return stop !== undefined && Math.abs(stop.x - originX) > 0.02 ? canvas : null;
      });
      const previewAfter = await canvasPreview(settings);
      const afterSettings = await readAppliedTokens(settings, [
        "--canvas",
        "--primary",
        "--background",
      ]);
      await waitUntil(
        "the workbench canvas to repaint",
        async () => {
          const now = (await readAppliedTokens(page, ["--canvas"]))["--canvas"];
          return now === before["--canvas"] ? null : now;
        },
        { timeout: 10000 },
      );
      const after = await readAppliedTokens(page, ["--canvas", "--primary", "--background"]);

      return {
        ok:
          stored.stops[stored.primaryIndex].hex === AUTHORED_HEX &&
          Math.abs(stored.vibrancy - Number(AUTHORED_VIBRANCY)) < 0.005 &&
          Math.abs(stored.grain - Number(AUTHORED_GRAIN)) < 0.005 &&
          // The editor's own preview moved; the Settings window stayed plain.
          previewAfter !== previewBefore &&
          JSON.stringify(afterSettings) === JSON.stringify(beforeSettings) &&
          after["--primary"] !== before["--primary"] &&
          after["--canvas"] !== before["--canvas"] &&
          after["--background"] === before["--background"],
        detail: `stored=${JSON.stringify(stored)} --primary ${before["--primary"]}→${after["--primary"]} settings=${afterSettings["--primary"]} preview ${previewBefore === previewAfter ? "unchanged" : "moved"}`,
      };
    },
  );

  await attempt(13, "Escape in the hex field abandons the edit instead of saving it", async () => {
    // `cancelPreview` is the store's abandon path and had NO caller anywhere, so
    // the editor could only ever finish an edit by committing it: Escape put the
    // FIELD back to the stored hex and then called the commit path beside it,
    // persisting the colour the user was backing out of. Both halves are checked
    // — the window has to return to what is stored, and what is stored must not
    // have moved. Only reachable from the real app: the renderer's unit tests
    // render to static markup and cannot press a key.
    settings = await openAppearanceSettings(page);
    await openAccentEditor(settings);
    const field = settings.getByRole("textbox", { name: "Primary colour hex" });
    // Settings itself stays plain (VC-1228); the preview is the editor's swatch.
    const before = { "--canvas": await canvasPreview(settings) };
    const settingsBefore = await readAppliedTokens(settings, ["--canvas"]);
    const mainBefore = await readAppliedTokens(page, ["--canvas"]);
    const storedBefore = await storedGlobalCanvas(page);
    const keptHex = storedBefore.stops[storedBefore.primaryIndex].hex;

    await field.click();
    await field.fill(ABANDONED_HEX);
    const previewed = await waitUntil("the typed colour to preview in Settings", async () => {
      const now = await canvasPreview(settings);
      return now === before["--canvas"] ? null : now;
    });

    await settings.keyboard.press("Escape");

    const restored = await waitUntil("the abandoned preview to come off", async () => {
      const now = await canvasPreview(settings);
      return now === before["--canvas"] ? now : null;
    }).catch(() => canvasPreview(settings));
    const settingsAfter = await readAppliedTokens(settings, ["--canvas"]);
    const storedAfter = await storedGlobalCanvas(page);
    // Escape also dismisses the colour popover. Reopen it to check the
    // restored field rather than waiting on a deliberately unmounted input.
    await openAccentEditor(settings);
    // The workbench never previews an uncommitted edit in another window.
    const mainAfter = await readAppliedTokens(page, ["--canvas"]);

    return {
      ok:
        previewed !== before["--canvas"] &&
        restored === before["--canvas"] &&
        mainAfter["--canvas"] === mainBefore["--canvas"] &&
        settingsAfter["--canvas"] === settingsBefore["--canvas"] &&
        storedAfter.stops[storedAfter.primaryIndex].hex === keptHex &&
        (await field.inputValue()) === keptHex,
      detail: `painted ${before["--canvas"]}→${previewed}→${restored} main=${mainAfter["--canvas"]} stored=${storedAfter.stops[storedAfter.primaryIndex].hex}`,
    };
  });

  // ---- 6. first paint, and what survived the restart ------------------------
  const beforeRelaunch = {
    tokens: await readAppliedTokens(page, [...Object.keys(LIGHT), "--canvas"]),
    stored: await storedTheme(page),
  };
  await app.close();
  app = await launch({ dbPath, userDataDir, extraEnv: env });
  page = await app.firstWindow();
  settings = null;
  await page.waitForLoadState("domcontentloaded");

  await attempt(14, "first paint carries the stored mode, with no dark frame", async () => {
    // The earliest moment this runner can observe the LAUNCHED window. It is
    // already past first paint, so on its own it proves the end state, not the
    // absence of a flash.
    const earliest = await readMode(page);
    const windowBg = await readWindowBackground(app);

    // The frame sample. Installed as an init script (document-start, before any
    // page script and long before layout can paint) and read across a real
    // document load, so frame 0 is a genuine first frame: preload has to have
    // stamped the class by then, because nothing else can have run.
    //
    // A reload rather than a second launch, and the difference is worth being
    // honest about: it re-runs the preload stamp against a freshly-parsed
    // document with no class on it, which is the mechanism under test, but it
    // reuses a window main already constructed — so the BrowserWindow half is
    // proven by the reading above, not by the trace.
    await armFirstPaintTrace(page);
    await page.reload();
    await page.waitForLoadState("domcontentloaded");
    await sleep(1500);
    const frames = await readFirstPaintTrace(page);
    // The very first sample is taken before `<html>` exists at all — an init
    // script runs ahead of the parser, so `document.documentElement` is still
    // null and there is nothing to have stamped yet. The claim under test is
    // about the first frame that HAS a root, which is the first frame that could
    // possibly have been painted.
    const rooted = frames.filter((frame) => frame.classes.length > 0 || frame.background !== "");
    const darkFrames = rooted.filter(
      (frame) => frame.classes.includes("dark") || frame.background === DARK["--background"],
    );
    const stored = await storedTheme(page);
    const fill = baseFillOf((await readAppliedTokens(page, ["--canvas"]))["--canvas"]);

    return {
      ok:
        earliest.classes.includes("light") &&
        earliest.colorScheme === "light" &&
        windowBg === fill &&
        windowBg === stored.firstPaint?.background &&
        stored.firstPaint?.appearance === "light" &&
        rooted.length > 0 &&
        rooted[0].classes.includes("light") &&
        darkFrames.length === 0,
      detail: `earliest=${JSON.stringify(earliest)} window=${windowBg} fill=${fill} hint=${JSON.stringify(stored.firstPaint)} frames=${frames.length}/${rooted.length} rooted firstRooted=${JSON.stringify(rooted[0] ?? null)} darkFrames=${darkFrames.length}`,
    };
  });

  await attempt(15, "the committed canvas and appearance survive a relaunch", async () => {
    const tokens = await readAppliedTokens(page, [...Object.keys(LIGHT), "--canvas"]);
    const drifted = Object.entries(beforeRelaunch.tokens)
      .filter(([name, value]) => tokens[name] !== value)
      .map(([name]) => name);
    const stored = await storedTheme(page);
    return {
      ok:
        drifted.length === 0 &&
        stored.appearance === "light" &&
        JSON.stringify(stored.canvas) === JSON.stringify(beforeRelaunch.stored.canvas),
      detail: `drifted=${drifted.join(", ") || "nothing"} appearance=${stored.appearance} canvas=${JSON.stringify(stored.canvas)}`,
    };
  });

  // ---- 7. scope precedence -------------------------------------------------
  const projectDirs = {
    [PROJECT_A.id]: await makeGitRepo(scratch, "alpha-"),
    [PROJECT_B.id]: await makeGitRepo(scratch, "beta-"),
  };
  await seedProjects(page, [
    { ...PROJECT_A, path: projectDirs[PROJECT_A.id] },
    { ...PROJECT_B, path: projectDirs[PROJECT_B.id] },
  ]);
  const { byName } = await readSeededProjects(page);
  const projectAId = byName[PROJECT_A.name]?.id ?? null;
  const projectBId = byName[PROJECT_B.name]?.id ?? null;
  // Fail here rather than inside the first check: a seed that never booted would
  // otherwise be reported as a theme failure, naming the wrong cause.
  if (projectAId === null || projectBId === null) {
    throw new Error(`seeded projects did not boot: ${JSON.stringify(Object.keys(byName))}`);
  }

  const globalCanvasPaint = (await readAppliedTokens(page, ["--canvas"]))["--canvas"];

  await attempt(16, "two seeded workspaces both start out inheriting", async () => {
    const applied = await waitForToken(page, "--canvas", globalCanvasPaint);
    const stored = await storedTheme(page);
    return {
      ok:
        applied === globalCanvasPaint &&
        stored.projects[projectAId]?.canvas === null &&
        stored.projects[projectAId]?.appearance === null &&
        stored.projects[projectBId]?.canvas === null &&
        stored.projects[projectBId]?.appearance === null,
      detail: `--canvas=${applied} rows=${JSON.stringify(stored.projects)}`,
    };
  });

  let projectCanvasPaint = null;
  await attempt(17, "Project → Appearance overrides ONE workspace's canvas", async () => {
    await selectProject(page, PROJECT_A);
    settings = await openProjectAppearance(page, PROJECT_A.name);
    // No Custom gate: the editor is already mounted on the EFFECTIVE canvas,
    // and merely opening the pane must store nothing — only the edit below
    // creates the override.
    const before = await storedTheme(page);
    const untouchedOnOpen = (before.projects[projectAId]?.canvas ?? null) === null;

    await commitPrimaryHex(settings, WORKSPACE_HEX);
    projectCanvasPaint = await waitUntil(
      "the workspace canvas to repaint",
      async () => {
        const value = (await readAppliedTokens(page, ["--canvas"]))["--canvas"];
        return value === globalCanvasPaint ? null : value;
      },
      { timeout: 6000 },
    );
    // Settings keeps its plain edge while it edits a workspace's canvas (VC-1228).
    const settingsFill = await settingsPlainEdge(settings);
    const settingsWindowBg = await settledWindowBackground(app, settingsFill, "settings");

    const stored = await storedTheme(page);
    return {
      ok:
        untouchedOnOpen &&
        stored.projects[projectAId]?.canvas?.stops[0]?.hex === WORKSPACE_HEX &&
        // The other workspace was never touched.
        stored.projects[projectBId]?.canvas === null &&
        settingsWindowBg === settingsFill &&
        // …and neither was the global row.
        JSON.stringify(stored.canvas) === JSON.stringify(beforeRelaunch.stored.canvas),
      detail: `untouchedOnOpen=${untouchedOnOpen} settingsEdge=${settingsWindowBg} A=${JSON.stringify(stored.projects[projectAId])} B=${JSON.stringify(stored.projects[projectBId])}`,
    };
  });

  await attempt(18, "switching to an inheriting workspace reverts, eased", async () => {
    await watchScopeRepaint(page);
    await selectProject(page, PROJECT_B);
    const applied = await waitForToken(page, "--canvas", globalCanvasPaint, { timeout: 8000 });
    const during = await observedScopeRepaint(page);
    const after = await settledScopeRepaint(page);
    return {
      ok: applied === globalCanvasPaint && crossfaded(during) && after.active === false,
      detail: `--canvas=${applied} runs=${JSON.stringify(after.runs)} active=${after.active}`,
    };
  });

  await attempt(19, "switching back re-applies the overriding workspace's canvas", async () => {
    await selectProject(page, PROJECT_A);
    const applied = await waitForToken(page, "--canvas", projectCanvasPaint, { timeout: 8000 });
    // Read the row too, so a failure says WHICH of the two is wrong. The scope a
    // selection announces is built from the `projects` row the projects store is
    // holding (stores/projects.ts's selected-project listener reads
    // `project.themeCanvas`), and `setProjectCanvas` never pushes the fresh row
    // that the write returns back into that store — so a canvas overridden this
    // session is correct in the database and stale in memory until a relaunch
    // re-bootstraps it. Check 19 is the other half of the same evidence: after a
    // restart the very same override paints.
    const stored = await storedTheme(page);
    return {
      ok: applied === projectCanvasPaint,
      detail: `--canvas=${applied} (workspace canvas paints ${projectCanvasPaint}) storedRow=${JSON.stringify(stored.projects[projectAId])}`,
    };
  });

  // ---- 8. the override must be live ON BOOT, and survive a global write -----
  await app.close();
  app = await launch({ dbPath, userDataDir, extraEnv: env });
  page = await app.firstWindow();
  settings = null;
  await page.waitForLoadState("domcontentloaded");

  await attempt(20, "a restored workspace selection boots INTO its override (#123)", async () => {
    // Nothing is clicked here on purpose: the app restores the persisted
    // selection itself, and the window must already be wearing that workspace's
    // canvas. The regression this pins hydrated the global scope and never
    // re-read it for the restored workspace — correct in the database, invisible
    // in the window.
    const applied = await waitForToken(page, "--canvas", projectCanvasPaint, { timeout: 10000 });
    const stored = await storedTheme(page);
    return {
      ok: applied === projectCanvasPaint && stored.selectedProjectId === projectAId,
      detail: `--canvas=${applied} selected=${stored.selectedProjectId === projectAId ? "Alpha" : JSON.stringify(stored.selectedProjectId)}`,
    };
  });

  await attempt(
    21,
    "an app-wide canvas change leaves the overriding workspace alone (#123)",
    async () => {
      settings = await openAppearanceSettings(page);
      // Record the paints rather than sampling the end state: the regression was
      // a BOUNCE (main answered a global write with the GLOBAL scope and the
      // store adopts a payload whole), and a final-value check would grade a
      // window that visibly flickered as passing.
      await watchCanvasPaints(page);
      await watchScopeRepaint(page);

      await commitPrimaryHex(settings, REGLOBAL_HEX);
      const globalCanvas = await waitUntil("the global canvas to change", async () => {
        const stored = await storedTheme(page);
        return stored.canvas?.stops[stored.canvas.primaryIndex]?.hex === REGLOBAL_HEX
          ? stored.canvas
          : null;
      });
      // This negative assertion needs an observation window, not an expected
      // rising edge. Keep recording through that window and wait for real idle.
      const armed = await settledScopeRepaint(page, { observeMs: NO_SCOPE_CHANGE_OBSERVE_MS });
      const paints = await readCanvasPaints(page);
      const stored = await storedTheme(page);
      // At most ONE excursion is tolerated, and measured runs show zero. The
      // editor's every-edit-previews-first contract (canvas-editor.tsx)
      // deliberately outranks both scopes, so committing a colour on the app-wide
      // editor could in principle flash the picked canvas over a workspace
      // override — but `commit()` runs the preview and the write in ONE task, so
      // the whole excursion is inside a single style recalc and never reaches a
      // frame. The bug this pins was a TERMINAL excursion: a departure that
      // never comes back. So the trace must END on the workspace's canvas, and
      // any departure must be one and the same look rather than a bounce.
      const excursions = [...new Set(paints.filter((value) => value !== projectCanvasPaint))];
      return {
        ok:
          globalCanvas !== null &&
          paints.at(-1) === projectCanvasPaint &&
          excursions.length <= 1 &&
          // No scope changed, so the crossfade has no business running.
          !crossfaded(armed) &&
          stored.projects[projectAId]?.canvas?.stops[0]?.hex === WORKSPACE_HEX,
        detail: `paints=${JSON.stringify(paints)} crossfadeRuns=${JSON.stringify(armed.runs)} A=${JSON.stringify(stored.projects[projectAId]?.canvas?.stops)}`,
      };
    },
  );

  await attempt(22, "Inherit puts the workspace back on the app-wide canvas", async () => {
    settings = await openProjectAppearance(page, PROJECT_A.name);
    await revertCanvas(settings);
    const stored = await waitUntil("the workspace row to clear", async () => {
      const state = await storedTheme(page);
      return state.projects[projectAId]?.canvas === null ? state : null;
    });
    const applied = await waitUntil(
      "the window to repaint to the app-wide canvas",
      async () => {
        const value = (await readAppliedTokens(page, ["--canvas"]))["--canvas"];
        return value !== projectCanvasPaint ? value : null;
      },
      { timeout: 8000 },
    );
    // The revert button IS the "overridden" signal now, so its ABSENCE is what
    // says the row went back to inheriting — there is no pressed pill to read.
    const revertGone = (await canvasRevert(settings).count()) === 0;
    // "Somewhere else" is not the claim — the claim is that A now paints what
    // any inheriting workspace paints. B has never been overridden, so it is the
    // reference: an all-inheriting workspace must read EXACTLY like one that was
    // never touched, or a retained canvas would leave A overridden next boot.
    await selectProject(page, PROJECT_B);
    const onB = await waitUntil(
      "workspace B to settle on the app-wide canvas",
      async () => {
        const value = (await readAppliedTokens(page, ["--canvas"]))["--canvas"];
        return value === applied ? value : null;
      },
      { timeout: 8000 },
    ).catch(async () => (await readAppliedTokens(page, ["--canvas"]))["--canvas"]);
    return {
      ok:
        stored.projects[projectAId]?.canvas === null &&
        applied !== projectCanvasPaint &&
        onB === applied &&
        revertGone,
      detail: `--canvas=${applied} (was ${projectCanvasPaint}); inheriting Beta paints ${onB}; row=${JSON.stringify(stored.projects[projectAId])} revertGone=${revertGone}`,
    };
  });

  await attempt(23, "the user's own ghostty config is STILL byte-identical (#67)", async () => {
    // Re-asserted after two relaunches and a workspace scope: every one of those
    // is another chance to touch a file Volli must never touch.
    const after = await fs.readFile(userConfigPath, "utf8");
    return {
      ok: after === userConfigBefore,
      detail: after === userConfigBefore ? "unchanged" : "MUTATED — decision #67 violated",
    };
  });

  // ---- 9. `auto`, and the flip only main can see ---------------------------
  // Every check above pinned the mode explicitly, precisely so its table would
  // not depend on whose Mac ran the smoke. These two are about the mode nobody
  // pins, and they are the only ones that CAN'T assert a colour: what they
  // assert is that main and the window agree, whichever way the host is set.
  await attempt(24, "on `auto`, main's nativeTheme and the painted mode agree", async () => {
    // The disagreement this pins is what shipped. `auto` was resolved in the
    // renderer from `matchMedia("(prefers-color-scheme: dark)")`, which Chromium
    // answers from the root element's used `color-scheme` — stamped by this very
    // app — so it read back the mode already painted. Picking Auto after an
    // explicit light or dark therefore repainted nothing at all, whatever the
    // system said.
    settings = await openAppearanceSettings(page);
    await segment(settings, "appearance-mode", "auto").click();
    const prefersDark = await systemPrefersDark(app);
    const expected = prefersDark ? "dark" : "light";
    const mode = await waitUntil(
      `the window to resolve \`auto\` to ${expected}`,
      async () => {
        const now = await readMode(page);
        return now.classes.includes(expected) ? now : null;
      },
      { timeout: 8000 },
    ).catch(() => readMode(page));
    const query = await rendererMediaQuery(page);
    const stored = await storedTheme(page);
    return {
      ok:
        mode.classes.includes(expected) &&
        !mode.classes.includes(prefersDark ? "light" : "dark") &&
        mode.colorScheme === expected &&
        // `auto` is what is STORED; only its resolution moved. A window that
        // agreed with main by quietly persisting a resolved mode would be the
        // one bug this whole design exists to make unrepresentable.
        stored.appearance === "auto",
      detail: `nativeTheme.shouldUseDarkColors=${prefersDark} painted=${JSON.stringify(mode)} stored=${stored.appearance} · the renderer's own media query says ${query}`,
    };
  });

  await attempt(25, "a system flip repaints an `auto` window, with no reload", async () => {
    // `themeSource` is the documented way to move `shouldUseDarkColors` and it
    // fires `updated`, which is the exact event a user flipping System Settings
    // produces — so this exercises the real path end to end: main's listener,
    // the fan-out, the preload subscription, the store's change guard, a paint.
    const before = await readMode(page);
    const flipTo = before.classes.includes("dark") ? "light" : "dark";
    // A marker only a document load could clear. The claim is that the RUNNING
    // window repainted; a reload would satisfy every colour assertion below
    // while proving nothing about the live subscription.
    await page.evaluate(() => {
      window.volliNoReload = true;
    });
    const background = (await readAppliedTokens(page, ["--background"]))["--background"];

    await forceThemeSource(app, flipTo);
    const after = await waitUntil(
      `the window to repaint to ${flipTo}`,
      async () => {
        const now = await readMode(page);
        return now.classes.includes(flipTo) ? now : null;
      },
      { timeout: 8000 },
    ).catch(() => readMode(page));
    const repainted = (await readAppliedTokens(page, ["--background"]))["--background"];
    const sameDocument = await page.evaluate(() => window.volliNoReload === true);
    const stored = await storedTheme(page);

    // Back to the host's own answer, so nothing after this runs under a forced
    // system mode.
    await forceThemeSource(app, "system");

    return {
      ok:
        after.classes.includes(flipTo) &&
        after.colorScheme === flipTo &&
        // The class alone is not a repaint: the derived token set has to have
        // moved with it, or every surface keeps the other mode's colours.
        repainted !== background &&
        sameDocument &&
        stored.appearance === "auto",
      detail: `${JSON.stringify(before)} → ${JSON.stringify(after)}; --background ${background}→${repainted}; sameDocument=${sameDocument} stored=${stored.appearance}`,
    };
  });
} catch (error) {
  check("!", "smoke crashed", false, String(error?.stack ?? error));
} finally {
  await app.close().catch(() => {});
}

const exitCode = summarize();
await cleanup();
process.exit(exitCode);
