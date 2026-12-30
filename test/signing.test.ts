import { describe, expect, expectTypeOf, test } from "bun:test";
import {
	type Address,
	concat,
	decodeFunctionResult,
	encodeFunctionData,
	isHex,
	keccak256,
	numberToHex,
	parseAbiItem,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
	EZCCIP,
	type EZCCIPOptions,
	ensProtocol,
	getResponseHash,
	type Protocol,
	type ProtocolSignParameters,
	rawProtocol,
	recoverResponse,
	type SignedFormat,
	type SignerLike,
	type SignerProtocol,
	torProtocol,
	toSigner,
} from "../src/index.js";

const privateKey = generatePrivateKey();
const { address } = privateKeyToAccount(privateKey);
const sender = "0x0000000000000000000000000000000000000001";
const origin = "0x0000000000000000000000000000000000000002";

const fn = parseAbiItem("function f(string s) returns (string)");
const request = encodeFunctionData({ abi: [fn], args: ["chonk"] });
const decode = (data: `0x${string}`) => decodeFunctionResult({ abi: [fn], data });

function make(options?: EZCCIPOptions) {
	const ezccip = new EZCCIP(options);
	ezccip.addFunctionHandler(fn, ([s]) => [s.toUpperCase()]);
	return ezccip;
}

describe("toSigner", () => {
	test("private key", () => expect(toSigner(privateKey).address).toBe(address));
	test("checksums", () => {
		const signer = toSigner({ address: address.toLowerCase() as `0x${string}`, sign: async () => "0x" });
		expect(signer.address).toBe(address);
	});
	test("requires sign()", () => expect(() => toSigner({ address })).toThrow());
});

test("default protocol is raw", () => {
	expect(new EZCCIP().protocol).toBe(rawProtocol);
	expect(rawProtocol.name).toBe("raw");
	expect(rawProtocol.signerAddress).toBeUndefined();
});

test("set protocol after construction", async () => {
	const ezccip = make();
	ezccip.protocol = torProtocol(privateKey);
	expect(ezccip.protocol.signerAddress).toBe(address);
	const { data: response } = await ezccip.handleRequest(sender, request);
	expect((await recoverResponse({ protocol: "tor", response, calldata: request, origin: sender })).signer).toBe(
		address,
	);
	ezccip.protocol = rawProtocol;
	expect(decode((await ezccip.handleRequest(sender, request)).data)).toBe("CHONK");
	expect(() => {
		ezccip.protocol = "tor" as never;
	}).toThrow("invalid protocol");
	expect(() => new EZCCIP({ protocol: { name: "x" } as never })).toThrow("invalid protocol");
	expect(make().handleRequest(sender, request, { protocol: {} as never })).rejects.toThrow("invalid protocol");
});

test("raw", async () => {
	const { data, context } = await make().handleRequest(sender, request);
	expect(context.protocol).toBe(rawProtocol);
	expect(decode(data)).toBe("CHONK");
});

for (const [name, createProtocol] of [
	["ens", ensProtocol],
	["tor", torProtocol],
] as const satisfies [SignedFormat, (signer: SignerLike) => SignerProtocol][]) {
	describe(name, () => {
		const signers: Record<string, SignerLike> = {
			"private key": privateKey,
			"viem account": privateKeyToAccount(privateKey),
			"custom signer": { address, sign: privateKeyToAccount(privateKey).sign },
		};
		for (const [label, signer] of Object.entries(signers)) {
			test(label, async () => {
				const protocol = createProtocol(signer);
				expect(protocol.name).toBe(name);
				expect(protocol.signerAddress).toBe(address);
				expectTypeOf(protocol.signerAddress).toEqualTypeOf<Address>(); // required: no `!` needed
				expectTypeOf(protocol).toExtend<Protocol>();
				const ezccip = make({ protocol, ttl: 30 });
				const { data: response } = await ezccip.handleRequest(sender, request, { origin });
				const verified = await recoverResponse({ protocol: name, response, calldata: request, origin });
				expect(verified.signer).toBe(address);
				expect(decode(verified.result)).toBe("CHONK");
				const now = Math.floor(Date.now() / 1000);
				expect(Number(verified.expires)).toBeGreaterThanOrEqual(now + 29);
				expect(Number(verified.expires)).toBeLessThanOrEqual(now + 31);
			});
		}

		test("origin defaults to sender", async () => {
			const { data: response } = await make({ protocol: createProtocol(privateKey) }).handleRequest(sender, request);
			const verify = (origin: `0x${string}`) =>
				recoverResponse({ protocol: name, response, calldata: request, origin });
			expect((await verify(sender)).signer).toBe(address);
			expect((await verify(origin)).signer).not.toBe(address);
		});

		test("per-request protocol", async () => {
			const other = generatePrivateKey();
			const ezccip = make({ protocol: createProtocol(privateKey) });
			const { data: response } = await ezccip.handleRequest(sender, request, { protocol: createProtocol(other) });
			const verified = await recoverResponse({ protocol: name, response, calldata: request, origin: sender });
			expect(verified.signer).toBe(privateKeyToAccount(other).address);
		});
	});
}

