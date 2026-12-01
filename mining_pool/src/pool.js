// TARCOIN Mining Pool - Stratum Protocol Server
// Implements proper SHA256d block verification for TARCOIN mainnet
'use strict';

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { createClient } = require('redis');
const net = require('net');
const axios = require('axios');
const cron = require('node-cron');
const crypto = require('crypto');
const dotenv = require('dotenv');

dotenv.config();

// Helper: sanitize miner-supplied strings before logging (prevent log injection)
function sanitizeLog(str) {
  if (typeof str !== 'string') return '""';
  return JSON.stringify(str.slice(0, 128));
}

// Helper: safely extract real client IP (prevent x-forwarded-for spoofing)
function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) {
    // Take only the first IP in the chain (the original client)
    const first = forwarded.split(',')[0].trim();
    // Validate it looks like an IP address
    if (/^[\d.a-fA-F:]+$/.test(first)) return first;
  }
  return req.socket.remoteAddress || '0.0.0.0';
}

// Rate limiter for faucet endpoint (max 5 requests per IP per hour)
const faucetLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many faucet requests. Please try again later.' },
});

const app = express();
app.set('trust proxy', 1);
app.set('trust proxy', 1); // Trust Nginx proxy for accurate IP rate limiting
const apiLimiter = rateLimit({ windowMs: 1 * 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false });
const PORT = process.env.PORT || 3001;
const RPC_HOST = process.env.RPC_HOST || '127.0.0.1';
const RPC_PORT = process.env.RPC_PORT || 19332;
const RPC_USER = process.env.RPC_USER || 'tarcoin';
const RPC_PASS = process.env.RPC_PASS || 'tarcoin';
const RPC_WALLET = process.env.RPC_WALLET || 'mining_pool'; // default to mining_pool wallet

// ====== TARCOIN constants ======
const TARCOIN_NBITS = '1f00ffff';
const POW_LIMIT = Buffer.from('0000ffff00000000000000000000000000000000000000000000000000000000', 'hex');

app.use(helmet());
app.use(cors());
app.use(express.json());
const path = require('path');
app.use(express.static(path.join(__dirname, '../public'))); // Serve images and static files
app.use('/', apiLimiter);

// Prevent Cloudflare Edge and browsers from caching any API responses (crucial for .tar domains)
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Surrogate-Control', 'no-store');
  next();
});

// ====== Redis client ======
let redis;
async function initRedis() {
  redis = createClient({ url: process.env.REDIS_URL || 'redis://localhost:6379' });
  redis.on('error', (err) => console.warn('Redis error:', err.message));
  try {
    await redis.connect();
    console.log('Redis connected for mining pool');
  } catch {
    console.warn('Redis unavailable -Â running without persistence');
  }
}

// ====== RPC helper ======
async function rpcCall(method, params = [], walletOverride = null) {
  // Wallet commands like getbalance, sendmany, sendtoaddress need the /wallet/ path if a named wallet is used
  const isWalletCommand = ['getbalance', 'sendmany', 'sendtoaddress', 'getnewaddress', 'listtransactions', 'listwallets'].includes(method);
  const activeWallet = walletOverride || RPC_WALLET;
  const urlPath = (isWalletCommand && activeWallet) ? `/wallet/${activeWallet}` : '/';
  
  const { data } = await axios.post(`http://${RPC_HOST}:${RPC_PORT}${urlPath}`, {
    jsonrpc: '2.0',
    id: Date.now(),
    method,
    params,
  }, {
    auth: { username: RPC_USER, password: RPC_PASS },
    timeout: 10000,
  });
  if (data.error) throw new Error(data.error.message);
  return data.result;
}
// ====== TNS (.tar domain) Resolution Helper ======
const tnsResolutionCache = new Map();

function parseMinerWorker(workerInput) {
  if (!workerInput || typeof workerInput !== 'string') return { wallet: '', worker: 'default', isTns: false };
  const str = workerInput.trim();
  const tarMatch = str.match(/^([a-z0-9\-]+\.tar)(?:\.(.+))?$/i);
  if (tarMatch) {
    return {
      wallet: tarMatch[1].toLowerCase(),
      worker: tarMatch[2] || 'default',
      isTns: true,
    };
  }
  const parts = str.split('.');
  return {
    wallet: parts[0],
    worker: parts.slice(1).join('.') || 'default',
    isTns: false,
  };
}

async function resolveTnsToAddress(walletOrDomain) {
  if (!walletOrDomain || typeof walletOrDomain !== 'string') return '';
  const domain = walletOrDomain.toLowerCase().trim();
  if (!domain.endsWith('.tar')) {
    return walletOrDomain;
  }
  // Strict regex whitelist validation to prevent SSRF and injection
  if (!/^[a-z0-9][a-z0-9_-]{0,62}\.tar$/.test(domain)) {
    return walletOrDomain;
  }
  const cached = tnsResolutionCache.get(domain);
  const now = Date.now();
  if (cached && now < cached.expiresAt) {
    return cached.address;
  }
  try {
    const safeDomain = encodeURIComponent(domain);
    const targetUrl = new URL(`https://tarcoin.org/api/tns/resolve/${safeDomain}`);
    if (targetUrl.hostname !== 'tarcoin.org') {
      return walletOrDomain;
    }
    const res = await axios.get(targetUrl.href, { timeout: 3500 });
    if (res.data && res.data.success && res.data.targetAddress) {
      const resolved = res.data.targetAddress;
      if (typeof resolved === 'string' && /^tar1[a-z0-9]{38,62}$/i.test(resolved.trim())) {
        const cleanResolved = resolved.trim();
        tnsResolutionCache.set(domain, { address: cleanResolved, expiresAt: now + 300000 });
        console.log('[TNS] Resolved miner domain %s -> %s', sanitizeLog(domain), sanitizeLog(cleanResolved));
        return cleanResolved;
      }
    }
  } catch (err) {
    console.warn('[TNS] Could not resolve miner domain %s: %s', sanitizeLog(domain), sanitizeLog(err.message || String(err)));
  }
  return walletOrDomain;
}


// ====== SHA256d -Â double SHA256 (Bitcoin/TARCOIN PoW) ======
function sha256d(buffer) {
  const first = crypto.createHash('sha256').update(buffer).digest();
  return crypto.createHash('sha256').update(first).digest();
}

// ====== nBits -> target (256-bit Buffer) ======
function nBitsToTarget(nBits) {
  const nBitsInt = parseInt(nBits, 16);
  const exponent = (nBitsInt >>> 24) & 0xff;
  const mantissa = nBitsInt & 0x007fffff;
  const target = Buffer.alloc(32, 0);
  const start = 32 - exponent;
  if (start >= 0 && start < 32) {
    target[start] = (mantissa >>> 16) & 0xff;
    if (start + 1 < 32) target[start + 1] = (mantissa >>> 8) & 0xff;
    if (start + 2 < 32) target[start + 2] = mantissa & 0xff;
  }
  return target;
}

const DIFF1_TARGET = BigInt('0x00000000ffff0000000000000000000000000000000000000000000000000000');

// ====== Difficulty -> target (256-bit BE Buffer) ======
function difficultyToTarget(diff) {
  const safeDiff = Number(diff);
  if (!Number.isFinite(safeDiff) || safeDiff <= 0) return Buffer.alloc(32, 0);
  const scaledDiff = BigInt(Math.max(1, Math.round(safeDiff * 1000000)));
  const targetInt = (DIFF1_TARGET * 1000000n) / scaledDiff;
  const hex = targetInt.toString(16).padStart(64, '0').slice(-64);
  return Buffer.from(hex, 'hex');
}

// Stratum format helper for prevHash
function formatPrevHashForStratum(hex) {
  const buf = Buffer.from(hex, 'hex').reverse(); // To LE
  const swapped = Buffer.alloc(32);
  for (let i = 0; i < 32; i += 4) {
    swapped[i] = buf[i + 3];
    swapped[i + 1] = buf[i + 2];
    swapped[i + 2] = buf[i + 1];
    swapped[i + 3] = buf[i];
  }
  return swapped.toString('hex');
}

// ====== VarInt helper ======
function encodeVarInt(n) {
  if (n < 0xfd) return n.toString(16).padStart(2, '0');
  const buf = Buffer.alloc(3);
  buf[0] = 0xfd;
  buf.writeUInt16LE(n, 1);
  return buf.toString('hex');
}

// ====== Build 80-byte block header ======
function buildBlockHeader(version, prevHash, merkleRoot, nTime, nBits, nonce) {
  const buf = Buffer.alloc(80);
  let offset = 0;

  // version (LE 4 bytes)
  buf.writeUInt32LE(parseInt(version, 16), offset); offset += 4;

  // prevHash (reverse-byte internal order, 32 bytes)
  // prevHash passed here is the original Big-Endian string from the template
  const prevHashBuf = Buffer.from(prevHash, 'hex').reverse();
  prevHashBuf.copy(buf, offset); offset += 32;

  // merkleRoot (32 bytes LE)
  // merkleRoot passed here is the raw sha256d output (already LE)
  const merkleRootBuf = Buffer.from(merkleRoot, 'hex'); // REMOVED .reverse()
  merkleRootBuf.copy(buf, offset); offset += 32;

  // nTime (LE 4 bytes)
  buf.writeUInt32LE(parseInt(nTime, 16), offset); offset += 4;

  // nBits (LE 4 bytes)
  buf.writeUInt32LE(parseInt(nBits, 16), offset); offset += 4;

  // nonce (LE 4 bytes)
  buf.writeUInt32LE(parseInt(nonce, 16), offset);

  return buf;
}

// ====== Compare buffers (LE hash < target) ======
function hashMeetsTarget(hashBuf, targetBuf) {
  // Both are 32-byte buffers; compare big-endian (reverse the LE hash)
  const hashBE = Buffer.from(hashBuf).reverse();
  for (let i = 0; i < 32; i++) {
    if (hashBE[i] < targetBuf[i]) return true;
    if (hashBE[i] > targetBuf[i]) return false;
  }
  return true;
}

// ====== Vardiff Config ======
const VARDIFF = {
  startDiff:   12500,   // Default starting difficulty (same as before, vardiff adjusts from here)
  minDiff:     5000,     // Absolute minimum (protects server from tiny miners)
  maxDiff:     30000000, // Absolute maximum (protects server from whale ASICs)
  targetTime:  10,       // Target seconds between shares
  retargetEvery: 60000,  // Retarget interval in ms (60 seconds)
  variance:    0.25,     // Allow 25% variance before adjusting
};

// ====== Parse d=XXXX or diff=XXXX from miner password field ======
function parseDiffOverride(password) {
  if (!password || typeof password !== 'string') return null;
  // Accept: d=12500 or diff=12500 anywhere in the password string
  const match = password.match(/(?:^|[,;])(?:diff|d)=(\d+)/i);
  if (!match) return null;
  const requested = parseInt(match[1], 10);
  if (isNaN(requested)) return null;
  // Clamp to safe range
  return Math.min(VARDIFF.maxDiff, Math.max(VARDIFF.minDiff, requested));
}

// ====== Real hashrate from actual share submission rate ======
// Uses a sliding window of share timestamps + difficulties.
// Falls back to difficulty/targetTime if not enough data yet.
function calcActualHashrate(shareHistory, windowMs = 300000) {
  if (!shareHistory || shareHistory.length < 2) return 0;
  const now = Date.now();
  const cutoff = now - windowMs;
  const recent = shareHistory.filter(s => s.t >= cutoff);
  if (recent.length < 2) return 0;
  const dtSec = (recent[recent.length - 1].t - recent[0].t) / 1000;
  if (dtSec < 5) return 0;
  const totalHashes = recent.slice(1).reduce((sum, s) => sum + s.d * 4294967296, 0);
  return totalHashes / dtSec;
}

