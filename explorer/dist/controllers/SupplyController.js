"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SupplyController = void 0;
const COLD_STORAGE_BALANCE = 9742439000;
const FALLBACK_TOTAL_MINTED = 10717500000;
const MAX_SUPPLY = 50000000000;
class SupplyController {
    constructor(rpc, cache) {
        this.rpc = rpc;
        this.cache = cache;
    }
    async computeLiveSupply() {
        const info = await this.rpc.getBlockchainInfo();
        let totalMinted = typeof info?.blocks === 'number' && info.blocks > 0
            ? 10000000000 + Math.max(0, info.blocks - 1) * 50000
            : FALLBACK_TOTAL_MINTED;
        try {
            const txoutset = await this.rpc.getTxOutSetInfo();
            if (txoutset && txoutset.total_amount != null) {
                totalMinted = Math.floor(txoutset.total_amount);
            }
        }
        catch {
            // gettxoutsetinfo can be slow or fail; height-based calculation stays accurate
        }
        const [bridgeRaw, faucetRaw] = await Promise.all([
            this.rpc.getWalletBalance('tarcoin_liquidity_bridge'),
            this.rpc.getWalletBalance('faucet'),
        ]);
        const coldStorageLocked = COLD_STORAGE_BALANCE;
        const bridgeLocked = Math.floor(bridgeRaw);
        const faucetLocked = Math.floor(faucetRaw);
        const circulating = Math.max(0, totalMinted - coldStorageLocked - bridgeLocked - faucetLocked);
        return {
            totalSupply: MAX_SUPPLY,
            totalMinted,
            circulating,
            coldStorageLocked,
            bridgeLocked,
            faucetLocked,
            ecosystemTreasuryAllocation: 10000000000,
            publicMiningSupply: 40000000000,
            blockHeight: info.blocks,
            lastUpdated: Date.now(),
        };
    }
    async getSupply(req, res) {
        try {
            const cached = await this.cache.get(this.cache.supplyKey());
            if (cached)
                return res.json(cached);
            const supply = await this.computeLiveSupply();
            await this.cache.set(this.cache.supplyKey(), supply, 60);
            res.json(supply);
        }
        catch (error) {
            res.status(500).json({ error: 'Failed to fetch supply' });
        }
    }
    async getTotal(req, res) {
        try {
            const cached = await this.cache.get(this.cache.supplyKey());
            const supply = cached || (await this.computeLiveSupply());
            if (!cached)
                await this.cache.set(this.cache.supplyKey(), supply, 60);
            const totalAmount = supply.totalMinted;
            if (req.query.format === 'plain' || req.query.format === 'text' || req.headers['accept']?.includes('text/plain')) {
                return res.setHeader('Content-Type', 'text/plain').send(totalAmount.toString());
            }
            res.json({
                total: totalAmount,
                totalSupply: totalAmount,
                maxSupply: MAX_SUPPLY,
                units: 'TAR',
            });
        }
        catch (error) {
            res.status(500).json({ error: 'Failed to fetch total supply' });
        }
    }
    async getCirculating(req, res) {
        try {
            const cached = await this.cache.get(this.cache.supplyKey());
            const supply = cached || (await this.computeLiveSupply());
            if (!cached)
                await this.cache.set(this.cache.supplyKey(), supply, 60);
            if (req.query.format === 'plain' || req.query.format === 'text' || req.headers['accept']?.includes('text/plain')) {
                return res.setHeader('Content-Type', 'text/plain').send(supply.circulating.toString());
            }
            res.json({
                circulating: supply.circulating,
                circulatingSupply: supply.circulating,
                totalMinted: supply.totalMinted,
                coldStorageLocked: supply.coldStorageLocked,
                bridgeLocked: supply.bridgeLocked,
                faucetLocked: supply.faucetLocked,
                units: 'TAR',
            });
        }
        catch (error) {
            res.status(500).json({ error: 'Failed to fetch circulating supply' });
        }
    }
    async getNetworkStats(req, res) {
        try {
            const cached = await this.cache.get(this.cache.networkStatsKey());
            if (cached)
                return res.json(cached);
            // Fetch all stats in parallel, with individual error handling
            const [info, difficulty, hashrate, mempool, network] = await Promise.all([
                this.rpc.getBlockchainInfo(),
                this.rpc.getDifficulty(),
                this.rpc.getNetworkHashrate().catch(() => 0),
                this.rpc.getMempoolInfo(),
                this.rpc.getNetworkInfo(),
            ]);
            let circulating = null;
            try {
                const cachedSupply = await this.cache.get(this.cache.supplyKey());
                const supply = cachedSupply || (await this.computeLiveSupply());
                if (!cachedSupply)
                    await this.cache.set(this.cache.supplyKey(), supply, 60);
                circulating = supply.circulating;
            }
            catch {
                // supply calculation failed — leave null
            }
            const stats = {
                blockHeight: info.blocks,
                difficulty,
                hashrate,
                totalSupply: 50000000000,
                circulating,
                mempool: {
                    size: mempool.size,
                    bytes: mempool.bytes,
                    usage: mempool.usage,
                },
                connections: network.connections,
                version: network.version,
                lastUpdated: Date.now(),
            };
            await this.cache.set(this.cache.networkStatsKey(), stats, 30);
            res.json(stats);
        }
        catch (error) {
            res.status(500).json({ error: 'Failed to fetch network stats' });
        }
    }
    async getRichList(req, res) {
        try {
            const cached = await this.cache.get(this.cache.richListKey());
            if (cached)
                return res.json(cached);
            // Note: Rich list requires iterating UTXO set
            // This is a placeholder that queries the blockchain
            const richList = [];
            await this.cache.set(this.cache.richListKey(), richList, 300);
            res.json(richList);
        }
        catch (error) {
            res.status(500).json({ error: 'Failed to fetch rich list' });
        }
    }
}
exports.SupplyController = SupplyController;
//# sourceMappingURL=SupplyController.js.map