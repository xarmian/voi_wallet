const { withGradleProperties } = require('expo/config-plugins');

// Raise the size limit of AsyncStorage's database on Android from 6 MB to 20.
//
// The limit covers everything the app keeps there, for all accounts. Once it is
// reached, every write in the app fails. Chat history can hold only so much
// before that, and moving it to its new rows needs room for two copies. Android
// backs up an app only up to 25 MB, so this stays below that.
//
// AsyncStorage's android/config.gradle reads the property at build time.

const KEY = 'AsyncStorage_db_size_in_MB';
const SIZE = '20';

const withAsyncStorageSize = (config) =>
  withGradleProperties(config, (config) => {
    config.modResults = [
      ...config.modResults.filter(
        (item) => !(item.type === 'property' && item.key === KEY)
      ),
      { type: 'property', key: KEY, value: SIZE },
    ];
    return config;
  });

module.exports = withAsyncStorageSize;