function minerHashrate(miner) {
  if (!miner) return 0;
  const actual = calcActualHashrate(miner.shareHistory);
  if (actual && !isNaN(actual) && actual > 0) return actual;
  const diff = Number(miner.difficulty) || (VARDIFF && VARDIFF.startDiff) || 12500;
  const targetTime = (VARDIFF && VARDIFF.targetTime) ? VARDIFF.targetTime : 10;
  const estimated = (diff * Math.pow(2, 32)) / targetTime;
  return (!isNaN(estimated) && estimated > 0) ? estimated : 0;
}

// ====== Pool state ======
const activeSockets = new Set();
let poolState = {
  blockTemplate: null,
  recentJobs: new Map(),
  miners: new Map(),
  totalHashrate: 0,
  blocksFound: 0,
  activeWorkers: 0,
  poolWallet: process.env.POOL_WALLET || '',
  fee: parseFloat(process.env.POOL_FEE || '0'),
  startTime: Date.now(),
};

// ====== Solo state ======
const activeSoloSockets = new Set();
let soloState = {
  miners: new Map(),
  blocksFound: 0,
  fee: parseFloat(process.env.SOLO_FEE !== undefined ? process.env.SOLO_FEE : (process.env.POOL_FEE || '0')),
};

// Helper: handle optional Stratum methods (MiningRigRentals / NiceHash compatibility)
function handleOptionalStratumMethod(socket, message, onSuggestDiff) {
  if (!message.method) return;
  if (message.method === 'mining.suggest_difficulty') {
    const raw = Number(message.params && message.params[0]);
    if (Number.isFinite(raw) && raw > 0) {
      const clamped = Math.min(VARDIFF.maxDiff, Math.max(VARDIFF.minDiff, Math.round(raw)));
      onSuggestDiff(clamped);
    }
  }
  if (message.id !== undefined && message.id !== null) {
    socket.write(JSON.stringify({ id: message.id, result: true, error: null }) + "\n");
  }
}

// ====== Stratum TCP Server (port 3333) ======
console.log('Stratum server listening on port 3333');

const stratumServer = net.createServer((socket) => {
  activeSockets.add(socket);
  let workerName = '';
  let buffer = '';
  const workerId = crypto.randomBytes(8).toString('hex');
  const extraNonce1 = crypto.randomBytes(4).toString('hex');

  // Per-socket difficulty state
  let socketDiff = VARDIFF.startDiff;
  let diffOverridden = false; // true = user set d=XXXX, skip auto-vardiff
  let shareTimestamps = [];   // rolling window for vardiff calculation
  let vardiffTimer = null;
  socket._stratumDiff = socketDiff;
  socket._prevStratumDiff = socketDiff;
  socket._prevDiffExpiresAt = 0;
  socket._submittedShares = new Set();
  socket._lastJobId = null;

  // Send a difficulty update to this specific socket
  function sendDifficulty(diff) {
    if (diff !== socketDiff) {
      socket._prevStratumDiff = socketDiff;
      socket._prevDiffExpiresAt = Date.now() + 60000;
    }
    socketDiff = diff;
    socket._stratumDiff = diff;
    socket.write(JSON.stringify({ id: null, method: 'mining.set_difficulty', params: [diff] }) + "\n");
    if (workerName && poolState.miners.has(workerName)) {
      poolState.miners.get(workerName).difficulty = diff;
    }
  }

  // Auto-Vardiff: adjusts per-socket diff every retargetEvery ms
  function startVardiff() {
    if (diffOverridden) return; // Password override = no auto-adjust
    vardiffTimer = setInterval(() => {
      if (shareTimestamps.length < 2) return; // Not enough data yet
      const window = VARDIFF.retargetEvery / 1000; // seconds
      const now = Date.now() / 1000;
      const recentShares = shareTimestamps.filter(t => (now - t) <= window).length;
      const actualTime = recentShares > 0 ? window / recentShares : VARDIFF.targetTime * 2;
      const ratio = actualTime / VARDIFF.targetTime;

      // Only retarget if outside the variance window
      if (ratio < (1 - VARDIFF.variance) || ratio > (1 + VARDIFF.variance)) {
        let newDiff = Math.round(socketDiff * (VARDIFF.targetTime / actualTime));
        newDiff = Math.min(VARDIFF.maxDiff, Math.max(VARDIFF.minDiff, newDiff));
        if (newDiff !== socketDiff) {
          console.log(`[Vardiff] ${sanitizeLog(workerName)}: ${socketDiff} -> ${newDiff} (${recentShares} shares in ${window}s)`);
          sendDifficulty(newDiff);
          sendWork(socket);
        }
      }
      shareTimestamps = []; // Reset window
    }, VARDIFF.retargetEvery);
  }

  console.log(`New miner connected: ${workerId}`);

  socket.on('data', async (data) => {
    buffer += data.toString();
    if (!buffer.includes('\n')) return;
    
    const messages = buffer.split('\n');
    buffer = messages.pop(); // keep remainder
    
    for (const msg of messages) {
      if (!msg.trim()) continue;
      try {
        const message = JSON.parse(msg);

        switch (message.method) {
          case 'mining.configure':
            let mask = "1fffe000";
            if (message.params && message.params[1] && message.params[1]["version-rolling.mask"]) {
                mask = message.params[1]["version-rolling.mask"];
            }
            socket.write(JSON.stringify({
              id: message.id,
              result: {
                "version-rolling": true,
                "version-rolling.mask": mask
              },
              error: null
            }) + "\n");
            break;

          case 'mining.subscribe':
            socket.write(JSON.stringify({
              id: message.id,
              result: [
                [['mining.set_difficulty', 'tarcoin-' + workerId], ['mining.notify', 'tarcoin-' + workerId]],
                extraNonce1,
                4, // extraNonce2 size
              ],
              error: null,
            }) + "\n");
            sendDifficulty(socketDiff);
            sendWork(socket);
            break;

          case 'mining.authorize':
            workerName = message.params[0];
            const password = message.params[1] || '';

            // Check for d=XXXX or diff=XXXX password override
            const overrideDiff = parseDiffOverride(password);
            if (overrideDiff !== null) {
              diffOverridden = true;
              socketDiff = overrideDiff;
              console.log(`[DiffOverride] ${sanitizeLog(workerName)} requested d=${overrideDiff}`);
              sendDifficulty(overrideDiff);
              sendWork(socket);
            }

            const minerEntry = {
              hashrate: 0, shares: 0, validShares: 0, invalidShares: 0,
              lastSeen: Date.now(), workerId, extraNonce1,
              difficulty: socketDiff,
              resolvedAddress: '',
              shareHistory: [], // sliding window for real hashrate calculation
            };
            poolState.miners.set(workerName, minerEntry);
            socket.write(JSON.stringify({ id: message.id, result: true, error: null }) + "\n");
            poolState.activeWorkers = poolState.miners.size;
            console.log('Miner authorized: %s (diff: %d%s)', sanitizeLog(workerName), socketDiff, diffOverridden ? ' [override]' : ' [vardiff]');
            startVardiff();

            (async () => {
              try {
                const rawW = parseMinerWorker(workerName).wallet;
                if (rawW.endsWith('.tar')) {
                  const addr = await resolveTnsToAddress(rawW);
                  if (addr) minerEntry.resolvedAddress = addr.toLowerCase();
                }
              } catch (e) {}
            })();
            break;

          case 'mining.submit':
            // Record share timestamp for vardiff
            shareTimestamps.push(Date.now() / 1000);
            if (shareTimestamps.length > 500) shareTimestamps.shift(); // cap array size
            await handleSubmit(socket, message, workerName, extraNonce1);
            break;

          case 'mining.extranonce.subscribe':
          case 'mining.suggest_difficulty':
          default:
            handleOptionalStratumMethod(socket, message, (clamped) => {
              if (!diffOverridden) sendDifficulty(clamped);
            });
            break;
        }
      } catch (err) {
        console.error('Stratum message error:', err.message);
      }
    }
  });

  socket.on('close', () => {
    activeSockets.delete(socket);
    if (vardiffTimer) clearInterval(vardiffTimer);
    console.log('Miner disconnected: %s', sanitizeLog(workerName || workerId));
    if (workerName) {
      poolState.miners.delete(workerName);
      poolState.activeWorkers = poolState.miners.size;
    }
  });
  
  socket.on('error', (err) => {
    console.warn('Socket error from %s: %s', sanitizeLog(workerName || workerId), sanitizeLog(err.message));
  });
});

function sendWork(socket, cleanJobs = true) {
  if (!poolState.blockTemplate) return;
  const t = poolState.blockTemplate;
  socket.write(JSON.stringify({
    id: null,
    method: 'mining.notify',
    params: [
      t.jobId,
      t.stratumPrevHash, // Stratum formatted
      t.coinbase1,
      t.coinbase2,
      t.merkleBranch,
      t.version,
      t.nBits,
      t.nTime,
      cleanJobs, // false on same-block tx refresh, true on new block or initial work
    ],
  }) + "\n");
}

// ====== Solo Stratum TCP Server (port 3334) ======
console.log('Solo Stratum server listening on port 3334');

