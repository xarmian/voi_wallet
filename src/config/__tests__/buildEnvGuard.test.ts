import fs from 'fs';
import path from 'path';

type Env = Record<string, string | undefined>;

const { RELEASE_PROFILES, missingReleaseEnv, assertReleaseBuildEnv } =
  require('../../../buildEnvGuard') as {
    RELEASE_PROFILES: readonly string[];
    missingReleaseEnv: (env: Env) => string[];
    assertReleaseBuildEnv: (env: Env) => void;
  };

const completeEnv = {
  EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID: 'sentinel-project-123',
  EXPO_PUBLIC_SUPABASE_URL: 'sentinel-url-456',
  EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sentinel-anon-789',
  EXPO_PUBLIC_DEFLEX_API_KEY: 'sentinel-deflex-012',
};
const requiredNames = Object.keys(completeEnv);

describe('release build environment', () => {
  describe.each(['preview', 'production'])('%s', (profile) => {
    it.each(requiredNames)('reports a missing %s and the profile', (name) => {
      const env: Env = { ...completeEnv, EAS_BUILD_PROFILE: profile };
      delete env[name];
      const check = () => assertReleaseBuildEnv(env);
      expect(check).toThrow(name);
      expect(check).toThrow(profile);
    });

    it('accepts a complete environment', () => {
      const env = { ...completeEnv, EAS_BUILD_PROFILE: profile };
      expect(missingReleaseEnv(env)).toEqual([]);
      expect(() => assertReleaseBuildEnv(env)).not.toThrow();
    });
  });

  it('reports all missing names in declaration order', () => {
    expect(missingReleaseEnv({})).toEqual(requiredNames);
  });

  it('explains how to fix the build without exposing values', () => {
    const env: Env = { ...completeEnv, EAS_BUILD_PROFILE: 'preview' };
    delete env.EXPO_PUBLIC_SUPABASE_URL;
    const check = () => assertReleaseBuildEnv(env);
    expect(check).toThrow('EXPO_PUBLIC_SUPABASE_URL');
    expect(check).toThrow('EAS');
    expect(check).toThrow('--local');
    for (const value of Object.values(completeEnv)) {
      expect(check).not.toThrow(value);
    }
  });

  it.each(['', '   '])('treats %p as missing', (value) => {
    const env = { ...completeEnv, EXPO_PUBLIC_DEFLEX_API_KEY: value };
    expect(missingReleaseEnv(env)).toEqual(['EXPO_PUBLIC_DEFLEX_API_KEY']);
  });

  it('accepts the WalletConnect fallback alone', () => {
    const env: Env = { ...completeEnv, EAS_BUILD_PROFILE: 'production' };
    delete env.EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID;
    env.WALLETCONNECT_PROJECT_ID = 'sentinel-fallback-345';
    expect(() => assertReleaseBuildEnv(env)).not.toThrow();
  });

  it.each([undefined, 'development', 'development-simulator', 'other'])(
    'skips validation for profile %p',
    (profile) => {
      expect(() =>
        assertReleaseBuildEnv({ EAS_BUILD_PROFILE: profile })
      ).not.toThrow();
    }
  );

  it('covers every non-development client build in eas.json', () => {
    const file = path.resolve(__dirname, '../../../eas.json');
    const { build } = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      build: Record<string, { developmentClient?: boolean }>;
    };
    for (const [profile, config] of Object.entries(build)) {
      if (config.developmentClient === true) {
        expect(RELEASE_PROFILES).not.toContain(profile);
      } else {
        expect(RELEASE_PROFILES).toContain(profile);
      }
    }
  });
});

describe('app.config.js', () => {
  const keys = [
    'EAS_BUILD_PROFILE',
    ...requiredNames,
    'WALLETCONNECT_PROJECT_ID',
  ];
  const saved: Env = {};

  beforeEach(() => {
    for (const key of keys) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    process.env.EAS_BUILD_PROFILE = 'production';
  });

  afterEach(() => {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  function loadConfig() {
    jest.isolateModules(() => {
      require('../../../app.config.js');
    });
  }

  it('rejects production without the required variables', () => {
    expect(loadConfig).toThrow('production');
  });

  it('loads production with all required variables', () => {
    Object.assign(process.env, completeEnv);
    expect(loadConfig).not.toThrow();
  });
});
