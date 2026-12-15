![Voi Wallet Logo](assets/voi_wallet_logo_crop.png)

# Voi Wallet

Voi Wallet is an open-source, non-custodial mobile wallet for Algorand and Voi. You can use the same address on both networks and switch between them in the app.

**Version 0.3.1** · [App Store](https://apps.apple.com/us/app/voi-wallet/id6752960399) · [Google Play](https://play.google.com/store/apps/details?id=com.voinetwork.wallet) · [getvoi.app](https://getvoi.app)

## 🌟 Features

| MainNet feature | Voi | Algorand |
| --- | :---: | :---: |
| Create or recover accounts, or import with a 25-word phrase | ✓ | ✓ |
| Manage multiple accounts and watch accounts | ✓ | ✓ |
| Connect a Ledger over Bluetooth | ✓ | ✓ |
| Sign with an air-gapped device using QR codes | ✓ | ✓ |
| Rekey an account | ✓ | ✓ |
| Connect to dApps with WalletConnect v2 | ✓ | ✓ |
| Opt in to, send, and receive Algorand Standard Assets (ASAs) | ✓ | ✓ |
| View transaction history | ✓ | ✓ |
| Make and request payments with ARC-90 URIs and QR codes | ✓ | ✓ |
| Unlock with a PIN or biometrics | ✓ | ✓ |
| Show a combined fiat total across networks (optional) | ✓ | ✓ |
| Create and restore encrypted backups | ✓ | ✓ |
| Post-quantum (Falcon) accounts | ✓ | ✓ |
| Swaps (experimental) | Snowball | Deflex |
| Réti staking pools (experimental) | — | ✓ |
| WalletConnect v1 for legacy dApps | — | ✓ |
| ARC-200 tokens, including claimable tokens | ✓ | — |
| ARC-72 NFTs and NFT-based themes | ✓ | — |
| enVoi names | ✓ | — |
| Encrypted on-chain messaging (experimental) | ✓ | — |
| Discover | ✓ | — |

- With **air-gapped signing**, an offline device signs the transaction.
- On either network, you can **rekey** an account to another account you own, a Ledger, an air-gapped signer, or its post-quantum key.
- A **post-quantum account** signs with a Falcon key made from the same recovery phrase. Each transaction costs at least 3x the network minimum fee, and swaps, claims and the air-gapped signer don't work for it yet. Many dApps don't support post-quantum accounts yet, and wallets without post-quantum support show the account as rekeyed.
- **Experimental** features (swaps, encrypted messaging and Réti staking) are off by default. Turn them on in **Settings > Experimental Features**.

## 🔒 Security

- Private keys and recovery phrases stay on your device in secure storage (Expo SecureStore) and are never transmitted.
- The app unlocks with a PIN or passphrase, with optional biometrics (Face ID, Touch ID or fingerprint).
- Signing a transaction requires authentication.

## 🚀 Getting Started

### Prerequisites

- Node.js 22 and npm (CI builds with Node.js 22)
- Xcode and the iOS Simulator on macOS, or Android Studio and the Android Emulator

### Installation

```bash
git clone https://github.com/xarmian/voi_wallet.git
cd voi_wallet
npm install
```

### Environment Variables

Before running or building the app, set the React Native fetch flag required by Metro and supply your WalletConnect v2 project ID, either exported in your shell or in a `.env` file (see `.env.example`).

```bash
export EXPO_PUBLIC_USE_RN_FETCH=1
export EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID=your_project_id
```

For EAS builds, set `EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID` or `WALLETCONNECT_PROJECT_ID` in the [EAS environment](https://docs.expo.dev/eas/environment-variables/manage/) for your build. The build profiles already set the fetch flag on the server. Keep it exported locally so EAS can load Metro during build preparation.

### Running the App

Build and install the development app for your platform. For Android, place `google-services-dev.json` in the project root first.

```bash
# iOS
APP_VARIANT=development npm run ios

# Android
APP_VARIANT=development npm run android
```

Once the development app is installed, run `npm start` to restart the development server. To start the web server, run `npm run web`.

## 🏗️ Building

Use the EAS CLI with the profiles in `eas.json`. It is not a project dependency: install it with `npm install -g eas-cli`, or run each command as `npx eas-cli ...`. For Android builds, set `GOOGLE_SERVICES_DEV_JSON_BASE64` for development or `GOOGLE_SERVICES_JSON_BASE64` for preview and production in the EAS environment.

### Development Builds

```bash
# Expo development client for Android or iOS devices
eas build --platform android --profile development
eas build --platform ios --profile development

# iOS Simulator
eas build --platform ios --profile development-simulator
```

### Preview Builds

```bash
# Build for Android (APK)
eas build --platform android --profile preview

# Build for iOS (IPA)
eas build --platform ios --profile preview

# Build for both platforms
eas build --platform all --profile preview
```

### Production Builds

```bash
# Android (AAB for Play Store)
eas build --platform android --profile production

# iOS (IPA for App Store)
eas build --platform ios --profile production
```

## 🛠️ Development

### Code Quality

```bash
# Lint TypeScript code (fails if warnings exceed the committed baseline)
npm run lint

# Auto-fix linting issues
npm run lint:fix

# Regenerate the lint baseline after clearing warnings
# (then lower --max-warnings in package.json to match — see CONTRIBUTING.md)
npm run lint:baseline

# Format code with Prettier
npm run format

# Type check
npm run typecheck
```

### Project Structure

```
voi_wallet/
├── src/
│   ├── components/     # Reusable UI components
│   ├── screens/        # Screen components
│   ├── navigation/     # Navigation configuration
│   ├── services/       # Business logic and API integrations
│   ├── store/          # Zustand state management
│   ├── contexts/       # React contexts
│   ├── hooks/          # Custom React hooks
│   ├── utils/          # Utility functions
│   ├── types/          # TypeScript type definitions
│   └── config/         # App configuration
├── assets/             # Images, fonts, and other static assets
├── index.ts            # Application entry point
├── App.tsx             # Root component
└── app.config.js       # Expo configuration
```

## 🤝 Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for contribution guidelines.

### Development Guidelines

- Follow TypeScript best practices
- Maintain 2-space indentation
- Run `npm run lint` and `npm run typecheck` before committing
- Use conventional commit messages (feat, fix, chore, etc.)
- Keep PRs focused and under 300 LOC when possible

## 📚 Technology Stack

- React Native, Expo, and TypeScript
- Zustand for state management, React Navigation for routing, and React Native StyleSheet for styling
- `algosdk` for Algorand and Voi, `@ledgerhq` packages for Ledger, and WalletConnect for dApps

## 🌐 Networks Supported

**Voi MainNet** and **Algorand MainNet** are both available by default.

- To use **Algorand TestNet**, turn on **Show test networks**.
- You can add up to **five custom networks**. They offer basic accounts and transfers only: none of the network-specific features above (ARC-200, NFTs, names, swaps, staking, messaging, Discover, pricing), and no WalletConnect.

## 📖 Documentation

- [Gotcha Guide](GOTCHA.md) - Common pitfalls and best practices
- [Contributing Guidelines](CONTRIBUTING.md) - How to contribute to this project

## 📄 License

Voi Wallet is available under the [MIT License](LICENSE).

## 🔗 Links

- [Voi Wallet](https://getvoi.app)
- [Algorand Developer Portal](https://dev.algorand.co/)
- [Voi Network](https://voi.network)
- [Expo Documentation](https://docs.expo.dev)
- [WalletConnect](https://walletconnect.com)

## 💬 Support

For issues, questions, or contributions, please open an issue on GitHub.

---

Built with ❤️ for the Algorand and Voi communities.
