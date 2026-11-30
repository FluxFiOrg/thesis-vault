import React, { createElement as h, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { PrivyProvider, usePrivy, useWallets } from "@privy-io/react-auth";
import { arbitrumSepolia } from "viem/chains";

function Bridge({ onState }) {
  const p = usePrivy();
  const { wallets } = useWallets();
  const w = wallets.find((x) => x.walletClientType === "privy") || wallets[0] || null;
  const address = w ? w.address : p.user?.wallet?.address || null;
  useEffect(() => {
    onState({
      ready: p.ready,
      authenticated: p.authenticated,
      user: p.user,
      address,
      login: p.login,
      logout: p.logout,
      getAccessToken: p.getAccessToken,
      getProvider: w ? () => w.getEthereumProvider() : null,
    });
  }, [p.ready, p.authenticated, p.user?.id, address]);
  return null;
}

export function mountPrivy(el, appId, onState, onError) {
  createRoot(el, { onUncaughtError: (e) => onError && onError(e) }).render(
    h(
      PrivyProvider,
      {
        appId,
        config: {
          loginMethods: ["email", "google", "wallet"],
          appearance: { theme: "dark", accentColor: "#2973FF", landingHeader: "Sign in to ThesisVault" },
          embeddedWallets: { ethereum: { createOnLogin: "users-without-wallets" } },
          defaultChain: arbitrumSepolia,
          supportedChains: [arbitrumSepolia],
        },
      },
      h(Bridge, { onState }),
    ),
  );
}

export { React };
