# TIP-0003: Post-Quantum Cryptography (PQC)
## Opt-In SegWit Witness v2 Quantum-Resistant Signatures

- **TIP Number:** 0003
- **Title:** Post-Quantum Cryptography (PQC) Opt-In Witness v2 Signatures
- **Author:** Tarcoin Core Developers
- **Status:** Draft
- **Type:** Standards Track (Consensus / Soft Fork)
- **Created:** 2026-12-04
- **Requires:** BIP-141 (SegWit), BIP-350 (Bech32m), NIST FIPS 204 (ML-DSA)

---

## 1. Abstract

TIP-0003 specifies a backward-compatible, **soft-fork upgrade path** introducing quantum-resistant digital signatures to Tarcoin Layer-1 using **NIST FIPS 204 (`ML-DSA`)** inside **SegWit Witness Version 2 (Bech32m)** outputs.

Key design goals:
* **Opt-In Migration:** Existing `P2WPKH` (`tar1q...`) and `P2PKH` (`T...`) addresses remain 100% valid with zero forced migration.
* **Zero Mining Disruption:** Tarcoin's `SHA-256d` Proof-of-Work remains unchanged; ASIC and Bitaxe miners continue operating normally.
* **Standards-Aligned:** Uses finalized NIST Post-Quantum Cryptography standard **FIPS 204 (`ML-DSA-44` / `ML-DSA-65` / `ML-DSA-87`)**.
* **TNS-1 Compatible:** Existing `.tar` domains (TIP-0001) can point to Witness v2 quantum-safe addresses without modifying Layer-1 naming records.

---

## 2. Cryptographic Threat Model

| Primitive | Usage in Tarcoin | Quantum Algorithm Impact | Mitigation |
| :--- | :--- | :--- | :--- |
| **SHA-256d** | Proof-of-Work, Tx/Block Hashing, Merkle Trees | Grover's Algorithm ($2^{256} \rightarrow 2^{128}$) | Already quantum-resilient; no change required |
| **HASH160** | Address derivation (`SHA-256 + RIPEMD-160`) | Public keys hidden until UTXO is spent | Avoid address reuse; migrate long-term cold storage |
| **ECDSA (`secp256k1`)** | Transaction signature verification | Shor's Algorithm (polynomial-time key recovery once pubkey is exposed) | **Replaced opt-in by NIST FIPS 204 (`ML-DSA`) in Witness v2** |

---

## 3. Specification

### 3.1. Output Script (`scriptPubKey`)

A TIP-0003 output is a standard SegWit **Witness Version 2** program (`34 bytes` total):

```text
OP_2 <32-byte SHA256(alg_id || pubkey_pqc)>
```

Addresses are encoded with **Bech32m (BIP-350)** using Tarcoin's native human-readable parts (`tar` on Mainnet, `ttar` on Testnet, `rtar` on Regtest), producing `tar1z...` addresses distinct from `tar1q...` (Witness v0).

### 3.2. Supported Signature Algorithms

| `alg_id` | Standard | Public Key Size | Signature Size | Security Level |
| :--- | :--- | :--- | :--- | :--- |
| `0x01` | NIST FIPS 204 `ML-DSA-44` | `1,312 bytes` | `2,420 bytes` | NIST Category 2 (~128-bit PQ) |
| `0x02` | NIST FIPS 204 `ML-DSA-65` | `1,952 bytes` | `3,309 bytes` | NIST Category 3 (~192-bit PQ) |
| `0x03` | NIST FIPS 204 `ML-DSA-87` | `2,592 bytes` | `4,627 bytes` | NIST Category 5 (~256-bit PQ) |

### 3.3. Witness Stack & Validation

To spend a Witness v2 output, the transaction witness must contain exactly two items:

```text
witness: [ <signature_pqc>, <alg_id (1 byte) || pubkey_pqc> ]
```

Consensus validation rules (post-activation):
1. Verify `witness.size() == 2`.
2. Verify `SHA256(witness[1]) == program` (the 32-byte commitment in `scriptPubKey`).
3. Parse `alg_id = witness[1][0]` and verify `pubkey_pqc` length matches `alg_id`.
4. Compute the BIP-143/BIP-341-style signature digest (`sighash`) over the transaction inputs/outputs.
5. Verify `ML-DSA.Verify(pubkey_pqc, sighash, witness[0]) == true`.

*(Pre-activation, Witness v2 remains an `anyone-can-spend` soft-fork hook per BIP-141, protected by standardness rules against relay prior to activation.)*

---

## 4. Wallet & Cold Storage Compatibility

* **SLIP-0044 Coin Type:** Retains `5050'` (`m/84'/5050'/0'/0/0` for legacy SegWit v0; deterministic `ML-DSA` key expansion via HKDF-SHA512 from a dedicated hardened account path `m/84'/5050'/1'/0/0` for SegWit v2).
* **Cold Storage Migration:** Long-term treasury/cold storage reserves can sweep into `tar1z...` addresses cleanly once Testnet validation and Mainnet soft-fork activation complete.

---

## 5. Rollout Roadmap

1. **Phase 1 — Draft & Testnet Prototype (Current):** Publish TIP-0003 specification and benchmark `ML-DSA-44` verification in `tarcoind` on Regtest.
2. **Phase 2 — Public Testnet (`ttar1z...`):** Activate Witness v2 on Tarcoin Testnet with reference CLI/Qt signing and TNS-1 resolution support.
3. **Phase 3 — Mainnet Soft Fork:** Deploy via BIP-9 miner signaling (`>= 95%` threshold over a retarget window) with zero disruption to existing UTXOs or miners.
