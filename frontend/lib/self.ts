// Proof of human through Self Agent ID (https://docs.self.xyz/docs/agent-id/overview/).
//
// Self's REST API runs the passport flow and nothing else. Whether a name shows the badge is
// always decided onchain by @hoodfi/sdk's checkHuman (Robinhood Chain + Celo), never by an
// answer from this API.
import type { Address } from "viem";
import type { HumanProof, SelfNetwork } from "@hoodfi/sdk";
import { ROBINHOOD_RPC } from "./chains";

const API = "https://agent-api.self.xyz";

export const SELF_DOCS = "https://docs.self.xyz/docs/agent-id/overview/";
export const APP_STORE = "https://apps.apple.com/us/app/self-human-agent-identity/id6478563710";
export const GOOGLE_PLAY = "https://play.google.com/store/apps/details?id=com.proofofpassportapp";

export const isTestnet = (n: SelfNetwork) => n === "celo-sepolia";

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API}${path}`, init);
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = body && typeof body.error === "string" ? body.error : `Self answered HTTP ${res.status}`;
    throw new Error(msg);
  }
  return body as T;
}

export type SelfSession = {
  sessionToken: string;
  deepLink: string;
  scanUrl: string;
  agentAddress: string;
  expiresAt?: string;
};

/**
 * Start a Self registration in linked mode: the soulbound agent mints to `humanAddress`
 * (the name's owner), which is what lets the name link it. No disclosures beyond
 * "a valid document". Self pays the gas.
 */
export function startSelfRegistration(humanAddress: Address, network: SelfNetwork): Promise<SelfSession> {
  return api<SelfSession>("/api/agent/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      mode: "linked",
      network: isTestnet(network) ? "testnet" : "mainnet",
      disclosures: {},
      humanAddress,
    }),
  });
}

export type SelfStatus = {
  stage: "qr-ready" | "completed" | "expired" | "failed" | string;
  sessionToken?: string;
  agentId?: number | string;
};

/** One status poll. The session token rotates on every poll: pass the newest one. */
export function selfRegistrationStatus(sessionToken: string): Promise<SelfStatus> {
  return api<SelfStatus>("/api/agent/register/status", {
    headers: { Authorization: `Bearer ${sessionToken}` },
  });
}

/** The live badge check. The SDK loads on demand: only owners who open this card pay for it. */
export async function checkHuman(name: string, network: SelfNetwork): Promise<HumanProof> {
  const { createHoodfiClient } = await import("@hoodfi/sdk");
  return createHoodfiClient({ rpcUrls: [ROBINHOOD_RPC] }).checkHuman(name, { network });
}