const soloStratumServer = net.createServer((socket) => {
  activeSoloSockets.add(socket);
  let workerName = '';
  let buffer = '';
  const workerId = crypto.randomBytes(8).toString('hex');
  const extraNonce1 = crypto.randomBytes(4).toString('hex');

  let socketDiff = VARDIFF.startDiff;
  let diffOverridden = false;
  let shareTimestamps = [];
  let vardiffTimer = null;
  socket._stratumDiff = socketDiff;
  socket._prevStratumDiff = socketDiff;
  socket._prevDiffExpiresAt = 0;
  socket._submittedShares = new Set();
  socket._lastJobId = null;

  function sendSoloDifficulty(diff) {
    if (diff !== socketDiff) {
      socket._prevStratumDiff = socketDiff;
      socket._prevDiffExpiresAt = Date.now() + 60000;
    }
    socketDiff = diff;
    socket._stratumDiff = diff;
    socket.write(JSON.stringify({ id: null, method: 'mining.set_difficulty', params: [diff] }) + "\n");
    if (workerName && soloState.miners.has(workerName)) {
      soloState.miners.get(workerName).difficulty = diff;
    }
  }

  function startSoloVardiff() {
    if (diffOverridden) return;
    vardiffTimer = setInterval(() => {
      if (shareTimestamps.length < 2) return;
      const window = VARDIFF.retargetEvery / 1000;
      const now = Date.now() / 1000;
      const recentShares = shareTimestamps.filter(t => (now - t) <= window).length;
      const actualTime = recentShares > 0 ? window / recentShares : VARDIFF.targetTime * 2;
      const ratio = actualTime / VARDIFF.targetTime;
      if (ratio < (1 - VARDIFF.variance) || ratio > (1 + VARDIFF.variance)) {
        let newDiff = Math.round(socketDiff * (VARDIFF.targetTime / actualTime));
        newDiff = Math.min(VARDIFF.maxDiff, Math.max(VARDIFF.minDiff, newDiff));
        if (newDiff !== socketDiff) {
          console.log(`[Solo Vardiff] ${sanitizeLog(workerName)}: ${socketDiff} -> ${newDiff}`);
          sendSoloDifficulty(newDiff);
        }
      }
      shareTimestamps = [];
    }, VARDIFF.retargetEvery);
  }

  console.log(`New SOLO miner connected: ${workerId}`);

  socket.on('data', async (data) => {
    buffer += data.toString();
    if (!buffer.includes('\n')) return;
    const messages = buffer.split('\n');
    buffer = messages.pop();
    for (const msg of messages) {
      if (!msg.trim()) continue;
      try {
        const message = JSON.parse(msg);
        switch (message.method) {
          case 'mining.configure':
            let mask = "1fffe000";
            if (message.params && message.params[1] && message.params[1]["version-rolling.mask"]) {
              mask = message.params[1]["version-rolling.mask"];
            }
            socket.write(JSON.stringify({ id: message.id, result: { "version-rolling": true, "version-rolling.mask": mask }, error: null }) + "\n");
            break;

          case 'mining.subscribe':
            socket.write(JSON.stringify({
              id: message.id,
              result: [
                [['mining.set_difficulty', 'tarcoin-solo-' + workerId], ['mining.notify', 'tarcoin-solo-' + workerId]],
                extraNonce1,
                4,
              ],
              error: null,
            }) + "\n");
            sendSoloDifficulty(socketDiff);
            // DO NOT call sendWork(socket) here. It will be sent via sendSoloWork during authorize.
            break;

          case 'mining.authorize':
            workerName = message.params[0];
            // FIX: Strip any "solo:" prefix some miners erroneously add to their username.
            // A miner connecting to port 3334 should just use "tar1q..." or "domain.tar",
            // not "solo:tar1q..." — that string is not a valid address and breaks coinbase.
            if (workerName && workerName.toLowerCase().startsWith('solo:')) {
              workerName = workerName.slice(5); // strip the "solo:" prefix
            }
            const password = message.params[1] || '';
            const overrideDiff = parseDiffOverride(password);
            if (overrideDiff !== null) {
              diffOverridden = true;
              socketDiff = overrideDiff;
              sendSoloDifficulty(overrideDiff);
            }
            // Store socket reference so refreshBlockTemplate can push new work
            const soloMinerEntry = {
              shares: 0, validShares: 0, lastSeen: Date.now(),
              workerId, extraNonce1, difficulty: socketDiff,
              socket, // store socket for template refresh pushes
              coinbase1: null, coinbase2: null,
              resolvedAddress: '',
              jobId: crypto.randomBytes(4).toString('hex'),
              recentJobs: new Map(),
            };
            soloState.miners.set(workerName, soloMinerEntry);
            socket.write(JSON.stringify({ id: message.id, result: true, error: null }) + "\n");
            console.log('[SOLO] Miner authorized: %s', sanitizeLog(workerName));
            startSoloVardiff();
            // Build custom coinbase async and send work immediately
            (async () => {
              try {
                if (poolState.blockTemplate?.rawTemplate) {
                  const rawMiner = parseMinerWorker(workerName).wallet;
                  const minerAddress = await resolveTnsToAddress(rawMiner);
                  if (minerAddress) soloMinerEntry.resolvedAddress = minerAddress.toLowerCase();
                  const { coinbase1, coinbase2 } = await buildSoloCoinbase(minerAddress, poolState.blockTemplate.rawTemplate);
                  soloMinerEntry.coinbase1 = coinbase1;
                  soloMinerEntry.coinbase2 = coinbase2;
                  soloMinerEntry.recentJobs.set(soloMinerEntry.jobId, {
                    jobId: soloMinerEntry.jobId,
                    coinbase1,
                    coinbase2,
                    template: poolState.blockTemplate,
                    createdAt: Date.now(),
                    isGraceStale: false,
                    graceUntil: null,
                  });
                  if (!socket.destroyed) sendSoloWork(socket, soloMinerEntry, true);
                  console.log('[SOLO] Custom coinbase built and work sent to %s', sanitizeLog(workerName));
                }
              } catch (e) {
                console.warn('[SOLO] Failed to build coinbase for %s: %s', sanitizeLog(workerName), sanitizeLog(e.message || String(e)));
              }
            })();
            break;

          case 'mining.submit':
            shareTimestamps.push(Date.now() / 1000);
            if (shareTimestamps.length > 500) shareTimestamps.shift();
            await handleSoloSubmit(socket, message, workerName, extraNonce1);
            break;

          case 'mining.extranonce.subscribe':
          case 'mining.suggest_difficulty':
          default:
            handleOptionalStratumMethod(socket, message, (clamped) => {
              if (!diffOverridden) sendSoloDifficulty(clamped);
            });
            break;
        }
      } catch (err) {
        console.error('[SOLO] Stratum message error:', sanitizeLog(err.message || String(err)));
      }
    }
  });

  socket.on('close', () => {
    activeSoloSockets.delete(socket);
    if (vardiffTimer) clearInterval(vardiffTimer);
    console.log('[SOLO] Miner disconnected: %s', sanitizeLog(workerName || workerId));
    if (workerName) soloState.miners.delete(workerName);
  });

  socket.on('error', (err) => {
    console.warn('[SOLO] Socket error from %s: %s', sanitizeLog(workerName || workerId), sanitizeLog(err.message));
  });
});

soloStratumServer.listen(3334, () => console.log('Solo Stratum server ready on port 3334'));

// ====== Shared per-socket duplicate (headerHash) & share difficulty verification ======
function verifyShareHashAndDifficulty(socket, worker, jobId, headerHash) {
  if (!socket._submittedShares) socket._submittedShares = new Set();
  if (socket._lastJobId !== jobId) {
    socket._submittedShares.clear();
    socket._lastJobId = jobId;
  }

  const hashKey = headerHash.toString('hex');
  if (socket._submittedShares.has(hashKey)) {
    return { ok: false, error: [22, 'Duplicate share', null] };
  }

  const currentDiff = socket._stratumDiff || worker.difficulty || VARDIFF.startDiff;
  let acceptedDiff = null;

  if (hashMeetsTarget(headerHash, difficultyToTarget(currentDiff))) {
    acceptedDiff = currentDiff;
  } else if (
    socket._prevDiffExpiresAt &&
    Date.now() <= socket._prevDiffExpiresAt &&
    socket._prevStratumDiff &&
    socket._prevStratumDiff < currentDiff &&
    hashMeetsTarget(headerHash, difficultyToTarget(socket._prevStratumDiff))
  ) {
    acceptedDiff = socket._prevStratumDiff;
  }

  if (acceptedDiff === null) {
    return { ok: false, error: [23, 'Low difficulty share', null] };
  }

  socket._submittedShares.add(hashKey);
  return { ok: true, acceptedDiff };
}

// ====== Solo share handler ======
async function handleSoloSubmit(socket, message, workerName, extraNonce1) {
  let worker = soloState.miners.get(workerName) || soloState.miners.get(message.params[0]);
  if (!worker) {
    worker = { shares: 0, validShares: 0, invalidShares: 0, lastSeen: Date.now(), workerId: extraNonce1, extraNonce1, difficulty: socket._stratumDiff || VARDIFF.startDiff, coinbase1: null, coinbase2: null };
    soloState.miners.set(message.params[0], worker);
  }
  workerName = message.params[0];

  const [_w, jobId, extraNonce2, nTime, nonce] = message.params;
  const safeJobId = String(jobId).replace(/[\r\n]/g, '').substring(0, 32);

  // â”€â”€ SHARE DEDUPLICATION (Fix: case-variant replay attack) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Duplicate + difficulty checks run in verifyShareHashAndDifficulty() after headerHash is computed


  // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  // Look up recent jobs (same-block 30s refreshes + 15s grace window on block changes)
  const soloJob = worker.recentJobs?.get(jobId) || (worker.jobId === jobId && poolState.blockTemplate ? {
    jobId,
    coinbase1: worker.coinbase1,
    coinbase2: worker.coinbase2,
    template: poolState.blockTemplate,
    isGraceStale: false,
    graceUntil: null,
  } : null);

  if (!soloJob || (soloJob.graceUntil && Date.now() > soloJob.graceUntil)) {
    socket.write(JSON.stringify({ id: message.id, result: null, error: [21, 'Job not found', null] }) + "\n");
    return;
  }

  // Use the miner's CUSTOM coinbase (with their wallet address baked in)
  if (!soloJob.coinbase1 || !soloJob.coinbase2 || !soloJob.template) {
    socket.write(JSON.stringify({ id: message.id, result: null, error: [20, 'Coinbase not ready, please wait', null] }) + "\n");
    return;
  }

  const t = soloJob.template;
  try {
    // Use miner's own custom coinbase (pays to their wallet directly)
    const coinbaseHex = soloJob.coinbase1 + extraNonce1 + extraNonce2 + soloJob.coinbase2;
    const coinbaseBuf = Buffer.from(coinbaseHex, 'hex');
    const coinbaseTxid = sha256d(coinbaseBuf);

    let merkleRoot = coinbaseTxid;
    for (const branch of t.merkleBranch) {
      merkleRoot = sha256d(Buffer.concat([merkleRoot, Buffer.from(branch, 'hex')]));
    }

    let finalVersion = t.version;
    if (message.params.length > 5 && message.params[5]) {
      const versionBits = parseInt(message.params[5], 16);
      const baseVersion = parseInt(t.version, 16);
      finalVersion = (baseVersion | versionBits).toString(16).padStart(8, '0');
    }

    const header = buildBlockHeader(finalVersion, t.prevHashBE, merkleRoot.toString('hex'), nTime, t.nBits, nonce);
    const headerHash = sha256d(header);

    const check = verifyShareHashAndDifficulty(socket, worker, jobId, headerHash);
    if (!check.ok) {
      worker.shares++;
      worker.invalidShares = (worker.invalidShares || 0) + 1;
      socket.write(JSON.stringify({ id: message.id, result: null, error: check.error }) + "\n");
      return;
    }

    worker.validShares++;
    worker.shares++;
    worker.lastSeen = Date.now();

    // Track share for real hashrate calculation
    if (!worker.shareHistory) worker.shareHistory = [];
    worker.shareHistory.push({ t: Date.now(), d: check.acceptedDiff });
    const hCutoff = Date.now() - 300000;
    while (worker.shareHistory.length > 0 && worker.shareHistory[0].t < hCutoff) worker.shareHistory.shift();

    socket.write(JSON.stringify({ id: message.id, result: true, error: null }) + "\n");

    const networkTarget = nBitsToTarget(t.nBits);
    if (!soloJob.isGraceStale && hashMeetsTarget(headerHash, networkTarget)) {
      handleSoloBlockFound(header, coinbaseHex, workerName, t).catch((err) => {
        console.error('[SOLO] Block submission error:', err.message);
      });
    }

    // Save hashrate snapshot in background so batched TCP shares never stall on TNS/Redis
    if (redis) {
      (async () => {
        const rawWallet = parseMinerWorker(workerName).wallet;
        const wallet = worker.resolvedAddress || await resolveTnsToAddress(rawWallet);
        if (worker && wallet) worker.resolvedAddress = wallet.toLowerCase();
        const hashSnapshot = Math.round(minerHashrate(worker));
        const histKey = `miner:hashrate_history:${wallet}`;
        await redis.lPush(histKey, JSON.stringify({ time: Date.now(), hashrate: hashSnapshot }));
        await redis.lTrim(histKey, 0, 8639); // keep last 8640 points (24 hours at 10s intervals)
        await redis.expire(histKey, 86400);

        // --- UP-TIME TRACKING FOR SUNDAY 1M TAR DROP ---
        const today = new Date().toISOString().split('T')[0];
        await redis.sAdd(`miner:uptime:${wallet}`, today);
        await redis.expire(`miner:uptime:${wallet}`, 86400 * 14); // Keep for 14 days
      })().catch((err) => {
        console.warn('[SOLO] Background Redis tracking error:', err.message);
      });
    }

    console.log('[SOLO] Share accepted from %s', sanitizeLog(workerName));

  } catch (err) {
    console.error('[SOLO] Share verification error:', err.message);
    socket.write(JSON.stringify({ id: message.id, result: null, error: [20, 'Verification error', null] }) + "\n");
  }
}

