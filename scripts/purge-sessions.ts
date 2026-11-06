import { sessionStore } from "../src/lib/sessions";

sessionStore.purgeExpired().then(
  () => { console.log("Expired chat sessions removed."); },
  () => { console.error("Session cleanup failed. Check the .data directory permissions."); process.exitCode = 1; },
);
