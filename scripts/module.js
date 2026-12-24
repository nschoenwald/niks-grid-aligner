import { DEFAULT_GRID_SIZE, DEFAULT_PREVIEW, DEFAULT_STORAGE_FOLDER, MIN_PREVIEW_OPACITY, MODULE_ID } from "./constants.js";
import GridAlignerApp from "./apps/grid-aligner.js";
import * as solver from "./solver.js";

/**
 * Open the Grid Aligner for a scene. An open window for the same scene is brought to the front.
 * @param {Scene} [scene]  Defaults to the scene on the canvas.
 * @param {object} [options]
 * @param {string} [options.level]  Id of the level to align. Defaults to the viewed one, or the first with an image.
 * @returns {GridAlignerApp|null}
 */
function openAligner(scene = canvas.scene, { level } = {}) {
  if ( !game.user.isGM ) return null;
  if ( !scene ) {
    ui.notifications.warn("NGA.Notify.NoScene", { localize: true });
    return null;
  }
  const open = [...foundry.applications.instances.values()]
    .find(app => (app instanceof GridAlignerApp) && (app.scene === scene));
  if ( open ) {
    open.bringToFront();
    if ( level ) open.showLevel(level);
    return open;
  }
  const app = new GridAlignerApp({ scene, level });
  app.render({ force: true });
  return app;
}

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, "defaultGridSize", {
    name: "NGA.Settings.DefaultGridSize.Name",
    hint: "NGA.Settings.DefaultGridSize.Hint",
    scope: "world",
    config: true,
    type: new foundry.data.fields.NumberField({
      required: true, nullable: false, integer: true, min: CONST.GRID_MIN_SIZE, initial: DEFAULT_GRID_SIZE
    }),
    default: DEFAULT_GRID_SIZE
  });

  game.settings.register(MODULE_ID, "saveLocation", {
    name: "NGA.Settings.SaveLocation.Name",
    hint: "NGA.Settings.SaveLocation.Hint",
    scope: "world",
    config: true,
    type: String,
    choices: {
      image: "NGA.Settings.SaveLocation.Image",
      storage: "NGA.Settings.SaveLocation.Storage"
    },
    default: "image"
  });

  game.settings.register(MODULE_ID, "storagePath", {
    name: "NGA.Settings.StoragePath.Name",
    hint: "NGA.Settings.StoragePath.Hint",
    scope: "world",
    config: true,
    type: String,
    filePicker: "folder",
    default: DEFAULT_STORAGE_FOLDER
  });

  // Chosen in the window itself, separately in each browser
  game.settings.register(MODULE_ID, "previewColor", {
    scope: "client",
    config: false,
    type: String,
    default: DEFAULT_PREVIEW.color
  });
  game.settings.register(MODULE_ID, "previewOpacity", {
    scope: "client",
    config: false,
    type: new foundry.data.fields.NumberField({
      required: true, nullable: false, integer: true, min: MIN_PREVIEW_OPACITY, max: 100, initial: DEFAULT_PREVIEW.opacity
    }),
    default: DEFAULT_PREVIEW.opacity
  });

  Hooks.on("getSceneContextOptions", addContextOption);
  Hooks.on("renderSceneConfig", addConfigButton);

  game.modules.get(MODULE_ID).api = { open: openAligner, solver };
});

/**
 * Scenes sidebar: right-click entry.
 * @param {Application} app
 * @param {ContextMenuEntry[]} options
 */
function addContextOption(app, options) {
  options.push({
    label: "NGA.App.Open",
    icon: "fa-solid fa-border-all",
    visible: li => {
      const scene = game.scenes.get(li.dataset.entryId);
      return game.user.isGM && !!scene?.levels.some(l => l.background?.src);
    },
    onClick: (event, li) => openAligner(game.scenes.get(li.dataset.entryId))
  });
}

/**
 * Scene Configuration: a button beside "Measure Grid" on the Grid tab.
 * @param {SceneConfig} app
 * @param {HTMLElement} element
 */
function addConfigButton(app, element) {
  if ( !game.user.isGM ) return;
  const gridTab = element.querySelector('.tab[data-tab="grid"]');
  const anchor = gridTab?.querySelector('[data-action="openGridConfig"]');
  if ( !anchor || gridTab.querySelector(".nga-open") ) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = `${anchor.className} nga-open`.trim();
  button.dataset.tooltip = "NGA.App.Open";
  button.setAttribute("aria-label", game.i18n.localize("NGA.App.Open"));
  button.innerHTML = '<i class="fa-solid fa-border-all" inert></i>';
  button.addEventListener("click", () => openAligner(app.document));
  anchor.after(button);
}
