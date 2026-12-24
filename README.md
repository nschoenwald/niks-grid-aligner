# Nik's Grid Aligner

[![Foundry VTT](https://img.shields.io/badge/Foundry%20VTT-V14-orange.svg)](https://foundryvtt.com)
[![Systems](https://img.shields.io/badge/Systems-Any-blue.svg)](https://foundryvtt.com/packages/systems)
[![Latest Release](https://img.shields.io/github/v/release/nschoenwald/niks-grid-aligner?color=purple)](https://github.com/nschoenwald/niks-grid-aligner/releases/latest)
[![Latest Downloads](https://img.shields.io/github/downloads/nschoenwald/niks-grid-aligner/latest/module.zip?label=latest%20downloads)](https://github.com/nschoenwald/niks-grid-aligner/releases/latest)
[![Total Downloads](https://img.shields.io/github/downloads/nschoenwald/niks-grid-aligner/module.zip?label=total%20downloads)](https://github.com/nschoenwald/niks-grid-aligner/releases)

Line up any battlemap with Foundry's grid: mark a few squares, choose a grid size, and apply. Works with **any game system** in **Foundry VTT v14** (14.371 or newer).

---

## 📦 Installation

This module isn't in Foundry's package browser. To install it, open **Add-on Modules** on Foundry's setup screen, click **Install Module**, paste this URL into **Manifest URL** and click **Install**:

```
https://github.com/nschoenwald/niks-grid-aligner/releases/latest/download/module.json
```

---

## ✨ Features

- **Where to find it** (GM only): right-click a scene in the Scenes sidebar and choose **Grid Aligner**, or use the button next to the grid type on the **Grid** tab of Scene Configuration. It never opens on its own.
- **Any target grid size**: Enter the size you want, 100 by default. Square sizes like 34.36 px stop being a problem.
- **Four clicks**: Click the corners of a block of squares in any order. The module counts the columns and rows between them, and you can correct the numbers. Corners snap to the nearest grid crossing, and a magnifier helps you check them.
- **Easy to adjust**: Drag a corner, or move the last one with the arrow keys (1 px, or 10 px with Shift). Undo changes with the button or Ctrl+Z.
- **Automatic measuring**: The module learns how the map draws its grid, measures the lines across the map, and ignores walls and other art. If the lines aren't clear enough, it uses your clicks and tells you.
- **Live preview**: The future grid is drawn over the map before anything is saved. Its color and opacity can be changed under **Preview Grid**, and are remembered in your browser.
- **The lightest fix that works**:
  - **Fractional or stretched squares** only change the scene's size and grid offset. The image stays as it is.
  - **Rotated, sheared or perspective grids** get a straightened WebP copy. The original file is never changed.
- **Choose it yourself**: The **Fix** setting can force scene settings or straightening.
- **Scenes with several levels**: Choose the level to align, and whether the result applies to the whole scene or only to that level.
- **Calibrate again or revert**: The scene remembers the original image and your corners. **Revert** restores the size, grid, offset and background from before the first alignment, as long as the background wasn't replaced since.

---

## ⚙️ For GMs

- **Square grids only.** Hex grids aren't supported.
- **Placed content**: Walls, tokens, lights, sounds, notes, tiles, drawings and regions move with the map, after asking you. This works for scene settings fixes, straightening and **Revert**.
  - Walls, polygons and positions follow the image exactly. Tiles, simple drawings and text can only be moved, turned and resized, so check them after straightening a tilted map.
  - Tokens keep their size in squares. If they stood on the grid, they snap to the nearest square of the new one.
  - Reverting can leave content a pixel or two off, and tokens may end up on a neighboring square.
  - Positions that other modules store in their own data don't move. Fog that players already explored doesn't either, so reset it if it no longer fits.
  - Scenes straightened with version 14.0 can't move their content, because the module didn't save how the image was changed.
- **Levels**: With several background images, the window starts with the level you're viewing. Align one level first with **Whole scene**, which sets the scene's size and grid. Then align the others with **Only this level**, which places their image on that grid and leaves everything else alone.
  - The level's image goes to the nearest matching squares. To move it by whole squares, change its offset in the level's settings.
  - Placed content that is only on this level moves with its image. Content on several levels stays.
  - **Whole scene** stretches the other levels' images along with the scene. Levels that share the same image are aligned together.
  - **Revert** undoes the chosen level's own alignment first, or else the whole scene's. If you apply **Whole scene** from a second level, a first level that was straightened keeps its own alignment, so revert that level separately.
- **Foregrounds and fog overlays**: A level that has one can't be straightened, because it wouldn't match the new image.
- **Animated maps** can use the scene settings fix, but can't be straightened.
- **Images on another host**: If the host blocks pixel access, you can still align from your clicks, but measuring and straightening aren't available.
- **Where straightened images go** (module settings): next to the original as `<name>-aligned-<number>.webp`, or in a storage folder (`assets/niks-grid-aligner` by default). When the original's folder can't be written to, such as Foundry's own folders, a system or module folder, or another website, the storage folder is used. If the upload fails, the image is downloaded instead and the scene stays unchanged.
- **Very large maps**: The output is limited by your graphics card and by WebP (16,383 px per side). Choose a smaller target size if the module says the image is too large.

---

## 🧑‍💻 For Module Developers

- **API** on `game.modules.get("niks-grid-aligner").api` after `init`:
  - `open(scene, { level })`: open the Grid Aligner for a scene (GM only). Defaults to the viewed scene. `level` is the id of the level to align and optional.
  - `solver`: the grid maths (counting squares, fitting, refinement and result calculations). It has no Foundry dependencies.
- Tests for the solver and for moving content: `node --test "tests/*.test.mjs"` (Node 22.7 or newer).
- The calibration is stored in the flag `niks-grid-aligner.calibration` of the scene, or of the level when only that level was aligned.

---

## 🌐 Languages

🇬🇧 English · 🇩🇪 Deutsch

---

## License

MIT
