const { app } = require("electron");
const path = require("node:path");
const { workspace, profile, readManifest } = require("./profile.cjs");

readManifest();
app.setPath("userData", profile);
require(path.join(workspace, "out/main/index.js"));
