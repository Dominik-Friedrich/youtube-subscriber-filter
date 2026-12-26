"use strict";
/* Copies the version from package.json to manifest.json. Run by `npm version`. */
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const file = path.join(root, "manifest.json");
const manifest = fs.readFileSync(file, "utf8");
fs.writeFileSync(file, manifest.replace(/("version":\s*")[^"]*/, `$1${version}`));
