import type { Map as MlMap } from "maplibre-gl";

/**
 * Start with the map credits folded into their (i) button, so they never cover the controls.
 * MapLibre unfolds them once, whenever the first credited source arrives.
 */
export function foldAttribution(map: MlMap) {
  const fold = () => {
    const box = map.getContainer().querySelector(".maplibregl-ctrl-attrib.maplibregl-compact-show");
    if (!box) return;
    box.classList.remove("maplibregl-compact-show");
    map.off("sourcedata", later);
  };
  const later = () => setTimeout(fold, 0);
  map.on("sourcedata", later);
  later();
}
