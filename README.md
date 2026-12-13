# Nik's Grid Aligner

[![Foundry VTT](https://img.shields.io/badge/Foundry%20VTT-V14-orange.svg)](https://foundryvtt.com)
[![Systems](https://img.shields.io/badge/Systems-Any-blue.svg)](https://foundryvtt.com/packages/systems)
[![Latest Release](https://img.shields.io/github/v/release/nschoenwald/niks-grid-aligner?color=purple)](https://github.com/nschoenwald/niks-grid-aligner/releases/latest)
[![Latest Downloads](https://img.shields.io/github/downloads/nschoenwald/niks-grid-aligner/latest/module.zip?label=latest%20downloads)](https://github.com/nschoenwald/niks-grid-aligner/releases/latest)
[![Total Downloads](https://img.shields.io/github/downloads/nschoenwald/niks-grid-aligner/module.zip?label=total%20downloads)](https://github.com/nschoenwald/niks-grid-aligner/releases)

Line up any battlemap with Foundry's grid: mark a few squares, choose a grid size, and apply. Works with **any game system** in **Foundry VTT v14**.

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
- **Four clicks**: Click the corners of a block of squares in any order and enter its columns and rows. Corners snap to the nearest grid crossing, and a magnifier helps you check them.
- **Automatic measuring**: The module learns how the map draws its grid, measures the lines across the map, and ignores walls and other art.
- **Live preview**: The future grid is drawn over the map before anything is saved.
- **The lightest fix that works**:
  - **Fractional or stretched squares** only change the scene's size and grid offset. The image stays as it is.
  - **Rotated, sheared or perspective grids** get a straightened WebP copy. The original file is never changed.
- **Choose it yourself**: The **Fix** setting can force scene settings or straightening.
- **Calibrate again or revert**: The scene remembers the original image and your corners. **Revert** restores the size, grid, offset and background from before the first alignment.

---

## ⚙️ For GMs

- **Square grids only.** Hex grids aren't supported.
- **Placed content**: With a scene settings fix, Foundry moves walls, tokens and other placed objects along with the scene, after asking you. Straightening only works on scenes without placed content.
- **Other images**: Straightening is unavailable when the scene has a foreground, a fog overlay, or levels with a different background, because they wouldn't match the new image.
- **Animated maps** can use the scene settings fix, but can't be straightened.
- **Images on another host**: If the host blocks pixel access, you can still align from your clicks, but measuring and straightening aren't available.
- **Where straightened images go** (module settings): next to the original as `<name>-aligned-<number>.webp`, or in a storage folder (`assets/niks-grid-aligner` by default). When the original's folder can't be written to, such as Foundry's own folders, a system or module folder, or another website, the storage folder is used. If the upload fails, the image is downloaded instead and the scene stays unchanged.
- **Very large maps**: The output is limited by your graphics card and by WebP (16,383 px per side). Choose a smaller target size if the module says the image is too large.

---

## 🧑‍💻 For Module Developers

- **API** on `game.modules.get("niks-grid-aligner").api` after `init`:
  - `open(scene)`: open the Grid Aligner for a scene (GM only). Defaults to the viewed scene.
  - `solver`: the grid maths (fitting, refinement and result calculations). It has no Foundry dependencies.
- The calibration is stored in the scene flag `niks-grid-aligner.calibration`.

---

## 🌐 Languages

🇬🇧 English · 🇩🇪 Deutsch

---

## License

MIT
