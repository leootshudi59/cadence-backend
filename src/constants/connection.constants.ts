/**
 * Asking someone to connect is limited per signed-in ACCOUNT to this many
 * requests a day, counting every attempt (an unknown handle costs one too:
 * the answer tells whether a handle exists). It is a separate budget from the
 * per-minute one of the handle lookup, and is kept in memory per instance, so a
 * restart resets it. It also bounds how often one person can ask another again
 * after a decline.
 */
export const CONNECTION_REQUEST_WINDOW_MS = 24 * 60 * 60 * 1000;
export const CONNECTION_REQUEST_LIMIT_PER_WINDOW = 30;
