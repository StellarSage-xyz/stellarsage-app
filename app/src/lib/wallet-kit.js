// The Stellar wallets kit (large). Only ever loaded with import().
import { Buffer } from 'buffer';
import { StellarWalletsKit } from '@creit.tech/stellar-wallets-kit/sdk';
import { defaultModules } from '@creit.tech/stellar-wallets-kit/modules/utils';
import { HotWalletModule } from '@creit.tech/stellar-wallets-kit/modules/hotwallet';
import { Networks, SwkAppDarkTheme } from '@creit.tech/stellar-wallets-kit/types';

// HOT Wallet's SDK calls the global Buffer at runtime (kit docs: needs `global` + `Buffer` polyfills).
globalThis.Buffer ??= Buffer;

const modules = [...defaultModules(), new HotWalletModule()];
StellarWalletsKit.init({ modules, network: Networks.TESTNET, theme: SwkAppDarkTheme });

export async function pick() {
  const { address } = await StellarWalletsKit.authModal();
  return { address, id: StellarWalletsKit.selectedModule.productId, name: StellarWalletsKit.selectedModule.productName };
}

export async function sign({ id, address }, xdr, networkPassphrase) {
  const mod = modules.find((m) => m.productId === id);
  if (!mod || !(await mod.isAvailable().catch(() => false))) {
    throw Object.assign(new Error('We can’t find your wallet any more. Connect it again to continue.'), { code: 'wallet_missing' });
  }
  StellarWalletsKit.setWallet(id);
  const { signedTxXdr } = await StellarWalletsKit.signTransaction(xdr, { networkPassphrase, address });
  return signedTxXdr;
}
