module.exports = {
  preset: '@react-native/jest-preset',
  // Only *.test.ts files are suites; the rest of __tests__ holds shared fixtures.
  testMatch: ['**/__tests__/**/*.test.ts'],
  // @noble, @scure, micro-eth-signer and micro-packed ship ESM, which the
  // default patterns would leave untransformed. Metro handles ESM on its own.
  transformIgnorePatterns: [
    'node_modules/(?!(?:@react-native|react-native|@noble|@scure)/|micro-eth-signer/|micro-packed/)',
  ],
};
