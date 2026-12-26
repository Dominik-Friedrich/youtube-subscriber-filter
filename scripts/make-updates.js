"use strict";
/*
 * Writes the update manifest Firefox reads to find new versions.
 * Usage: node scripts/make-updates.js <signed.xpi> <download URL> <output.json>
 */
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const manifest = require("../manifest.json");

const [xpi, link, output] = process.argv.slice(2);
if (!output) throw new Error("usage: make-updates.js <signed.xpi> <download URL> <output.json>");

const { id, strict_min_version } = manifest.browser_specific_settings.gecko;
const update = {
  version: manifest.version,
  update_link: link,
  update_hash: "sha256:" + createHash("sha256").update(fs.readFileSync(xpi)).digest("hex"),
  applications: { gecko: { strict_min_version } },
};
fs.writeFileSync(output, JSON.stringify({ addons: { [id]: { updates: [update] } } }, null, 2) + "\n");
