# Changelog

All notable changes to Nik's Grid Aligner are documented in this file.

## [14.1.0] - 2026-12-24
### Added
- **Straighten scenes with walls and tokens**: Everything placed on the map now moves with the straightened image: walls, tokens, lights, sounds, notes, tiles, drawings and regions. Reverting moves it back. Tokens that stood on the grid stand on it again. Tiles, simple drawings and text can't be skewed, so check them after straightening a tilted map.
- **Scenes with several levels**: Choose which level's image to align. Apply the result to the whole scene, or fit only that level's image to the grid the scene already has. Each level can be reverted on its own.
- **Counts the squares for you**: After the fourth corner, the module fills in how many columns and rows you marked. If you enter a different number yourself, yours is kept and the module warns you.
- **Undo and fine-tuning**: Undo corner changes with the new button or Ctrl+Z. Arrow keys move the last corner by 1 px, or by 10 px with Shift.
- **Preview grid color and opacity**: Pick what stands out best on your map. Your choice is remembered in your browser, and a button resets it.
- **Follows the scene**: An open Grid Aligner window notices new backgrounds and added or removed content right away.
### Changed
- **More reliable measuring**: Faint, dotted or partly hidden grids are recognized far more often, and wrong fits are much rarer. When the lines aren't clear enough, the module uses your clicks and says so.
- **Better straightened images**: Colors match the original on maps with a color profile, and maps with strong perspective look cleaner.
- **Faster measuring**: Grid lines are measured in about half a second or less, also on large maps with small squares, where it could take several seconds.
- **Smoother view**: Moving the mouse, zooming and panning take less work on large maps.
- **Foundry 14.371**: This is now the minimum version.
### Fixed
- **Straightened scenes**: Switching a straightened scene to a scene settings fix brings back the original image, so image, grid and placed content match. If the scene has other images that wouldn't match, the module tells you.
- **All or nothing**: If saving a change fails, or another module blocks a part of it, the scene keeps its old background and settings.
- **Revert** no longer brings back an old map after you chose a new background. It also warns you if placed content can't follow.
- **Settings are locked while applying**, so a late change can't end up in the result.
- **Misplaced corners**: Corners that don't form a usable block, or a grid that can't cover the map, are now reported instead of slowing down the browser or giving a wrong result.
- **Placed content** no longer shifts away from a background with its own offset, scale or rotation.
- **Images that are too large** now get a message that says whether the map or the target grid size is the problem.
- **Scene thumbnail and initial view** follow the aligned map.
- **Tidier window**: Labels sit beside their fields, like in Foundry's other windows, and the result labels are easier to read in light mode.
- **Animated maps** no longer stay in memory after closing the window.

## [14.0.1] - 2026-11-30
### Changed
- **Foundry 14.371**: Verified with Foundry 14.371. Nothing else changes.

## [14.0.0] - 2026-11-23
### Added
- **Grid Aligner**: Line up any battlemap with Foundry's grid. Click four corners of a block of squares, enter its size and your target grid size (100 by default), check the live preview, and apply.
- **Automatic measuring**: Corners snap to the grid, and the module measures the grid lines across the map while ignoring walls and other art.
- **Scene settings fix**: Fractional and stretched squares are fixed through the scene's size and grid offset, without changing the image.
- **Straightening**: Rotated, sheared and perspective grids get a straightened WebP copy, saved next to the original or in a storage folder. The original file is never changed.
- **Calibrate again or revert**: Scenes remember the original image and your corners, and can go back to how they were.