// ====== Real SHA256d share/block verification ======
async function handleSubmit(socket, message, workerName, extraNonce1) {
  let worker = poolState.miners.get(workerName) || poolState.miners.get(message.params[0]);
  if (!worker) {
    // If worker was deleted due to another socket disconnecting with the same name, recreate it
    worker = { hashrate: 0, shares: 0, validShares: 0, invalidShares: 0, lastSeen: Date.now(), workerId: extraNonce1, extraNonce1 };
    poolState.miners.set(message.params[0], worker);
  }
  workerName = message.params[0]; // Always trust the submit message for worker name

  const [_workerNameParam, jobId, extraNonce2, nTime, nonce] = message.params;

  // Sanitize jobId to prevent log injection vulnerabilities
  const safeJobId = String(jobId).replace(/[\r\n]/g, '').substring(0, 32);

  // â”€â”€ SHARE DEDUPLICATION (Fix: case-variant replay attack) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Normalize all fields to lowercase so nNonce=abcd and nNonce=ABCD are treated as identical
  // Duplicate + difficulty checks run in verifyShareHashAndDifficulty() after headerHash is computed


  // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  // Look up recent jobs (same-block 30s refreshes + 15s grace window on block changes)
  const t = poolState.recentJobs?.get(jobId) || (poolState.blockTemplate?.jobId === jobId ? poolState.blockTemplate : null);

  if (!t || (t.graceUntil && Date.now() > t.graceUntil)) {
    console.log(`[DEBUG] Share rejected: Job not found (Miner sent: ${safeJobId}, Current: ${poolState.blockTemplate?.jobId})`);
    socket.write(JSON.stringify({ id: message.id, result: null, error: [21, 'Job not found', null] }) + "\n");
    return;
  }

  try {
    // Reconstruct coinbase transaction hash
    const coinbaseHex = t.coinbase1 + extraNonce1 + extraNonce2 + t.coinbase2;
    const coinbaseBuf = Buffer.from(coinbaseHex, 'hex');
    const coinbaseTxid = sha256d(coinbaseBuf);

    // Build merkle root from coinbase txid + merkle branches
    let merkleRoot = coinbaseTxid;
    for (const branch of t.merkleBranch) {
      merkleRoot = sha256d(Buffer.concat([merkleRoot, Buffer.from(branch, 'hex')]));
    }

    // Handle BIP320 Version Rolling (Bitaxe sends version bits in param 5)
    let finalVersion = t.version;
    if (message.params.length > 5 && message.params[5]) {
      const versionBits = parseInt(message.params[5], 16);
      const baseVersion = parseInt(t.version, 16);
      finalVersion = (baseVersion | versionBits).toString(16).padStart(8, '0');
    }

    // Build 80-byte block header (uses internal prevHashBE and finalVersion)
    const header = buildBlockHeader(finalVersion, t.prevHashBE, merkleRoot.toString('hex'), nTime, t.nBits, nonce);

    // Compute SHA256d of the header
    const headerHash = sha256d(header);

    const check = verifyShareHashAndDifficulty(socket, worker, jobId, headerHash);
    if (!check.ok) {
      worker.shares++;
      worker.invalidShares = (worker.invalidShares || 0) + 1;
      socket.write(JSON.stringify({ id: message.id, result: null, error: check.error }) + "\n");
      return;
    }

    worker.validShares++;
    worker.shares++;
    worker.lastSeen = Date.now();

    // Track share for real hashrate calculation
    if (!worker.shareHistory) worker.shareHistory = [];
    worker.shareHistory.push({ t: Date.now(), d: check.acceptedDiff });
    const hCutoff = Date.now() - 300000; // keep last 5 minutes
    while (worker.shareHistory.length > 0 && worker.shareHistory[0].t < hCutoff) worker.shareHistory.shift();

    socket.write(JSON.stringify({ id: message.id, result: true, error: null }) + "\n");

    // Check if meets network block difficulty (powLimit or t.nBits)
    const networkTarget = nBitsToTarget(t.nBits);
    if (!t.isGraceStale && hashMeetsTarget(headerHash, networkTarget)) {
      handleBlockFound(header, coinbaseHex, workerName, t).catch((err) => {
        console.error('[PPLNS] Block submission error:', err.message);
      });
    }

    // Track in Redis asynchronously so batched TCP shares never stall on TNS/Redis
    if (redis) {
      (async () => {
        // FIX 1: Store the already-resolved tar1... address and difficulty in the share record.
        // resolveTnsToAddress() must NOT be called per-share inside processPayouts() —
        // doing so causes timeouts that trigger the safety check to delete .tar miner rewards.
        const rawWallet = parseMinerWorker(workerName).wallet;
        const wallet = worker.resolvedAddress || await resolveTnsToAddress(rawWallet);
        if (worker && wallet) worker.resolvedAddress = wallet.toLowerCase();

        await redis.lPush('pool:shares', JSON.stringify({ worker: workerName, time: Date.now() }));
        // PPLNS: rolling window of 1,000,000 shares (approx. 24+ hours)
        await redis.lTrim('pool:shares', 0, 999999);
        const hashSnapshot = Math.round(minerHashrate(worker));
        const histKey = `miner:hashrate_history:${wallet}`;
        await redis.lPush(histKey, JSON.stringify({ time: Date.now(), hashrate: hashSnapshot }));
        await redis.lTrim(histKey, 0, 8639); // keep last 8640 points (24 hours at 10s intervals)
        await redis.expire(histKey, 86400); // auto-expire after 24h

        // --- UP-TIME TRACKING FOR SUNDAY 1M TAR DROP ---
        const today = new Date().toISOString().split('T')[0];
        await redis.sAdd(`miner:uptime:${wallet}`, today);
        await redis.expire(`miner:uptime:${wallet}`, 86400 * 14); // Keep for 14 days
      })().catch((err) => {
        console.warn('[PPLNS] Background Redis tracking error:', err.message);
      });
    }

    console.log('Share accepted from %s -Â hash: %s...', sanitizeLog(workerName), headerHash.reverse().toString('hex').slice(0, 16));
  } catch (err) {
    console.error('Share verification error:', err.message);
    socket.write(JSON.stringify({ id: message.id, result: null, error: [20, 'Verification error', null] }) + "\n");
  }
}

