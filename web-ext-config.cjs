/* Options for `web-ext`, shared by the lint, build and sign scripts in package.json. */
module.exports = {
  ignoreFiles: [
    "package.json",
    "package-lock.json",
    "scripts",
    "scripts/**",
    "tests",
    "tests/**",
    "README.md",
    "AGENTS.md",
    "web-ext-config.cjs",
  ],
  build: { overwriteDest: true },
  lint: { selfHosted: true },
  sign: { channel: "unlisted" },
};
