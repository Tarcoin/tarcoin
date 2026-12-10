"use client";

import Link from "next/link";
import { BsGithub, BsTwitterX, BsDiscord, BsMedium } from "react-icons/bs";

const footerLinks = {
  blockchain: [
    { name: "Explorer", href: "/explorer" },
    { name: "Whitepaper", href: "/whitepaper" },
    { name: "wTAR (DeFi Gateway)", href: "/wtar" },
    { name: "QuickSwap DEX", href: "https://dapp.quickswap.exchange/swap?type=best&from=0xc2132D05D31c914a87C6611C10748AEb04B58e8F&to=0x92204EA1106fb83025aF2435f2A0bE2eFFB83e80&chainId=137" },
    { name: "Xendris (TAR/USDT)", href: "https://xendris.com/trade/TAR-USDT" },
    { name: "NestEx (TAR/USDT)", href: "https://trade.nestex.one/spot/tar" },
    { name: "DexScreener Chart", href: "https://dexscreener.com/polygon/0x92204ea1106fb83025af2435f2a0be2effb83e80" },
    { name: "Network Status", href: "/network" },
    { name: "Rich List", href: "/richlist" },
    { name: "Verify Signature", href: "/verify" },
  ],
  wallets: [
    { name: "Web Wallet", href: "https://my-wallet.tarcoin.org" },
    { name: "Tor Mirror (.onion)", href: "http://ipgjxmhpfgtjgenlx6xuwxd4mrvk6usvilqcs5l3ezg6lqexvnl5z7yd.onion" },
    { name: "Windows Wallet", href: "/download#windows" },
    { name: "macOS Wallet", href: "/download#macos" },
    { name: "Linux Wallet", href: "/download#linux" },
    { name: "CLI Tools", href: "/download#cli" },
  ],
  mining: [
    { name: "Getting Started", href: "/mining/guide" },
    { name: "Mining Pool", href: "/pool" },
    { name: "Stratum Setup", href: "/mining/stratum" },
    { name: "Profitability", href: "/mining/profit" },
  ],
  developers: [
    { name: "API Docs", href: "/api" },
    { name: "GitHub", href: "https://github.com/Tarcoin/tarcoin" },
    { name: "RPC Reference", href: "/api/rpc" },
    { name: "Source Code", href: "https://github.com/Tarcoin/tarcoin" },
  ],
  resources: [
    { name: "FAQ", href: "/faq" },
    { name: "Blockspot (Verified)", href: "https://blockspot.io/coin/tarcoin-tar/" },
    { name: "Mining Guide", href: "/mining/guide" },
    { name: "Security", href: "/security" },
    { name: "Brand Assets", href: "/brand" },
    { name: "Legal", href: "/legal" },
    { name: "Privacy Policy", href: "/privacy" },
  ],
};

export default function Footer() {
  return (
    <footer className="relative border-t border-tarcoin-gold/10 bg-tarcoin-black-2">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16">
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-8 mb-12">
          {/* Brand */}
          <div className="col-span-2 lg:col-span-1">
            <Link href="/" className="flex items-center space-x-3 mb-4">
              <img src="/logo.png" alt="TARCOIN" className="w-14 h-14" />
              <div>
                <span className="font-orbitron font-bold text-xl text-white block">TARCOIN</span>
                <span className="font-orbitron text-[10px] text-tarcoin-gold font-bold tracking-[0.2em] uppercase block -mt-1">
                  Hold The Gold
                </span>
              </div>
            </Link>
            <p className="text-sm text-gray-500 mb-6">
              A decentralized SHA-256 proof-of-work blockchain built for secure peer-to-peer value transfer, fixed digital scarcity, and long-term network sustainability.
            </p>
            <div className="flex space-x-3">
              <a href="https://github.com/Tarcoin/tarcoin" target="_blank" rel="noopener noreferrer" className="w-10 h-10 rounded-lg glass flex items-center justify-center text-gray-400 hover:text-tarcoin-gold hover:border-tarcoin-gold/30 transition-all">
                <BsGithub size={18} />
              </a>
              <a href="https://x.com/TarcoinNetwork" target="_blank" rel="noopener noreferrer" className="w-10 h-10 rounded-lg glass flex items-center justify-center text-gray-400 hover:text-tarcoin-gold hover:border-tarcoin-gold/30 transition-all">
                <BsTwitterX size={18} />
              </a>
              <a href="https://discord.gg/QXm4CxDzJC" target="_blank" rel="noopener noreferrer" className="w-10 h-10 rounded-lg glass flex items-center justify-center text-gray-400 hover:text-tarcoin-gold hover:border-tarcoin-gold/30 transition-all">
                <BsDiscord size={18} />
              </a>
            </div>
            <div className="mt-4 pt-3 border-t border-tarcoin-gold/10">
              <p className="text-xs text-gray-400">
                <span className="text-tarcoin-gold font-semibold">Contact:</span>{" "}
                <a href="mailto:contact@tarcoin.org" className="hover:text-white transition-colors">
                  contact@tarcoin.org
                </a>
              </p>
            </div>
          </div>

          {/* Link Columns */}
          {Object.entries(footerLinks).map(([category, links]) => (
            <div key={category}>
              <h3 className="text-sm font-orbitron font-bold text-tarcoin-gold uppercase tracking-wider mb-4">
                {category}
              </h3>
              <ul className="space-y-2">
                {links.map((link) => (
                  <li key={link.name}>
                    <Link
                      href={link.href}
                      className="text-sm text-gray-500 hover:text-tarcoin-gold transition-colors"
                      {...(link.href.startsWith("http") ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                    >
                      {link.name}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        {/* Bottom Bar */}
        <div className="border-t border-tarcoin-gold/10 pt-8 flex flex-col md:flex-row items-center justify-between gap-4">
          <p className="text-xs text-gray-600">
            &copy; {new Date().getFullYear()} TARCOIN. Open source. MIT licensed.
          </p>
          <div className="flex flex-wrap items-center gap-4 text-xs text-gray-600">
            <a
              href="http://ipgjxmhpfgtjgenlx6xuwxd4mrvk6usvilqcs5l3ezg6lqexvnl5z7yd.onion"
              target="_blank"
              rel="noopener noreferrer"
              className="text-tarcoin-gold hover:text-white transition-colors flex items-center gap-1 font-mono"
              title="Tor v3 Censorship-Resistant Hidden Service"
            >
              🧅 Tor: http://ipgjxm...z7yd.onion
            </a>
            <span className="w-1 h-1 rounded-full bg-gray-600 hidden sm:inline-block" />
            <span>P2P Port: 19333</span>
            <span className="w-1 h-1 rounded-full bg-gray-600 hidden sm:inline-block" />
            <span>RPC Port: 19332</span>
            <span className="w-1 h-1 rounded-full bg-gray-600 hidden sm:inline-block" />
            <span>bech32: tar1</span>
            <span className="w-1 h-1 rounded-full bg-gray-600 hidden sm:inline-block" />
            <a
              href="https://polygonscan.com/token/0x92204ea1106fb83025af2435f2a0be2effb83e80"
              target="_blank"
              rel="noopener noreferrer"
              className="text-tarcoin-gold hover:text-white transition-colors font-mono"
              title="Official Wrapped TARCOIN (wTAR) Polygon PoS Contract"
            >
              wTAR (Polygon): 0x92204ea1106fb83025af2435f2a0be2effb83e80
            </a>
          </div>
        </div>
      </div>
    </footer>
  );
}