async function handleBlockFound(headerBuffer, coinbaseHex, workerName, jobTemplate = poolState.blockTemplate) {
  const safeWorker = sanitizeLog(workerName);
  console.log('ðŸŽ‰ BLOCK FOUND by %s!', safeWorker);
  poolState.blocksFound++;

  try {
    const t = jobTemplate || poolState.blockTemplate;
    const height = t?.height || 0;
    
    // Construct full serialized block (Header + TxCount + Coinbase + Txs)
    const txCount = 1 + (t.txData ? t.txData.length : 0);
    let blockHex = headerBuffer.toString('hex');
    blockHex += encodeVarInt(txCount);
    blockHex += coinbaseHex;
    if (t.txData) {
      for (const tx of t.txData) {
        blockHex += tx;
      }
    }

    console.log('Submitting block height %d to network...', height);
    // submitblock requires the raw hex of the full block
    const result = await rpcCall('submitblock', [blockHex]);
    if (result === null) {
      console.log('[PPLNS] Block accepted by network! 🎉');
      if (redis) {
        // Resolve .tar domain → tar1q... address at block-found time so the
        // dashboard can match blocks to miners regardless of whether they use
        // a TNS domain or a raw wallet address.
        const minerState = poolState.miners.get(workerName);
        const parsedWallet = parseMinerWorker(workerName).wallet;
        let resolvedWallet = parsedWallet;
        if (minerState?.resolvedAddress) {
          resolvedWallet = minerState.resolvedAddress;
        } else if (parsedWallet.endsWith('.tar')) {
          try { resolvedWallet = await resolveTnsToAddress(parsedWallet) || parsedWallet; } catch (_) {}
        }
        const tmpl = poolState.blockTemplate || {};
        await redis.lPush('pool:blocks', JSON.stringify({
          worker: workerName,                       // e.g. "iamlucky.tar.bitaxe1"
          wallet: resolvedWallet,                   // e.g. "tar1q...abc" — resolved tar1q address
          height: height,
          hash:   tmpl.previousblockhash || '',     // best available hash at submit time
          difficulty: tmpl.difficulty || 0,
          shares: poolState.currentRoundShares || 0,
          reward: 50000,
          time: Date.now(),
        }));
        await redis.lTrim('pool:blocks', 0, 99); // keep last 100 PPLNS blocks
      }
    } else {
      console.error(`[PPLNS] NETWORK REJECTED BLOCK at height ${height}: ${result}`);
      // â”€â”€ REJECTED BLOCK PERSISTENCE (Fix: re-org / daemon crash recovery) â”€â”€
      // Save rejected blocks so we can poll them later â€” a rejected block can
      // become valid again after a chain re-org or a temporary daemon crash.
      if (redis) {
        await redis.lPush('pool:blocks:rejected', JSON.stringify({
          worker: workerName,
          height: height,
          time: Date.now(),
          reason: result,
        }));
        await redis.lTrim('pool:blocks:rejected', 0, 99); // keep last 100 rejected blocks
      }
      // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    }
  } catch (err) {
    console.error('Block found handling error:', err.message);
  }
}

async function handleSoloBlockFound(headerBuffer, coinbaseHex, workerName, jobTemplate = poolState.blockTemplate) {
  const safeWorker = sanitizeLog(workerName);
  console.log('ðŸŽ‰ SOLO BLOCK FOUND by %s! Coinbase pays miner directly.', safeWorker);
  soloState.blocksFound++;

  try {
    const t = jobTemplate || poolState.blockTemplate;
    const height = t?.height || 0;

    // Construct full serialized block
    const txCount = 1 + (t.txData ? t.txData.length : 0);
    let blockHex = headerBuffer.toString('hex');
    blockHex += encodeVarInt(txCount);
    blockHex += coinbaseHex; // This coinbase already pays the miner's wallet directly!
    if (t.txData) {
      for (const tx of t.txData) {
        blockHex += tx;
      }
    }

    console.log('[SOLO] Submitting block height %d to network...', height);
    const submissionResult = await rpcCall('submitblock', [blockHex]);

    if (submissionResult === null) {
      console.log('[SOLO] Block accepted at height %d', height);
      console.log('[SOLO] 49,500 TAR paid DIRECTLY to %s via coinbase - no extra tx needed!', safeWorker);
      // Store accepted solo block record in Redis
      if (redis) {
        const tmplSolo = poolState.blockTemplate || {};
        await redis.lPush('solo:blocks', JSON.stringify({
          worker:     workerName,
          height:     height,
          hash:       tmplSolo.previousblockhash || '',
          difficulty: tmplSolo.difficulty || 0,
          shares:     1,
          reward:     49500,
          time: Date.now(),
        }));
        await redis.lTrim('solo:blocks', 0, 99);
      }
    } else {
      console.error('[SOLO] NETWORK REJECTED BLOCK at height ' + height + ': ' + submissionResult);
      // ── REJECTED BLOCK PERSISTENCE (Fix: re-org / daemon crash recovery) ──
      if (redis) {
        await redis.lPush('solo:blocks:rejected', JSON.stringify({
          worker: workerName,
          height: height,
          time: Date.now(),
          reason: submissionResult,
        }));
        await redis.lTrim('solo:blocks:rejected', 0, 99);
      }
      // ────────────────────────────────────────────────────────────────────
    }

  } catch (err) {
    console.error('[SOLO] Block found handling error:', err.message);
  }
}


// ====== Build custom coinbase for a solo miner ======
// Pays miner 99% and pool fee wallet 1% directly in the coinbase tx
async function buildSoloCoinbase(minerAddress, template) {
  // Get miner's scriptPubKey from node
  const minerValidation = await rpcCall('validateaddress', [minerAddress]);
  if (!minerValidation.isvalid || !minerValidation.scriptPubKey) {
    throw new Error(`[SOLO] Invalid miner address: ${minerAddress}`);
  }
  const minerScriptPubKey = minerValidation.scriptPubKey;

  // Get pool fee wallet scriptPubKey
  const feeWallet = process.env.FEE_WALLET || poolState.poolWallet;
  const feeValidation = await rpcCall('validateaddress', [feeWallet]);
  const feeScriptPubKey = feeValidation.scriptPubKey || ('76a914' + feeWallet + '88ac');

  const blockReward = template.coinbasevalue || 5000000000000; // smallest units (10^-8 sTAR)
  const feeAmount = Math.floor(blockReward * (soloState.fee / 100));
  const minerAmount = blockReward - feeAmount;

  // Build height scriptSig (same as pool coinbase1)
  const height = template.height || 0;
  let heightBuf = Buffer.alloc(4);
  heightBuf.writeUInt32LE(height, 0);
  let end = 4;
  while (end > 1 && heightBuf[end - 1] === 0) end--;
  const trimmed = heightBuf.slice(0, end);
  const pushOp = Buffer.alloc(1);
  pushOp[0] = end;
  const heightScript = Buffer.concat([pushOp, trimmed]).toString('hex');
  const scriptSigLen = Buffer.alloc(1);
  scriptSigLen[0] = (heightScript.length / 2) + 8;
  const coinbase1 = '01000000' + '01' + '0000000000000000000000000000000000000000000000000000000000000000' + 'ffffffff' + scriptSigLen.toString('hex') + heightScript;

  // Build coinbase2 outputs: miner (100% or 100-fee%) + pool fee (if > 0) + optional witness
  const minerAmountBuf = Buffer.alloc(8);
  minerAmountBuf.writeBigUInt64LE(BigInt(minerAmount), 0);
  const minerOutput = minerAmountBuf.toString('hex') + encodeVarInt(minerScriptPubKey.length / 2) + minerScriptPubKey;

  let feeOutput = '';
  let outputCount = 1;

  if (feeAmount > 0) {
    const feeAmountBuf = Buffer.alloc(8);
    feeAmountBuf.writeBigUInt64LE(BigInt(feeAmount), 0);
    feeOutput = feeAmountBuf.toString('hex') + encodeVarInt(feeScriptPubKey.length / 2) + feeScriptPubKey;
    outputCount++;
  }

  let witnessOutput = '';
  if (template.default_witness_commitment) {
    const witValBuf = Buffer.alloc(8, 0);
    witnessOutput = witValBuf.toString('hex') + encodeVarInt(template.default_witness_commitment.length / 2) + template.default_witness_commitment;
    outputCount++;
  }

  const numOutputs = outputCount.toString(16).padStart(2, '0');
  const coinbase2 = 'ffffffff' + numOutputs + minerOutput + feeOutput + witnessOutput + '00000000';

  return { coinbase1, coinbase2 };
}

// ====== Send solo-specific work to one socket ======
function sendSoloWork(socket, minerData, cleanJobs = true) {
  if (!poolState.blockTemplate) return;
  const t = poolState.blockTemplate;
  socket.write(JSON.stringify({
    id: null,
    method: 'mining.notify',
    params: [
      minerData.jobId,
      t.stratumPrevHash,
      minerData.coinbase1,
      minerData.coinbase2,
      t.merkleBranch,
      t.version,
      t.nBits,
      t.nTime,
      cleanJobs,
    ],
  }) + "\n");
}

// ====== Block template refresh ======
async function refreshBlockTemplate() {
  try {
    // Some nodes require segwit rules to be explicitly requested
    const template = await rpcCall('getblocktemplate', [{"rules": ["segwit"]}]);
    if (template) {
      const originalPrevHash = template.previousblockhash || '0000000000000000000000000000000000000000000000000000000000000000';
      
      // Build valid coinbase1 (BIP34 block height + scriptSig length)
      const height = template.height || 0;
      let heightBuf = Buffer.alloc(4);
      heightBuf.writeUInt32LE(height, 0);
      let end = 4;
      while (end > 1 && heightBuf[end - 1] === 0) end--;
      const trimmed = heightBuf.slice(0, end);
      const pushOp = Buffer.alloc(1);
      pushOp[0] = end;
      const heightScript = Buffer.concat([pushOp, trimmed]).toString('hex');
      const scriptSigLen = Buffer.alloc(1);
      scriptSigLen[0] = (heightScript.length / 2) + 8; // +8 for extranonce1 and extranonce2
      const coinbase1 = '01000000' + '01' + '0000000000000000000000000000000000000000000000000000000000000000' + 'ffffffff' + scriptSigLen.toString('hex') + heightScript;

      // Build valid coinbase2 (Outputs + Locktime)
      const blockReward = template.coinbasevalue || 5000000000000;
      const rewardBuf = Buffer.alloc(8);
      rewardBuf.writeBigUInt64LE(BigInt(blockReward), 0);
      
      const poolScriptPubKey = '00140de17bfae2199542aefe26f3dc8d0bd475475e31';
      const rewardOutput = rewardBuf.toString('hex') + encodeVarInt(poolScriptPubKey.length / 2) + poolScriptPubKey;

      let witnessOutput = '';
      if (template.default_witness_commitment) {
          const witValBuf = Buffer.alloc(8, 0); // 0 value
          witnessOutput = witValBuf.toString('hex') + encodeVarInt(template.default_witness_commitment.length / 2) + template.default_witness_commitment;
      }
      
      const numOutputs = witnessOutput ? '02' : '01';
      const coinbase2 = 'ffffffff' + numOutputs + rewardOutput + witnessOutput + '00000000';

      const txHashes = (template.transactions || []).map(t => t.txid || t.hash);
      const merkleBranch = [];
      if (txHashes.length > 0) {
        let hashes = [null, ...txHashes.map(h => Buffer.from(h, 'hex').reverse())];
        while (hashes.length > 1) {
          if (hashes.length % 2 !== 0) hashes.push(hashes[hashes.length - 1]);
          const nextLevel = [];
          for (let i = 0; i < hashes.length; i += 2) {
            if (i === 0) {
              merkleBranch.push(hashes[1]);
              nextLevel.push(null);
            } else {
              nextLevel.push(sha256d(Buffer.concat([hashes[i], hashes[i + 1]])));
            }
          }
          hashes = nextLevel;
        }
      }

      const prevBlockHash = poolState.blockTemplate?.prevHashBE;
      const isNewBlock = Boolean(prevBlockHash && prevBlockHash !== originalPrevHash);
      const now = Date.now();
      const GRACE_MS = 15000;
      const MAX_JOB_AGE_MS = 300000; // 5 minutes for same-block jobs

      if (!poolState.recentJobs) poolState.recentJobs = new Map();
      if (isNewBlock) {
        // Block changed: give in-flight shares a 15s grace window on the previous block
        for (const [oldId, oldJob] of poolState.recentJobs.entries()) {
          if (!oldJob.isGraceStale) {
            oldJob.isGraceStale = true;
            oldJob.graceUntil = now + GRACE_MS;
          }
          if (now > oldJob.graceUntil) poolState.recentJobs.delete(oldId);
        }
      } else {
        for (const [oldId, oldJob] of poolState.recentJobs.entries()) {
          if ((oldJob.graceUntil && now > oldJob.graceUntil) || (now - (oldJob.createdAt || 0) > MAX_JOB_AGE_MS)) {
            poolState.recentJobs.delete(oldId);
          }
        }
      }

      const newJobId = crypto.randomBytes(4).toString('hex');
      poolState.blockTemplate = {
        jobId: newJobId,
        prevHashBE: originalPrevHash,
        stratumPrevHash: formatPrevHashForStratum(originalPrevHash),
        coinbase1: coinbase1,
        coinbase2: coinbase2,
        merkleBranch: merkleBranch.map(b => b.toString('hex')),
        txData: (template.transactions || []).map((t) => t.data),
        version: template.version.toString(16).padStart(8, '0'),
        nBits: template.bits,
        nTime: Math.floor(now / 1000).toString(16).padStart(8, '0'),
        height: template.height,
        target: template.target,
        rawTemplate: template, // store raw template for solo coinbase rebuilds
        createdAt: now,
        isGraceStale: false,
        graceUntil: null,
      };
      poolState.recentJobs.set(newJobId, poolState.blockTemplate);

      activeSockets.forEach((client) => {
        if (!client.destroyed) sendWork(client, isNewBlock);
      });

      // Rebuild solo coinbases and notify each solo miner with their custom job
      for (const [workerName, minerState] of soloState.miners.entries()) {
        if (!minerState.socket || minerState.socket.destroyed) continue;
        try {
          const rawMiner = parseMinerWorker(workerName).wallet;
          const minerAddress = minerState.resolvedAddress || await resolveTnsToAddress(rawMiner);
          if (minerAddress) minerState.resolvedAddress = minerAddress.toLowerCase();
          const { coinbase1, coinbase2 } = await buildSoloCoinbase(minerAddress, template);
          if (!minerState.recentJobs) minerState.recentJobs = new Map();
          if (isNewBlock) {
            for (const [oldId, oldJob] of minerState.recentJobs.entries()) {
              if (!oldJob.isGraceStale) {
                oldJob.isGraceStale = true;
                oldJob.graceUntil = now + GRACE_MS;
              }
              if (now > oldJob.graceUntil) minerState.recentJobs.delete(oldId);
            }
          } else {
            for (const [oldId, oldJob] of minerState.recentJobs.entries()) {
              if ((oldJob.graceUntil && now > oldJob.graceUntil) || (now - (oldJob.createdAt || 0) > MAX_JOB_AGE_MS)) {
                minerState.recentJobs.delete(oldId);
              }
            }
          }

          minerState.coinbase1 = coinbase1;
          minerState.coinbase2 = coinbase2;
          minerState.jobId = crypto.randomBytes(4).toString('hex');
          minerState.recentJobs.set(minerState.jobId, {
            jobId: minerState.jobId,
            coinbase1,
            coinbase2,
            template: poolState.blockTemplate,
            createdAt: now,
            isGraceStale: false,
            graceUntil: null,
          });
          sendSoloWork(minerState.socket, minerState, isNewBlock);
        } catch (e) {
          console.warn('[SOLO] Could not refresh coinbase for %s: %s', sanitizeLog(workerName), e.message);
        }
      }

      console.log(`Block template refreshed -Â height: ${template.height}, txs: ${(template.transactions || []).length}`);
    }
  } catch (err) {
    console.warn('Template refresh failed (node may not be connected):', err.message);
  }
}

setInterval(refreshBlockTemplate, 30000);

// ====== Payout engine ======
async function processPayouts() {
  console.log('Processing pool payouts...');
  if (!redis) return;

  try {
    // ── MEMPOOL GUARD ────────────────────────────────────────────────────────
    // If our last payout tx is still unconfirmed in the mempool, check its age.
    // If stuck at 0 confirmations for > 2 hours, auto-abandon it to unfreeze payouts!
    const lastPayoutRaw = await redis.lIndex('pool:payout:history', 0);
    if (lastPayoutRaw) {
      try {
        const lastPayout = JSON.parse(lastPayoutRaw);
        if (lastPayout.txid) {
          const txInfo = await rpcCall('gettransaction', [lastPayout.txid]).catch(() => null);
          const ageMs = Date.now() - (lastPayout.time || 0);

          if (txInfo && txInfo.confirmations === 0) {
            if (ageMs > 2 * 60 * 60 * 1000) {
              console.warn(`[PAYOUT GUARD] Previous payout tx ${lastPayout.txid} is stuck at 0 conf for >2 hours. Auto-abandoning to unfreeze payouts!`);
              await rpcCall('abandontransaction', [lastPayout.txid]).catch(() => null);
              await redis.del('pool:payout:pending');
              await redis.lPop('pool:payout:history');
            } else {
              console.log(`[PAYOUT GUARD] Previous payout tx ${lastPayout.txid} is still unconfirmed (0 conf, age: ${Math.round(ageMs / 60000)}m). Waiting for next hourly run.`);
              return;
            }
          }
          if (txInfo && txInfo.confirmations < 0) {
            console.warn(`[PAYOUT GUARD] Previous payout tx ${lastPayout.txid} is CONFLICTED (conf: ${txInfo.confirmations}). Auto-abandoning.`);
            await rpcCall('abandontransaction', [lastPayout.txid]).catch(() => null);
            await redis.del('pool:payout:pending');
            await redis.lPop('pool:payout:history');
          }
        }
      } catch (e) {
        console.warn('[PAYOUT GUARD] Could not check last payout tx status:', e.message);
      }
    }
    // ─────────────────────────────────────────────────────────────────────────

    // 1. Get mature, spendable balance
    let balance = 0;
    try {
      balance = await rpcCall('getbalance', ['*', 101]); // At least 6 confirmations, but coinbase needs 100
    } catch (e) {
      console.warn('Could not fetch wallet balance for payouts:', e.message);
      return;
    }

    if (balance < 49000) {
      console.log(`Balance too low for payouts (${balance} TAR). Waiting for 50,000 TAR blocks to mature...`);
      return;
    }

    // 2. Fetch shares
    const shares = await redis.lRange('pool:shares', 0, -1);
    if (shares.length === 0) {
      console.log('No shares found to payout.');
      return;
    }

    const workerShares = {};
    let totalShares = 0;
    const workerCache = new Map();

    for (const s of shares) {
      try {
        const data = JSON.parse(s);
        const rawW = data.wallet || (data.worker ? parseMinerWorker(data.worker).wallet : '');
        if (!rawW) continue;

        let walletAddress = workerCache.get(rawW);
        if (!walletAddress) {
          walletAddress = await resolveTnsToAddress(rawW);
          if (walletAddress) workerCache.set(rawW, walletAddress);
        }

        if (walletAddress && (walletAddress.startsWith('tar1') || walletAddress.startsWith('1') || walletAddress.startsWith('3'))) {
          workerShares[walletAddress] = (workerShares[walletAddress] || 0) + 1;
          totalShares++;
        }
      } catch (e) {}
    }

    if (totalShares === 0) {
      console.log('No valid miner shares found to payout.');
      return;
    }

    console.log(`Calculating payouts for ${totalShares} shares across ${Object.keys(workerShares).length} workers.`);

    // Reserve 0.1 TAR for network transaction fees
    const sendableBalance = balance - 0.1;

    // 3. Calculate proportions
    const feeWallet = process.env.FEE_WALLET || poolState.poolWallet;
    const feePercentage = poolState.fee / 100;
    const amountToDistribute = sendableBalance * (1 - feePercentage);

    const payouts = {};
    let totalAssigned = 0;

    for (const [worker, shareWeight] of Object.entries(workerShares)) {
      const proportion = shareWeight / totalShares;
      const workerReward = parseFloat((amountToDistribute * proportion).toFixed(8));

      if (workerReward >= 1) { // Minimum payout 1 TAR to avoid dust
        payouts[worker] = workerReward;
        totalAssigned += workerReward;
      }
    }

    // Assign dust remainder and the 1% fee to the fee wallet
    const finalFee = parseFloat((sendableBalance - totalAssigned).toFixed(8));
    if (finalFee > 0 && feeWallet) {
      if (payouts[feeWallet]) {
        payouts[feeWallet] = parseFloat((payouts[feeWallet] + finalFee).toFixed(8));
      } else {
        payouts[feeWallet] = finalFee;
      }
    }

    if (Object.keys(payouts).length === 0) return;

    // 3.5 Address Validation — FIX 2: SKIP unresolvable addresses, NEVER donate to fee wallet.
    // Donating invalid rewards to the fee wallet was the root cause of .tar miners losing funds.
    for (const address of Object.keys(payouts)) {
      if (address === feeWallet) continue;

      try {
        const validation = await rpcCall('validateaddress', [address]);
        if (!validation.isvalid) {
          // Hold this miner's reward — it will be retried in the next payout run
          console.warn(`[PPLNS] Skipping unresolvable address ${address} (${payouts[address]} TAR held for next run). NOT donated to fee wallet.`);
          delete payouts[address];
          // DO NOT add to feeWallet — that was the bug
        }
      } catch (err) {
        console.error(`Failed to validate address ${address}:`, err.message);
      }
    }

    console.log('Executing sendmany:', payouts);

    // 4. ── PAYOUT SAFETY (Fix: double-payment prevention) ──────────────────
    // Record the INTENT to pay BEFORE sending the tx. If the daemon crashes
    // mid-send and throws an error, we use listtransactions to check whether
    // the tx was actually broadcast before deciding to retry.
    const payoutRecord = { time: Date.now(), payouts, txid: null };
    if (redis) await redis.set('pool:payout:pending', JSON.stringify(payoutRecord));

    let txid;
    try {
      txid = await rpcCall('sendmany', ['', payouts, 101]);
    } catch (sendErr) {
      console.error('[PAYOUT] sendmany threw error:', sendErr.message);
      if (redis) await redis.del('pool:payout:pending');
      throw sendErr;
    }

    // Mark payout as complete
    if (redis) {
      payoutRecord.txid = txid;
      await redis.lPush('pool:payout:history', JSON.stringify(payoutRecord));
      await redis.lTrim('pool:payout:history', 0, 499); // keep last 500 payout records
      await redis.del('pool:payout:pending');
    }
    console.log('Payout successful! TXID:', txid);
    // ─────────────────────────────────────────────────────────────────────

    // 5. [PPLNS UPDATE] Do NOT clear the shares. This leaves them as a rolling window for true PPLNS payouts!
    // await redis.del('pool:shares');
    console.log('PPLNS: Kept shares on the rolling conveyor belt for the next block payout.');
    // 6. Bonus Engine (Miner Bounty Program)
    try {
      const faucetBalance = await rpcCall('getbalance', ['*', 1], 'faucet');
      if (faucetBalance >= 1000) {
        
        // --- ADD SOLO MINER REWARDS TO BOUNTY CHECK ---
        const soloBlocks = await redis.lRange('solo:blocks', 0, -1);
        const soloRewards = {};
        for (const b of soloBlocks) {
          try {
            const data = JSON.parse(b);
            const rawWallet = data.wallet || parseMinerWorker(data.worker).wallet;
            const wallet = await resolveTnsToAddress(rawWallet);
            soloRewards[wallet] = (soloRewards[wallet] || 0) + 49500; // 49,500 TAR per block
          } catch (e) {}
        }

        // Combine shared pool payouts and solo rewards for the bounty check
        const allRewards = { ...payouts };
        for (const [wallet, reward] of Object.entries(soloRewards)) {
          allRewards[wallet] = (allRewards[wallet] || 0) + reward;
        }
        // ----------------------------------------------

        for (const [worker, reward] of Object.entries(allRewards)) {
          if (worker === feeWallet) continue; // Skip fee wallet

          const lifetimeKey = `miner:lifetime:${worker}`;
          
          // For solo miners, since they don't get paid here, we just want to ensure 
          // their lifetime total is AT LEAST their total solo blocks reward + pool reward.
          // Because the script runs hourly, if we just blindly incrByFloat solo blocks, 
          // it would add 49,500 *EVERY HOUR*. Instead, we set their lifetime to the Max of 
          // (current lifetime) OR (newly calculated allRewards if it's purely historical for solo)
          // Wait, actually, payouts are per-hour, soloRewards is all-time.
          // Better logic: `miner:lifetime:wallet` stores the all-time pool rewards.
          // For the bounty check, total_mined = lifetime_pool + all_time_solo.
          
          // Add this hour's pool reward to their permanent lifetime pool stats:
          let lifetimePool = 0;
          if (payouts[worker]) {
             lifetimePool = parseFloat(await redis.incrByFloat(lifetimeKey, payouts[worker]));
          } else {
             lifetimePool = parseFloat(await redis.get(lifetimeKey) || 0);
          }
          
          // Total mined = all-time pool + all-time solo
          const allTimeSolo = soloRewards[worker] || 0;
          const totalMined = lifetimePool + allTimeSolo;

          if (totalMined >= 20000) {
            const bonusClaimedKey = `miner:bonus:${worker}`;
            const alreadyClaimed = await redis.get(bonusClaimedKey);

            if (!alreadyClaimed) {
              const globalBountyKey = `miner:bounty_count`;
              const bountyCount = parseInt((await redis.get(globalBountyKey)) || '0');

              if (bountyCount < 4000) {
                // Execute Bonus Payout from Faucet Wallet
                const bonusTxid = await rpcCall('sendtoaddress', [worker, 1000], 'faucet');
                await redis.incr(globalBountyKey);
                await redis.set(bonusClaimedKey, '1');
                console.log('ðŸŽ‰ MINER BOUNTY AWARDED! 1,000 TAR to %s (Miner #%d). TXID: %s', sanitizeLog(worker), bountyCount + 1, bonusTxid);
              }
            }
          }
        }
      }
    } catch (bonusErr) {
      console.error('Bonus Engine error:', bonusErr.message);
    }

  } catch (err) {
    console.error('Payout error:', err.message);
  }
}

cron.schedule('0 * * * *', processPayouts);


    // ====== HTTP API ======

  // ====== 30-Second Stats Cache (prevents recalculating on every page refresh) ======
  let poolStatsCache = null;
  let poolStatsCacheTime = 0;
  const STATS_CACHE_TTL = 30000; // 30 seconds

  // ====== Standard Aggregator API (MiningPoolStats Format) ======
  // ====== Local TNS Resolution Proxy (same-origin for dashboard) ======
    app.get('/api/tns/resolve/:domain', async (req, res) => {
      try {
        const rawDomain = (req.params.domain || '').trim().toLowerCase();
        // First try querying local TNS engine on port 3005
        try {
          const localTns = await axios.get(`http://127.0.0.1:3005/api/tns/resolve/${encodeURIComponent(rawDomain)}`, { timeout: 2000 });
          if (localTns.data && localTns.data.success) {
            return res.json(localTns.data);
          }
        } catch (_) {}

        const addr = await resolveTnsToAddress(rawDomain);
        if (addr && addr !== rawDomain) {
          const resp = { success: true, domain: rawDomain, targetAddress: addr };
          if (rawDomain === 'tarcoin.tar') {
            resp.ipfsCid = 'bafybeicwjnjylokyieqkyiksuqorop6emgouvtapma7ygo4ntfkzl2cfxi';
          }
          return res.json(resp);
        }
        return res.status(404).json({ success: false, error: 'Domain not resolved' });
      } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
      }
    });

    app.get('/api/stats', async (req, res) => {
    try {
      // 1. Calculate Shared Pool Hashrate (count unique wallets AND total workers)
      let poolHashrate = 0;
      const activeWallets = new Set();
      let activeWorkers = 0;
      for (const [name, miner] of poolState.miners.entries()) {
        if (Date.now() - miner.lastSeen < 600000) {
          poolHashrate += minerHashrate(miner);
          const wallet = parseMinerWorker(name).wallet;
          activeWallets.add(wallet);
          activeWorkers++;
        }
      }
      const activeMiners = activeWallets.size;

      // 2. Calculate Solo Pool Hashrate (count unique wallets AND total workers)
      let soloHashrate = 0;
      const soloActiveWallets = new Set();
      let soloActiveWorkers = 0;
      for (const [name, miner] of soloState.miners.entries()) {
        if (Date.now() - miner.lastSeen < 600000) {
          soloHashrate += minerHashrate(miner);
          const wallet = parseMinerWorker(name).wallet;
          soloActiveWallets.add(wallet);
          soloActiveWorkers++;
        }
      }
      const soloActiveMiners = soloActiveWallets.size;

      // 3. Fetch Network Stats (Non-blocking fallback)
      let networkHashrate = 0;
      let networkDifficulty = 0;
      try {
        const miningInfo = await rpcCall('getmininginfo');
        if (miningInfo) {
          networkHashrate = miningInfo.networkhashps || 0;
          networkDifficulty = miningInfo.difficulty || 0;
        }
      } catch (e) {
        console.warn('Could not fetch getmininginfo for /api/stats:', e.message);
      }

      // Fetch recent blocks (combining PPLNS + SOLO)
      let combinedBlocks = [];
      if (redis) {
        try {
          const pplnsRaw = await redis.lRange('pool:blocks', 0, 19);
          const soloRaw = await redis.lRange('solo:blocks', 0, 19);
          combinedBlocks = [
            ...pplnsRaw.map(b => { try { return { ...JSON.parse(b), type: 'PPLNS' }; } catch (e) { return null; } }).filter(Boolean),
            ...soloRaw.map(b => { try { return { ...JSON.parse(b), type: 'SOLO' }; } catch (e) { return null; } }).filter(Boolean)
          ].sort((a, b) => (b.height || 0) - (a.height || 0));
        } catch (err) {}
      }

      const currentHeight = poolState.blockTemplate?.height || (combinedBlocks[0]?.height || 0);
      const lastBlockFound = combinedBlocks[0] || null;

      const safePplnsHashrate = (!isNaN(poolHashrate) && poolHashrate >= 0 ? poolHashrate : 0);
      const safeSoloHashrate = (!isNaN(soloHashrate) && soloHashrate >= 0 ? soloHashrate : 0);
      const combinedHashrate = safePplnsHashrate + safeSoloHashrate;
      const totalMiners = activeMiners + soloActiveMiners;
      const totalWorkers = activeWorkers + soloActiveWorkers;

      const rawLastTime = lastBlockFound ? lastBlockFound.time : Date.now();
      const lastBlockTimeSeconds = Math.floor(rawLastTime > 1e11 ? rawLastTime / 1000 : rawLastTime);

      const normalizedBlocks = combinedBlocks.slice(0, 10).map(b => ({
        ...b,
        time: Math.floor((b.time && b.time > 1e11) ? b.time / 1000 : (b.time || Math.floor(Date.now() / 1000)))
      }));

      // 4. Output Generic standard JSON (compatible with MiningPoolStats, Yiimp, MiningCore)
      res.json({
        pool_name: "TARCOIN Official Pool",
        coin: "TARCOIN",
        symbol: "TAR",
        algorithm: "SHA256d",
        fee: poolState.fee, // dynamic pool fee from POOL_FEE
        stratum_port: 3333,
        stratum_host: "stratum.tarcoin.org",
        hashrate: combinedHashrate,
        pool_hashrate: combinedHashrate,
        total_hashrate: combinedHashrate,
        miners: totalMiners,
        total_miners: totalMiners,
        workers: totalWorkers,
        total_workers: totalWorkers,
        height: currentHeight,
        current_block: currentHeight,
        block_height: currentHeight,
        network_height: currentHeight,
        last_block: lastBlockFound ? lastBlockFound.height : currentHeight,
        last_block_time: lastBlockTimeSeconds,
        pplns: {
          hashrate: safePplnsHashrate,
          miners: activeMiners,
          workers: activeWorkers
        },
        solo: {
          hashrate: safeSoloHashrate,
          miners: soloActiveMiners,
          workers: soloActiveWorkers
        },
        network_hashrate: networkHashrate,
        network_difficulty: networkDifficulty,
        blocks_found: normalizedBlocks
      });
    } catch (e) {
      res.status(500).json({ error: 'Internal server error' });
    }
  });
  app.get('/api/pool/stats', async (req, res) => {
    try {
      if (!redis) {
        return res.json({ status: 'offline', workers: {}, totalShares: 0, blocksFound: [], poolHashrate: 0 });
      }

      // Serve from cache if it is still fresh (within 30 seconds)
      if (poolStatsCache && (Date.now() - poolStatsCacheTime) < STATS_CACHE_TTL) {
        return res.json(poolStatsCache);
      }

      // 1. Fetch shares
      const sharesData = await redis.lRange('pool:shares', 0, 999999); // Last 1,000,000 shares
      const workers = {};
      let totalShares = 0;

      sharesData.forEach((s) => {
        try {
          const { worker, time } = JSON.parse(s);
          const wallet = parseMinerWorker(worker).wallet;
          if (!workers[wallet]) workers[wallet] = { shares: 0, lastSeen: 0, difficulty: 0 };
          workers[wallet].shares++;
          if (time > workers[wallet].lastSeen) workers[wallet].lastSeen = time;
          // Attach live difficulty from miners map if available
          const minerState = poolState.miners.get(worker) || poolState.miners.get(wallet);
          if (minerState && minerState.difficulty) workers[wallet].difficulty = minerState.difficulty;
          totalShares++;
        } catch(e) {}
      });

      // 2. Fetch recent PPLNS blocks (only true shared pool blocks)
      const pplnsBlocksData = await redis.lRange('pool:blocks', 0, 19);
      const blocksFound = pplnsBlocksData
        .map(b => { try { return JSON.parse(b); } catch (e) { return null; } })
        .filter(Boolean)
        .sort((a, b) => (b.height || 0) - (a.height || 0));
      const currentHeight = poolState.blockTemplate?.height || (blocksFound[0]?.height || 0);

      // 3. Calculate true Pool Hashrate and active miners from live state (not shares)
      let poolHashrate = 0;
      const liveWallets = new Set();
      for (const [name, miner] of poolState.miners.entries()) {
        if (Date.now() - miner.lastSeen < 600000) { // Active in last 10 mins
          poolHashrate += minerHashrate(miner);
          const w = parseMinerWorker(name).wallet;
          liveWallets.add(w);
          if (workers[w]) workers[w].difficulty = miner.difficulty;
        }
      }

      // Keep all valid Tarcoin addresses (tar1... or .tar) with shares or currently active
      const cleanWorkers = {};
      let cleanTotalShares = 0;
      for (const [w, data] of Object.entries(workers)) {
        const isValidTar = w.startsWith('tar1') || w.endsWith('.tar');
        const isActive = liveWallets.has(w);
        if (isValidTar && (data.shares > 0 || isActive)) {
          cleanWorkers[w] = data;
          cleanTotalShares += data.shares;
        }
      }

      const poolStatsResponse = {
        status: 'Online',
        stratum: 'stratum+tcp://stratum.tarcoin.org:3333',
        algorithm: 'SHA256d',
        activeMiners: liveWallets.size,
        totalShares: cleanTotalShares,
        workers: cleanWorkers,
        blocksFound,
        height: currentHeight,
        blockHeight: currentHeight,
        currentBlock: currentHeight,
        poolHashrate
      };

      // Save to cache and send response
      poolStatsCache = poolStatsResponse;
      poolStatsCacheTime = Date.now();
      res.json(poolStatsResponse);

    } catch (e) {
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  // ====== Solo Stats API ======
  app.get('/api/solo/stats', async (req, res) => {
    try {
      // 1. Build solo workers from live soloState
      const workers = {};
      for (const [name, miner] of soloState.miners.entries()) {
        const wallet = parseMinerWorker(name).wallet;
        if (!workers[wallet]) workers[wallet] = { shares: 0, lastSeen: 0, difficulty: 0 };
        workers[wallet].shares += miner.validShares || 0;
        if (miner.lastSeen > workers[wallet].lastSeen) workers[wallet].lastSeen = miner.lastSeen;
        workers[wallet].difficulty = miner.difficulty || 0;
      }

      // 2. Fetch recent solo blocks
      let blocksFound = [];
      if (redis) {
        const blocksData = await redis.lRange('solo:blocks', 0, 9);
        blocksFound = blocksData.map(b => JSON.parse(b));
      }

      // 3. Calculate Solo Hashrate
      let soloHashrate = 0;
      for (const [name, miner] of soloState.miners.entries()) {
        if (Date.now() - miner.lastSeen < 600000) {
          soloHashrate += minerHashrate(miner);
        }
      }

      res.json({
        status: soloState.miners.size > 0 ? 'Online' : 'Waiting',
        stratum: 'stratum+tcp://stratum.tarcoin.org:3334',
        algorithm: 'SHA256d',
        fee: soloState.fee,
        activeMiners: Object.keys(workers).length,
        workers,
        blocksFound,
        soloHashrate,
      });
    } catch (e) {
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  // ====== Per-Wallet Stats API (Shared Pool) ======
  app.get('/api/pool/miner/:wallet', async (req, res) => {
    try {
      const rawQueryWallet = parseMinerWorker(req.params.wallet.trim()).wallet.toLowerCase();
      let wallet = rawQueryWallet;
      if (wallet.endsWith('.tar')) {
        wallet = (await resolveTnsToAddress(wallet)).toLowerCase();
      }

      // 1. Fetch shares for this wallet
      const sharesData = redis ? await redis.lRange('pool:shares', 0, 99999) : []; // Last 100,000 shares
      let walletShares = 0;
      let lastSeen = 0;
      let totalShares = 0;

      sharesData.forEach((s) => {
        try {
          const { worker, time } = JSON.parse(s);
          const rawW = parseMinerWorker(worker).wallet.toLowerCase();
          totalShares++;
          let matches = (rawW === wallet || rawW === rawQueryWallet);
          if (!matches && rawW.endsWith('.tar')) {
            const cachedAddr = tnsResolutionCache.get(rawW)?.address?.toLowerCase();
            if (cachedAddr && (cachedAddr === wallet || cachedAddr === rawQueryWallet)) {
              matches = true;
            }
          }
          if (matches) {
            walletShares++;
            if (time > lastSeen) lastSeen = time;
          }
        } catch(e) {}
      });

      // 2. Live hashrate from miners map
      let hashrate = 0;
      let difficulty = 0;
      let workers = [];
      for (const [name, miner] of poolState.miners.entries()) {
        const rawW = parseMinerWorker(name).wallet.toLowerCase();
        let matches = (rawW === wallet || rawW === rawQueryWallet);
        if (!matches && miner.resolvedAddress) {
          matches = (miner.resolvedAddress === wallet || miner.resolvedAddress === rawQueryWallet);
        }
        if (!matches && rawW.endsWith('.tar')) {
          const cachedAddr = tnsResolutionCache.get(rawW)?.address?.toLowerCase();
          if (cachedAddr && (cachedAddr === wallet || cachedAddr === rawQueryWallet)) {
            matches = true;
          }
        }
        if (matches) {
          const workerHashrate = minerHashrate(miner);
          hashrate += workerHashrate;
          difficulty = miner.difficulty;
          workers.push({
            name,
            hashrate: workerHashrate,
            difficulty: miner.difficulty,
            lastSeen: miner.lastSeen,
            validShares: miner.validShares || 0,
          });
        }
      }

      // 3. Estimated share of next block payout
      const sharePercent = totalShares > 0 ? ((walletShares / totalShares) * 100).toFixed(2) : '0.00';
      const BLOCK_REWARD = Math.floor(50000 * (1 - (poolState.fee / 100))); // Dynamic: 50,000 at 0%, 49,500 at 1%
      const estimatedPayout = totalShares > 0 ? ((walletShares / totalShares) * BLOCK_REWARD).toFixed(2) : '0.00';

      // 4. Blocks found by this wallet
      let blocksFound = [];
      if (redis) {
        const blocksData = await redis.lRange('pool:blocks', 0, 49);
        blocksFound = blocksData.map(b => JSON.parse(b)).filter(b => {
          const rawW = parseMinerWorker(b.worker || '').wallet.toLowerCase();
          let matches = (rawW === wallet || rawW === rawQueryWallet);
          if (!matches && rawW.endsWith('.tar')) {
            const cachedAddr = tnsResolutionCache.get(rawW)?.address?.toLowerCase();
            if (cachedAddr && (cachedAddr === wallet || cachedAddr === rawQueryWallet)) {
              matches = true;
            }
          }
          return matches;
        });
      }

      // 5. Hashrate history for chart
      let hashrateHistory = [];
      if (redis) {
        const histKey = `miner:hashrate_history:${wallet}`;
        const histData = await redis.lRange(histKey, 0, 287); // Last 288 points (~30 mins at 10s intervals)
        // lPush stores newest first, so reverse to get oldest->newest for chart
        hashrateHistory = histData.reverse().map(h => JSON.parse(h));
      }

      res.json({
        wallet: req.params.wallet,
        resolvedAddress: wallet,
        found: walletShares > 0 || workers.length > 0,
        shares: walletShares,
        totalPoolShares: totalShares,
        sharePercent,
        estimatedPayout,
        hashrate,
        difficulty,
        lastSeen,
        workers,
        blocksFound,
        hashrateHistory,
      });
    } catch (e) {
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  // ====== Per-Wallet Stats API (Solo Pool) ======
  app.get('/api/solo/miner/:wallet', async (req, res) => {
    try {
      const rawQueryWallet = parseMinerWorker(req.params.wallet.trim()).wallet.toLowerCase();
      let wallet = rawQueryWallet;
      if (wallet.endsWith('.tar')) {
        wallet = (await resolveTnsToAddress(wallet)).toLowerCase();
      }

      // 1. Live data from soloState
      let shares = 0;
      let hashrate = 0;
      let difficulty = 0;
      let lastSeen = 0;
      let workers = [];

      for (const [name, miner] of soloState.miners.entries()) {
        const rawW = parseMinerWorker(name).wallet.toLowerCase();
        let matches = (rawW === wallet || rawW === rawQueryWallet);
        if (!matches && miner.resolvedAddress) {
          matches = (miner.resolvedAddress === wallet || miner.resolvedAddress === rawQueryWallet);
        }
        if (!matches && rawW.endsWith('.tar')) {
          const cachedAddr = tnsResolutionCache.get(rawW)?.address?.toLowerCase();
          if (cachedAddr && (cachedAddr === wallet || cachedAddr === rawQueryWallet)) {
            matches = true;
          }
        }
        if (matches) {
          const workerHashrate = minerHashrate(miner);
          hashrate += workerHashrate;
          shares += miner.validShares || 0;
          difficulty = miner.difficulty;
          if (miner.lastSeen > lastSeen) lastSeen = miner.lastSeen;
          workers.push({
            name,
            hashrate: workerHashrate,
            difficulty: miner.difficulty,
            lastSeen: miner.lastSeen,
            validShares: miner.validShares || 0,
          });
        }
      }

      // 2. Solo blocks found by this wallet
      let blocksFound = [];
      if (redis) {
        const blocksData = await redis.lRange('solo:blocks', 0, 49);
        blocksFound = blocksData.map(b => JSON.parse(b)).filter(b => {
          const rawW = parseMinerWorker(b.worker || '').wallet.toLowerCase();
          let matches = (rawW === wallet || rawW === rawQueryWallet);
          if (!matches && rawW.endsWith('.tar')) {
            const cachedAddr = tnsResolutionCache.get(rawW)?.address?.toLowerCase();
            if (cachedAddr && (cachedAddr === wallet || cachedAddr === rawQueryWallet)) {
              matches = true;
            }
          }
          return matches;
        });
      }

      // 3. Hashrate history for chart
      let hashrateHistory = [];
      if (redis) {
        const histKey = `miner:hashrate_history:${wallet}`;
        const histData = await redis.lRange(histKey, 0, 287); // Last 288 points (~30 mins at 10s intervals)
        hashrateHistory = histData.reverse().map(h => JSON.parse(h));
      }

      res.json({
        wallet: req.params.wallet,
        resolvedAddress: wallet,
        found: shares > 0 || workers.length > 0,
        shares,
        hashrate,
        difficulty,
        lastSeen,
        workers,
        blocksFound,
        hashrateHistory,
        blockReward: 49500,
      });
    } catch (e) {
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  // path is already required at the top of the file
  app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, '../public/dashboard.html'));
  });

  // ---- MiningPoolStats-compatible /api/blocks endpoint ----
  // Returns pool-found blocks in a format MiningPoolStats can parse to fill the "Blocks" column
  app.get('/api/blocks', async (req, res) => {
    try {
      let blocks = [];
      if (redis) {
        const pplnsRaw = await redis.lRange('pool:blocks', 0, 99);
        const soloRaw  = await redis.lRange('solo:blocks',  0, 99);
        blocks = [
          ...pplnsRaw.map(b => { try { return { ...JSON.parse(b), pool_type: 'PPLNS' }; } catch(e){ return null; } }).filter(Boolean),
          ...soloRaw.map(b  => { try { return { ...JSON.parse(b), pool_type: 'SOLO'  }; } catch(e){ return null; } }).filter(Boolean)
        ]
        .sort((a, b) => (b.height || 0) - (a.height || 0))
        .map(b => ({
          height:     b.height     || 0,
          hash:       b.hash       || '',
          time:       Math.floor((b.time && b.time > 1e11) ? b.time / 1000 : (b.time || Math.floor(Date.now()/1000))),
          difficulty: b.difficulty || 0,
          shares:     b.shares     || 0,
          reward:     b.reward     || 50000,
          pool_type:  b.pool_type,
          worker:     b.worker     || b.wallet || '',
          orphan:     false,
          confirmed:  true
        }));
      }
      res.json({ data: blocks, count: blocks.length });
    } catch (e) {
      res.status(500).json({ error: 'Internal server error', data: [], count: 0 });
    }
  });

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'tarcoin-mining-pool', timestamp: Date.now() });
});

// ====== Faucet API ======
app.post('/api/faucet', faucetLimiter, async (req, res) => {
  try {
    const { address, token } = req.body;
    const ip = getClientIp(req);

    if (!address) {
      return res.status(400).json({ error: 'Address is required' });
    }

    if (!token) {
      return res.status(400).json({ error: 'Bot verification token is required' });
    }

    // 0. Cloudflare Turnstile Verification
    const turnstileSecret = process.env.TURNSTILE_SECRET_KEY;
    if (turnstileSecret) {
      const verifyRes = await axios.post(
        'https://challenges.cloudflare.com/turnstile/v0/siteverify',
        `secret=${encodeURIComponent(turnstileSecret)}&response=${encodeURIComponent(token)}&remoteip=${encodeURIComponent(ip)}`,
        { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
      );
      if (!verifyRes.data.success) {
        return res.status(400).json({ error: 'Bot verification failed. Please refresh and try again.' });
      }
    }

    // 1. Basic format validation
    if (!address.startsWith('tar1') && !address.startsWith('T')) {
      return res.status(400).json({ error: 'Invalid address format' });
    }

    // 2. Rate limiting check via Redis
    if (redis) {
      const ipCheck = await redis.get(`faucet:ip:${ip}`);
      if (ipCheck) return res.status(429).json({ error: 'You have already claimed TAR today. Please come back in 24 hours!' });
      
      const addrCheck = await redis.get(`faucet:address:${address}`);
      if (addrCheck) return res.status(429).json({ error: 'This address has already claimed TAR today.' });
    }

    // 3. Cryptographic validation via Tarcoind
    const validation = await rpcCall('validateaddress', [address], 'faucet');
    if (!validation.isvalid) {
      return res.status(400).json({ error: 'Address is invalid on the blockchain' });
    }

    // 4. Check faucet wallet balance
    const balance = await rpcCall('getbalance', ['*', 1], 'faucet');
    if (balance < 100) {
      return res.status(503).json({ error: 'The Faucet reward limit has been reached. Thank you to the 10,000 early adopters who joined the TARCOIN network!' });
    }

    // 5. Record rate limits BEFORE sending (prevent double-spend if Redis fails after send)
    if (redis) {
      await redis.setEx(`faucet:ip:${ip}`, 315360000, '1');
      await redis.setEx(`faucet:address:${address}`, 315360000, '1');
    }

    // 6. Send TAR
    const txid = await rpcCall('sendtoaddress', [address, 100], 'faucet');

    console.log('ÃƒÆ’Ã‚Â°Ãƒâ€¦Ã‚Â¸Ãƒâ€¦Ã‚Â¡Ãƒâ€šÃ‚Â° Faucet payout sent! 100 TAR to %s. TXID: %s', sanitizeLog(address), txid);
    res.json({ success: true, txid, amount: 100 });

  } catch (err) {
    console.error('Faucet error:', err.message);
    res.status(500).json({ error: 'Internal server error processing faucet claim' });
  }
});

async function start() {
  await initRedis();
  await refreshBlockTemplate();
  app.listen(PORT, () => {
    console.log(`TARCOIN Mining Pool HTTP API running on port ${PORT}`);
  });
  stratumServer.listen(3333, '0.0.0.0', () => {
    console.log(`Stratum TCP server running on port 3333`);
  });
}

start();








