// transceivers/images.js — representative product images.
//
// The images are our own renders, one per product, stored with the storefront
// (ixitek-frontend/public/images/transceivers). They show the form factor,
// connector and heatsink of the product, not a photograph of the unit. An
// image registered for a product in product_images always takes its place.
const FILES = new Set(require("./images.json"));
const { slugify } = require("./parse.js");

const BASE = "/images/transceivers";

/** File name for a product, or null. `specs` are its confirmed values by attribute code. */
function fileFor(sourceKey, specs = {}) {
  const own = slugify(sourceKey);
  if (FILES.has(own)) return own;
  // Products without their own image: an unlabelled module, only when form factor, heatsink and connector all match.
  if (/^OSFP/.test(specs.form_factor || "") && /^IHS \(/.test(specs.heatsink || "")) {
    if (/^2x MPO-12/.test(specs.connector || "")) return "osfp-finned-2x-mpo";
    if (/^2x LC/.test(specs.connector || "")) return "osfp-finned-2x-lc";
  }
  return null;
}

function representativeImage(sourceKey, name, specs) {
  const file = fileFor(sourceKey, specs);
  if (!file) return null;
  return { id: null, url: `${BASE}/${file}.webp`, srcSet: `${BASE}/${file}-560.webp 560w, ${BASE}/${file}.webp 1120w`, alt: `${name}, representative image`, width: 1120, height: 630, representative: true };
}

module.exports = { representativeImage, FILES };