test("handler changes protocol, ttl, and origin", async () => {
	const ezccip = new EZCCIP();
	ezccip.addFunctionHandler(fn, ([s], ctx) => {
		ctx.protocol = torProtocol(privateKey);
		ctx.ttl = 1000;
		ctx.origin = origin;
		return [s];
	});
	const { data: response } = await ezccip.handleRequest(sender, request);
	const verified = await recoverResponse({ protocol: "tor", response, calldata: request, origin });
	expect(verified.signer).toBe(address);
	expect(Number(verified.expires)).toBeGreaterThan(Date.now() / 1000 + 900);
	expect(isHex(verified.result)).toBe(true);
});

test("custom protocol", async () => {
	const seen: ProtocolSignParameters[] = [];
	const custom: Protocol = {
		name: "custom",
		async sign(parameters) {
			seen.push(parameters);
			return concat(["0xc0ffee", parameters.result]);
		},
	};
	const ezccip = make({ protocol: custom, ttl: 5 });
	const { data } = await ezccip.handleRequest(sender, request, { origin, chainId: 10 });
	expect(seen).toHaveLength(1);
	const [{ result, ...rest }] = seen as [ProtocolSignParameters];
	expect(data).toBe(concat(["0xc0ffee", result]));
	expect(decode(result)).toBe("CHONK");
	expect(rest.origin).toBe(origin);
	expect(rest.chainId).toBe(10);
	expect(rest.calldata).toBe(request);
	expect(Number(rest.expires)).toBeGreaterThanOrEqual(Math.floor(Date.now() / 1000) + 4);
});

// packed layouts expected by the onchain verifiers
test("hash layout", () => {
	const p = { origin, expires: 1n, calldata: "0x12345678", result: "0x" } as const;
	const tail = [origin, numberToHex(1n, { size: 8 }), keccak256(p.calldata), keccak256(p.result)] as const;
	expect(getResponseHash({ protocol: "ens", ...p })).toBe(keccak256(concat(["0x1900", ...tail])));
	expect(getResponseHash({ protocol: "tor", ...p })).toBe(keccak256(concat(tail)));
});

describe("recoverResponse", () => {
	test("expired", async () => {
		const ezccip = make({ protocol: ensProtocol(privateKey), ttl: 10 });
		const { data: response } = await ezccip.handleRequest(sender, request);
		const now = Math.floor(Date.now() / 1000) + 11;
		expect(recoverResponse({ protocol: "ens", response, calldata: request, origin: sender, now })).rejects.toThrow(
			"expired",
		);
	});
	test("valid through its last second, like the onchain verifiers", async () => {
		const { data: response } = await make({ protocol: ensProtocol(privateKey) }).handleRequest(sender, request);
		const { expires } = await recoverResponse({ protocol: "ens", response, calldata: request, origin: sender });
		const p = { protocol: "ens", response, calldata: request, origin: sender } as const;
		expect((await recoverResponse({ ...p, now: expires })).expires).toBe(expires);
		expect(recoverResponse({ ...p, now: expires + 1n })).rejects.toThrow("expired");
	});
	test("expected signer", async () => {
		const { data: response } = await make({ protocol: ensProtocol(privateKey) }).handleRequest(sender, request);
		const verify = (signer: `0x${string}`) =>
			recoverResponse({ protocol: "ens", response, calldata: request, origin: sender, signer });
		expect((await verify(address)).signer).toBe(address);
		expect(verify(privateKeyToAccount(generatePrivateKey()).address)).rejects.toThrow("unexpected signer");
	});
});
