export const PORT = 3100;
/** Where the runner serves the app under test. */
export const BASE_URL = `http://localhost:${PORT}`;
/** And a stand-in for the push services of browsers, see fake-push.ts. */
export const PUSH_PORT = 3101;
export const PUSH_URL = `http://localhost:${PUSH_PORT}`;
/** One for OpenRouter, see fake-openrouter.ts, and the key it takes. */
export const OPENROUTER_PORT = 3102;
export const OPENROUTER_URL = `http://localhost:${OPENROUTER_PORT}`;
export const OPENROUTER_KEY = "test-key-for-the-fake-openrouter";
/** The same app without a key for OpenRouter. */
export const PORT_WITHOUT_KEY = 3103;
export const URL_WITHOUT_KEY = `http://localhost:${PORT_WITHOUT_KEY}`;
/** A stand-in for Frankfurter, see fake-rates.ts. */
export const RATES_PORT = 3104;
export const RATES_URL = `http://localhost:${RATES_PORT}`;
