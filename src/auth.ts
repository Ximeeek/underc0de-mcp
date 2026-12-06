import { ForumError } from './errors.js';

/** Return null while a challenge-page navigation is still settling. */
export async function readAuthStatus<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof ForumError && error.code === 'NAVIGATION_IN_PROGRESS') return null;
    throw error;
  }
}
