/**
 * One request budget per signed-in ACCOUNT for everything that can tell whether
 * a handle exists: the exact lookup and setting one (which answers "taken").
 * It stops a handle list being guessed quickly; it is counted in memory per
 * instance, like the auth limits.
 */
export const HANDLE_THROTTLE_WINDOW_MS = 60 * 1000;
export const HANDLE_LIMIT_PER_WINDOW = 30;
