/**
 * EAS sets EAS_BUILD_PROFILE only inside cloud and --local build jobs.
 * The CLI also evaluates app.config.js on the host before loading .env or
 * the profile's environment. Checking the profile keeps that step, local
 * development, tests, and CI unaffected while release builds fail early.
 */
const RELEASE_PROFILES = Object.freeze(['preview', 'production']);
const REQUIRED_RELEASE_ENV = Object.freeze([
  {
    name: 'EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID',
    anyOf: ['EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID', 'WALLETCONNECT_PROJECT_ID'],
  },
  {
    name: 'EXPO_PUBLIC_SUPABASE_URL',
    anyOf: ['EXPO_PUBLIC_SUPABASE_URL'],
  },
  {
    name: 'EXPO_PUBLIC_SUPABASE_ANON_KEY',
    anyOf: ['EXPO_PUBLIC_SUPABASE_ANON_KEY'],
  },
  {
    name: 'EXPO_PUBLIC_DEFLEX_API_KEY',
    anyOf: ['EXPO_PUBLIC_DEFLEX_API_KEY'],
  },
]);

function missingReleaseEnv(env = process.env) {
  return REQUIRED_RELEASE_ENV.filter(
    ({ anyOf }) => !anyOf.some((key) => env[key]?.trim())
  ).map(({ name }) => name);
}

function assertReleaseBuildEnv(env = process.env) {
  const profile = env.EAS_BUILD_PROFILE;
  if (!RELEASE_PROFILES.includes(profile)) return;

  const missing = missingReleaseEnv(env);
  if (!missing.length) return;

  throw new Error(
    `Missing environment variables for the ${profile} build: ${missing.join(', ')}. ` +
      "Set them in the EAS project's environment variables for that environment " +
      'or export them in the shell for a --local build.'
  );
}

module.exports = {
  RELEASE_PROFILES,
  REQUIRED_RELEASE_ENV,
  missingReleaseEnv,
  assertReleaseBuildEnv,
};
