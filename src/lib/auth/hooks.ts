/**
 * Authentication hooks disabled for namdv-trans (no login/logout).
 * Returns a static signed-out state without calling remote auth endpoints.
 */

const NOOP_REFETCH = async () => ({ data: null, error: null });
const NOOP_GET_TOKEN = async (): Promise<string | null> => null;

export function useAuth() {
  return {
    isLoaded: true,
    isSignedIn: false,
    userId: undefined as string | undefined,
    sessionId: undefined as string | undefined,
    getToken: NOOP_GET_TOKEN,
    error: null,
  };
}

export function useUser() {
  return {
    isLoaded: true,
    user: null as {
      id: string;
      email: string;
      name?: string | null;
      image?: string | null;
      emailVerified?: boolean;
      createdAt?: Date;
      updatedAt?: Date;
    } | null,
    refetch: NOOP_REFETCH,
  };
}

export function useSession() {
  return {
    data: null,
    isPending: false,
    error: null,
    refetch: NOOP_REFETCH,
  };
}
