# Changelog

All notable changes to Nik's Grid Aligner are documented in this file.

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
