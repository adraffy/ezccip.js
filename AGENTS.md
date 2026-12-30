# AGENTS.md

Guidance for coding agents working on **ezccip.js** (`@adraffy/ezccip`), a turnkey [EIP-3668 CCIP-Read](https://eips.ethereum.org/EIPS/eip-3668) gateway library for ENS and arbitrary offchain functions.

## Commands

```sh
bun install
bun run check    # tsc --noEmit (src, test, scripts)
bun run lint     # biome check
bun run format   # biome check --write (format + organize imports + safe fixes)
bun test         # bun:test, includes type assertions via expectTypeOf / @ts-expect-error
bun run build    # tsc -p tsconfig.build.json -> dist/ (ESM + .d.ts)
bun run start    # scripts/demo.ts on :8016 (or PORT)
bun run smoke    # build, then run scripts/smoke.mjs against dist/ on Node
```

Before finishing a change, run `bun run check && bun run lint && bun test`. If you touch exports, types, or imports in `src/`, also run `bun run build` and make sure `dist/*.d.ts` contains no `.ts` import specifiers.

## Stack and constraints

- **Bun** for tooling and tests. The library itself is runtime-agnostic: core code only uses web standards (`Request`, `Response`, `URL`), and `src/serve.ts` only uses `node:http`, which Node, Bun, and Deno all support. Never use `Bun.*` APIs in `src/`. Build types are `["node"]`, so emitted `.d.ts` files don't depend on Bun types.
- **viem** is a **peer dependency**: use it for all ABI coding, hashing, addresses, and signing. Do not add ethers, ox (directly), or other crypto libraries.
- **abitype** is a dependency for types only (`AbiParametersToPrimitiveTypes`, `ExtractAbiFunction`, `ExtractAbiFunctionNames`), since viem does not re-export them.
- **TypeScript 7** (`tsc` is the native compiler), `strict` + `noUncheckedIndexedAccess`.
- **ESM-only**. No CommonJS build.
- **Biome** for formatting and lint: tabs, double quotes, 120 columns. Do not hand-format; run `bun run format`.
- **Markdown** isn't formatted by Biome. Indent code blocks in `README.md` with 4 spaces, not tabs: GitHub and npm render tabs 8 wide.

## Layout

```
src/
  index.ts      public API; explicit named exports only (no `export *`)
  ezccip.ts     EZCCIP class: addFunctionHandler/addAbiHandler/findHandler, dispatch, built-in multicall, handleRequest(sender, calldata, options). No HTTP.
  context.ts    ReadContext: the request's shared, mutable state (ctx)
  types.ts      shared public types: Handler, HandlerFunction, HandlerResult, BytesLike
  http.ts       shared HTTP pieces: parse GET path / POST body, originFromQuery, CORS headers, describeError (internal)
  fetch.ts      createFetchHandler(): fetch(Request) => Response adapter
  signing.ts    Protocol objects (rawProtocol, ensProtocol, torProtocol), Signer/SignerLike, signResponse, recoverResponse
  history.ts    History: per-call log entry; tree via children (multicall) and inner (resolve)
  errors.ts     CCIPReadError (carries HTTP status); publicErrorMessage, encodeErrorString (internal)
  serve.ts      serveEZCCIP(): node:http quick server (Node, Bun, Deno), separate export "@adraffy/ezccip/serve"
  utils.ts      small internal helpers (not exported)
  ens/
    abi.ts      resolverAbi (public) and its SCREAMING_CASE items (internal)
    ensip10.ts  ENSRecord, processENSIP10, createENSIP10Handler
    coin-type.ts, dns.ts
scripts/demo.ts   demo server
scripts/smoke.mjs runs dist/ on any runtime (CI runs it on Node 20/22/24)
.github/workflows/ci.yml       bun: check, lint, test, build, smoke; node: build, smoke
.github/workflows/release.yml  on a published GitHub release: test, then npm publish (trusted publishing)
test/           mirrors src/ (test/ens/* for src/ens/*)
docs/migration.md  breaking changes per version (linked from the README)
```

## Conventions

- **Relative imports use `.js` extensions** (`import { x } from "./http.js"`), even though the files are `.ts`. `tsc` does not rewrite `.ts` specifiers inside emitted `.d.ts` files, so `.ts` imports break consumers.
- **Types come from the ABI.** `addFunctionHandler(fn, handler)` takes a human-readable signature that must start with `function ` (parsed as-is by viem's `parseAbiItem`) or a viem `AbiFunction`. `addAbiHandler(abi, functionName, handler)` takes an `Abi` or human-readable signatures (eg. with `struct`s) and a name that must not be overloaded; it delegates to `addFunctionHandler`. Keep them as separate methods with one signature each, not overloads. The handler's `args` and return tuple are inferred from the function: keep this inference working, and add `expectTypeOf` / `@ts-expect-error` checks in tests when you change handler or context types.
- **Handler signature** is `(args, ctx, history) => result`, like the original. `ctx` is a `ReadContext`: one plain object per request, shared by every call in it (including `multicall` subcalls). `origin`, `protocol`, `ttl`, and `extra` are plain mutable fields with no getters/setters; `origin` and `ttl` are validated once, when signing (`#sign`). `history` is the per-call log entry. Sign with the `calldata` local in `handleRequest`, never `ctx.calldata`.
- **`multicall`** is handled in `#call`, not registered as a handler, so it can't be replaced and isn't listed in `handlers`.
- **`History`** only exists to build the log line: `name`, `show` (`readonly unknown[] | false`), `error`, `children`, `inner`. Don't add fields that aren't printed.
- **Public exports** are listed explicitly in `src/index.ts`. Keep internal helpers (eg. `encodeErrorString`, `formatCoinType`, the ABI items) out of it; tests may import internal modules directly.
- **Unknown vs empty**: a record provider returning nothing (`undefined`/`null`) means `UnreachableName`; `{}` means the name exists with empty records. There is no option for this.
- **ENSIP-10 answers** are built from typed ABI items in `src/ens/abi.ts` via `profile(abiItem, answer)`, so `args` and results are type-checked. Add new profiles the same way. EVM `addr()` values must be 20 bytes or empty (`toEVMAddress`).
- **Object parameters**: `enableENSIP10({ resolve, ...options })` (returns the instance, for chaining) and the signing functions take a single object. `serveEZCCIP` takes an `EZCCIP` or a `resolve` function, then options; only the `resolve` form creates the instance, with `ensProtocol` and a random key unless `protocol` is given.
- **Multicall** is only answered as the outer call; subcalls cannot be `multicall()`. Inside `resolve()`, `processENSIP10` allows one `multicall()` at the top of the inner data, and its subcalls cannot be `multicall()` either. There is no recursion limit option.
- **Results**: a tuple is ABI-encoded with the function outputs, and `Hex`/`Uint8Array` is treated as already encoded. Returning nothing is only allowed (by type) for functions without outputs.
- **Options are private**: `EZCCIP` copies its options at construction. Don't add a public `options` property; expose accessors if something is needed (eg. `protocol` has a getter and a validating setter).
- **Protocols are objects** `{ name, signerAddress?, sign(parameters) }` and own their signer: `rawProtocol` (default), `ensProtocol(signer)`, `torProtocol(signer)` (both typed `SignerProtocol`, with a required `signerAddress`), or a user's own. There is no separate `signer` option or `ctx.signer`; changing the signer means setting `protocol`. `checkProtocol` (internal) runs only at the boundaries (constructor, setter, `handleRequest` option); `#sign` calls `ctx.protocol.sign({ origin, chainId, expires, calldata, result })`. There is no `verify` on protocols: the resolver contract verifies, and `recoverResponse` is a test helper for `"ens"`/`"tor"` that recovers a secp256k1 ECDSA signer. `"ens"`/`"tor"` (`SignedFormat`) are only layouts: a verifier may instead check a known signer (eg. ERC-7913, with any signature from `sign()`), so don't name or document them as "recoverable".
- **Errors**: `CCIPReadError` messages and statuses reach clients (400 bad input, 404 unknown function/profile, 405 method, 413 body too large in `serveEZCCIP`). Any other error is a 500 with message `"internal error"` (see `publicErrorMessage`); the real error goes to `History` and the adapters' log. Inside `multicall`, failed subcalls are encoded as `Error(string)` using the same rule.
- **Generic naming** follows viem: lowercase type parameters (`abiFunction`, `functionName`), `XParameters` / `XReturnType` for function inputs and outputs, object parameters for public functions with more than two inputs.
- **`extra`** is `ctx.extra: Record<string, unknown>`, not generic. Callers of `handleRequest()` fill it: `serveEZCCIP` copies its `extra` option and sets `ip`; `createFetchHandler` copies the fields of its second argument (eg. Cloudflare `env`).
- **Origin comes from the query**: `?origin=0x...&chainId=1` (`originFromQuery`, the default `parseOrigin`, which returns `{ origin?, chainId? }`). Don't parse addresses out of path components. `chainId` is `ctx.chainId` (readonly, not signed).
- **Core has no HTTP.** `EZCCIP` knows nothing about `Request`, CORS, URLs, or origin parsing. `handleRequest(sender, calldata, { origin, chainId, protocol, ttl, extra })` validates input, throws `CCIPReadError`s, and returns `{ data, context, history }`; origin defaults to `sender`. HTTP lives in the adapters, `createFetchHandler` (`src/fetch.ts`) and `serveEZCCIP` (`src/serve.ts`), which each do their own try/catch, logging, and response; they share only parsing helpers, CORS headers, and the options `cors`, `parseOrigin`, `log`. `serveEZCCIP` reads `{sender, data}` straight from the `node:http` request; don't route it through a fetch `Request`.
- **No signal handlers or global side effects in `src/`.** `serveEZCCIP` logs, but process lifecycle belongs to the caller (see `scripts/demo.ts`).
- Public API changes should update `README.md`, `docs/migration.md` (for breaking changes), and `src/index.ts`.

## Signing protocols

- `ensProtocol` (`"ens"`): hash `keccak256(0x1900 . origin . uint64 expires . keccak256(calldata) . keccak256(result))`, response `abi.encode(bytes result, uint64 expires, bytes sig)`.
- `torProtocol` (`"tor"`): hash `keccak256(origin . uint64 expires . keccak256(calldata) . keccak256(result))`, response `abi.encode(bytes sig, uint64 expires, bytes result)`.
- `rawProtocol` (`"raw"`): the result itself.

These layouts must match the onchain verifiers. `test/signing.test.ts` pins them; don't change them without a matching contract change.

## Releasing

Releases publish to npm from GitHub Actions (`.github/workflows/release.yml`) with [npm trusted publishing](https://docs.npmjs.com/trusted-publishers): no npm token is stored, and the package gets a provenance attestation.

1. In a PR, bump `version` in `package.json` (and add notes to `docs/migration.md` if the API changed), then merge it.
2. Create a GitHub release on `main` with tag `v{version}`, eg. `v0.3.0`.
3. The workflow checks that the tag matches `package.json`, runs check, lint, tests, and the build, then runs `npm publish`.

Don't run `npm publish` or `bun publish` locally. Pre-release versions (eg. `0.4.0-beta.1`) publish with the `next` dist-tag instead of `latest`.

## Testing

- Prefer `ezccip.handleRequest(sender, calldata)` for logic, and `createFetchHandler(ezccip)(new Request(...))` for HTTP behavior, over starting servers. Use `Bun.serve({ port: 0 })` or `serveEZCCIP()` only for end-to-end tests (eg. viem `ccipRequest` interop), and always stop it.
- Build calldata with viem (`encodeFunctionData`, `parseAbiItem`) rather than hand-written hex.
