// main/useDataDir.ts
// Points Electron's userData at our own folder (dataDir.ts), moving the old
// one over the first time. Imported first in index.ts, before anything asks
// for userData.

import { app } from "electron";
import { prepareDataDir } from "./dataDir";

app.setName("Sift");
// An explicit --user-data-dir (a test run with its own data) wins: nothing
// of the real folder is used or moved.
if (!app.commandLine.hasSwitch("user-data-dir")) try {
    const { dir, movedFrom } = prepareDataDir(app.getPath("appData"));
    if (movedFrom) console.log(`Moved the app's data from ${movedFrom} to ${dir}`);
    app.setPath("userData", dir);
} catch (err) {
    console.error("Couldn't set up the data folder, using Electron's own:", err);
}
