/**
 * Auth client stub for namdv-trans (login/logout disabled).
 * Avoids initializing better-auth at module load time, which throws
 * BetterAuthError in chrome-extension:// origins when baseURL is empty.
 */

const DISABLED_RESULT = async () => ({
  data: null,
  error: { message: 'Authentication is disabled in namdv-trans.' },
});

const NOOP_REFETCH = async () => ({ data: null, error: null });

export function useSession() {
  return {
    data: null,
    isPending: false,
    error: null,
    refetch: NOOP_REFETCH,
  };
}

export const signIn = {
  email: DISABLED_RESULT,
  social: DISABLED_RESULT,
};

export const signUp = {
  email: DISABLED_RESULT,
};

export const signOut = DISABLED_RESULT;

export const authClient: any = {
  useSession,
  signIn,
  signUp,
  signOut,
  forgetPassword: DISABLED_RESULT,
  resetPassword: DISABLED_RESULT,
  emailOtp: {
    sendVerificationOtp: DISABLED_RESULT,
    verifyEmail: DISABLED_RESULT,
    resetPassword: DISABLED_RESULT,
  },
  oneTimeToken: {
    generate: DISABLED_RESULT,
    verify: DISABLED_RESULT,
  },
};
