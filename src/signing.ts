import {
	type Address,
	decodeAbiParameters,
	encodeAbiParameters,
	encodePacked,
	getAddress,
	type Hex,
	isAddressEqual,
	keccak256,
	type LocalAccount,
	parseAbiParameters,
	recoverAddress,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

/**
 * Built-in signed response formats, of {@link ensProtocol} and {@link torProtocol}: how the response is hashed and laid out.
 * The response doesn't say who signed it: the verifier either recovers the signer (secp256k1 ECDSA) or checks a signer
 * it already knows (eg. ERC-7913). Used by {@link signResponse}, {@link getResponseHash}, and {@link recoverResponse}.
 */
export type SignedFormat = "ens" | "tor";

/** What a protocol signs: the answer, and what it answers. */
export type ProtocolSignParameters = {
	/** Contract that will verify the response. */
	origin: Address;
	/** Chain of the origin, if known. */
	chainId: number | undefined;
	/** Unix timestamp in seconds, from the request's `ttl`. */
	expires: bigint;
	/** Calldata of the request. */
	calldata: Hex;
	/** ABI-encoded answer. */
	result: Hex;
};

/**
 * Turns an answer into the response bytes the onchain verifier expects.
 * Built in: {@link rawProtocol}, {@link ensProtocol}, {@link torProtocol}. Write your own for any other
 * verifier: CCIP-Read clients pass the response to the contract as-is, so only the contract has to understand it.
 */
export type Protocol = {
	/** For logs, eg. `"tor"`. */
	readonly name: string;
	/** The signer's address, if it has one, eg. for logs. */
	readonly signerAddress?: Address | undefined;
	sign(parameters: ProtocolSignParameters): Hex | PromiseLike<Hex>;
};

/** Validates a protocol: a `name` and a `sign()` function. */
export function checkProtocol(protocol: Protocol): Protocol {
	if (typeof protocol?.name !== "string" || typeof protocol.sign !== "function") {
		throw new TypeError("invalid protocol: expected { name, sign }");
	}
	return protocol;
}

/** Unsigned: the response is the answer itself (EVM Gateway, testing, etc.). */
export const rawProtocol: Protocol = Object.freeze({
	name: "raw",
	sign: ({ result }: ProtocolSignParameters) => result,
});

/** A protocol that signs with a {@link Signer}, as returned by {@link ensProtocol} and {@link torProtocol}. */
export type SignerProtocol = Protocol & {
	readonly name: SignedFormat;
	/** The `address` of the signer it was created with. */
	readonly signerAddress: Address;
};

/**
 * [ensdomains/offchain-resolver](https://github.com/ensdomains/offchain-resolver/):
 * `abi.encode(bytes result, uint64 expires, bytes sig)`.
 */
export function ensProtocol(signer: SignerLike): SignerProtocol {
	return signerProtocol("ens", signer);
}

/** TheOffchainResolver (TOR): `abi.encode(bytes sig, uint64 expires, bytes result)`. */
export function torProtocol(signer: SignerLike): SignerProtocol {
	return signerProtocol("tor", signer);
}

function signerProtocol(name: SignedFormat, signerLike: SignerLike): SignerProtocol {
	const signer = toSigner(signerLike);
	return Object.freeze({
		name,
		signerAddress: signer.address,
		sign: ({ origin, expires, calldata, result }: ProtocolSignParameters) =>
			signResponse({ protocol: name, signer, origin, expires, calldata, result }),
	});
}

/** Signs raw 32-byte hashes, eg. a viem `LocalAccount`. */
export type Signer = Pick<LocalAccount, "address"> & Required<Pick<LocalAccount, "sign">>;

/** A private key or a {@link Signer}. */
export type SignerLike = Hex | Pick<LocalAccount, "address" | "sign">;

/** Normalizes a {@link SignerLike} into a {@link Signer}. */
export function toSigner(signer: SignerLike): Signer {
	if (typeof signer === "string") return privateKeyToAccount(signer);
	const { address, sign } = signer;
	if (!sign) throw new TypeError("signer must support sign({ hash })");
	return { address: getAddress(address), sign: sign.bind(signer) };
}

export type ResponseHashParameters = {
	protocol: SignedFormat;
	/** Contract that will verify the response. */
	origin: Address;
	/** Unix timestamp in seconds. */
	expires: bigint;
	/** Calldata from `OffchainLookup`. */
	calldata: Hex;
	/** ABI-encoded answer. */
	result: Hex;
};

const RESPONSE_PARAMETERS = parseAbiParameters("bytes, uint64, bytes");

/**
 * Computes the hash a protocol signs.
 * - `"ens"`: `keccak256(0x1900 . origin . expires . keccak256(calldata) . keccak256(result))`
 *   ([SignatureVerifier.sol](https://github.com/ensdomains/offchain-resolver/blob/main/packages/contracts/contracts/SignatureVerifier.sol))
 * - `"tor"`: `keccak256(origin . expires . keccak256(calldata) . keccak256(result))`
 */
export function getResponseHash({ protocol, origin, expires, calldata, result }: ResponseHashParameters): Hex {
	const values = [origin, expires, keccak256(calldata), keccak256(result)] as const;
	switch (protocol) {
		case "ens":
			return keccak256(encodePacked(["bytes", "address", "uint64", "bytes32", "bytes32"], ["0x1900", ...values]));
		case "tor":
			return keccak256(encodePacked(["address", "uint64", "bytes32", "bytes32"], values));
		default:
			throw new TypeError(`unknown protocol: ${protocol satisfies never}`);
	}
}

/**
 * Signs and encodes a response.
 * - `"ens"`: `abi.encode(result, expires, signature)`
 * - `"tor"`: `abi.encode(signature, expires, result)`
 */
export async function signResponse({
	signer,
	...parameters
}: ResponseHashParameters & { signer: Signer }): Promise<Hex> {
	const signature = await signer.sign({ hash: getResponseHash(parameters) });
	const { protocol, result, expires } = parameters;
	return encodeAbiParameters(
		RESPONSE_PARAMETERS,
		protocol === "tor" ? [signature, expires, result] : [result, expires, signature],
	);
}

export type RecoverResponseParameters = {
	protocol: SignedFormat;
	/** Signed response from the gateway. */
	response: Hex;
	/** Calldata that was sent to the gateway. */
	calldata: Hex;
	/** Contract that verifies the response. */
	origin: Address;
	/** Expected signer. If set, a different signer throws. */
	signer?: Address | undefined;
	/** Current time in seconds, to check expiry. (default: now) */
	now?: number | bigint | undefined;
};

/**
 * Decodes an `"ens"` or `"tor"` response and recovers its signer (secp256k1 ECDSA), checking it the way a recovering
 * onchain verifier would: throws if it has expired, or if `signer` is set and doesn't match. It doesn't apply to signers
 * that verifiers check another way (eg. ERC-7913). For tests: serving doesn't need it.
 */
export async function recoverResponse({
	protocol,
	response,
	calldata,
	origin,
	signer: expected,
	now = Math.floor(Date.now() / 1000),
}: RecoverResponseParameters): Promise<{ result: Hex; expires: bigint; signer: Address }> {
	const [a, expires, b] = decodeAbiParameters(RESPONSE_PARAMETERS, response);
	const [result, signature] = protocol === "tor" ? [b, a] : [a, b];
	const hash = getResponseHash({ protocol, origin, expires, calldata, result });
	const signer = await recoverAddress({ hash, signature });
	if (expires < BigInt(now)) throw new Error(`response expired at ${expires}`);
	if (expected && !isAddressEqual(signer, expected)) throw new Error(`unexpected signer: ${signer}`);
	return { result, expires, signer };
}
