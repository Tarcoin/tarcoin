'use client';

import React, { useEffect, useState } from 'react';
import { ShieldCheck, ArrowDownRight, Lock, ExternalLink, History, Info, Activity, Wallet } from 'lucide-react';

export default function TransparencyPage() {
  const [payouts, setPayouts] = useState<any[]>([]);
  const [balance, setBalance] = useState<number | null>(null);
  const [coldStorageBalance, setColdStorageBalance] = useState<number>(9742439000);
  const [supplyData, setSupplyData] = useState<{
    circulating: number;
    totalMinted: number;
    coldStorageLocked: number;
    reservesLocked: number;
    totalSupply: number;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [visibleCount, setVisibleCount] = useState(50);

  useEffect(() => {
    const fetchLedger = async () => {
      try {
        const [res, richRes, supplyRes] = await Promise.all([
          fetch('https://tarcoin.org/api/faucet-ledger').catch(() => fetch('/api/faucet-ledger')),
          fetch('/richlist.json').catch(() => null),
          fetch('https://explorer.tarcoin.org/api/supply').catch(() => fetch('/api/supply').catch(() => null)),
        ]);
        const data = await res.json();
        if (data.payouts) setPayouts(data.payouts);
        if (data.balance !== undefined && data.balance !== null) setBalance(data.balance);

        if (supplyRes && supplyRes.ok) {
          const s = await supplyRes.json();
          const circulating = Number(s?.circulating ?? s?.circulatingSupply);
          const totalMinted = Number(s?.totalMinted ?? s?.totalSupply);
          const coldStorageLocked = Number(s?.coldStorageLocked ?? s?.coldStorageReserve);
          const bridgeLocked = Number(s?.bridgeLocked ?? 0);
          const faucetLocked = Number(s?.faucetLocked ?? 0);
          const totalSupply = Number(s?.totalSupply ?? 50000000000);
          if (Number.isFinite(circulating) && Number.isFinite(totalMinted) && totalMinted > 0) {
            setSupplyData({
              circulating,
              totalMinted,
              coldStorageLocked: Number.isFinite(coldStorageLocked) ? coldStorageLocked : 9742439000,
              reservesLocked: (Number.isFinite(bridgeLocked) ? bridgeLocked : 0) + (Number.isFinite(faucetLocked) ? faucetLocked : 0),
              totalSupply: Number.isFinite(totalSupply) && totalSupply > 0 ? totalSupply : 50000000000,
            });
            if (Number.isFinite(coldStorageLocked) && coldStorageLocked > 0) {
              setColdStorageBalance(Math.round(coldStorageLocked));
            }
          }
        }

        if (richRes && richRes.ok) {
          const richData = await richRes.json();
          const treasuryEntry = richData?.top_addresses?.find((item: any) => item.balance > 1000000000);
          if (treasuryEntry) {
            setColdStorageBalance(Math.round(treasuryEntry.balance));
          }
        }
      } catch (err) {
        console.error("Failed to fetch payouts", err);
      } finally {
        setLoading(false);
      }
    };
    fetchLedger();
  }, []);

  return (
    <div className="min-h-screen bg-[#0B0E14] text-gray-200 font-sans py-16 px-6 lg:px-8">
      <div className="max-w-5xl mx-auto space-y-12">
        
        {/* Header Section */}
        <div className="text-center space-y-4">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-yellow-500/10 border border-yellow-500/20 mb-4">
            <ShieldCheck className="w-8 h-8 text-yellow-500" />
          </div>
          <h1 className="text-4xl md:text-5xl font-bold text-white tracking-tight">
            Ecosystem Transparency &amp; Supply Verification
          </h1>
          <p className="text-gray-400 max-w-2xl mx-auto text-lg">
            Complete, publicly verifiable ledger of the Tarcoin Genesis Reserve and real-time on-chain circulating supply metrics.
          </p>
        </div>

        {/* Live Verified Circulating Supply Spotlight Banner */}
        <div className="bg-gradient-to-r from-yellow-500/10 via-purple-500/10 to-cyan-500/10 border border-yellow-500/30 rounded-2xl p-6 relative overflow-hidden">
          <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
            <div className="space-y-2">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-yellow-500/20 border border-yellow-500/40 text-yellow-400 text-xs font-bold uppercase tracking-wider">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
                Official Tokenomics &amp; Circulating Verification
              </div>
              <h2 className="text-2xl font-bold text-white">
                Real Circulating Supply:{' '}
                <span className="text-yellow-400 font-mono">
                  {supplyData ? `${Math.round(supplyData.circulating).toLocaleString()} TAR` : 'Loading...'}
                </span>
              </h2>
              <p className="text-gray-300 text-sm max-w-2xl leading-relaxed">
                {supplyData ? (
                  <>
                    Live on-chain UTXO supply: {(supplyData.totalMinted / 1e9).toFixed(3)}B total minted, minus{' '}
                    <strong className="text-yellow-400">{(supplyData.coldStorageLocked / 1e9).toFixed(3)}B Cold Storage</strong>{' '}
                    and{' '}
                    <strong className="text-purple-300">{(supplyData.reservesLocked / 1e6).toFixed(2)}M Bridge &amp; Faucet</strong>{' '}
                    reserves (
                    <strong className="text-emerald-400">
                      {((supplyData.circulating / supplyData.totalSupply) * 100).toFixed(2)}%
                    </strong>{' '}
                    of {(supplyData.totalSupply / 1e9).toFixed(0)}B max supply).
                  </>
                ) : (
                  'Fetching live circulating supply and cold storage verification from explorer.tarcoin.org...'
                )}
              </p>
            </div>
            <div className="flex flex-wrap sm:flex-nowrap gap-3">
              <a
                href="https://explorer.tarcoin.org/api/supply/circulating"
                target="_blank"
                rel="noreferrer"
                className="px-4 py-2 bg-yellow-500/20 hover:bg-yellow-500/30 border border-yellow-500/40 rounded-xl text-xs font-mono text-yellow-300 font-bold transition-all flex items-center gap-2"
              >
                /api/supply/circulating <ExternalLink className="w-3.5 h-3.5" />
              </a>
              <a
                href="https://explorer.tarcoin.org/api/supply/total"
                target="_blank"
                rel="noreferrer"
                className="px-4 py-2 bg-white/5 hover:bg-white/10 border border-gray-700 rounded-xl text-xs font-mono text-gray-300 font-bold transition-all flex items-center gap-2"
              >
                /api/supply/total <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>
          </div>
        </div>

        {/* High-Level Overview Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
          <div className="bg-[#11141A] border border-gray-800 rounded-2xl p-5 relative overflow-hidden">
            <div className="text-xs font-bold tracking-widest text-gray-500 uppercase mb-2">Genesis Reserve</div>
            <div className="text-xl font-bold text-white mb-1">10,000,000,000</div>
            <div className="text-xs text-yellow-500 font-mono">TAR</div>
            <Lock className="absolute -right-4 -bottom-4 w-20 h-20 text-white opacity-5" />
          </div>

          <div className="bg-[#11141A] border border-purple-500/30 rounded-2xl p-5 relative overflow-hidden">
            <div className="text-xs font-bold tracking-widest text-purple-400 uppercase mb-2">Bridge &amp; DeFi Reserve</div>
            <div className="text-xl font-bold text-white mb-1">25,000,000</div>
            <div className="text-xs text-purple-300 font-mono">TAR (Polygon &amp; L2)</div>
            <Activity className="absolute -right-4 -bottom-4 w-20 h-20 text-purple-400 opacity-5" />
          </div>

          <div className="bg-[#11141A] border border-green-500/20 rounded-2xl p-5 relative overflow-hidden">
            <div className="text-xs font-bold tracking-widest text-green-500 uppercase mb-2">Faucet Funding</div>
            <div className="text-xl font-bold text-white mb-1">5,000,000</div>
            <div className="text-xs text-green-400 font-mono">TAR</div>
            <ArrowDownRight className="absolute -right-4 -bottom-4 w-20 h-20 text-green-500 opacity-5" />
          </div>

          <div className="bg-[#11141A] border border-cyan-500/20 rounded-2xl p-5 relative overflow-hidden">
            <div className="text-xs font-bold tracking-widest text-cyan-400 uppercase mb-2">NestEx Liquidity</div>
            <div className="text-xl font-bold text-white mb-1">5,000,000</div>
            <div className="text-xs text-cyan-400 font-mono">TAR</div>
            <ArrowDownRight className="absolute -right-4 -bottom-4 w-20 h-20 text-cyan-500 opacity-5" />
          </div>

          <div className="bg-[#11141A] border border-pink-500/20 rounded-2xl p-5 relative overflow-hidden">
            <div className="text-xs font-bold tracking-widest text-pink-400 uppercase mb-2">CryptoJar Tipbot</div>
            <div className="text-xl font-bold text-white mb-1">10,000,000</div>
            <div className="text-xs text-pink-400 font-mono">TAR (Full Integration)</div>
            <ArrowDownRight className="absolute -right-4 -bottom-4 w-20 h-20 text-pink-500 opacity-5" />
          </div>

          <div className="bg-yellow-500/5 border border-yellow-500/30 rounded-2xl p-5 relative overflow-hidden">
            <div className="text-xs font-bold tracking-widest text-yellow-500 uppercase mb-2">Cold Storage Vault</div>
            <div className="text-xl font-bold text-yellow-500 mb-1">{coldStorageBalance !== null ? coldStorageBalance.toLocaleString() : "..."}</div>
            <div className="text-xs text-gray-400 font-mono">TAR (Locked / Untouched)</div>
            <ShieldCheck className="absolute -right-4 -bottom-4 w-20 h-20 text-yellow-500 opacity-10" />
          </div>
        </div>

        {/* Ledger Section */}
        <div className="bg-[#11141A] border border-gray-800 rounded-2xl overflow-hidden">
          <div className="px-6 py-5 border-b border-gray-800 flex items-center gap-3 bg-[#0D1017]">
            <History className="w-5 h-5 text-yellow-500" />
            <h2 className="text-lg font-bold text-white">Public Treasury Ledger</h2>
          </div>
          
          <div className="p-6">
            <div className="relative border-l-2 border-gray-800 ml-3 md:ml-4 space-y-12">
              
              {/* Ledger Item: November 15th, 2026 - Polygon wTAR & Lightning L2 Bridge Reserve */}
              <div className="relative pl-8 md:pl-10">
                <div className="absolute -left-[9px] top-1 w-4 h-4 rounded-full bg-purple-400 border-4 border-[#11141A]" />
                
                <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 mb-3">
                  <div>
                    <span className="text-xs font-bold tracking-widest text-purple-400 uppercase">November 15, 2026 &middot; DeFi &amp; L2 Reserve</span>
                    <h3 className="text-xl font-bold text-white mt-1">Polygon wTAR Multi-Chain &amp; Lightning L2 Reserve Vault</h3>
                  </div>
                  <div className="inline-flex items-center gap-2 bg-purple-500/10 border border-purple-500/20 text-purple-400 px-3 py-1.5 rounded-lg font-mono font-bold">
                    25,000,000 TAR
                  </div>
                </div>

                <div className="bg-[#1A1E26] rounded-xl p-5 border border-gray-800/50 mb-6">
                  <h4 className="text-sm font-bold text-gray-300 mb-2 uppercase tracking-wider">Purpose of Funds</h4>
                  <p className="text-gray-400 text-sm leading-relaxed mb-4">
                    Dedicated 1:1 backing reserve for multi-chain liquidity. Routed from the Genesis Reserve through the Web Wallet bridge management vault directly into the public Bridge Liquidity Reserve to back Wrapped TARCOIN (wTAR V2) on Polygon PoS and enable zero-fee Tarcoin Lightning Layer-2 micropayments.
                  </p>
                  
                  <div className="space-y-3 pt-3 border-t border-gray-800/50">
                    <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2">
                      <span className="text-xs font-bold text-gray-500 uppercase tracking-wider w-24">Route Path:</span>
                      <span className="text-xs text-gray-300 font-mono">
                        Genesis Reserve &rarr; Web Wallet Manager &rarr; Bridge Liquidity Vault
                      </span>
                    </div>
                    <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2">
                      <span className="text-xs font-bold text-gray-500 uppercase tracking-wider w-24">Final Vault:</span>
                      <a href="https://explorer.tarcoin.org/address/tar1q3kzf7q0qmyfwfvy2ckadzkwmdx6y78wmegt4r9" target="_blank" rel="noreferrer" className="text-xs text-purple-400 hover:text-purple-300 font-mono flex items-center gap-1 transition-colors break-all">
                        tar1q3kzf7q0qmyfwfvy2ckadzkwmdx6y78wmegt4r9 <ExternalLink className="w-3 h-3 flex-shrink-0" />
                      </a>
                    </div>
                    <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2">
                      <span className="text-xs font-bold text-gray-500 uppercase tracking-wider w-24">wTAR Token:</span>
                      <a href="https://polygonscan.com/token/0x92204ea1106fb83025af2435f2a0be2effb83e80" target="_blank" rel="noreferrer" className="text-xs text-yellow-400 hover:text-yellow-300 font-mono flex items-center gap-1 transition-colors break-all">
                        0x92204ea1106fb83025af2435f2a0be2effb83e80 (Polygonscan Verified ✓) <ExternalLink className="w-3 h-3 flex-shrink-0" />
                      </a>
                    </div>
                  </div>

                  {/* HD Wallet & UTXO Reserve Note */}
                  <div className="mt-5 bg-purple-900/10 border border-purple-500/20 rounded-lg p-4 flex items-start gap-3">
                    <Info className="w-5 h-5 text-purple-400 flex-shrink-0 mt-0.5" />
                    <div>
                      <h5 className="text-sm font-bold text-purple-400 mb-1">Technical Note on Bridge HD Vault &amp; UTXO Change Rotation</h5>
                      <p className="text-xs text-purple-200/70 leading-relaxed">
                        The Tarcoin Multi-Chain Bridge operates as an active, automated HD (Hierarchical Deterministic) liquidity vault. As incoming buy and wrap orders are fulfilled (such as customer purchases and liquidity dispatches), the vault UTXO automatically splits and rotates the remaining balance (currently 23,550,000+ TAR) into secure internal change addresses within the wallet. The primary gateway address (<code className="text-purple-300">tar1q3kzf...</code>) serves as the deposit portal and retains unspent test UTXOs, while the full reserve remains secured across the vault&apos;s active keypool.
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {/* Ledger Item: November 7th, 2026 - Annual Infrastructure Runway */}
              <div className="relative pl-8 md:pl-10">
                <div className="absolute -left-[9px] top-1 w-4 h-4 rounded-full bg-cyan-400 border-4 border-[#11141A]" />
                
                <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 mb-3">
                  <div>
                    <span className="text-xs font-bold tracking-widest text-cyan-400 uppercase">November 7, 2026 &middot; 12-Month Runway</span>
                    <h3 className="text-xl font-bold text-white mt-1">Annual Infrastructure &amp; Node Operations Runway</h3>
                  </div>
                  <div className="inline-flex items-center gap-2 bg-cyan-500/10 border border-cyan-500/20 text-cyan-400 px-3 py-1.5 rounded-lg font-mono font-bold">
                    - 212,500,000 TAR
                  </div>
                </div>

                <div className="bg-[#1A1E26] rounded-xl p-5 border border-gray-800/50 mb-6">
                  <h4 className="text-sm font-bold text-gray-300 mb-2 uppercase tracking-wider">Purpose of Funds</h4>
                  <p className="text-gray-400 text-sm leading-relaxed mb-4">
                    12-month operational runway (June 2026 - May 2027) funding global server infrastructure, mining pool nodes, and official network hosting.
                  </p>
                  
                  <div className="space-y-3 pt-3 border-t border-gray-800/50">
                    <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2">
                      <span className="text-xs font-bold text-gray-500 uppercase tracking-wider w-24">TxID Proof:</span>
                      <a href="https://explorer.tarcoin.org/tx/6a8649506dc4ac9fc74c053f880522377ff2d6f042bf865bbfc3ca9b88a77f9c" target="_blank" rel="noreferrer" className="text-xs text-cyan-400 hover:text-cyan-300 font-mono flex items-center gap-1 transition-colors break-all">
                        6a8649506dc4ac9fc74c053f880522377ff2d6f042bf865bbfc3ca9b88a77f9c <ExternalLink className="w-3 h-3 flex-shrink-0" />
                      </a>
                    </div>
                    <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2">
                      <span className="text-xs font-bold text-gray-500 uppercase tracking-wider w-24">Recipient:</span>
                      <span className="text-xs text-gray-300 font-mono break-all">
                        Infrastructure &amp; Server Operations Provider (12-Month Expense Settlement)
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Ledger Item: October 13th, 2026 - CryptoJar Tipbot Milestone 2 */}
              <div className="relative pl-8 md:pl-10">
                <div className="absolute -left-[9px] top-1 w-4 h-4 rounded-full bg-purple-400 border-4 border-[#11141A]" />
                
                <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 mb-3">
                  <div>
                    <span className="text-xs font-bold tracking-widest text-purple-400 uppercase">October 13, 2026 &middot; Tipbot Completion</span>
                    <h3 className="text-xl font-bold text-white mt-1">CryptoJar Tipbot Integration (Milestone 2 - Final)</h3>
                  </div>
                  <div className="inline-flex items-center gap-2 bg-purple-500/10 border border-purple-500/20 text-purple-400 px-3 py-1.5 rounded-lg font-mono font-bold">
                    - 7,000,000 TAR
                  </div>
                </div>

                <div className="bg-[#1A1E26] rounded-xl p-5 border border-gray-800/50 mb-6">
                  <h4 className="text-sm font-bold text-gray-300 mb-2 uppercase tracking-wider">Purpose of Funds</h4>
                  <p className="text-gray-400 text-sm leading-relaxed mb-4">
                    Final milestone payment completing the CryptoJar (cjar.cc) partnership. Node synchronization verified, 8-decimal native precision confirmed, and real-time NestEx price feed active across Discord communities.
                  </p>
                  
                  <div className="space-y-3 pt-3 border-t border-gray-800/50">
                    <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2">
                      <span className="text-xs font-bold text-gray-500 uppercase tracking-wider w-24">TxID Proof:</span>
                      <a href="https://explorer.tarcoin.org/tx/1091886d5d258633d42de07ed62c4d96630fc71a1b7602453a599fe2cbee4ec0" target="_blank" rel="noreferrer" className="text-xs text-purple-400 hover:text-purple-300 font-mono flex items-center gap-1 transition-colors break-all">
                        1091886d5d258633d42de07ed62c4d96630fc71a1b7602453a599fe2cbee4ec0 <ExternalLink className="w-3 h-3 flex-shrink-0" />
                      </a>
                    </div>
                    <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2">
                      <span className="text-xs font-bold text-gray-500 uppercase tracking-wider w-24">Recipient:</span>
                      <span className="text-xs text-gray-300 font-mono break-all">
                        tar1q03uk5lqqc3gt5cvtlk9q4svvjymd5glvvel8ms (CryptoJar Escrow / Jestag)
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Ledger Item: October 13th, 2026 - CryptoJar Community Tip & Rain Pool */}
              <div className="relative pl-8 md:pl-10">
                <div className="absolute -left-[9px] top-1 w-4 h-4 rounded-full bg-emerald-400 border-4 border-[#11141A]" />
                
                <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 mb-3">
                  <div>
                    <span className="text-xs font-bold tracking-widest text-emerald-400 uppercase">October 13, 2026 &middot; Discord Community Rains</span>
                    <h3 className="text-xl font-bold text-white mt-1">CryptoJar Community Tipping &amp; Rain Pool Allocation</h3>
                  </div>
                  <div className="inline-flex items-center gap-2 bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 px-3 py-1.5 rounded-lg font-mono font-bold">
                    - 61,000 TAR
                  </div>
                </div>

                <div className="bg-[#1A1E26] rounded-xl p-5 border border-gray-800/50 mb-6">
                  <h4 className="text-sm font-bold text-gray-300 mb-2 uppercase tracking-wider">Purpose of Funds</h4>
                  <p className="text-gray-400 text-sm leading-relaxed mb-4">
                    Ecosystem reserve allocation deposited directly into the official CryptoJar Discord tipbot to fund active community tipping, member airdrops, and interactive rains across community Discord servers (1,000 TAR test deposit + 60,000 TAR rain pool). Over 59,750+ TAR was successfully distributed directly to active community members.
                  </p>
                  
                  <div className="space-y-3 pt-3 border-t border-gray-800/50">
                    <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2">
                      <span className="text-xs font-bold text-gray-500 uppercase tracking-wider w-24">TxID (60k TAR):</span>
                      <a href="https://explorer.tarcoin.org/tx/47556b097d7e6aab14c99b1f28638134929863061d744bd3b77927d608a0f6d8" target="_blank" rel="noreferrer" className="text-xs text-emerald-400 hover:text-emerald-300 font-mono flex items-center gap-1 transition-colors break-all">
                        47556b097d7e6aab14c99b1f28638134929863061d744bd3b77927d608a0f6d8 <ExternalLink className="w-3 h-3 flex-shrink-0" />
                      </a>
                    </div>
                    <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2">
                      <span className="text-xs font-bold text-gray-500 uppercase tracking-wider w-24">TxID (1k TAR):</span>
                      <a href="https://explorer.tarcoin.org/tx/68b4047429496680009f954ca7b7b8f45af79c754c96a41836a10a046ae6b037" target="_blank" rel="noreferrer" className="text-xs text-emerald-400 hover:text-emerald-300 font-mono flex items-center gap-1 transition-colors break-all">
                        68b4047429496680009f954ca7b7b8f45af79c754c96a41836a10a046ae6b037 <ExternalLink className="w-3 h-3 flex-shrink-0" />
                      </a>
                    </div>
                    <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2">
                      <span className="text-xs font-bold text-gray-500 uppercase tracking-wider w-24">Recipient:</span>
                      <span className="text-xs text-gray-300 font-mono break-all">
                        tar1qmd0uutemthuyk27arw2anncx9cdy76s85dtqct (CryptoJar Official Bot Wallet)
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Ledger Item: October 12th, 2026 - CryptoJar Tipbot Milestone 1 */}
              <div className="relative pl-8 md:pl-10">
                <div className="absolute -left-[9px] top-1 w-4 h-4 rounded-full bg-purple-400 border-4 border-[#11141A]" />
                
                <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 mb-3">
                  <div>
                    <span className="text-xs font-bold tracking-widest text-purple-400 uppercase">October 12, 2026 &middot; Discord Tipbot Partnership</span>
                    <h3 className="text-xl font-bold text-white mt-1">CryptoJar Tipbot Integration (Milestone 1)</h3>
                  </div>
                  <div className="inline-flex items-center gap-2 bg-purple-500/10 border border-purple-500/20 text-purple-400 px-3 py-1.5 rounded-lg font-mono font-bold">
                    - 3,000,000 TAR
                  </div>
                </div>

                <div className="bg-[#1A1E26] rounded-xl p-5 border border-gray-800/50 mb-6">
                  <h4 className="text-sm font-bold text-gray-300 mb-2 uppercase tracking-wider">Purpose of Funds</h4>
                  <p className="text-gray-400 text-sm leading-relaxed mb-4">
                    Ecosystem reserve funding deployed for direct Layer-1 node integration with CryptoJar (cjar.cc), the premier multi-chain tipping bot across Discord. Powers automated micro-tipping, community rains, and viral trader distribution without selling coins on the open market.
                  </p>
                  
                  <div className="space-y-3 pt-3 border-t border-gray-800/50">
                    <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2">
                      <span className="text-xs font-bold text-gray-500 uppercase tracking-wider w-24">TxID Proof:</span>
                      <a href="https://explorer.tarcoin.org/tx/a05ef843ba22248eda5ccaf88740492778f1507e9941245840c6a5062f2e8025" target="_blank" rel="noreferrer" className="text-xs text-purple-400 hover:text-purple-300 font-mono flex items-center gap-1 transition-colors break-all">
                        a05ef843ba22248eda5ccaf88740492778f1507e9941245840c6a5062f2e8025 <ExternalLink className="w-3 h-3 flex-shrink-0" />
                      </a>
                    </div>
                    <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2">
                      <span className="text-xs font-bold text-gray-500 uppercase tracking-wider w-24">Recipient:</span>
                      <span className="text-xs text-gray-300 font-mono break-all">
                        tar1q03uk5lqqc3gt5cvtlk9q4svvjymd5glvvel8ms (CryptoJar Escrow / Jestag)
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Ledger Item: October 11th, 2026 - NestEx Listing */}
              <div className="relative pl-8 md:pl-10">
                <div className="absolute -left-[9px] top-1 w-4 h-4 rounded-full bg-cyan-400 border-4 border-[#11141A]" />
                
                <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 mb-3">
                  <div>
                    <span className="text-xs font-bold tracking-widest text-cyan-400 uppercase">October 11, 2026 &middot; NestEx Listing</span>
                    <h3 className="text-xl font-bold text-white mt-1">NestEx Exchange Market Liquidity Allocation</h3>
                  </div>
                  <div className="inline-flex items-center gap-2 bg-cyan-500/10 border border-cyan-500/20 text-cyan-400 px-3 py-1.5 rounded-lg font-mono font-bold">
                    - 5,000,000 TAR
                  </div>
                </div>

                <div className="bg-[#1A1E26] rounded-xl p-5 border border-gray-800/50 mb-6">
                  <h4 className="text-sm font-bold text-gray-300 mb-2 uppercase tracking-wider">Purpose of Funds</h4>
                  <p className="text-gray-400 text-sm leading-relaxed mb-4">
                    Seed market depth and liquidity on NestEx exchange spot trading market (TAR/USDT) to enable open global trading for miners and investors.
                  </p>
                  
                  <div className="space-y-3 pt-3 border-t border-gray-800/50">
                    <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2">
                      <span className="text-xs font-bold text-gray-500 uppercase tracking-wider w-24">TxID Proof:</span>
                      <a href="https://explorer.tarcoin.org/tx/f08b784a9671afea182766d3f8a297fc234cf051f8a6d110f0e58c636ad9858f" target="_blank" rel="noreferrer" className="text-xs text-cyan-400 hover:text-cyan-300 font-mono flex items-center gap-1 transition-colors break-all">
                        f08b784a9671afea182766d3f8a297fc234cf051f8a6d110f0e58c636ad9858f <ExternalLink className="w-3 h-3 flex-shrink-0" />
                      </a>
                    </div>
                  </div>
                </div>
              </div>


              {/* Ledger Item: August 4th, 2026 */}
              <div className="relative pl-8 md:pl-10">
                <div className="absolute -left-[9px] top-1 w-4 h-4 rounded-full bg-green-500 border-4 border-[#11141A]" />
                
                <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 mb-3">
                  <div>
                    <span className="text-xs font-bold tracking-widest text-gray-500 uppercase">August 04, 2026 &middot; 23:14</span>
                    <h3 className="text-xl font-bold text-white mt-1">Community Faucet & Bounty Allocation</h3>
                  </div>
                  <div className="inline-flex items-center gap-2 bg-green-500/10 border border-green-500/20 text-green-400 px-3 py-1.5 rounded-lg font-mono font-bold">
                    - 5,000,000 TAR
                  </div>
                </div>

                <div className="bg-[#1A1E26] rounded-xl p-5 border border-gray-800/50 mb-6">
                  <h4 className="text-sm font-bold text-gray-300 mb-3 uppercase tracking-wider">Purpose of Funds</h4>
                  <p className="text-gray-400 text-sm leading-relaxed mb-4">
                    Seed funding extracted from the Genesis Reserve to fuel initial ecosystem growth, incentivize mining decentralization, and reward community engagement.
                  </p>
                  
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-5">
                    <div className="bg-[#11141A] rounded-lg p-3 border border-gray-800">
                      <div className="text-gray-400 font-bold mb-1 line-through">100 TAR</div>
                      <div className="text-xs text-yellow-500 font-bold">Wallet Claim (Concluded)</div>
                    </div>
                    <div className="bg-[#11141A] rounded-lg p-3 border border-gray-800">
                      <div className="text-yellow-500 font-bold mb-1">1,000 TAR</div>
                      <div className="text-xs text-gray-500">20k Mining Bonus</div>
                    </div>
                    <div className="bg-[#11141A] rounded-lg p-3 border border-gray-800">
                      <div className="text-yellow-500 font-bold mb-1">2,500 TAR</div>
                      <div className="text-xs text-gray-500">X (Twitter) Bounty</div>
                    </div>
                  </div>

                  <div className="space-y-3 pt-3 border-t border-gray-800/50">
                    <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2">
                      <span className="text-xs font-bold text-gray-500 uppercase tracking-wider w-24">TxID Proof:</span>
                      <a href="https://explorer.tarcoin.org/tx/e0cf2fc3997fe255fb2848dbc51e26db7f95ed7b4836b5b3d60a327180807447" target="_blank" rel="noreferrer" className="text-xs text-gray-400 hover:text-white font-mono flex items-center gap-1 transition-colors break-all">
                        e0cf2fc3997fe255fb2848dbc51e26db7f95ed7b4836b5b3d60a327180807447 <ExternalLink className="w-3 h-3 flex-shrink-0" />
                      </a>
                    </div>
                  </div>

                  {/* HD Wallet Disclaimer */}
                  <div className="mt-5 bg-blue-900/10 border border-blue-500/20 rounded-lg p-4 flex items-start gap-3">
                    <Info className="w-5 h-5 text-blue-400 flex-shrink-0 mt-0.5" />
                    <div>
                      <h5 className="text-sm font-bold text-blue-400 mb-1">Technical Note on HD Wallets</h5>
                      <p className="text-xs text-blue-200/70 leading-relaxed">
                        The Tarcoin Faucet operates as a secure HD (Hierarchical Deterministic) wallet. Every time a community bounty is paid out, the remaining funds automatically rotate to a new internal change address for security. Because of this architecture, the original receiving address shown in this TxID will appear empty or fully spent on public block explorers.
                      </p>
                    </div>
                  </div>
                </div>

                {/* LIVE FAUCET PAYOUTS TABLE */}
                <div className="bg-[#0D1017] border border-gray-800 rounded-xl overflow-hidden mt-6">
                  <div className="px-5 py-4 border-b border-gray-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex items-center gap-2">
                      <Activity className="w-4 h-4 text-green-500" />
                      <h4 className="text-sm font-bold text-white uppercase tracking-wider">Live Faucet Payouts</h4>
                    </div>
                    
                    {/* Live Balance Badge */}
                    <div className="flex items-center gap-3">
                      {loading && <span className="text-xs text-gray-500 animate-pulse">Syncing...</span>}
                      {balance !== null && (
                        <div className="flex items-center gap-2 bg-green-500/10 border border-green-500/30 px-3 py-1.5 rounded-lg">
                          <Wallet className="w-4 h-4 text-green-500" />
                          <span className="text-xs text-green-500 font-bold tracking-wider uppercase">Live Balance:</span>
                          <span className="text-sm text-green-400 font-mono font-bold">
                            {balance.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})} TAR
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                  
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-[#11141A] text-gray-500 text-xs uppercase tracking-wider">
                        <tr>
                          <th className="px-5 py-3 font-medium">Date</th>
                          <th className="px-5 py-3 font-medium">Address</th>
                          <th className="px-5 py-3 font-medium">TxID</th>
                          <th className="px-5 py-3 font-medium text-right">Amount Sent</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-800/50 font-mono text-xs">
                        {!loading && payouts.slice(0, visibleCount).map((tx: any, i: number) => (
                          <tr key={i} className="hover:bg-[#1A1E26] transition-colors">
                            <td className="px-5 py-3 text-gray-400 whitespace-nowrap">
                              {new Date(tx.time * 1000).toLocaleDateString()} {new Date(tx.time * 1000).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'})}
                            </td>
                            <td className="px-5 py-3 text-gray-300 truncate max-w-[150px] sm:max-w-xs">
                              {tx.address}
                            </td>
                            <td className="px-5 py-3">
                              <a href={`https://explorer.tarcoin.org/tx/${tx.txid}`} target="_blank" rel="noreferrer" className="text-yellow-500 hover:text-yellow-400 truncate block max-w-[100px] sm:max-w-[200px]">
                                {tx.txid}
                              </a>
                            </td>
                            <td className="px-5 py-3 text-right text-green-400 font-bold whitespace-nowrap">
                              {Math.abs(tx.amount).toLocaleString()} TAR
                            </td>
                          </tr>
                        ))}
                        {!loading && payouts.length === 0 && (
                          <tr>
                            <td colSpan={4} className="px-5 py-8 text-center text-gray-500 font-sans">
                              No recent payouts found or node disconnected.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>

                  {/* Show More Button */}
                  {!loading && visibleCount < payouts.length && (
                    <div className="px-5 py-4 border-t border-gray-800 bg-[#0D1017] flex justify-center">
                      <button 
                        onClick={() => setVisibleCount(prev => prev + 50)}
                        className="px-6 py-2.5 bg-[#11141A] hover:bg-[#1A1E26] text-gray-300 rounded-lg text-sm font-bold border border-gray-700 transition-colors flex items-center gap-2"
                      >
                        Show 50 More <ArrowDownRight className="w-4 h-4" />
                      </button>
                    </div>
                  )}

                </div>

              </div>

              {/* Ledger Item: Genesis */}
              <div className="relative pl-8 md:pl-10">
                <div className="absolute -left-[9px] top-1 w-4 h-4 rounded-full bg-yellow-500 border-4 border-[#11141A]" />
                
                <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 mb-3">
                  <div>
                    <span className="text-xs font-bold tracking-widest text-gray-500 uppercase">Block #1</span>
                    <h3 className="text-xl font-bold text-white mt-1">Genesis Block Creation</h3>
                  </div>
                  <div className="inline-flex items-center gap-2 bg-yellow-500/10 border border-yellow-500/20 text-yellow-500 px-3 py-1.5 rounded-lg font-mono font-bold">
                    + 10,000,000,000 TAR
                  </div>
                </div>

                <div className="bg-[#1A1E26] rounded-xl p-5 border border-gray-800/50">
                  <p className="text-gray-400 text-sm leading-relaxed">
                    The Tarcoin network was launched. By consensus rules, an ecosystem treasury of 10 Billion TAR was minted in Block #1 to be held in long-term reserve for future project development, exchange liquidity, and community grants.
                  </p>
                </div>
              </div>

            </div>
          </div>
        </div>
        
      </div>
    </div>
  );
}
