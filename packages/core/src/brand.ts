export const BRAND = {
  name: "Qi Wallet",
  short: "Qi",
  ticker: "QIW",
  /** The official token on chain 4663. Source and date in config/contracts/4663.json, key "token". */
  token: { chainId: 4663, address: "0x6143cc761677c5C536D3Fd7Aae74644FBD8e8b79" },
  tagline: "Smart before you sign. Safe after Q-Day.",
  taglineAlt: "Upgrade the math, keep your funds.",
  colors: {
    ink: "#0B1736",
    wave: "#2B4596",
    mint: "#5CE1C6",
    white: "#FFFFFF",
  },
} as const;
