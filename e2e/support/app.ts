export const PORT = 3100;
/** Where the runner serves the app under test. */
export const BASE_URL = `http://localhost:${PORT}`;
/** And a stand-in for the push services of browsers, see fake-push.ts. */
export const PUSH_PORT = 3101;
export const PUSH_URL = `http://localhost:${PUSH_PORT}`;
