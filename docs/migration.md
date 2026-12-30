# Migrating

Breaking changes between versions of `@adraffy/ezccip`. See the [README](../README.md) for the current API.

## Migrating from 0.3.0

- `RecoverableProtocolName` (0.3.0) &rarr; `SignedFormat` (still `"ens" | "tor"`): whether the signer is recovered is up to the verifier, not the format
- `ensProtocol()` and `torProtocol()` return a `SignerProtocol`, whose `signerAddress` is an `Address`, not `Address | undefined`

## Migrating from 0.2

- signers live in protocols: `new EZCCIP({ signer, protocol: "tor" })` &rarr; `new EZCCIP({ protocol: torProtocol(signer) })`, and `{ signer }` alone (was `"ens"`) &rarr; `ensProtocol(signer)`
- protocols are objects, not names: `"raw"` &rarr; `rawProtocol`, and `ctx.protocol.name` is the name
- `ezccip.signer` and `ezccip.signerAddress` &rarr; `ezccip.protocol = ...` and `ezccip.protocol.signerAddress`
- `ctx.signer` and the `signer` option of `handleRequest()` &rarr; set `protocol` instead
- `serveEZCCIP(resolve, { signer })` &rarr; `serveEZCCIP(resolve, { protocol: ensProtocol(signer) })`
- `EZCCIPServer.context` (the TOR context) is removed; the startup log shows the signer
- `SignedProtocol` &rarr; `SignedFormat` (still `"ens" | "tor"`, for `signResponse`, `getResponseHash`, and `recoverResponse`; named `RecoverableProtocolName` in 0.3.0)
- `verifyResponse` &rarr; `recoverResponse` (same parameters and checks; it only applies when the signer is recovered from a secp256k1 ECDSA signature)

## Migrating from 0.1

- `ethers` &rarr; `viem` (peer dependency); values are `Hex` strings and `bigint`
- `signingKey` and `protocol: "tor"` &rarr; `protocol: torProtocol(privateKey)` (private key or viem `LocalAccount`); the default is `rawProtocol` (was `"tor"`); change it later with `ezccip.protocol = ...`
- `serve()` from `@adraffy/ezccip/serve` &rarr; `serveEZCCIP(ezccip, options)` or `serveEZCCIP(resolve, options)` (the default signing key is random; `server` is still a `node:http` server; `signer` &rarr; `ezccip.protocol.signerAddress`; `context` is gone; `resolvers` &rarr; `parseOrigin`); or `createFetchHandler(ezccip)` for fetch-based runtimes
- `register(abi, impl)` &rarr; one function per call: `addFunctionHandler(signature | AbiFunction, (args, ctx, history) => ...)` or `addAbiHandler(abi, functionName, ...)`; signatures must be valid human-readable ABI, starting with `function `
- extra context keys (eg. `context.ip`) &rarr; `ctx.extra.ip`
- `ttlSec` &rarr; `ttl`, `context.signingKey` &rarr; `ctx.protocol = ensProtocol(key)`, and `context.history` &rarr; the handler's third argument
- `enableENSIP10(fn, options)` &rarr; `enableENSIP10({ resolve: fn, ...options })`; `throwErrors` &rarr; `throwUnsupported`
- `addr()` values for EVM coin types must be 20 bytes (were truncated or padded)
- unknown functions are `404` and bad calldata `400` (both were `500`); non-`CCIPReadError` messages are hidden from clients
- `handleRead(sender, calldata, config)` &rarr; `handleRequest(sender, calldata, { origin, chainId, protocol, ttl, extra })`
- `log` / `formatError` options &rarr; `log: boolean` on `serveEZCCIP` (default on) and `createFetchHandler`
- `serveEZCCIP` sets `ctx.extra.ip`; `context.url` is gone (use `parseOrigin` or call `handleRequest()` yourself)
- the origin is read from the query (`?origin=0x...&chainId=1`), not the first `/0x...` path component; for existing URLs with the origin in the path, pass `parseOrigin: (url) => ({ origin: url.pathname.match(/\/(0x[0-9a-f]{40})(?=\/|$)/i)?.[1] })`
- `recursionLimit` removed &mdash; `multicall` is only allowed at the top level (see [Multicall](https://github.com/adraffy/ezccip.js/blob/main/README.md#multicall))
- `History` only builds the log line: set `name` or `show` (an array, or `false`); `enter()` &rarr; `addChild()`, `then()` &rarr; `addInner()`, `next` &rarr; `inner`
- `ENSRecord.ABI(contentTypes)` receives a `bigint` and returns `type` as a `bigint`; `pubkey()` returns `x` and `y` as `bigint` or `Hex` (no `number`)
- `unreachableAsEmpty` removed &mdash; return `{}` from `resolve` for names that exist without records (see [Unknown names vs empty records](https://github.com/adraffy/ezccip.js/blob/main/README.md#unknown-names-vs-empty-records))
- `labels_from_dns_encoded` &rarr; `dnsDecodeLabels` (or `dnsDecodeName` for the joined name), `error_with` &rarr; `CCIPReadError`
- `RESOLVE_ABI` &rarr; `resolverAbi`; `multicall` is no longer a handler (`findHandler("multicall")` is `undefined`)
