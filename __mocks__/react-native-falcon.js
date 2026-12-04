// Jest mock for @algorandfoundation/react-native-falcon.
//
// The real package is a native Nitro module: at load it creates the "Falcon"
// hybrid object, which the node/jest runtime cannot provide. This mock exposes
// the same API (the canary's FalconApi: falcon1024.generateKey /
// signCompressed / verifyCompressed, the size constants and the error classes)
// on top of @algorandfoundation/falcon-wasm, the WASM build of the same
// deterministic Falcon C code, so jest results are byte-exact with the device.
//
// falcon-wasm's CommonJS entry embeds its binary and instantiates it
// synchronously, so the API is ready at require time and needs no setup file.
// falcon1024 is a fresh object per module registry, so suites can jest.spyOn
// its methods; falconKeys.ts calls them through the object at call time.
const wasm = require('@algorandfoundation/falcon-wasm');

module.exports = {
  falcon1024: {
    generateKey: (seed) => wasm.falcon1024.generateKey(seed),
    signCompressed: (privateKey, message) =>
      wasm.falcon1024.signCompressed(privateKey, message),
    verifyCompressed: (publicKey, signature, message) =>
      wasm.falcon1024.verifyCompressed(publicKey, signature, message),
  },
  FALCON_DET1024_PUBKEY_SIZE: wasm.FALCON_DET1024_PUBKEY_SIZE,
  FALCON_DET1024_PRIVKEY_SIZE: wasm.FALCON_DET1024_PRIVKEY_SIZE,
  FALCON_DET1024_SIG_COMPRESSED_MAXSIZE:
    wasm.FALCON_DET1024_SIG_COMPRESSED_MAXSIZE,
  KeygenError: wasm.KeygenError,
  SigningError: wasm.SigningError,
  VerificationError: wasm.VerificationError,
};
